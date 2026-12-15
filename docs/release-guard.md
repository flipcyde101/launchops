# LaunchOps Release Guard

Release Guard checks local evidence before submission, reconciles provider receipts after an attempt and compares campaigns at the same elapsed age. It needs Node.js 24 or later and read access to the JSON, selected media and parent directory metadata. Run it on a local disk with a trusted clock. It never opens the CRM, contacts a platform, queues work, edits a ledger or publishes.

## Quick start

Run these commands from the repository root. The [v1 fixtures](../fixtures/release-guard/v1/) use synthetic records and a small SVG. The fixed clock makes the examples repeatable.

```sh
node bin/launchops.js release-guard --help
node bin/launchops.js release-guard preflight fixtures/release-guard/v1/preflight.json --now 2026-12-15T17:00:00Z
node bin/launchops.js release-guard reconcile fixtures/release-guard/v1/reconcile.json --now 2026-12-15T17:00:00Z --json
node bin/launchops.js release-guard compare fixtures/release-guard/v1/compare.json --now 2026-12-15T17:00:00Z --json
```

Expect exit 0 for all three checks. Preflight reports `READY` for the 19:00 UTC schedule. Reconciliation returns one `NO_CHANGE` and one `RECORD_RECEIPT`. Comparison keeps two 24-hour measurements. The preview has 500 more views and 2 percentage points more engagement than the baseline. The 72-hour sample and a negative count are excluded.

Try a stale snapshot without changing any files.

```sh
node bin/launchops.js release-guard preflight fixtures/release-guard/v1/preflight.json --now 2026-12-16T00:00:00Z --json
```

Expect exit 1, `BLOCKED`, `STALE_SNAPSHOT`, an inactive approval and a passed schedule. Rerun the first example to replay the valid snapshot. **Omit `--now` for current decisions.** A replay only establishes the result at the supplied instant.

## Automation contract

Use `--json` for one JSON object on stdout, including on errors. Human input errors go to stderr. For checks, read `schemaVersion`, `operation`, `exitCode`, `status`, `issues` and `guidance`. Each issue has a stable `code`, a field or argument `path` and a recovery `message`. Evaluated reports add `evaluatedAt` and `replay`. Help returns `HELP` separately.

| Exit | Status | Next step |
| --- | --- | --- |
| 0 | `READY` | The supplied preflight evidence agrees. Keep separate authorization and recheck if anything changes. |
| 0 | `RECONCILED` | Review the proposed actions in `matches`. |
| 0 | `COMPARABLE` | Use `rows` and inspect the reasons in `excluded`. |
| 1 | `BLOCKED` | Resolve the listed discrepancies and rerun the check. |
| 2 | `INVALID` | Correct the invocation, local file, schema, time zone or missing evidence. |

For a current preflight, require exit 0, schema version 1, operation `preflight`, status `READY`, `replay: false`, the intended campaign and key, and an empty issue list. Treat missing output or an unknown schema as a stop. A successful check grants no permission to publish or retry. Both submission checks always return `retryAllowed: false`.

### Library

Use the ES module from this checkout. The file API checks JSON encoding and duplicate keys before evaluation.

```js
import { runReleaseGuardFile } from './src/release-guard.js';

const report = runReleaseGuardFile('preflight', 'fixtures/release-guard/v1/preflight.json', {
  now: '2026-12-15T17:00:00Z',
});
console.log(report.status, report.replay);
process.exitCode = report.exitCode;
```

This prints `READY true`. For already decoded, duplicate-free JSON, import `evaluateReleaseGuard` from the same module and call `evaluateReleaseGuard(operation, document, { baseDir, now })`. Supply the manifest directory as `baseDir` for preflight. Both functions return the CLI report synchronously. Leave out `now` to use the system clock.

## V1 input

Use a single UTF-8 JSON object up to 4 MiB, with numeric `schemaVersion` 1 and `operation` equal to the command. Follow the linked examples exactly. Fields are required. Unknown fields and duplicate JSON keys invalidate records. Supply no credentials, cookies, account secrets or private analytics in shared examples.

IDs are case-sensitive strings of 1 to 128 ASCII letters, digits, dots, underscores, colons or hyphens. Start with a letter or digit. Use stable provider account IDs and a unique, nonsecret `idempotencyKey` per intended submission. Keep that key through a timeout and any investigation.

Use ISO timestamps with seconds, optional millisecond precision and an explicit `Z` or numeric offset. The unknown offset `-00:00` is invalid. Fresh snapshots must be at most 15 minutes old and cannot come from the future. Events must be covered by their snapshot.

| Field group | Required values |
| --- | --- |
| Identity | `campaignId`, `idempotencyKey`, `platform` (`hn`, `x`, `reddit` or `bluesky`), `accountId` and `mediaSha256` as 64 lowercase hex digits |
| Intent | All identity fields plus `language` (recognized canonical tag such as `en-US` or `zh-Hant`), `visibility` (`public`, `unlisted` or `private`), `scheduledAt` and `timeZone` |
| Accepted receipt | All intent fields plus `status` equal to `ACCEPTED`, `receiptId`, `postId` and `receivedAt` |

Use a named IANA zone such as `America/Denver` or `UTC`. The guard checks the numeric offset against Node's zone data at that instant. A spring gap fails. A repeated fall hour requires the explicit offset for the intended occurrence. The instant, zone spelling and offset must all agree. `Z` and `+00:00` are equivalent.

### Preflight

Start from [preflight.json](../fixtures/release-guard/v1/preflight.json). Check one target at a time. Obtain approval, observed selection and complete history independently. Keep the authoritative approval intact when correcting a candidate.

* `approval` contains the intended fields, `decision` equal to `APPROVED`, `approvedAt` and `expiresAt`. The approval must be active and the schedule must still be in the future.
* `candidate` contains the observed intent, a fresh `observedAt` at or after approval and `mediaPath` relative to the JSON file. Use forward slashes and a stable, nonempty regular file. Avoid links, parent traversal, absolute paths and network locations. Release Guard hashes the bytes in chunks and compares the result to both digests.
* `history` contains a fresh `asOf` at or after observation, `complete` set to true and all three arrays below. Use an empty array only when the source confirms the set is empty.

| History array | Each entry |
| --- | --- |
| `priorPosts` | Identity plus `postId` and `postedAt` |
| `receipts` | Accepted receipt |
| `pending` | Identity plus `recordedAt` and `state` of `QUEUED`, `SUBMITTING` or `UNCERTAIN` |

An existing key blocks the check. On the same platform and account, either the same campaign or the same media also blocks it, even if the key changed. Resolve the original record first. V1 assumes one post per campaign and destination. Refresh evidence after a file change, stale observation or changed selection. A changed intent needs fresh approval.

### Reconcile and recover

Use [reconcile.json](../fixtures/release-guard/v1/reconcile.json) with one `campaignId`, a fresh `asOf`, `complete` set to true, a nonempty `ledger` and a separately obtained array of actual `receipts`. Each ledger entry contains the intent, `attemptedAt`, `state`, `receiptId` and `postId`. A `CONFIRMED` row must have both provider references. An `UNCERTAIN` row uses JSON null for both. Receipt times cannot precede their attempts.

Matching uses the original key regardless of array order. Duplicate keys, duplicate targets, reused provider references, missing or unexpected receipts and mismatched intent or references block the entire result. No partial updates are proposed.

1. After a timeout, keep the original key and mark the attempt uncertain in the source ledger and pending history. Do not submit again or mint another key.
2. Obtain authoritative evidence through the separately authorized provider workflow. A missing receipt leaves the outcome unresolved. Never synthesize a receipt from the ledger.
3. On `RECONCILED`, `RECORD_RECEIPT` means an accepted receipt resolves an uncertain row. In the authorized ledger workflow, update that existing row once by key and preserve both references. The next check should return `NO_CHANGE`.
4. Only after definitive evidence of no submission, resolve the pending entry in the source system, refresh the complete history and repeat preflight under the original key and applicable approval. Follow the provider's idempotency rules.

The local check cannot authenticate an export, prove the history is complete, reserve a slot or prevent a concurrent submission. Use trusted sources and coordinate the submitter separately.

### Compare

Use [compare.json](../fixtures/release-guard/v1/compare.json) with `baselineId`, `platform`, positive whole `ageHours` and `samples`. Each sample needs `campaignId`, `platform`, `postId`, `publishedAt`, `observedAt`, `views`, `likes`, `comments` and `shares`.

Elapsed time is the difference between the two instants, exact to the millisecond. Different ages, platforms, future observations, ambiguous repeated campaigns or posts and invalid metrics are excluded. Counts must be nonnegative safe integers. Views must be positive, likes cannot exceed views and the engagement sum must be a safe integer. A comparison requires the named baseline and at least one other eligible campaign.

`engagementPct` is 100 times the sum of likes, comments and shares divided by views. `viewsDelta` is the count difference from baseline. `engagementDeltaPp` is the percentage point difference using unrounded rates. Displayed rates and differences are rounded to four decimals. The result describes the supplied snapshots and cannot establish causation.

Run the focused checks with `node --test test/release-guard.test.js test/release-guard-cli.test.js`.
