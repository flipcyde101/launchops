# launchops

Zero-dependency local SQLite CRM, live HN/Reddit comment inbox, and launch scheduler for open-source developer tools (Node.js >= 24, built-in `node:sqlite`).

## Features

- **SQLite WAL CRM (`~/.launchops/launchops.db`)**: Tracks portfolio tools, per-channel post statuses (`LIVE`, `REMOVED`, `SKIPPED`, `QUEUED`), and community self-promotion rules.
- **Built-in Round 1 Seed (`launchops seed`)**: Populates the 10 Round 1 tools (`kvdiff`, `boxcheck`, `killdiff`, `stagepin`, `traceguide`, `pixgrep`, `planflare`, `swarmprof`, `commitbench`, `q9s`), `kvdiff` live launch records across HN/X/Reddit/Bluesky, and subreddit flair/policy rules.
- **Launch Matrix (`launchops status`)**: Prints a tool x platform matrix plus allowed, strict-filter, and no-self-promo rules.
- **Maker Reply Inbox (`launchops inbox`)**: Polls live Hacker News (`firebaseio.com/v0/item/<id>.json`) and Reddit (`<url>.json`) threads, persists external comments in SQLite, and tracks acknowledgements via `--ack <commentId>`.
- **Cooldown Scheduler (`launchops next`)**: Recommends the next unlaunched tool, calculates cooldown readiness (`--cooldown-days 2`), lists allowed communities with required flairs, and prints a preflight checklist.

- **Numerical Claim Check (`launchops claims --manifest FILE`)**: Read-only inventory and verification of numbers shown in a README and in separately shareable media. It never opens the database, never reads artifact files, and never publishes.

## Quickstart

```bash
# Seed Round 1 portfolio, kvdiff live posts, and community rules
node ./bin/launchops.js seed

# View tool x platform launch matrix and community rules
node ./bin/launchops.js status
node ./bin/launchops.js status --tool kvdiff --json

# Register a new tool and log a launch post
node ./bin/launchops.js add-tool portmap --repo https://github.com/flipcyde101/portmap --npm portmap --version 0.1.0
node ./bin/launchops.js log-post boxcheck --platform hn --target "Show HN" --url https://news.ycombinator.com/item?id=46010001 --status LIVE

# Poll live HN & Reddit comments needing maker replies, then acknowledge
node ./bin/launchops.js inbox
node ./bin/launchops.js inbox --ack hn:45991055

# Get next launch recommendation, allowed targets, and preflight checklist
node ./bin/launchops.js next --cooldown-days 2

# Verify numerical claims in a manifest (read-only, no database)
node ./bin/launchops.js claims --manifest examples/claims/manifest.json --json
```

## Claim verification

```bash
node ./bin/launchops.js claims --manifest examples/claims/manifest.json
node ./bin/launchops.js claims --manifest examples/claims/manifest.json --json
```

The command reads one explicit manifest (JSON, at most 256 KiB, no recursion or directory scanning) and checks the excerpts declared in it. The bundled example is synthetic and intentionally fails with one `missing_label` finding; see `examples/claims/README.md`.

Manifest shape (`schemaVersion` must be `1`):

- `evidence`: `[{ "id": "EV-1", "description": "..." }]`. IDs match `[A-Za-z0-9][A-Za-z0-9._:-]{0,63}` and must be unique.
- `claims`: `[{ "id", "number", "evidenceId", "classification" }]`. `number` is one exact literal: optional `$`, digits with optional thousands commas, optional decimals, optional `%` (for example `94%`, `$1,250`, `1,284`). `classification` is `seeded`, `simulated`, `fixture-estimate` or `measured`. Any other value is kept verbatim, reported as `unknown_classification`, and its occurrences stay unverified.
- `artifacts`: `[{ "id", "file", "kind", "available"?, "unavailableReason"?, "derivativeOf"?, "occurrences": [...] }]`. `file` is the filename shown in findings. It is an identity only and is never opened. `available: false` keeps the artifact in the report with its occurrences unverified.
- `occurrences`: `[{ "claimId", "excerpt", "location" }]`. `excerpt` is one line or caption (no newlines, at most 500 characters), transcribed by the manifest author. `location` has exactly one of `line` (integer), `captionInterval` (`"00:04-00:08"`), `overlay` (label) or `crop` (label).

Optional source lineage (all fields optional, existing manifests behave exactly as before):

- `sources`: `[{ "id": "S-1", "sha256": "<64 hex>" }]`, pinned source hashes supplied by the caller. The command never hashes or reads files.
- `claims[].sourceId` and `occurrences[].sourceId`: explicit links to a pinned source.
- `correction`: `{ "oldSha256": "<64 hex>" }`, the hash that was corrected. Only claims or occurrences whose explicit `sourceId` resolves to that old hash get `needs_refreshed_evidence` (warning, so status becomes `incomplete`). An occurrence-level link marks that occurrence `unverified` with `evidenceState`; a claim-level link marks the claim only, and its occurrences are not flagged unless they link the old source themselves. Nothing is inferred from text or proximity.
- When a `correction` is given, claims with no `sourceId` are reported as `lineage: "unverified"` (listed under `lineage.unverifiedLineageClaims`) but raise no finding. Claims linked to other sources, including unrelated measured claims, stay usable and keep their normal qualification checks.
- Errors: `malformed_source`, `duplicate_source`, `unknown_source`, `malformed_correction`. The JSON report gains a `lineage` summary only when `sources` or `correction` is present.

Checks:

- **Exact number**: the excerpt must contain the claim's literal as a whole token. `194%`, `94.5%` and `$1,250.00` do not match `94%` or `$1,250` (`number_mismatch`). An occurrence pointing at the wrong claim fails the same way.
- **Label beside the figure**: seeded, simulated and fixture-estimate claims need `simulated`, `seeded` or `fixture estimate` bound to that exact figure in the same excerpt (`missing_label`). Accepted: a prefix such as `Simulated detection rate: 94%` (at most four plain words between) or a suffix such as `94% (simulated)` (at most three). The search stops at `, ; . ! ?`, at any other number, and at words like `and`/`but`, and a label sitting between two figures with no separator binds to neither. So in `Simulated 94% cache hits, 97% savings` only `94%` is labeled. A label on another line, caption or artifact never counts, and every exact occurrence of the figure in the excerpt must be bound. Which label counts depends on the claim: `simulated` and `seeded` claims accept `simulated` or `seeded`, while `fixture-estimate` claims need `fixture estimate` (or `fixture-estimate`), so `Seeded $1,250` does not satisfy a fixture-estimate claim. Any negation word (`not`, `never`, `no`, `non`, `without`, `isn't` and similar) in the same phrase before the label, or between the label and the figure, flags `negated_label`, so `Not a simulated result: 94%`, `Never a seeded result: 94%` and `No longer simulated 94%` fail. A negation before an `and`/`but` style break does not reach a label after it. `unseeded` is not a label. Matching is lexical and deterministic. Measured claims need no label.
- **Undeclared numbers**: a catalog number visible in an excerpt must be declared as an occurrence of its claim at that location (`undeclared_number`).
- **Structure**: `negated_label` (above), `malformed_evidence`, `duplicate_evidence`, `missing_evidence`, `malformed_claim`, `duplicate_claim`, `invalid_number_literal`, `malformed_artifact`, `duplicate_artifact`, `unknown_derivative_source`, `malformed_occurrence`, `malformed_location`, `malformed_excerpt`, `unknown_claim`.
- **Warnings**: `artifact_unavailable`, `unknown_classification`, `claim_unobserved`.

Result `status` is `fail` (any error), `incomplete` (warnings only) or `pass`. Exit code is 0 only for `pass`, otherwise 1, so it can gate a manual release step. Findings name the artifact filename and location, for example `social-card.png overlay "headline"`. Excerpts for images and video are what the manifest author declares. The command does not parse binary media or OCR anything, and it never publishes.

## Configuration

- `--db <path>`: Override database path for a single command.
- `LAUNCHOPS_DB`: Environment variable override (defaults to `~/.launchops/launchops.db`).
- `--json`: Emit structured JSON on any command.

## Testing

```bash
node --test
```

## License

MIT
