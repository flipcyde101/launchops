# launchops

Zero-dependency local SQLite CRM, live HN/Reddit comment inbox, and launch scheduler for open-source developer tools (Node.js >= 24, built-in `node:sqlite`).

## Features

- **SQLite WAL CRM (`~/.launchops/launchops.db`)**: Tracks portfolio tools, per-channel post statuses (`LIVE`, `REMOVED`, `SKIPPED`, `QUEUED`), and community self-promotion rules.
- **Built-in Round 1 Seed (`launchops seed`)**: Fills gaps only and never overwrites existing records (a tool with the same name, a rule for the same platform and target, or sample posts for a tool and platform that already has a logged post are preserved). Populates the 10 Round 1 tools (`kvdiff`, `boxcheck`, `killdiff`, `stagepin`, `traceguide`, `pixgrep`, `planflare`, `swarmprof`, `commitbench`, `q9s`), `kvdiff` live launch records across HN/X/Reddit/Bluesky, and subreddit flair/policy rules.
- **Launch Matrix (`launchops status`)**: Prints a tool x platform matrix plus allowed, strict-filter, and no-self-promo rules.
- **Maker Reply Inbox (`launchops inbox`)**: Polls live Hacker News (`firebaseio.com/v0/item/<id>.json`) and Reddit (`<url>.json`) threads, persists external comments in SQLite, and tracks acknowledgements via `--ack <commentId>`.
- **Cooldown Scheduler (`launchops next`)**: Recommends the next unlaunched tool, calculates cooldown readiness (`--cooldown-days 2`), lists allowed communities with required flairs, and prints a preflight checklist.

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
```

## Reading seed results

Run `launchops seed --json` on a writable local database. The `toolsSeeded`, `postsSeeded` and `rulesSeeded` fields count rows inserted during this run, matching the corresponding `Inserted` fields. Repeating the command on an unchanged database adds zero rows.

`postsPreserved` counts existing posts once per seeded tool and platform. `postSamplesSkipped` counts sample posts left out. For example, one existing kvdiff Reddit post preserves one row and skips both Reddit samples. A failed seed rolls back its changes. Resolve the reported error and retry.

## Outbound boundary

`launchops inbox` only sends GET requests, and only to official channels:

- Hacker News: `https://hacker-news.firebaseio.com/v0/item/<numeric id>.json`. Child ids from responses must be plain numbers.
- Reddit: `https://www.reddit.com`, `old.reddit.com` or `reddit.com`, path `/r/<sub>/comments/<id>[/<slug>].json`, no query or fragment.
- HTTPS only, without credentials or nondefault ports. An explicit port 443 is equivalent to the default. `log-post` checks the official host for the selected platform (`hn`, `reddit`, `x`, `bluesky`). `inbox` rechecks stored URLs before polling.
- Redirects are never followed automatically. Each redirect target must pass the same validation (up to 3 hops), otherwise the post is reported as an error and nothing further is requested.
- Each request has a 15 second timeout, and responses declaring more than 5 MB are rejected.

`inbox` polls by default and never posts or replies. Use `--no-poll` to list stored comments without any network request.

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
