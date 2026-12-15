import { hashMedia } from './files.js';
import {
  compareIntent, complete, id, identity, instant, intent, issue, list, object,
  oneOf, receipt, text, timestamp, validate,
} from './validation.js';

const freshnessMs = 15 * 60_000;
const historySchemas = {
  priorPosts: { ...identity, postId: id, postedAt: timestamp },
  receipts: receipt,
  pending: { ...identity, state: oneOf('QUEUED', 'SUBMITTING', 'UNCERTAIN'), recordedAt: timestamp },
};
const eventTimes = { priorPosts: 'postedAt', receipts: 'receivedAt', pending: 'recordedAt', ledger: 'attemptedAt' };
const collisions = {
  priorPosts: ['PRIOR_POST', 'Review the existing post and exclude an already published target.'],
  receipts: ['PRIOR_RECEIPT', 'Reconcile the accepted receipt with the ledger. Do not submit again.'],
  pending: ['PENDING_WORK', 'Resolve the queued or uncertain attempt using its original key. Do not requeue.'],
};

function checkFresh(value, path, now, issues) {
  const age = now - instant(value);
  if (age < 0) issues.push(issue('FUTURE_SNAPSHOT', path, 'Check the clock and capture a snapshot at or before the evaluation time.'));
  if (age > freshnessMs) issues.push(issue('STALE_SNAPSHOT', path, 'Capture a fresh snapshot within 15 minutes of evaluation.'));
}

function checkEvent(row, kind, path, asOf, issues) {
  const field = eventTimes[kind];
  if (instant(row[field]) > instant(asOf)) {
    issues.push(issue('EVENT_AFTER_SNAPSHOT', path + '.' + field, 'Refresh the snapshot to cover this event.'));
  }
}

// A changed key cannot hide the same target or re-use of the same media.
function collides(a, b) {
  return a.idempotencyKey === b.idempotencyKey ||
    (a.platform === b.platform && a.accountId === b.accountId &&
      (a.campaignId === b.campaignId || a.mediaSha256 === b.mediaSha256));
}

function checkDuplicates(rows, path, issues, campaign = false) {
  const seen = new Map();
  for (const [i, row] of rows.entries()) {
    const identities = {
      idempotencyKey: [row.idempotencyKey],
      receiptId: row.receiptId && [row.platform, row.receiptId],
      postId: row.postId && [row.platform, row.postId],
      accountId: campaign && [row.platform, row.accountId],
    };
    for (const [field, parts] of Object.entries(identities)) {
      if (!parts) continue;
      const key = JSON.stringify([field, ...parts]);
      if (seen.has(key)) {
        issues.push(issue('DUPLICATE_ENTRY', path + '[' + i + '].' + field,
          'Resolve the duplicate of ' + path + '[' + seen.get(key) + '] before retrying.'));
      } else {
        seen.set(key, i);
      }
    }
  }
}

export function preflight(input, { now, baseDir }) {
  const issues = [];
  const { approval, candidate, history } = input;
  validate(approval, { ...intent, decision: oneOf('APPROVED'), approvedAt: timestamp, expiresAt: timestamp }, '$.approval', issues);
  validate(candidate, { ...intent, observedAt: timestamp, mediaPath: text }, '$.candidate', issues);
  if (validate(history, { asOf: timestamp, complete, priorPosts: list, receipts: list, pending: list }, '$.history', issues)) {
    for (const [kind, schema] of Object.entries(historySchemas)) {
      for (const [index, row] of history[kind].entries()) validate(row, schema, '$.history.' + kind + '[' + index + ']', issues);
    }
  }
  if (issues.length) return { status: 'INVALID', issues };

  const observed = instant(candidate.observedAt);
  const approved = instant(approval.approvedAt);
  if (approved > now || approved >= instant(approval.expiresAt) || now >= instant(approval.expiresAt)) {
    issues.push(issue('APPROVAL_INACTIVE', '$.approval.expiresAt', 'Obtain approval with a valid interval covering the evaluation time.'));
  }
  if (observed < approved) {
    issues.push(issue('PRE_APPROVAL_SNAPSHOT', '$.candidate.observedAt', 'Observe the candidate again after approval.'));
  }
  if (instant(history.asOf) < observed) {
    issues.push(issue('HISTORY_BEHIND_CANDIDATE', '$.history.asOf', 'Refresh the submission history after observing the candidate.'));
  }
  checkFresh(candidate.observedAt, '$.candidate.observedAt', now, issues);
  checkFresh(history.asOf, '$.history.asOf', now, issues);
  if (instant(approval.scheduledAt) <= now || instant(candidate.scheduledAt) <= now) {
    issues.push(issue('SCHEDULE_PASSED', '$.candidate.scheduledAt', 'Obtain a newly approved future schedule.'));
  }
  compareIntent(approval, candidate, '$.candidate', issues);
  for (const kind of Object.keys(historySchemas)) {
    const path = '$.history.' + kind;
    checkDuplicates(history[kind], path, issues);
    for (const [index, row] of history[kind].entries()) {
      const current = path + '[' + index + ']';
      checkEvent(row, kind, current, history.asOf, issues);
      if (collides(approval, row) || collides(candidate, row)) {
        const [code, message] = collisions[kind];
        issues.push(issue(code, current, message));
      }
    }
  }
  let digest;
  try {
    digest = hashMedia(baseDir, candidate.mediaPath);
  } catch {
    issues.push(issue('MEDIA_UNREADABLE', '$.candidate.mediaPath',
      'Select a stable, nonempty local file under the manifest directory. Use a relative path without links or traversal.'));
    return { status: 'INVALID', issues };
  }
  if (digest !== candidate.mediaSha256 || digest !== approval.mediaSha256) {
    issues.push(issue('MEDIA_BYTES_MISMATCH', '$.candidate.mediaPath',
      'Reselect the approved bytes and refresh the observed SHA-256. Changed media needs new approval.'));
  }
  return {
    status: issues.length ? 'BLOCKED' : 'READY', issues,
    campaignId: approval.campaignId, idempotencyKey: approval.idempotencyKey,
    scheduledInstant: new Date(instant(approval.scheduledAt)).toISOString(), timeZone: approval.timeZone,
  };
}

export const preflightFields = { approval: object, candidate: object, history: object };
export const reconcileFields = { campaignId: id, asOf: timestamp, complete, ledger: list, receipts: list };

export function reconcile(input, { now }) {
  const issues = [];
  const { ledger, receipts, campaignId, asOf } = input;
  for (const [index, row] of ledger.entries()) {
    const reference = row?.state === 'UNCERTAIN' ? oneOf(null) : id;
    validate(row, {
      ...intent, state: oneOf('CONFIRMED', 'UNCERTAIN'), attemptedAt: timestamp, receiptId: reference, postId: reference,
    }, '$.ledger[' + index + ']', issues);
  }
  for (const [index, row] of receipts.entries()) validate(row, receipt, '$.receipts[' + index + ']', issues);
  if (issues.length) return { status: 'INVALID', issues };

  if (!ledger.length) issues.push(issue('EMPTY_LEDGER', '$.ledger', 'Supply the expected campaign submission records.'));
  checkFresh(asOf, '$.asOf', now, issues);
  for (const kind of ['ledger', 'receipts']) {
    const path = '$.' + kind;
    checkDuplicates(input[kind], path, issues, true);
    for (const [index, row] of input[kind].entries()) {
      const current = path + '[' + index + ']';
      checkEvent(row, kind, current, asOf, issues);
      if (row.campaignId !== campaignId) {
        issues.push(issue('WRONG_CAMPAIGN', current + '.campaignId', 'Use records from the requested campaign only.'));
      }
    }
  }

  const expected = new Map(ledger.map(row => [row.idempotencyKey, row]));
  const found = new Set();
  const matches = [];
  for (const [index, actual] of receipts.entries()) {
    const path = '$.receipts[' + index + ']';
    const entry = expected.get(actual.idempotencyKey);
    if (!entry) {
      issues.push(issue('UNEXPECTED_RECEIPT', path, 'Trace the receipt to its original attempt. Do not create a replacement submission.'));
      continue;
    }
    found.add(actual.idempotencyKey);
    compareIntent(entry, actual, path, issues);
    if (instant(actual.receivedAt) < instant(entry.attemptedAt)) {
      issues.push(issue('RECEIPT_BEFORE_ATTEMPT', path + '.receivedAt', 'Verify that this receipt belongs to the recorded attempt.'));
    }
    if (entry.state === 'CONFIRMED') {
      for (const field of ['receiptId', 'postId']) {
        if (entry[field] !== actual[field]) {
          issues.push(issue('REFERENCE_MISMATCH', path + '.' + field, 'Verify the provider reference against the ledger.'));
        }
      }
    }
    matches.push({
      idempotencyKey: actual.idempotencyKey, receiptId: actual.receiptId, postId: actual.postId,
      action: entry.state === 'UNCERTAIN' ? 'RECORD_RECEIPT' : 'NO_CHANGE',
    });
  }
  for (const [index, entry] of ledger.entries()) {
    if (!found.has(entry.idempotencyKey)) {
      issues.push(issue('MISSING_RECEIPT', '$.ledger[' + index + ']',
        'Verify the provider outcome with the original idempotency key. Absence of a receipt does not prove failure.'));
    }
  }
  // Never suggest applying partial matches when the snapshot is inconsistent.
  return {
    status: issues.length ? 'BLOCKED' : 'RECONCILED', issues, campaignId,
    matches: issues.length ? [] : matches,
  };
}
