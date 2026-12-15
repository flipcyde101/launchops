#!/usr/bin/env node
const argv = process.argv.slice(2);
const switches = new Set(['--json', '-h', '--help', '-v', '--version', '--poll', '--no-poll']);
let command = 0;
while (argv[command]?.startsWith('-')) {
  const flag = argv[command++];
  if (!switches.has(flag) && !flag.includes('=')) command++;
}

let exitCode;
if (argv[command] === 'release-guard') {
  // Guard inputs never reach the SQLite or inbox code, even on a usage error.
  const { runGuardCli } = await import('../src/release-guard/cli.js');
  exitCode = runGuardCli([...argv.slice(0, command), ...argv.slice(command + 1)]);
} else {
  const { runCli, HELP_TEXT } = await import('../src/cli.js');
  exitCode = await runCli(argv, {
    stdout(message) {
      if (message === HELP_TEXT.trimEnd()) {
        message = message.replace('Global Options:', `  release-guard <preflight|reconcile|compare> <file.json> [--now <instant>] [--json]
      Check a release, reconcile receipts or compare campaigns offline. See release-guard --help.

Global Options:`);
      }
      process.stdout.write(message + '\n');
    },
  });
}
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
