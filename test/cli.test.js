import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.js';
import { VERSION } from '../src/constants.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'launchops.js');

async function invokeCli(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = await runCli(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    ...extra,
  });
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

test('CLI subprocess --help and --version work end to end', () => {
  const helpOut = execFileSync(process.execPath, [BIN_PATH, '--help'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.match(helpOut, /launchops v0\.1\.0/);
  assert.match(helpOut, /seed \[--db <path>\]/);
  assert.match(helpOut, /inbox \[--ack <commentId>\]/);
  assert.match(helpOut, /next \[--cooldown-days 2\]/);

  const verOut = execFileSync(process.execPath, [BIN_PATH, '--version'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(verOut.trim(), VERSION);
});

test('CLI workflow: seed -> add-tool -> log-post -> status -> inbox -> next', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-cli-'));
  const dbPath = path.join(tmpDir, 'crm.db');

  try {
    const seeded = await invokeCli(['seed', '--db', dbPath, '--json']);
    assert.equal(seeded.code, 0);
    const seedJson = JSON.parse(seeded.stdout);
    assert.equal(seedJson.toolsSeeded, 10);

    const added = await invokeCli([
      'add-tool',
      'vhsbox',
      '--db',
      dbPath,
      '--repo',
      'https://github.com/flipcyde101/vhsbox',
      '--npm',
      'vhsbox',
      '--version',
      '0.1.0',
      '--video',
      'https://github.com/flipcyde101/vhsbox/releases/download/v0.1.0/vhsbox-demo.mp4',
      '--json',
    ]);
    assert.equal(added.code, 0);
    assert.equal(JSON.parse(added.stdout).name, 'vhsbox');

    const logged = await invokeCli([
      'log-post',
      'vhsbox',
      '--db',
      dbPath,
      '--platform',
      'bluesky',
      '--target',
      'bsky.app',
      '--url',
      'https://bsky.app/profile/flipcyde101.bsky.social/post/vhsbox01',
      '--status',
      'QUEUED',
    ]);
    assert.equal(logged.code, 0);
    assert.match(logged.stdout, /Logged \[QUEUED\] vhsbox on bluesky/);

    const statusHuman = await invokeCli(['status', '--db', dbPath]);
    assert.equal(statusHuman.code, 0);
    assert.match(statusHuman.stdout, /Launch Matrix \(1\/11 launched, 10 unlaunched\)/);
    assert.match(statusHuman.stdout, /r\/ClaudeCode \[Showcase \/ Tool\]/);
    assert.match(statusHuman.stdout, /NO_SELF_PROMO:\s+r\/Anthropic, r\/programming/);

    const mockFetch = async (url) => {
      if (url === 'https://hacker-news.firebaseio.com/v0/item/45991001.json') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { id: 45991001, type: 'story', by: 'flipcyde101', kids: [45991099] };
          },
        };
      }
      if (url === 'https://hacker-news.firebaseio.com/v0/item/45991099.json') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              id: 45991099,
              type: 'comment',
              by: 'hn_reader',
              text: 'Great tool! Does it work with OpenAI Responses API?',
              time: 1763730000,
            };
          },
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return [{ data: { children: [] } }, { data: { children: [] } }];
        },
      };
    };

    const inboxPolled = await invokeCli(['inbox', '--db', dbPath], { fetchFn: mockFetch });
    assert.equal(inboxPolled.code, 0);
    assert.match(inboxPolled.stdout, /\[hn:45991099\]/);

    const inboxAcked = await invokeCli(['inbox', '--db', dbPath, '--ack', 'hn:45991099']);
    assert.equal(inboxAcked.code, 0);
    assert.match(inboxAcked.stdout, /Acknowledged hn:45991099/);
    assert.match(inboxAcked.stdout, /Inbox clear: 0 unacknowledged external comments/);

    const nextPlan = await invokeCli([
      'next',
      '--db',
      dbPath,
      '--cooldown-days',
      '2',
      '--now',
      '2026-11-24T12:00:00.000Z',
    ]);
    assert.equal(nextPlan.code, 0);
    assert.match(nextPlan.stdout, /Next Unlaunched Tool: boxcheck/);
    assert.match(nextPlan.stdout, /READY NOW/);
    assert.match(nextPlan.stdout, /Preflight Checklist:/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('repository contains zero U+2014 em dashes across all files', () => {
  function walk(dir, acc = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, acc);
      } else {
        acc.push(full);
      }
    }
    return acc;
  }

  const files = walk(ROOT_DIR);
  assert.ok(files.length >= 12);
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('\u2014'),
      false,
      `Found forbidden U+2014 em dash in ${path.relative(ROOT_DIR, file)}`,
    );
  }
});
