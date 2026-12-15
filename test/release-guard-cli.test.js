import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const bin = path.join(root, 'bin/launchops.js');
const dir = path.join(root, 'fixtures/release-guard/v1');
const replay = ['--now', '2026-12-15T17:00:00Z'];
const preflight = path.join(dir, 'preflight.json');

// Run with read access only, including metadata checks on parent directories.
// Use a different cwd so resolving media against the caller would fail.
function run(...args) {
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', bin, ...args], {
    cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, LAUNCHOPS_DB: path.join(os.tmpdir(), 'guard-must-not-open', 'crm.db') },
  });
  assert.ifError(result.error);
  return result;
}

function json(code, ...args) {
  const result = run(...args, '--json');
  assert.equal(result.status, code, result.stderr + result.stdout);
  assert.equal(result.stderr, '');
  const data = JSON.parse(result.stdout);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.exitCode, code);
  return data;
}

test('discoverable global and subcommand help preserve the existing version and commands', () => {
  for (const args of [[], ['--help'], ['-h']]) {
    const help = run(...args);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /release-guard <preflight\|reconcile\|compare>/);
    assert.match(help.stdout, /seed \[--db <path>\]/);
    assert.match(help.stdout, /next \[--cooldown-days 2\]/);
  }
  assert.match(run('release-guard', '--help').stdout, /Exit codes.*0.*1.*2/);
  assert.equal(run('--version').stdout.trim(), JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version);
});

test('all three v1 examples run as read-only subprocesses with human and machine output', () => {
  for (const [operation, status, detail] of [
    ['preflight', 'READY', 'America/Denver'],
    ['reconcile', 'RECONCILED', 'RECORD_RECEIPT'],
    ['compare', 'COMPARABLE', 'Excluded [AGE_MISMATCH]'],
  ]) {
    const args = ['release-guard', operation, path.join(dir, operation + '.json'), ...replay];
    const human = run(...args);
    assert.equal(human.status, 0, human.stderr);
    assert.ok(human.stdout.includes(status + ' (replay)'));
    assert.ok(human.stdout.includes(detail));
    const data = json(0, ...args);
    assert.equal(data.status, status);
    assert.equal(data.operation, operation);
    assert.equal(data.replay, true);
  }
  const leading = run('--json', 'release-guard', 'preflight', preflight, '--now=' + replay[1]);
  assert.equal(JSON.parse(leading.stdout).status, 'READY');
});

test('blocked, invalid and malformed invocations fail closed with structured recovery', () => {
  const blocked = json(1, 'release-guard', 'preflight', preflight, '--now', '2026-12-16T00:00:00Z');
  assert.equal(blocked.status, 'BLOCKED');
  assert.ok(blocked.issues.some(item => item.code === 'STALE_SNAPSHOT'));
  assert.equal(blocked.retryAllowed, false);
  for (const args of [
    ['release-guard'], ['release-guard', 'send', preflight],
    ['release-guard', 'preflight', preflight, '--now'],
    ['release-guard', 'preflight', preflight, ...replay, ...replay],
    ['--db', 'do-not-create.db', 'release-guard', 'preflight', preflight],
    ['--tool', 'demo', 'release-guard', 'preflight', preflight],
    ['release-guard', 'preflight', preflight, '--publish'],
  ]) {
    const result = json(2, ...args);
    assert.equal(result.issues[0].code, 'USAGE');
    assert.equal(result.retryAllowed, false);
  }
  const missing = json(2, 'release-guard', 'preflight', 'missing-input.json');
  assert.equal(missing.issues[0].code, 'INPUT_UNREADABLE');
  assert.ok(!JSON.stringify(missing).includes('missing-input.json'));
  assert.equal(json(2, 'release-guard', 'preflight', preflight, '--now', 'yesterday').issues[0].code, 'INVALID_CLOCK');
  assert.equal(json(2, 'release-guard', 'compare', preflight).issues[0].path, '$.operation');
});

test('rejects malformed UTF-8, syntax errors and duplicate keys with escaped spellings', t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-guard-'));
  const file = path.join(scratch, 'input.json');
  t.after(() => {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(scratch);
  });
  const body = fs.readFileSync(preflight, 'utf8');
  for (const contents of [
    Buffer.from([0xc0, 0xaf]), '{"broken":', body.replace('"accountId":', '"\\u0061ccountId":"another","accountId":'),
  ]) {
    fs.writeFileSync(file, contents);
    const result = json(2, 'release-guard', 'preflight', file, ...replay);
    assert.equal(result.issues[0].code, 'INVALID_JSON');
  }
});

test('preflight reads every chunk and detects a changed final byte without exposing the file', t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-bytes-'));
  const file = path.join(scratch, 'input.json');
  const media = path.join(scratch, 'sample.bin');
  t.after(() => {
    fs.rmSync(media, { force: true });
    fs.rmSync(file, { force: true });
    fs.rmdirSync(scratch);
  });
  const input = JSON.parse(fs.readFileSync(preflight, 'utf8'));
  const bytes = Buffer.alloc(256 * 1024 + 1, 7);
  input.candidate.mediaPath = 'sample.bin';
  input.approval.mediaSha256 = input.candidate.mediaSha256 = createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(file, JSON.stringify(input));
  fs.writeFileSync(media, bytes);
  const args = ['release-guard', 'preflight', file, ...replay];
  assert.equal(json(0, ...args).status, 'READY');
  bytes[bytes.length - 1]++;
  fs.writeFileSync(media, bytes);
  const mismatch = json(1, ...args);
  assert.equal(mismatch.issues[0].code, 'MEDIA_BYTES_MISMATCH');
  assert.ok(!JSON.stringify(mismatch).includes('sample.bin'));
  fs.writeFileSync(media, '');
  assert.equal(json(2, ...args).issues[0].code, 'MEDIA_UNREADABLE');
});
