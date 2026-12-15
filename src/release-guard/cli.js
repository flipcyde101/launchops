import { guardError, guardOperations, runReleaseGuardFile } from '../release-guard.js';

const HELP = `LaunchOps Release Guard (v1, offline and read-only)

  launchops release-guard preflight <file.json> [--json] [--now <instant>]
      Check the approved target, selected media bytes, schedule and submission history.
  launchops release-guard reconcile <file.json> [--json] [--now <instant>]
      Match accepted receipts to the campaign ledger by idempotency key.
  launchops release-guard compare <file.json> [--json] [--now <instant>]
      Compare campaigns at exactly the same elapsed age on one platform.

Use --now with an explicit offset for replay only. Omit it for the current clock.
Exit codes are 0 for success, 1 for a blocked result and 2 for invalid input.
See docs/release-guard.md for local v1 examples and recovery steps.`;

function render(report) {
  const { operation, status, replay, issues, guidance } = report;
  const lines = [`Release Guard ${operation ?? ''} | ${status}${replay ? ' (replay)' : ''}`];
  if (report.evaluatedAt) lines.push('Evaluated at ' + report.evaluatedAt);
  if (report.campaignId) lines.push('Campaign ' + report.campaignId);
  if (report.scheduledInstant) lines.push(`Schedule ${report.scheduledInstant} (${report.timeZone}), key ${report.idempotencyKey}`);
  for (const match of report.matches ?? []) {
    lines.push(`${match.idempotencyKey}  ${match.action}  receipt ${match.receiptId}  post ${match.postId}`);
  }
  if (report.rows) {
    lines.push(`${report.platform} at ${report.ageHours} hours, baseline ${report.baselineId}`);
    for (const row of report.rows) {
      lines.push(`${row.campaignId}  ${row.views} views (delta ${row.viewsDelta})  ${row.engagementPct}% engagement (delta ${row.engagementDeltaPp} pp)`);
    }
  }
  const reason = item => `[${item.code}] ${item.path}  ${item.message}`;
  for (const sample of report.excluded ?? []) {
    for (const item of sample.reasons) lines.push('Excluded ' + reason(item));
  }
  for (const item of issues) lines.push(reason(item));
  lines.push(guidance);
  return lines.join('\n');
}

export function runGuardCli(argv) {
  const json = argv.includes('--json');
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(json ? JSON.stringify({ schemaVersion: 1, status: 'HELP', exitCode: 0, help: HELP }) : HELP);
    return 0;
  }
  const args = [];
  let now;
  let invalid = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') continue;
    if (arg === '--now' || arg.startsWith('--now=')) {
      if (now !== undefined) invalid = true;
      now = arg === '--now' ? argv[++i] : arg.slice(6);
      if (!now || now.startsWith('-')) invalid = true;
    } else if (arg.startsWith('-')) invalid = true;
    else args.push(arg);
  }
  const [operation, file] = args;
  const report = invalid || args.length !== 2 || !guardOperations.includes(operation)
    ? guardError(operation, 'USAGE', 'argv', 'Run launchops release-guard --help for valid commands and flags.')
    : runReleaseGuardFile(operation, file, { now });
  if (json) console.log(JSON.stringify(report, null, 2));
  else if (report.exitCode === 2) console.error(render(report));
  else console.log(render(report));
  return report.exitCode;
}
