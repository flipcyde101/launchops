import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ROUND1_TOOLS,
  addTool,
  getStatusData,
  logPost,
  openDb,
  recommendNextLaunch,
  resolveDbPath,
  seedDatabase,
} from '../src/index.js';

function withTempDb(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-crm-'));
  const dbPath = path.join(tmpDir, 'launchops.db');
  const db = openDb(dbPath);
  try {
    return fn(db, dbPath);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('openDb enables WAL mode and resolveDbPath honors explicit, env, and default paths', () => {
  const envPath = resolveDbPath(undefined, { LAUNCHOPS_DB: 'D:/Codex/Projects/launchops/.tmp/env.db' });
  assert.equal(envPath, path.resolve('D:/Codex/Projects/launchops/.tmp/env.db'));
  const defaultPath = resolveDbPath(undefined, {});
  assert.ok(defaultPath.endsWith(path.join('.launchops', 'launchops.db')));

  withTempDb((db) => {
    const modeRow = db.prepare('PRAGMA journal_mode').get();
    assert.equal(String(modeRow.journal_mode).toLowerCase(), 'wal');
  });
});

test('seedDatabase populates 10 Round 1 tools, kvdiff live records, and subreddit rulebook idempotently', () => {
  withTempDb((db) => {
    const first = seedDatabase(db, { now: '2026-11-22T12:00:00.000Z' });
    assert.equal(first.toolsSeeded, 10);
    assert.equal(first.postsSeeded, 5);
    assert.ok(first.rulesSeeded >= 11);

    // Second seed is idempotent
    seedDatabase(db, { now: '2026-11-22T12:05:00.000Z' });

    const status = getStatusData(db);
    assert.equal(status.summary.totalTools, 10);
    assert.equal(status.summary.launchedTools, 1);
    assert.equal(status.summary.unlaunchedTools, 9);
    assert.deepEqual(
      status.matrix.map((m) => m.tool),
      ROUND1_TOOLS.map((t) => t.name),
    );

    const kvdiff = status.matrix.find((m) => m.tool === 'kvdiff');
    assert.equal(kvdiff.launched, true);
    assert.equal(kvdiff.platforms.hn, 'LIVE');
    assert.equal(kvdiff.platforms.x, 'LIVE');
    assert.equal(kvdiff.platforms.reddit, 'LIVE (2)');
    assert.equal(kvdiff.platforms.bluesky, 'LIVE');

    // Check required subreddit policies
    const allowedTargets = status.rulesSummary.allowed.map((r) => r.target);
    for (const sub of ['r/ClaudeCode', 'r/codex', 'r/mcp', 'r/ChatGPTCoding', 'r/ClaudeMCP']) {
      const rule = status.rulesSummary.allowed.find((r) => r.target === sub);
      assert.ok(rule, `Expected ${sub} in ALLOWED rules`);
      assert.ok(rule.flair && rule.flair.length > 0, `Expected flair on ${sub}`);
    }
    assert.ok(allowedTargets.includes('Show HN'));

    const blockedTargets = status.rulesSummary.noSelfPromo.map((r) => r.target);
    assert.deepEqual(blockedTargets.sort(), ['r/Anthropic', 'r/programming']);

    const strictTargets = status.rulesSummary.strictModFilter.map((r) => r.target);
    assert.deepEqual(strictTargets, ['r/LocalLLaMA']);
  });
});

test('addTool, logPost, status --tool filter, rule warnings, and next cooldown scheduler', () => {
  withTempDb((db) => {
    seedDatabase(db, { now: '2026-11-21T12:20:00.000Z' });

    const added = addTool(db, {
      name: 'portmap',
      repo: 'https://github.com/flipcyde101/portmap',
      npm: 'portmap',
      version: '0.2.0',
      video: 'https://github.com/flipcyde101/portmap/releases/download/v0.2.0/portmap-demo.mp4',
    });
    assert.equal(added.name, 'portmap');
    assert.equal(added.version, '0.2.0');
    assert.equal(added.seq, 11);

    // Within 2-day cooldown after kvdiff's 2026-11-21T12:20:00.000Z post
    const duringCooldown = recommendNextLaunch(db, {
      cooldownDays: 2,
      now: '2026-11-22T12:20:00.000Z',
    });
    assert.equal(duringCooldown.recommendedTool.name, 'boxcheck');
    assert.equal(duringCooldown.cooldownActive, true);
    assert.equal(duringCooldown.readyNow, false);
    assert.equal(duringCooldown.earliestLaunchAt, '2026-11-23T12:20:00.000Z');
    assert.ok(duringCooldown.preflightChecklist.length >= 6);

    // After 2-day cooldown elapses -> readyNow === true
    const afterCooldown = recommendNextLaunch(db, {
      cooldownDays: 2,
      now: '2026-11-23T15:00:00.000Z',
    });
    assert.equal(afterCooldown.recommendedTool.name, 'boxcheck');
    assert.equal(afterCooldown.cooldownActive, false);
    assert.equal(afterCooldown.readyNow, true);

    // Log LIVE post for boxcheck -> next shifts to killdiff
    const loggedLive = logPost(db, {
      tool: 'boxcheck',
      platform: 'hn',
      target: 'Show HN',
      url: 'https://news.ycombinator.com/item?id=46000010',
      status: 'LIVE',
      postedAt: '2026-11-24T12:00:00.000Z',
    });
    assert.equal(loggedLive.post.status, 'LIVE');
    assert.equal(loggedLive.ruleWarning, null);

    // Log post to NO_SELF_PROMO subreddit -> emits warning
    const loggedWarn = logPost(db, {
      tool: 'boxcheck',
      platform: 'reddit',
      target: 'programming',
      url: 'https://www.reddit.com/r/programming/comments/xyz/test/',
      status: 'QUEUED',
    });
    assert.equal(loggedWarn.post.target, 'r/programming');
    assert.ok(loggedWarn.ruleWarning.includes('NO_SELF_PROMO'));

    const filtered = getStatusData(db, { tool: 'boxcheck' });
    assert.equal(filtered.matrix.length, 1);
    assert.equal(filtered.matrix[0].platforms.hn, 'LIVE');
    assert.equal(filtered.matrix[0].platforms.reddit, 'QUEUED');

    const nextAfterBoxcheck = recommendNextLaunch(db, {
      cooldownDays: 0,
      now: '2026-11-24T12:30:00.000Z',
    });
    assert.equal(nextAfterBoxcheck.recommendedTool.name, 'killdiff');
    assert.equal(nextAfterBoxcheck.readyNow, true);
  });
});
