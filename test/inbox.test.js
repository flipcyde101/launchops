import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addTool,
  buildRedditJsonUrl,
  extractHnItemId,
  logPost,
  openDb,
  syncInbox,
} from '../src/index.js';

function createMockFetch(routes) {
  return async (url) => {
    const handler = routes[url];
    if (!handler) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return typeof handler === 'function' ? handler() : handler;
      },
    };
  };
}

test('extractHnItemId and buildRedditJsonUrl normalize URLs cleanly', () => {
  assert.equal(extractHnItemId('https://news.ycombinator.com/item?id=45991001'), '45991001');
  assert.equal(extractHnItemId('45991001'), '45991001');
  assert.equal(
    buildRedditJsonUrl('https://www.reddit.com/r/ClaudeCode/comments/1gwkv01/my_post/?utm_source=share'),
    'https://www.reddit.com/r/ClaudeCode/comments/1gwkv01/my_post.json',
  );
});

test('syncInbox polls HN and Reddit JSON, filters maker/bot/deleted comments, and supports --ack', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-inbox-'));
  const dbPath = path.join(tmpDir, 'launchops.db');
  const db = openDb(dbPath);

  try {
    addTool(db, {
      name: 'kvdiff',
      repo: 'https://github.com/flipcyde101/kvdiff',
      makerHn: 'flipcyde101',
      makerReddit: 'flipcyde101',
    });
    logPost(db, {
      tool: 'kvdiff',
      platform: 'hn',
      target: 'Show HN',
      url: 'https://news.ycombinator.com/item?id=9001',
      status: 'LIVE',
    });
    logPost(db, {
      tool: 'kvdiff',
      platform: 'reddit',
      target: 'r/ClaudeCode',
      url: 'https://www.reddit.com/r/ClaudeCode/comments/abc123/kvdiff_post/',
      status: 'LIVE',
    });

    const fetchFn = createMockFetch({
      'https://hacker-news.firebaseio.com/v0/item/9001.json': {
        id: 9001,
        type: 'story',
        by: 'flipcyde101',
        kids: [9002, 9003, 9004],
      },
      // Maker's 60s comment -> excluded from unacked external inbox, but its nested kid 9005 IS walked!
      'https://hacker-news.firebaseio.com/v0/item/9002.json': {
        id: 9002,
        type: 'comment',
        by: 'flipcyde101',
        text: 'Hi HN, maker here!',
        time: 1763726400,
        kids: [9005],
      },
      // External user question with HTML entities
      'https://hacker-news.firebaseio.com/v0/item/9003.json': {
        id: 9003,
        type: 'comment',
        by: 'alice_dev',
        text: 'Does &quot;kvdiff&quot; support llama.cpp&#x27;s cache_n?<p>Curious about SSE latency.',
        time: 1763726500,
      },
      // Deleted comment -> ignored
      'https://hacker-news.firebaseio.com/v0/item/9004.json': {
        id: 9004,
        type: 'comment',
        deleted: true,
      },
      // Nested reply under maker comment -> external comment needing reply!
      'https://hacker-news.firebaseio.com/v0/item/9005.json': {
        id: 9005,
        type: 'comment',
        by: 'bob_infra',
        text: 'Tested npx @drod915/kvdiff --demo, super fast.',
        time: 1763726600,
      },
      'https://www.reddit.com/r/ClaudeCode/comments/abc123/kvdiff_post.json': [
        {
          kind: 'Listing',
          data: {
            children: [{ kind: 't3', data: { id: 'abc123', author: 'flipcyde101' } }],
          },
        },
        {
          kind: 'Listing',
          data: {
            children: [
              {
                kind: 't1',
                data: {
                  id: 'rbot1',
                  author: 'AutoModerator',
                  body: 'Automated sticky comment',
                  created_utc: 1763726405,
                },
              },
              {
                kind: 't1',
                data: {
                  id: 'rmaker1',
                  author: 'flipcyde101',
                  is_submitter: true,
                  body: 'Full disclosure: I built this.',
                  created_utc: 1763726410,
                  replies: {
                    kind: 'Listing',
                    data: {
                      children: [
                        {
                          kind: 't1',
                          data: {
                            id: 'rexternal1',
                            author: 'claude_power_user',
                            body: 'How does --heal handle Anthropic cache_control breakpoints?',
                            permalink: '/r/ClaudeCode/comments/abc123/kvdiff_post/rexternal1/',
                            created_utc: 1763726700,
                            replies: '',
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    });

    const firstPoll = await syncInbox(db, {
      fetchFn,
      now: '2026-11-22T15:00:00.000Z',
    });

    assert.equal(firstPoll.errors.length, 0);
    assert.equal(firstPoll.polledPosts, 2);
    assert.deepEqual(
      firstPoll.comments.map((c) => c.commentId),
      ['hn:9003', 'hn:9005', 'reddit:rexternal1'],
    );
    assert.ok(firstPoll.comments[0].body.includes('Does "kvdiff" support llama.cpp\'s cache_n?'));

    // Acknowledge hn:9003 by bare numeric ID and t1_rexternal1 by t1_ prefix without network polling
    const ackHn = await syncInbox(db, {
      ack: '9003',
      now: '2026-11-22T15:05:00.000Z',
      fetchFn: () => {
        throw new Error('Should not poll network on --ack');
      },
    });
    assert.equal(ackHn.acked.commentId, 'hn:9003');
    assert.deepEqual(ackHn.comments.map((c) => c.commentId), ['hn:9005', 'reddit:rexternal1']);

    // Re-polling preserves acked_at on hn:9003!
    const secondPoll = await syncInbox(db, {
      fetchFn,
      now: '2026-11-22T15:10:00.000Z',
    });
    assert.deepEqual(secondPoll.comments.map((c) => c.commentId), ['hn:9005', 'reddit:rexternal1']);

    // Ack Reddit comment with t1_ prefix
    const ackReddit = await syncInbox(db, {
      ack: 't1_rexternal1',
      now: '2026-11-22T15:12:00.000Z',
    });
    assert.equal(ackReddit.acked.commentId, 'reddit:rexternal1');
    assert.deepEqual(ackReddit.comments.map((c) => c.commentId), ['hn:9005']);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
