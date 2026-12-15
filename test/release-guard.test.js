import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { evaluateReleaseGuard, runReleaseGuardFile } from '../src/release-guard.js';

const baseDir = path.resolve(import.meta.dirname, '../fixtures/release-guard/v1');
const now = '2026-12-15T17:00:00Z';
const file = operation => path.join(baseDir, operation + '.json');
const fixture = operation => JSON.parse(readFileSync(file(operation), 'utf8'));

function evaluate(operation, change, options = {}) {
  const input = fixture(operation);
  change(input);
  const before = structuredClone(input);
  const result = evaluateReleaseGuard(operation, input, { baseDir, now, ...options });
  assert.deepEqual(input, before);
  return result;
}

const preflight = (change, options) => evaluate('preflight', change, options);
const reconcile = change => evaluate('reconcile', change);
const compare = change => evaluate('compare', change);

function rejects(result, code, path) {
  assert.ok(result.exitCode > 0);
  assert.ok(result.issues.some(item => item.code === code && (!path || item.path === path) && item.message),
    `Expected ${code} at ${path ?? 'any path'} in ${JSON.stringify(result)}`);
  if (result.operation !== 'compare') assert.equal(result.retryAllowed, false);
}

test('preflight verifies selected bytes relative to the file and is repeatable', () => {
  const result = runReleaseGuardFile('preflight', file('preflight'), { now });
  assert.deepEqual(result, runReleaseGuardFile('preflight', file('preflight'), { now }));
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.exitCode, 0);
  assert.equal(result.status, 'READY');
  assert.deepEqual(result.issues, []);
  assert.equal(result.replay, true);
  assert.equal(result.scheduledInstant, '2026-12-15T19:00:00.000Z');
  assert.equal(result.timeZone, 'America/Denver');
  assert.equal(result.idempotencyKey, 'winter-demo-x-01');
  assert.equal(result.retryAllowed, false);
  rejects(preflight(() => {}, { baseDir: undefined }), 'MEDIA_UNREADABLE');
});

test('matching declarations cannot replace actual bytes or permit a path escape', () => {
  const changed = preflight(({ candidate }) => { candidate.mediaPath = 'compare.json'; });
  rejects(changed, 'MEDIA_BYTES_MISMATCH');
  assert.equal(changed.exitCode, 1);
  rejects(preflight(({ approval, candidate }) => {
    approval.mediaSha256 = candidate.mediaSha256 = 'b'.repeat(64);
  }), 'MEDIA_BYTES_MISMATCH');
  for (const location of ['missing.svg', '../v1/card.svg', file('preflight'), 'https://example.invalid/a', 'card.svg:stream']) {
    rejects(preflight(({ candidate }) => { candidate.mediaPath = location; }), 'MEDIA_UNREADABLE');
  }
});

test('reports every changed field even if the schedule names the same instant', () => {
  const changed = preflight(({ candidate }) => Object.assign(candidate, {
    accountId: '41003', platform: 'hn', campaignId: 'new-demo', idempotencyKey: 'changed',
    language: 'es', visibility: 'private', mediaSha256: '1'.repeat(64),
    scheduledAt: '2026-12-15T19:00:00Z', timeZone: 'UTC',
  }));
  assert.equal(changed.exitCode, 1);
  for (const code of ['ACCOUNT_ID', 'PLATFORM', 'CAMPAIGN_ID', 'IDEMPOTENCY_KEY', 'LANGUAGE',
    'VISIBILITY', 'MEDIA_SHA256', 'TIME_ZONE', 'OFFSET']) {
    rejects(changed, code + '_MISMATCH');
  }
  assert.ok(!changed.issues.some(item => item.code === 'INSTANT_MISMATCH'));
  rejects(preflight(({ candidate }) => { candidate.timeZone = 'America/Phoenix'; }), 'TIME_ZONE_MISMATCH');
  rejects(preflight(({ candidate }) => { candidate.scheduledAt = '2026-12-15T12:00:00.001-07:00'; }), 'INSTANT_MISMATCH');
});

test('DST uses the zone offset at the event, including a gap and both sides of a fold', () => {
  const schedule = (scheduledAt, observed = scheduledAt) => preflight(({ approval, candidate }) => {
    approval.scheduledAt = scheduledAt;
    candidate.scheduledAt = observed;
  });
  assert.equal(schedule('2027-07-01T12:00:00-06:00').exitCode, 0);
  rejects(schedule('2027-07-01T12:00:00-07:00'), 'ZONE_OFFSET_MISMATCH', '$.approval.scheduledAt');
  for (const offset of ['-06:00', '-07:00']) {
    rejects(schedule('2027-03-14T02:30:00' + offset), 'ZONE_OFFSET_MISMATCH');
    assert.equal(schedule('2027-11-07T01:30:00' + offset).exitCode, 0);
  }
  const fold = schedule('2027-11-07T01:30:00-06:00', '2027-11-07T01:30:00-07:00');
  rejects(fold, 'INSTANT_MISMATCH');
  rejects(fold, 'OFFSET_MISMATCH');
  rejects(schedule('2027-11-07T01:30:00'), 'INVALID_FIELD');
});

test('rejects missing or ambiguous evidence instead of allowing two invalid values to match', () => {
  for (const [key, invalid] of Object.entries({
    campaignId: '', platform: 'other', accountId: 101, idempotencyKey: '  ', language: 'zz',
    mediaSha256: 'x'.repeat(64), visibility: 'everyone', timeZone: 'MST', scheduledAt: '2027-02-29T12:00:00-07:00',
  })) {
    const result = preflight(({ approval, candidate }) => { approval[key] = candidate[key] = invalid; });
    rejects(result, 'INVALID_FIELD', '$.approval.' + key);
    rejects(result, 'INVALID_FIELD', '$.candidate.' + key);
  }
  for (const value of ['2026-12-15', '2026-12-15T24:00:00Z', '2026-12-15T01:00:00-00:00', '2026-12-15T10:00:00+24:00', null]) {
    rejects(preflight(() => {}, { now: value }), 'INVALID_CLOCK');
  }
  rejects(preflight(input => { input.schemaVersion = 2; }), 'INVALID_FIELD', '$.schemaVersion');
  rejects(preflight(input => { input.operation = 'compare'; }), 'INVALID_FIELD', '$.operation');
  rejects(preflight(input => { input.approval.decision = 'PENDING'; }), 'INVALID_FIELD', '$.approval.decision');
  rejects(preflight(input => { input.approval.account = 'other'; }), 'UNKNOWN_FIELD');
  rejects(preflight(input => { input.history.complete = false; }), 'INVALID_FIELD');
  rejects(preflight(input => { delete input.history.pending; }), 'MISSING_FIELD');
  rejects(preflight(input => { input.history.receipts.push(null); }), 'INVALID_OBJECT');
  rejects(evaluateReleaseGuard('preflight', null), 'INVALID_OBJECT');
  rejects(evaluateReleaseGuard('toString', {}), 'INVALID_OPERATION');
});

test('checks approval lifetime, event ordering, future observations, staleness and a passed schedule', () => {
  rejects(preflight(({ approval }) => { approval.expiresAt = now; }), 'APPROVAL_INACTIVE');
  rejects(preflight(({ approval }) => { approval.approvedAt = '2026-12-15T16:57:00Z'; }), 'PRE_APPROVAL_SNAPSHOT');
  rejects(preflight(({ candidate }) => { candidate.observedAt = '2026-12-15T16:59:00Z'; }), 'HISTORY_BEHIND_CANDIDATE');
  rejects(preflight(({ history }) => { history.asOf = '2026-12-15T17:00:00.001Z'; }), 'FUTURE_SNAPSHOT');
  rejects(preflight(({ history }) => { history.priorPosts[0].postedAt = now; }), 'EVENT_AFTER_SNAPSHOT');
  const old = preflight(() => {}, { now: '2026-12-15T17:13:00.001Z' });
  rejects(old, 'STALE_SNAPSHOT', '$.candidate.observedAt');
  rejects(old, 'STALE_SNAPSHOT', '$.history.asOf');
  assert.equal(preflight(() => {}, { now: '2026-12-15T17:11:00Z' }).exitCode, 0);
  rejects(preflight(({ approval, candidate }) => {
    approval.scheduledAt = candidate.scheduledAt = '2026-12-15T10:00:00-07:00';
  }), 'SCHEDULE_PASSED');
});

test('blocks prior posts, receipts, uncertain work and a new key for a duplicate target', () => {
  const collision = preflight(({ approval, history }) => {
    history.priorPosts[0].mediaSha256 = approval.mediaSha256;
    history.receipts.push({ ...fixture('reconcile').receipts[1], receivedAt: history.asOf });
    Object.assign(history.pending[0], { state: 'UNCERTAIN', platform: 'x', accountId: approval.accountId, mediaSha256: '0'.repeat(64) });
  });
  rejects(collision, 'PRIOR_POST');
  rejects(collision, 'PRIOR_RECEIPT');
  rejects(collision, 'PENDING_WORK');
  rejects(preflight(({ approval, history }) => {
    history.pending[0].idempotencyKey = approval.idempotencyKey;
  }), 'PENDING_WORK');
  rejects(preflight(({ history }) => { history.pending.push({ ...history.pending[0] }); }), 'DUPLICATE_ENTRY');
});

test('matches reordered receipts and resolves an uncertain outcome idempotently, without replaying a submission', () => {
  const result = runReleaseGuardFile('reconcile', file('reconcile'), { now });
  assert.equal(result.status, 'RECONCILED');
  assert.equal(result.retryAllowed, false);
  assert.deepEqual(result.matches.map(row => row.action), ['NO_CHANGE', 'RECORD_RECEIPT']);
  assert.equal(result.matches[1].idempotencyKey, 'winter-demo-x-01');
  const repeated = reconcile(({ ledger }) => {
    const { postId, receiptId } = result.matches[1];
    Object.assign(ledger[0], { state: 'CONFIRMED', postId, receiptId });
  });
  assert.equal(repeated.exitCode, 0);
  assert.ok(repeated.matches.every(row => row.action === 'NO_CHANGE'));
});

test('missing evidence never licenses a retry or a partial update', () => {
  for (const i of [0, 1]) {
    const result = reconcile(({ receipts }) => receipts.splice(i, 1));
    rejects(result, 'MISSING_RECEIPT');
    assert.match(result.guidance, /Do not resubmit/);
    assert.deepEqual(result.matches, []);
  }
  rejects(reconcile(input => { input.complete = false; }), 'INVALID_FIELD');
  rejects(reconcile(input => { input.ledger = []; }), 'EMPTY_LEDGER');
  rejects(reconcile(input => { delete input.receipts; }), 'MISSING_FIELD');
  rejects(reconcile(input => { input.receipts[0].status = 'PENDING'; }), 'INVALID_FIELD');
  rejects(reconcile(input => { input.asOf = '2026-12-15T16:30:00Z'; }), 'STALE_SNAPSHOT');
});

test('only blocked or invalid submission checks require verification of the original attempt', () => {
  for (const [status, result] of [
    ['BLOCKED', preflight(({ candidate }) => { candidate.visibility = 'private'; })],
    ['INVALID', preflight(({ candidate }) => { delete candidate.accountId; })],
    ['BLOCKED', reconcile(({ receipts }) => receipts.pop())],
    ['INVALID', reconcile(input => { delete input.receipts; })],
  ]) {
    assert.equal(result.status, status);
    assert.match(result.guidance, /Do not resubmit\./);
    assert.match(result.guidance, /Verify the provider outcome with the original idempotency key and refresh the history/);
  }

  const ready = preflight(() => {});
  const reconciled = reconcile(() => {});
  assert.equal(ready.status, 'READY');
  assert.doesNotMatch(ready.guidance, /resubmit|provider outcome|idempotency key/i);
  assert.equal(reconciled.status, 'RECONCILED');
  assert.match(reconciled.guidance, /Do not resubmit\.$/);
  assert.doesNotMatch(reconciled.guidance, /provider outcome|idempotency key/i);

  for (const [status, result] of [
    ['COMPARABLE', compare(() => {})],
    ['BLOCKED', compare(input => { input.samples = []; })],
    ['INVALID', compare(input => { input.ageHours = 0; })],
  ]) {
    assert.equal(result.status, status);
    assert.doesNotMatch(result.guidance, /submit|submission|provider outcome|idempotency key|refresh the history/i);
    assert.equal(Object.hasOwn(result, 'retryAllowed'), false);
  }
});

test('conflicting ledger or provider records block the whole campaign', () => {
  const wrong = reconcile(({ receipts }) => {
    Object.assign(receipts[0], { accountId: 'other', receiptId: 'wrong', postId: 'wrong', language: 'fr', campaignId: 'wrong' });
    receipts[1].receivedAt = '2026-12-15T16:00:00Z';
  });
  rejects(wrong, 'WRONG_CAMPAIGN');
  rejects(wrong, 'ACCOUNT_ID_MISMATCH');
  rejects(wrong, 'REFERENCE_MISMATCH', '$.receipts[0].postId');
  rejects(wrong, 'REFERENCE_MISMATCH', '$.receipts[0].receiptId');
  rejects(wrong, 'LANGUAGE_MISMATCH');
  rejects(wrong, 'RECEIPT_BEFORE_ATTEMPT');
  const unrelated = reconcile(({ receipts }) => { receipts[1].idempotencyKey = 'outside-ledger'; });
  rejects(unrelated, 'UNEXPECTED_RECEIPT');
  rejects(unrelated, 'MISSING_RECEIPT');
  for (const group of ['ledger', 'receipts']) {
    rejects(reconcile(input => input[group].push({ ...input[group][0] })), 'DUPLICATE_ENTRY');
  }
  const reused = reconcile(({ receipts }) => {
    const { receiptId, postId, platform } = receipts[0];
    Object.assign(receipts[1], { receiptId, postId, platform });
  });
  rejects(reused, 'DUPLICATE_ENTRY', '$.receipts[1].receiptId');
  rejects(reused, 'DUPLICATE_ENTRY', '$.receipts[1].postId');
});

test('performance has stable baseline deltas and explicit exclusions', () => {
  const result = runReleaseGuardFile('compare', file('compare'), { now });
  assert.equal(result.status, 'COMPARABLE');
  assert.deepEqual(result.rows.map(row => [row.campaignId, row.views, row.viewsDelta, row.engagementPct, row.engagementDeltaPp]),
    [['fall-demo', 1000, 0, 4, 0], ['preview', 1500, 500, 6, 2]]);
  assert.deepEqual(result.excluded.map(row => row.reasons[0].code), ['AGE_MISMATCH', 'INVALID_FIELD']);
  assert.equal(result.excluded[0].ageMs, 72 * 3_600_000);
  const dst = compare(({ samples }) => Object.assign(samples[1], {
    publishedAt: '2026-03-07T12:00:00-07:00', observedAt: '2026-03-08T12:00:00-06:00',
  }));
  rejects(dst, 'TOO_FEW_CAMPAIGNS');
  assert.equal(dst.excluded[0].ageMs, 23 * 3_600_000);
  assert.deepEqual(dst.rows, []);
});

test('invalid metrics, divergent ages, future samples and duplicate campaigns never influence comparisons', () => {
  for (const change of [
    { views: 0 }, { views: -1 }, { likes: 0.1 }, { likes: 2000 }, { shares: '3' }, { comments: null },
    { likes: NaN }, { views: Infinity }, { views: 2 ** 53 }, { comments: Number.MAX_SAFE_INTEGER },
    { platform: 'hn' }, { observedAt: '2026-12-05T17:00:00.001Z' }, { observedAt: '2026-12-03T17:00:00Z' },
    { publishedAt: '2027-12-04T17:00:00Z', observedAt: '2027-12-05T17:00:00Z' },
  ]) {
    const result = compare(({ samples }) => Object.assign(samples[1], change));
    rejects(result, 'TOO_FEW_CAMPAIGNS');
    assert.equal(result.excluded[0].index, 1);
    assert.deepEqual(result.rows, []);
  }
  for (const duplicate of [{ postId: 'other-post' }, { campaignId: 'other-campaign' }]) {
    const result = compare(({ samples }) => samples.push({ ...samples[0], ...duplicate }));
    rejects(result, 'MISSING_BASELINE');
    assert.equal(result.excluded.filter(row => row.reasons[0].code === 'AMBIGUOUS_SAMPLE').length, 2);
  }
  rejects(compare(input => { input.baselineId = 'unobserved'; }), 'MISSING_BASELINE');
  rejects(compare(input => { input.ageHours = 0; }), 'INVALID_FIELD');
});
