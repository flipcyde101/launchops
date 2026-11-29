import { formatClaimsReport, loadClaimsManifest, verifyClaims } from './claims.js';
import { PLATFORMS, POST_STATUSES, VERSION } from './constants.js';
import { addTool, getStatusData, logPost, openDb } from './db.js';
import { formatInboxReport, formatNextReport, formatStatusReport } from './format.js';
import { syncInbox } from './inbox.js';
import { recommendNextLaunch } from './scheduler.js';
import { seedDatabase } from './seed.js';

export const HELP_TEXT = `launchops v${VERSION}
Local SQLite CRM, live HN/Reddit comment inbox, and launch scheduler for OSS releases.

Usage:
  launchops <command> [options]

Commands:
  seed [--db <path>] [--json]
      Seed the 10 Round 1 tools, kvdiff live HN/X/Reddit/Bluesky posts, and community rules.

  add-tool <name> --repo <url> [--npm <pkg>] [--version <v>] [--video <url>] [--json]
      Register or update a tool in the portfolio CRM.

  log-post <tool> --platform <${PLATFORMS.join('|')}> --target <channel> --url <url> [--status <${POST_STATUSES.join('|')}>] [--json]
      Record or update a launch post for a tool.

  status [--tool <name>] [--json]
      Print the tool x platform launch matrix and community rules summary.

  inbox [--ack <commentId>] [--json]
      Poll live HN and Reddit threads for external comments needing maker replies, or acknowledge one.

  next [--cooldown-days 2] [--json]
      Recommend the next unlaunched tool, allowed communities with flairs, and preflight checklist.

  claims --manifest <file> [--json]
      Read-only check of numerical claims in one explicit manifest. Compares exact numbers, flags missing
      simulated/seeded/fixture estimate labels, keeps unavailable artifacts. Never opens the database.
      Exits 0 only when status is pass; fail and incomplete exit 1.

Global Options:
  --db <path>       Override SQLite DB path (default: $LAUNCHOPS_DB or ~/.launchops/launchops.db)
  --json            Emit machine-readable JSON
  -h, --help        Show this help message
  -v, --version     Show version
`;

const VALUE_FLAGS = new Set([
  '--db',
  '--repo',
  '--npm',
  '--version-tag',
  '--video',
  '--platform',
  '--target',
  '--url',
  '--status',
  '--posted-at',
  '--tool',
  '--ack',
  '--cooldown-days',
  '--now',
  '--manifest',
]);

/**
 * Parse CLI argv into command, positional args, and typed flags.
 * Note: `--version` at top level prints CLI version; inside `add-tool` `--version <v>` sets tool version.
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    help: false,
    versionFlag: false,
    json: false,
    poll: undefined,
    db: undefined,
    repo: undefined,
    npm: undefined,
    toolVersion: undefined,
    video: undefined,
    platform: undefined,
    target: undefined,
    url: undefined,
    status: undefined,
    postedAt: undefined,
    tool: undefined,
    ack: undefined,
    cooldownDays: undefined,
    now: undefined,
    manifest: undefined,
  };

  const readValue = (arg, idx) => {
    if (arg.includes('=')) {
      return { value: arg.slice(arg.indexOf('=') + 1), nextIdx: idx };
    }
    const next = argv[idx + 1];
    if (next === undefined || (next.startsWith('-') && next !== '-')) {
      throw new Error(`Missing value for ${arg}`);
    }
    return { value: next, nextIdx: idx + 1 };
  };

  const isAddTool = argv.includes('add-tool');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;

    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '-v') {
      flags.versionFlag = true;
    } else if (flagName === '--version') {
      if (isAddTool) {
        const { value, nextIdx } = readValue(arg, i);
        flags.toolVersion = value;
        i = nextIdx;
      } else {
        flags.versionFlag = true;
      }
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--poll') {
      flags.poll = true;
    } else if (arg === '--no-poll') {
      flags.poll = false;
    } else if (VALUE_FLAGS.has(flagName)) {
      const { value, nextIdx } = readValue(arg, i);
      i = nextIdx;
      switch (flagName) {
        case '--db':
          flags.db = value;
          break;
        case '--repo':
          flags.repo = value;
          break;
        case '--npm':
          flags.npm = value;
          break;
        case '--version-tag':
          flags.toolVersion = value;
          break;
        case '--video':
          flags.video = value;
          break;
        case '--platform':
          flags.platform = value;
          break;
        case '--target':
          flags.target = value;
          break;
        case '--url':
          flags.url = value;
          break;
        case '--status':
          flags.status = value;
          break;
        case '--posted-at':
          flags.postedAt = value;
          break;
        case '--tool':
          flags.tool = value;
          break;
        case '--ack':
          flags.ack = value;
          break;
        case '--cooldown-days':
          flags.cooldownDays = Number(value);
          if (!Number.isFinite(flags.cooldownDays) || flags.cooldownDays < 0) {
            throw new Error(`Invalid --cooldown-days "${value}". Expected a number >= 0.`);
          }
          break;
        case '--now':
          flags.now = value;
          break;
        case '--manifest':
          flags.manifest = value;
          break;
        default:
          break;
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0] || null,
    args: positionals.slice(1),
    flags,
  };
}

/**
 * Execute launchops CLI and return an exit code (0 on success, 1 on error).
 */
export async function runCli(argv, deps = {}) {
  const writeOut = deps.stdout || ((msg) => process.stdout.write(`${msg}\n`));
  const writeErr = deps.stderr || ((msg) => process.stderr.write(`${msg}\n`));
  const env = deps.env || process.env;

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    writeErr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const { command, args, flags } = parsed;

  if (flags.help || (!command && !flags.versionFlag)) {
    writeOut(HELP_TEXT.trimEnd());
    return 0;
  }

  if (flags.versionFlag && command !== 'add-tool') {
    writeOut(VERSION);
    return 0;
  }

  // Dispatched before openDb so this command never initializes or writes a database.
  if (command === 'claims') {
    try {
      if (!flags.manifest) {
        throw new Error('claims requires --manifest <file>.');
      }
      if (flags.db) {
        throw new Error('claims never opens a database; --db is not accepted.');
      }
      if (args.length > 0) {
        throw new Error(`claims takes no positional arguments (got "${args[0]}").`);
      }
      const manifest = loadClaimsManifest(flags.manifest);
      const report = verifyClaims(manifest, { manifestPath: flags.manifest });
      writeOut(flags.json ? JSON.stringify(report, null, 2) : formatClaimsReport(report));
      return report.status === 'pass' ? 0 : 1;
    } catch (err) {
      writeErr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  let db;
  try {
    db = openDb(flags.db, env);

    switch (command) {
      case 'seed': {
        const result = seedDatabase(db, { now: flags.now || deps.now });
        if (flags.json) {
          writeOut(JSON.stringify(result, null, 2));
        } else {
          writeOut(
            `Seeded ${result.toolsSeeded} tools, ${result.postsSeeded} live posts for kvdiff, and ${result.rulesSeeded} rules (${result.dbPath}).`,
          );
        }
        return 0;
      }

      case 'add-tool': {
        const name = args[0];
        const tool = addTool(db, {
          name,
          repo: flags.repo,
          npm: flags.npm,
          version: flags.toolVersion,
          video: flags.video,
          now: flags.now || deps.now,
        });
        if (flags.json) {
          writeOut(JSON.stringify(tool, null, 2));
        } else {
          writeOut(`Saved tool ${tool.name} (v${tool.version}) -> ${tool.repoUrl}`);
        }
        return 0;
      }

      case 'log-post': {
        const toolName = args[0] || flags.tool;
        const result = logPost(db, {
          tool: toolName,
          platform: flags.platform,
          target: flags.target,
          url: flags.url,
          status: flags.status || 'LIVE',
          postedAt: flags.postedAt,
          now: flags.now || deps.now,
        });
        if (flags.json) {
          writeOut(JSON.stringify(result, null, 2));
        } else {
          writeOut(
            `Logged [${result.post.status}] ${result.post.tool} on ${result.post.platform} (${result.post.target}) -> ${result.post.url}`,
          );
          if (result.ruleWarning) {
            writeErr(`Warning: ${result.ruleWarning}`);
          }
        }
        return 0;
      }

      case 'status': {
        const filterTool = flags.tool || args[0] || undefined;
        const data = getStatusData(db, { tool: filterTool });
        if (flags.json) {
          writeOut(JSON.stringify(data, null, 2));
        } else {
          writeOut(formatStatusReport(data, Boolean(filterTool)));
        }
        return 0;
      }

      case 'inbox': {
        const result = await syncInbox(db, {
          fetchFn: deps.fetchFn || globalThis.fetch,
          ack: flags.ack,
          poll: flags.poll,
          now: flags.now || deps.now,
        });
        if (flags.json) {
          writeOut(JSON.stringify(result, null, 2));
        } else {
          writeOut(formatInboxReport(result));
        }
        return 0;
      }

      case 'next': {
        const plan = recommendNextLaunch(db, {
          cooldownDays: flags.cooldownDays ?? 2,
          now: flags.now || deps.now,
        });
        if (flags.json) {
          writeOut(JSON.stringify(plan, null, 2));
        } else {
          writeOut(formatNextReport(plan));
        }
        return 0;
      }

      default:
        writeErr(`Error: Unknown command "${command}". Run "launchops --help" for usage.`);
        return 1;
    }
  } catch (err) {
    writeErr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors during shutdown
      }
    }
  }
}
