import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addTool,
  logPost,
  openDb,
  seedDatabase,
  upsertRule,
} from '../src/index.js';
import { runCli } from '../src/cli.js';

const NOW = '2026-11-22T12:00:00.000Z';
const LATER = '2026-11-23T00:00:00.000Z';

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-seed-'));
  const db = openDb(path.join(dir, 'l.db'));
  try {
    return fn(db, dir);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const snapshot = (db) => ({
  tools: db.prepare('SELECT * FROM tools ORDER BY name').all().map((r) => ({ ...r })),
  posts: db.prepare('SELECT * FROM posts ORDER BY id').all().map((r) => ({ ...r })),
  rules: db.prepare('SELECT * FROM rules ORDER BY id').all().map((r) => ({ ...r })),
});

test('seeding a fresh database inserts everything and a second seed changes nothing', () =>
  withDb((db) => {
    const first = seedDatabase(db, { now: NOW });
    assert.equal(first.toolsInserted, 10);
    assert.equal(first.postsInserted, 5);
    assert.equal(first.postSamplesSkipped, 0);
    assert.ok(first.rulesInserted >= 11);
    assert.equal(first.toolsPreserved + first.postsPreserved + first.rulesPreserved, 0);

    const before = snapshot(db);
    const second = seedDatabase(db, { now: LATER });
    assert.equal(second.toolsInserted + second.postsInserted + second.rulesInserted, 0);
    assert.equal(second.toolsPreserved, 10);
    assert.equal(second.postsPreserved, 5);
    assert.equal(second.postSamplesSkipped, 5);
    assert.deepEqual([second.toolsSeeded, second.postsSeeded, second.rulesSeeded], [0, 0, 0]);
    assert.equal(second.rulesPreserved, first.rulesInserted);
    assert.deepEqual(snapshot(db), before, 'second seed must not touch any row, including updated_at');
  }));

test('re-seeding preserves real posts, tool fields and edited rules', () =>
  withDb((db) => {
    seedDatabase(db, { now: NOW });
    logPost(db, {
      tool: 'kvdiff',
      platform: 'hn',
      target: 'Show HN',
      url: 'https://news.ycombinator.com/item?id=46000123',
      status: 'LIVE',
      postedAt: '2026-11-20T09:00:00.000Z',
      now: NOW,
    });
    addTool(db, { name: 'kvdiff', repo: 'https://github.com/real/kvdiff-fork', npm: 'real-npm-name', version: '9.9.9', now: NOW });
    upsertRule(db, { platform: 'reddit', target: 'r/ClaudeCode', policy: 'STRICT_MOD_FILTER', flair: 'Custom', notes: 'my edit' });

    const before = snapshot(db);
    seedDatabase(db, { now: LATER });
    assert.deepEqual(snapshot(db), before);

    const post = db.prepare("SELECT url, posted_at FROM posts WHERE tool_name = 'kvdiff' AND platform = 'hn'").get();
    assert.equal(post.url, 'https://news.ycombinator.com/item?id=46000123');
    assert.equal(post.posted_at, '2026-11-20T09:00:00.000Z');
    const tool = db.prepare("SELECT repo_url, npm_pkg, version FROM tools WHERE name = 'kvdiff'").get();
    assert.deepEqual({ ...tool }, { repo_url: 'https://github.com/real/kvdiff-fork', npm_pkg: 'real-npm-name', version: '9.9.9' });
    const rule = db.prepare("SELECT policy, flair, notes FROM rules WHERE target = 'r/ClaudeCode'").get();
    assert.deepEqual({ ...rule }, { policy: 'STRICT_MOD_FILTER', flair: 'Custom', notes: 'my edit' });
  }));

test('sample posts are skipped for any platform where the tool already has a real post', () =>
  withDb((db) => {
    addTool(db, { name: 'kvdiff', repo: 'https://github.com/real/kvdiff', now: NOW });
    logPost(db, {
      tool: 'kvdiff',
      platform: 'reddit',
      target: 'r/mcp',
      url: 'https://www.reddit.com/r/mcp/comments/real01/kvdiff/',
      status: 'LIVE',
      now: NOW,
    });
    const result = seedDatabase(db, { now: LATER });
    assert.equal(result.postsInserted, 3, 'hn, x and bluesky samples fill empty platforms');
    assert.equal(result.postsPreserved, 1, 'one real Reddit post is preserved');
    assert.equal(result.postSamplesSkipped, 2, 'both Reddit samples are skipped');
    assert.equal(result.postsSeeded, 3);
    assert.equal(result.toolsInserted, 9);
    assert.equal(result.toolsPreserved, 1);

    const reddit = db.prepare("SELECT target, url FROM posts WHERE tool_name = 'kvdiff' AND platform = 'reddit'").all();
    assert.deepEqual(reddit.map((r) => ({ ...r })), [{ target: 'r/mcp', url: 'https://www.reddit.com/r/mcp/comments/real01/kvdiff/' }]);
    assert.equal(db.prepare("SELECT repo_url FROM tools WHERE name = 'kvdiff'").get().repo_url, 'https://github.com/real/kvdiff');
  }));

test('preserved post counts include each existing row on a seeded channel once', () =>
  withDb((db) => {
    for (const tool of ['kvdiff', 'other']) {
      addTool(db, { name: tool, repo: `https://github.com/example/${tool}`, now: NOW });
      for (const sub of ['one', 'two', 'three']) {
        logPost(db, {
          tool, platform: 'reddit', target: `r/${sub}`, now: NOW,
          url: `https://www.reddit.com/r/${sub}/comments/abc123/example/`,
        });
      }
    }
    const result = seedDatabase(db, { now: LATER });
    assert.equal(result.postsPreserved, 3);
    assert.equal(result.postSamplesSkipped, 2);
    assert.equal(result.postsInserted, 3);
    const retry = seedDatabase(db, { now: LATER });
    assert.equal(retry.postsPreserved, 6);
    assert.equal(retry.postSamplesSkipped, 5);
    assert.equal(retry.postsInserted, 0);
  }));

test('a case-insensitive rule match is preserved instead of duplicated', () =>
  withDb((db) => {
    upsertRule(db, { platform: 'hn', target: 'show hn', policy: 'NO_SELF_PROMO', flair: null, notes: 'user rule' });
    const result = seedDatabase(db, { now: NOW });
    assert.ok(result.rulesPreserved >= 1);
    const rows = db.prepare("SELECT target, policy, notes FROM rules WHERE platform = 'hn'").all();
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0] }, { target: 'show hn', policy: 'NO_SELF_PROMO', notes: 'user rule' });
  }));

test('seed CLI reports added versus preserved counts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-seedcli-'));
  try {
    const dbPath = path.join(dir, 'l.db');
    const run = async (argv) => {
      const out = [];
      const code = await runCli(argv, { stdout: (l) => out.push(l), stderr: () => {} });
      return { code, out: out.join('\n') };
    };
    const first = await run(['seed', '--db', dbPath]);
    assert.equal(first.code, 0);
    assert.match(first.out, /Tools 10 added, 0 preserved\nPosts 5 added, 0 preserved, 0 samples skipped\nRules \d+ added, 0 preserved/);
    const second = await run(['seed', '--db', dbPath]);
    assert.equal(second.code, 0);
    assert.match(second.out, /Tools 0 added, 10 preserved\nPosts 0 added, 5 preserved, 5 samples skipped\nRules 0 added, \d+ preserved/);
    assert.doesNotMatch(second.out, /Seeded 10/);
    const json = await run(['seed', '--db', dbPath, '--json']);
    assert.equal(json.code, 0);
    const retry = JSON.parse(json.out);
    assert.equal(retry.toolsPreserved, 10);
    assert.equal(retry.postsSeeded, 0);

    const partial = path.join(dir, 'partial.db');
    const db = openDb(partial);
    try {
      addTool(db, { name: 'kvdiff', repo: 'https://github.com/example/kvdiff', now: NOW });
      logPost(db, {
        tool: 'kvdiff', platform: 'reddit', target: 'r/example', now: NOW,
        url: 'https://www.reddit.com/r/example/comments/abc123/example/',
      });
    } finally {
      db.close();
    }
    const mixed = await run(['seed', '--db', partial, '--json']);
    assert.equal(mixed.code, 0);
    const result = JSON.parse(mixed.out);
    assert.equal(result.postsPreserved, 1);
    assert.equal(result.postSamplesSkipped, 2);
    assert.equal(result.postsInserted, 3);
    const again = await run(['seed', '--db', partial]);
    assert.equal(again.code, 0);
    assert.match(again.out, /Posts 0 added, 4 preserved, 5 samples skipped/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
