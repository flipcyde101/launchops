# launchops

Zero-dependency local SQLite CRM, live HN/Reddit comment inbox, and launch scheduler for open-source developer tools (Node.js >= 24, built-in `node:sqlite`).

## Features

- **SQLite WAL CRM (`~/.launchops/launchops.db`)**: Tracks portfolio tools, per-channel post statuses (`LIVE`, `REMOVED`, `SKIPPED`, `QUEUED`), and community self-promotion rules.
- **Built-in Round 1 Seed (`launchops seed`)**: Populates the 10 Round 1 tools (`kvdiff`, `boxcheck`, `killdiff`, `stagepin`, `traceguide`, `pixgrep`, `planflare`, `swarmprof`, `commitbench`, `q9s`), `kvdiff` live launch records across HN/X/Reddit/Bluesky, and subreddit flair/policy rules.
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
