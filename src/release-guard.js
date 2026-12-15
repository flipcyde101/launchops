import path from 'node:path';
import { readDocument } from './release-guard/files.js';
import { compare, compareFields } from './release-guard/performance.js';
import { preflight, preflightFields, reconcile, reconcileFields } from './release-guard/submissions.js';
import { instant, issue, oneOf, timestamp, validate } from './release-guard/validation.js';

const operations = {
  preflight: { fields: preflightFields, evaluate: preflight },
  reconcile: { fields: reconcileFields, evaluate: reconcile },
  compare: { fields: compareFields, evaluate: compare },
};
export const guardOperations = Object.freeze(Object.keys(operations));

const guidance = {
  READY: 'The supplied snapshot matches. Recheck immediately before any separately authorized submission.',
  RECONCILED: 'Use the matching receipts to resolve uncertain entries once. Do not resubmit.',
  COMPARABLE: 'Only the listed campaigns met the platform, age and metric requirements.',
  BLOCKED: 'Resolve every issue and rerun the same check.',
  INVALID: 'Correct the input and rerun the check.',
};

function report(operation, result, clock = {}) {
  const { status } = result;
  const submission = operation !== 'compare';
  const hold = submission && (status === 'BLOCKED' || status === 'INVALID');
  return {
    schemaVersion: 1, operation: guardOperations.includes(operation) ? operation : null,
    exitCode: status === 'INVALID' ? 2 : status === 'BLOCKED' ? 1 : 0,
    ...clock, ...result,
    ...(submission && { retryAllowed: false }),
    guidance: guidance[status] + (hold
      ? ' Do not resubmit. Verify the provider outcome with the original idempotency key and refresh the history.'
      : ''),
  };
}

export function guardError(operation, code, path, message) {
  return report(operation, { status: 'INVALID', issues: [issue(code, path, message)] });
}

/** Evaluate a decoded v1 document. Pass baseDir explicitly for local media in preflight. */
export function evaluateReleaseGuard(operation, document, { baseDir, now } = {}) {
  if (!guardOperations.includes(operation)) {
    return guardError(null, 'INVALID_OPERATION', '$.operation', 'Choose preflight, reconcile or compare.');
  }
  const replay = now !== undefined;
  const time = replay ? instant(now) : Date.now();
  if (!Number.isFinite(time)) return guardError(operation, 'INVALID_CLOCK', '--now', timestamp.message);
  const clock = { evaluatedAt: new Date(time).toISOString(), replay };
  const handler = operations[operation];
  const issues = [];
  const schema = { schemaVersion: oneOf(1), operation: oneOf(operation), ...handler.fields };
  if (!validate(document, schema, '$', issues)) return report(operation, { status: 'INVALID', issues }, clock);
  return report(operation, handler.evaluate(document, { baseDir, now: time }), clock);
}

/** Read a local v1 JSON document. Resolve the selected media relative to that file. */
export function runReleaseGuardFile(operation, file, { now } = {}) {
  if (!guardOperations.includes(operation)) {
    return guardError(null, 'INVALID_OPERATION', '$.operation', 'Choose preflight, reconcile or compare.');
  }
  let document;
  try {
    document = readDocument(file);
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
      return guardError(operation, 'INVALID_JSON', '$', 'Supply valid UTF-8 JSON with unique object keys.');
    }
    return guardError(operation, 'INPUT_UNREADABLE', '$',
      'Supply a stable, readable local JSON file up to 4 MiB. Avoid links, empty files, devices and network paths.');
  }
  return evaluateReleaseGuard(operation, document, { baseDir: path.dirname(path.resolve(file)), now });
}
