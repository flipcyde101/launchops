import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addTool,
  logPost,
  openDb,
  syncInbox,
  validateHnApiUrl,
  validatePostUrl,
  validateRedditJsonUrl,
} from '../src/index.js';

// Inert fixtures: fetch is always a recording mock, so nothing leaves this process.

const HN = 'https://hacker-news.firebaseio.com/v0/item';
const NOW = '2026-11-22T15:00:00.000Z';

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-harden-'));
  const db = openDb(path.join(dir, 'l.db'));
  return Promise.resolve(fn(db)).finally(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

function jsonResponse(body, extra = {}) {
  return { ok: true, status: 200, headers: new Headers(extra.headers || {}), async json() { return body; } };
}

function redirect(status, location) {
  const headers = new Headers();
  if (location !== undefined) headers.set('location', location);
  return { ok: false, status, headers, async json() { return {}; } };
}

function recorder(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    const route = routes[url];
    if (route === undefined) return { ok: false, status: 404, headers: new Headers(), async json() { return {}; } };
    return typeof route === 'function' ? route(calls.length) : route;
  };
  return { fn, calls };
}

function hnDb(db, url = 'https://news.ycombinator.com/item?id=1') {
  addTool(db, { name: 't', repo: 'https://github.com/x/t' });
  logPost(db, { tool: 't', platform: 'hn', target: 'Show HN', url, status: 'LIVE' });
}

function redditDb(db, url = 'https://www.reddit.com/r/ClaudeCode/comments/abc123/post/') {
  addTool(db, { name: 't', repo: 'https://github.com/x/t' });
  logPost(db, { tool: 't', platform: 'reddit', target: 'r/ClaudeCode', url, status: 'LIVE' });
}

test('validateHnApiUrl accepts only https item JSON on the official API host', () => {
  assert.equal(validateHnApiUrl(`${HN}/45991001.json`), `${HN}/45991001.json`);
  assert.equal(validateHnApiUrl('https://hacker-news.firebaseio.com:443/v0/item/1.json'), `${HN}/1.json`);
  const bad = [
    'http://hacker-news.firebaseio.com/v0/item/1.json',
    'https://hacker-news.firebaseio.com.evil.example/v0/item/1.json',
    'https://evil.example/v0/item/1.json',
    'https://user:pw@hacker-news.firebaseio.com/v0/item/1.json',
    'https://hacker-news.firebaseio.com:8443/v0/item/1.json',
    'https://hacker-news.firebaseio.com/v0/item/abc.json',
    'https://hacker-news.firebaseio.com/v0/item/1.json?x=1',
    'https://hacker-news.firebaseio.com/v0/item/1.json#f',
    'https://hacker-news.firebaseio.com/v0/users/someone.json',
    'https://hacker-news.firebaseio.com/v0/item/../../users/x.json',
    'https://hacker-news.firebaseio.com/v0/item/1234567890123.json',
    'javascript:alert(1)',
    'not a url',
    '',
  ];
  for (const url of bad) {
    assert.throws(() => validateHnApiUrl(url), Error, url);
  }
});

test('channel errors identify the rejected host or protocol without echoing the rest of the URL', () => {
  assert.throws(
    () => validateHnApiUrl('https://wrong.example/v0/item/30.json?draft=sample'),
    { message: 'HN API URL: host wrong.example is not hacker-news.firebaseio.com' },
  );
  assert.throws(
    () => validateRedditJsonUrl('http://www.reddit.com/r/test/comments/123.json?draft=sample'),
    { message: 'Reddit URL: only https is allowed (got http:)' },
  );
});

test('validateRedditJsonUrl accepts only https reddit thread JSON', () => {
  for (const host of ['www.reddit.com', 'old.reddit.com', 'reddit.com']) {
    const ok = `https://${host}/r/ClaudeCode/comments/abc123/my_post.json`;
    assert.equal(validateRedditJsonUrl(ok), ok);
  }
  assert.equal(
    validateRedditJsonUrl('https://www.reddit.com/r/codex/comments/abc123.json'),
    'https://www.reddit.com/r/codex/comments/abc123.json',
  );
  assert.equal(
    validateRedditJsonUrl('https://www.reddit.com/r/codex/comments/abc123/slug/cid99.json'),
    'https://www.reddit.com/r/codex/comments/abc123/slug/cid99.json',
  );
  const bad = [
    'http://www.reddit.com/r/x/comments/abc.json',
    'https://www.reddit.com.evil.example/r/x/comments/abc.json',
    'https://evil.example/r/x/comments/abc.json',
    'https://169.254.169.254/latest/meta-data.json',
    'http://127.0.0.1:9/admin.json',
    'https://user@www.reddit.com/r/x/comments/abc.json',
    'https://www.reddit.com:444/r/x/comments/abc.json',
    'https://www.reddit.com/user/someone.json',
    'https://www.reddit.com/r/x/comments/abc.json?limit=500',
    'https://www.reddit.com/r/x/comments/abc.json#c',
    'https://www.reddit.com/r/x/about.json',
    'https://oauth.reddit.com/r/x/comments/abc.json',
    'ftp://www.reddit.com/r/x/comments/abc.json',
  ];
  for (const url of bad) {
    assert.throws(() => validateRedditJsonUrl(url), Error, url);
  }
});

test('validatePostUrl enforces per-platform official hosts and https', () => {
  assert.equal(validatePostUrl('hn', 'https://news.ycombinator.com/item?id=45991001'), 'https://news.ycombinator.com/item?id=45991001');
  assert.equal(validatePostUrl('hn', '45991001', { allowBareHnId: true }), '45991001');
  assert.throws(() => validatePostUrl('hn', '45991001'), /post URL/);
  assert.throws(() => validatePostUrl('hn', 'https://news.ycombinator.com/item?id=abc'), /numeric id/);
  assert.throws(() => validatePostUrl('hn', 'https://evil.example/item?id=1'), /expected https:\/\/news\.ycombinator\.com/);
  assert.throws(() => validatePostUrl('hn', 'https://news.ycombinator.com/user?id=1'), /expected/);
  assert.throws(() => validatePostUrl('hn', 'javascript:alert(1)'), /only https/);
  assert.throws(() => validatePostUrl('hn', 'http://news.ycombinator.com/item?id=1'), /only https/);

  assert.ok(validatePostUrl('reddit', 'https://www.reddit.com/r/ClaudeCode/comments/1gwkv01/title/'));
  assert.throws(() => validatePostUrl('reddit', 'http://127.0.0.1:9/r/x/comments/abc/'), /only https/);
  assert.throws(() => validatePostUrl('reddit', 'https://evil.example/r/x/comments/abc/'), /official reddit/);
  assert.throws(() => validatePostUrl('reddit', 'https://www.reddit.com/r/x/'), /official reddit/);

  assert.ok(validatePostUrl('x', 'https://x.com/flipcyde101/status/1'));
  assert.ok(validatePostUrl('x', 'https://twitter.com/a/status/1'));
  assert.throws(() => validatePostUrl('x', 'https://evil.example/a/status/1'), /not x\.com/);
  assert.ok(validatePostUrl('bluesky', 'https://bsky.app/profile/a.bsky.social/post/3l'));
  assert.throws(() => validatePostUrl('bluesky', 'https://evil.example/profile/a'), /not bsky\.app/);
  assert.throws(() => validatePostUrl('x', 'https://u:p@x.com/a'), /credentials/);
});

test('logPost rejects off-channel URLs and accepts official ones', () =>
  withDb((db) => {
    addTool(db, { name: 't', repo: 'https://github.com/x/t' });
    for (const [platform, target, url] of [
      ['reddit', 'r/x', 'http://169.254.169.254/latest/meta-data/'],
      ['reddit', 'r/x', 'https://evil.example/r/x/comments/abc/'],
      ['hn', 'Show HN', 'javascript:alert(1)'],
      ['hn', 'Show HN', 'https://evil.example/item?id=1'],
      ['x', 'X Thread', 'https://evil.example/s'],
    ]) {
      assert.throws(() => logPost(db, { tool: 't', platform, target, url }), Error, url);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 0);
    const ok = logPost(db, { tool: 't', platform: 'reddit', target: 'r/x', url: 'https://www.reddit.com/r/x/comments/abc/t/' });
    assert.equal(ok.post.platform, 'reddit');
  }));

test('syncInbox never fetches a stored off-channel URL and reports it as an error', () =>
  withDb(async (db) => {
    addTool(db, { name: 't', repo: 'https://github.com/x/t' });
    const ins = db.prepare(
      "INSERT INTO posts (tool_name, platform, target, url, status, posted_at, updated_at) VALUES ('t', ?, ?, ?, 'LIVE', ?, ?)",
    );
    ins.run('reddit', 'r/a', 'http://169.254.169.254/latest/meta-data/iam/', NOW, NOW);
    ins.run('reddit', 'r/b', 'https://evil.example/r/b/comments/abc/', NOW, NOW);
    ins.run('hn', 'Show HN', 'https://evil.example/item?id=7', NOW, NOW);
    const { fn, calls } = recorder({});
    const result = await syncInbox(db, { fetchFn: fn, now: NOW });
    assert.equal(calls.length, 0, 'no request may be made for rows that fail validation');
    assert.equal(result.errors.length, 3);
    assert.ok(result.errors.every((e) => /URL/.test(e.error)));
  }));

test('requests are GET-only, redirect-manual, time-limited and never carry a body', () =>
  withDb(async (db) => {
    hnDb(db);
    const { fn, calls } = recorder({
      [`${HN}/1.json`]: jsonResponse({ id: 1, by: 'm', kids: [2] }),
      [`${HN}/2.json`]: jsonResponse({ id: 2, type: 'comment', by: 'ext', text: 'hi', time: 1763726400 }),
    });
    const result = await syncInbox(db, { fetchFn: fn, now: NOW });
    assert.equal(result.comments.length, 1);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.init.redirect, 'manual');
      assert.ok(c.init.signal instanceof AbortSignal);
      assert.equal('method' in c.init, false);
      assert.equal('body' in c.init, false);
      assert.deepEqual(Object.keys(c.init.headers), ['Accept']);
    }
  }));

test('redirects inside the allowlist are followed; redirects outside are rejected without a second request', () =>
  withDb(async (db) => {
    hnDb(db);
    const inside = recorder({
      [`${HN}/1.json`]: redirect(301, '/v0/item/9.json'),
      [`${HN}/9.json`]: jsonResponse({ id: 1, by: 'm', kids: [] }),
    });
    const ok = await syncInbox(db, { fetchFn: inside.fn, now: NOW });
    assert.equal(ok.errors.length, 0);
    assert.deepEqual(inside.calls.map((c) => c.url), [`${HN}/1.json`, `${HN}/9.json`]);

    for (const location of [
      'https://evil.example/steal.json',
      'http://hacker-news.firebaseio.com/v0/item/9.json',
      'https://hacker-news.firebaseio.com/v0/users/x.json',
      'https://user:pw@hacker-news.firebaseio.com/v0/item/9.json',
      '//evil.example/v0/item/9.json',
    ]) {
      const outside = recorder({
        [`${HN}/1.json`]: redirect(302, location),
        [location]: jsonResponse({ id: 1, kids: [] }),
      });
      const result = await syncInbox(db, { fetchFn: outside.fn, now: NOW });
      assert.equal(outside.calls.length, 1, `must not follow ${location}`);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /Redirect from hacker-news\.firebaseio\.com rejected/);
    }
  }));

test('reddit redirects are validated the same way', () =>
  withDb(async (db) => {
    redditDb(db);
    const start = 'https://www.reddit.com/r/ClaudeCode/comments/abc123/post.json';
    const listing = [{ data: { children: [] } }, { data: { children: [] } }];

    const good = recorder({
      [start]: redirect(308, 'https://old.reddit.com/r/ClaudeCode/comments/abc123/post.json'),
      'https://old.reddit.com/r/ClaudeCode/comments/abc123/post.json': jsonResponse(listing),
    });
    assert.equal((await syncInbox(db, { fetchFn: good.fn, now: NOW })).errors.length, 0);
    assert.equal(good.calls.length, 2);

    const evil = recorder({ [start]: redirect(307, 'https://169.254.169.254/latest/meta-data.json') });
    const res = await syncInbox(db, { fetchFn: evil.fn, now: NOW });
    assert.equal(evil.calls.length, 1);
    assert.match(res.errors[0].error, /Redirect from www\.reddit\.com rejected/);
  }));

test('redirect loops, missing Location and oversized responses are errors', () =>
  withDb(async (db) => {
    hnDb(db);
    const loop = recorder({ [`${HN}/1.json`]: redirect(302, '/v0/item/1.json') });
    let res = await syncInbox(db, { fetchFn: loop.fn, now: NOW });
    assert.equal(loop.calls.length, 4, 'initial request plus 3 redirects');
    assert.match(res.errors[0].error, /Too many redirects/);

    const noLoc = recorder({ [`${HN}/1.json`]: redirect(302) });
    res = await syncInbox(db, { fetchFn: noLoc.fn, now: NOW });
    assert.match(res.errors[0].error, /redirect without Location/);

    const big = recorder({ [`${HN}/1.json`]: jsonResponse({ id: 1 }, { headers: { 'content-length': String(50 * 1024 * 1024) } }) });
    res = await syncInbox(db, { fetchFn: big.fn, now: NOW });
    assert.match(res.errors[0].error, /Response too large/);
  }));

test('remote HN kid ids that are not plain numbers never reach a request URL', () =>
  withDb(async (db) => {
    hnDb(db);
    const { fn, calls } = recorder({
      [`${HN}/1.json`]: jsonResponse({ id: 1, by: 'm', kids: ['../../users/someone', '5?shallow=true#x', { a: 1 }, null, '', 7, '8'] }),
      [`${HN}/7.json`]: jsonResponse({ id: 7, type: 'comment', by: 'a', text: 'seven', time: 1763726400 }),
      [`${HN}/8.json`]: jsonResponse({ id: 8, type: 'comment', by: 'b', text: 'eight', time: 1763726401 }),
    });
    const result = await syncInbox(db, { fetchFn: fn, now: NOW });
    assert.deepEqual(calls.map((c) => c.url), [`${HN}/1.json`, `${HN}/7.json`, `${HN}/8.json`]);
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.comments.map((c) => c.commentId), ['hn:7', 'hn:8']);
  }));

test('every request made for a seeded database stays on an official channel host', () =>
  withDb(async (db) => {
    const { seedDatabase } = await import('../src/index.js');
    seedDatabase(db, { now: NOW });
    const { fn, calls } = recorder({});
    await syncInbox(db, { fetchFn: fn, now: NOW });
    assert.ok(calls.length >= 3);
    for (const c of calls) {
      const host = new URL(c.url).hostname;
      assert.ok(['hacker-news.firebaseio.com', 'www.reddit.com'].includes(host), host);
    }
  }));
