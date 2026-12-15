import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addTool, logPost, openDb, syncInbox } from '../src/index.js';

// Boundary cases for the outbound fetch wrapper. fetch is always a recording mock.

const HN = 'https://hacker-news.firebaseio.com/v0/item';
const NOW = '2026-11-22T15:00:00.000Z';
const MAX_BYTES = 5 * 1024 * 1024;

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-bounds-'));
  const db = openDb(path.join(dir, 'l.db'));
  return Promise.resolve(fn(db)).finally(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

function hnDb(db) {
  addTool(db, { name: 't', repo: 'https://github.com/x/t' });
  logPost(db, { tool: 't', platform: 'hn', target: 'Show HN', url: 'https://news.ycombinator.com/item?id=1', status: 'LIVE' });
}

const only = (response) => async () => response;
const rootError = async (db, response) => (await syncInbox(db, { fetchFn: only(response), now: NOW })).errors[0].error;

test('only 3xx statuses are treated as redirects', () =>
  withDb(async (db) => {
    hnDb(db);
    const headers = new Headers({ location: '/v0/item/2.json' });
    const calls = [];
    const fetchFn = async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/1.json')) {
        return { ok: false, status: 300, headers, async json() { return {}; } };
      }
      return { ok: true, status: 200, headers: new Headers(), async json() { return { id: 1, kids: [] }; } };
    };
    let res = await syncInbox(db, { fetchFn, now: NOW });
    assert.equal(res.errors.length, 0, 'status 300 with a Location is followed');
    assert.deepEqual(calls, [`${HN}/1.json`, `${HN}/2.json`]);

    calls.length = 0;
    const fetch399 = async (url) => {
      calls.push(String(url));
      return String(url).endsWith('/1.json')
        ? { ok: false, status: 399, headers, async json() { return {}; } }
        : { ok: true, status: 200, headers: new Headers(), async json() { return { id: 1, kids: [] }; } };
    };
    res = await syncInbox(db, { fetchFn: fetch399, now: NOW });
    assert.equal(res.errors.length, 0, 'status 399 with a Location is followed');
    assert.equal(calls.length, 2);

    // 400 is an error response, never a redirect, even when a Location header is present.
    calls.length = 0;
    const fetch400 = async (url) => {
      calls.push(String(url));
      return { ok: false, status: 400, headers, async json() { return {}; } };
    };
    res = await syncInbox(db, { fetchFn: fetch400, now: NOW });
    assert.equal(calls.length, 1);
    assert.match(res.errors[0].error, /^HTTP 400 for /);
  }));

test('redirect responses without usable headers are errors, not crashes', () =>
  withDb(async (db) => {
    hnDb(db);
    assert.match(await rootError(db, { ok: false, status: 302, async json() { return {}; } }), /HTTP 302 redirect without Location/);
    assert.match(await rootError(db, { ok: false, status: 302, headers: { location: '/v0/item/2.json' }, async json() { return {}; } }), /HTTP 302 redirect without Location/);
    assert.match(await rootError(db, { ok: false, status: 302, headers: null, async json() { return {}; } }), /HTTP 302 redirect without Location/);
  }));

test('error labels distinguish a missing status from a numeric one', () =>
  withDb(async (db) => {
    hnDb(db);
    assert.match(await rootError(db, { ok: false, async json() { return {}; } }), /^HTTP NO_RESPONSE for /);
    assert.match(await rootError(db, { ok: false, status: 503, async json() { return {}; } }), /^HTTP 503 for /);
    const noResponse = await syncInbox(db, { fetchFn: async () => null, now: NOW });
    assert.match(noResponse.errors[0].error, /^HTTP NO_RESPONSE for /);
  }));

test('content-length at the limit is accepted and one byte over is rejected', () =>
  withDb(async (db) => {
    hnDb(db);
    const withLength = (n) => ({ ok: true, status: 200, headers: new Headers({ 'content-length': String(n) }), async json() { return { id: 1, kids: [] }; } });
    const atLimit = await syncInbox(db, { fetchFn: only(withLength(MAX_BYTES)), now: NOW });
    assert.equal(atLimit.errors.length, 0);
    assert.match(await rootError(db, withLength(MAX_BYTES + 1)), /Response too large \(5242881 bytes\)/);
    const nonNumeric = await syncInbox(db, { fetchFn: only(withLength('abc')), now: NOW });
    assert.equal(nonNumeric.errors.length, 0, 'an unparseable length header is ignored');
  }));

test('a stored bare numeric HN id is still polled, but only through the official API host', () =>
  withDb(async (db) => {
    addTool(db, { name: 't', repo: 'https://github.com/x/t' });
    db.prepare(
      "INSERT INTO posts (tool_name, platform, target, url, status, posted_at, updated_at) VALUES ('t', 'hn', 'Show HN', '4242', 'LIVE', ?, ?)",
    ).run(NOW, NOW);
    const calls = [];
    const fetchFn = async (url) => {
      calls.push(String(url));
      return { ok: true, status: 200, headers: new Headers(), async json() { return { id: 4242, kids: [] }; } };
    };
    const res = await syncInbox(db, { fetchFn, now: NOW });
    assert.equal(res.errors.length, 0);
    assert.deepEqual(calls, [`${HN}/4242.json`]);
  }));
