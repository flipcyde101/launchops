import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validatePostUrl } from './channels.js';
import {
  PLATFORMS,
  POST_STATUSES,
  RULE_POLICIES,
  resolveDbPath,
} from './constants.js';

/**
 * Open and initialize the launchops SQLite database in WAL mode.
 * @param {string | undefined} [explicitPath]
 * @param {NodeJS.ProcessEnv} [env]
 */
export function openDb(explicitPath, env = process.env) {
  const resolved = resolveDbPath(explicitPath, env);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new DatabaseSync(resolved);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS tools (
      name TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      repo_url TEXT NOT NULL,
      npm_pkg TEXT,
      version TEXT NOT NULL DEFAULT '0.1.0',
      video_url TEXT,
      maker_hn TEXT,
      maker_reddit TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_name TEXT NOT NULL REFERENCES tools(name) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      target TEXT NOT NULL,
      url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'LIVE',
      posted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tool_name, platform, target)
    );

    CREATE INDEX IF NOT EXISTS idx_posts_tool_platform
      ON posts (tool_name, platform);

    CREATE TABLE IF NOT EXISTS rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      target TEXT NOT NULL,
      policy TEXT NOT NULL,
      flair TEXT,
      notes TEXT NOT NULL,
      UNIQUE(platform, target)
    );

    CREATE TABLE IF NOT EXISTS comments (
      comment_id TEXT PRIMARY KEY,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      tool_name TEXT NOT NULL,
      platform TEXT NOT NULL,
      target TEXT NOT NULL,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      permalink TEXT NOT NULL,
      created_at TEXT NOT NULL,
      is_maker INTEGER NOT NULL DEFAULT 0,
      acked_at TEXT,
      fetched_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comments_unacked
      ON comments (is_maker, acked_at, created_at);
  `);

  db.resolvedPath = resolved;
  return db;
}

/**
 * Add or update a portfolio tool in SQLite.
 */
export function addTool(db, input) {
  const name = String(input?.name || '').trim();
  const repo = String(input?.repo || '').trim();
  if (!name) throw new Error('Tool name is required.');
  if (!repo) throw new Error('--repo <url> is required.');

  const nowIso = input?.now || new Date().toISOString();
  const existing = db.prepare('SELECT * FROM tools WHERE name = ?').get(name);

  if (existing) {
    const npmPkg = input.npm !== undefined ? input.npm : existing.npm_pkg;
    const version = input.version !== undefined ? input.version : existing.version;
    const videoUrl = input.video !== undefined ? input.video : existing.video_url;
    const makerHn = input.makerHn !== undefined ? input.makerHn : existing.maker_hn;
    const makerReddit = input.makerReddit !== undefined ? input.makerReddit : existing.maker_reddit;
    const seq = input.seq !== undefined ? input.seq : existing.seq;

    db.prepare(`
      UPDATE tools
      SET seq = ?, repo_url = ?, npm_pkg = ?, version = ?, video_url = ?,
          maker_hn = ?, maker_reddit = ?, updated_at = ?
      WHERE name = ?
    `).run(seq, repo, npmPkg ?? null, version || '0.1.0', videoUrl ?? null, makerHn ?? null, makerReddit ?? null, nowIso, name);
  } else {
    const nextSeqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM tools').get();
    const seq = input.seq !== undefined ? input.seq : Number(nextSeqRow.next_seq);
    db.prepare(`
      INSERT INTO tools (
        name, seq, repo_url, npm_pkg, version, video_url,
        maker_hn, maker_reddit, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      seq,
      repo,
      input.npm ?? null,
      input.version || '0.1.0',
      input.video ?? null,
      input.makerHn ?? 'flipcyde101',
      input.makerReddit ?? 'flipcyde101',
      nowIso,
      nowIso,
    );
  }

  return hydrateTool(db.prepare('SELECT * FROM tools WHERE name = ?').get(name));
}

/**
 * Upsert a platform or subreddit rule.
 */
export function upsertRule(db, rule) {
  const platform = String(rule?.platform || '').trim().toLowerCase();
  const target = String(rule?.target || '').trim();
  const policy = String(rule?.policy || '').trim().toUpperCase();
  const flair = rule?.flair ?? null;
  const notes = String(rule?.notes || '').trim();

  if (!PLATFORMS.includes(platform)) {
    throw new Error(`Invalid rule platform "${platform}". Expected one of: ${PLATFORMS.join(', ')}`);
  }
  if (!target) throw new Error('Rule target is required.');
  if (!RULE_POLICIES.includes(policy)) {
    throw new Error(`Invalid rule policy "${policy}". Expected one of: ${RULE_POLICIES.join(', ')}`);
  }

  db.prepare(`
    INSERT INTO rules (platform, target, policy, flair, notes)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(platform, target) DO UPDATE SET
      policy = excluded.policy,
      flair = excluded.flair,
      notes = excluded.notes
  `).run(platform, target, policy, flair, notes);
}

/**
 * Log or update a launch post for a tool.
 */
export function logPost(db, input) {
  const toolName = String(input?.tool || '').trim();
  const platform = String(input?.platform || '').trim().toLowerCase();
  let target = String(input?.target || '').trim();
  const url = String(input?.url || '').trim();
  const status = String(input?.status || 'LIVE').trim().toUpperCase();
  const nowIso = input?.now || new Date().toISOString();
  const postedAt = input?.postedAt || nowIso;

  if (!toolName) throw new Error('Tool name is required for log-post.');
  if (!PLATFORMS.includes(platform)) {
    throw new Error(`Invalid --platform "${input?.platform}". Expected one of: ${PLATFORMS.join(', ')}`);
  }
  if (!target) throw new Error('--target <channel> is required.');
  if (!url) throw new Error('--url <url> is required.');
  validatePostUrl(platform, url);
  if (!POST_STATUSES.includes(status)) {
    throw new Error(`Invalid --status "${input?.status}". Expected one of: ${POST_STATUSES.join(', ')}`);
  }

  if (platform === 'reddit' && !target.startsWith('r/') && !target.startsWith('/r/')) {
    target = `r/${target}`;
  } else if (platform === 'reddit' && target.startsWith('/r/')) {
    target = target.slice(1);
  }

  const toolRow = db.prepare('SELECT * FROM tools WHERE name = ?').get(toolName);
  if (!toolRow) {
    throw new Error(`Unknown tool "${toolName}". Run "launchops add-tool ${toolName} --repo <url>" or "launchops seed" first.`);
  }

  const matchedRule = db.prepare(`
    SELECT * FROM rules
    WHERE platform = ? AND lower(target) = lower(?)
  `).get(platform, target);

  if (matchedRule) {
    target = matchedRule.target;
  }

  db.prepare(`
    INSERT INTO posts (tool_name, platform, target, url, status, posted_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tool_name, platform, target) DO UPDATE SET
      url = excluded.url,
      status = excluded.status,
      posted_at = excluded.posted_at,
      updated_at = excluded.updated_at
  `).run(toolName, platform, target, url, status, postedAt, nowIso);

  const postRow = db.prepare(`
    SELECT * FROM posts WHERE tool_name = ? AND platform = ? AND target = ?
  `).get(toolName, platform, target);

  let ruleWarning = null;
  if (matchedRule && matchedRule.policy === 'NO_SELF_PROMO' && status !== 'SKIPPED') {
    ruleWarning = `${matchedRule.target} has policy NO_SELF_PROMO: ${matchedRule.notes}`;
  } else if (matchedRule && matchedRule.policy === 'STRICT_MOD_FILTER' && status === 'LIVE') {
    ruleWarning = `${matchedRule.target} has policy STRICT_MOD_FILTER: ${matchedRule.notes}`;
  }

  return {
    post: hydratePost(postRow),
    rule: matchedRule ? hydrateRule(matchedRule) : null,
    ruleWarning,
  };
}

function summarizePlatformCell(postsForPlatform) {
  if (!postsForPlatform || postsForPlatform.length === 0) return '-';
  const live = postsForPlatform.filter((p) => p.status === 'LIVE');
  if (live.length > 1) return `LIVE (${live.length})`;
  if (live.length === 1) return 'LIVE';
  const queued = postsForPlatform.filter((p) => p.status === 'QUEUED');
  if (queued.length > 0) return 'QUEUED';
  const removed = postsForPlatform.filter((p) => p.status === 'REMOVED');
  if (removed.length > 0) return 'REMOVED';
  const skipped = postsForPlatform.filter((p) => p.status === 'SKIPPED');
  if (skipped.length > 0) return 'SKIPPED';
  return postsForPlatform[0].status;
}

/**
 * Query tool x platform launch matrix and community rules summary.
 */
export function getStatusData(db, options = {}) {
  const filterTool = options.tool ? String(options.tool).trim() : null;

  let toolRows;
  if (filterTool) {
    const single = db.prepare('SELECT * FROM tools WHERE name = ?').get(filterTool);
    if (!single) {
      throw new Error(`Tool "${filterTool}" not found.`);
    }
    toolRows = [single];
  } else {
    toolRows = db.prepare('SELECT * FROM tools ORDER BY seq ASC, name ASC').all();
  }

  const allPosts = filterTool
    ? db.prepare('SELECT * FROM posts WHERE tool_name = ? ORDER BY posted_at ASC, id ASC').all(filterTool)
    : db.prepare('SELECT * FROM posts ORDER BY posted_at ASC, id ASC').all();

  const postsByTool = new Map();
  for (const row of allPosts) {
    const hydrated = hydratePost(row);
    if (!postsByTool.has(hydrated.tool)) postsByTool.set(hydrated.tool, []);
    postsByTool.get(hydrated.tool).push(hydrated);
  }

  const matrix = toolRows.map((row) => {
    const tool = hydrateTool(row);
    const toolPosts = postsByTool.get(tool.name) || [];
    const platforms = {};
    for (const p of PLATFORMS) {
      platforms[p] = summarizePlatformCell(toolPosts.filter((post) => post.platform === p));
    }
    const livePosts = toolPosts.filter((post) => post.status === 'LIVE');
    const lastLiveAt = livePosts.length > 0
      ? livePosts.reduce((latest, p) => (p.postedAt > latest ? p.postedAt : latest), livePosts[0].postedAt)
      : null;

    return {
      tool: tool.name,
      seq: tool.seq,
      version: tool.version,
      repoUrl: tool.repoUrl,
      npmPkg: tool.npmPkg,
      videoUrl: tool.videoUrl,
      makerHn: tool.makerHn,
      makerReddit: tool.makerReddit,
      launched: livePosts.length > 0,
      livePostCount: livePosts.length,
      lastLiveAt,
      platforms,
      posts: toolPosts,
    };
  });

  const ruleRows = db.prepare(`
    SELECT * FROM rules
    ORDER BY
      CASE policy
        WHEN 'ALLOWED' THEN 1
        WHEN 'STRICT_MOD_FILTER' THEN 2
        WHEN 'NO_SELF_PROMO' THEN 3
        ELSE 4
      END,
      platform ASC,
      target ASC
  `).all();

  const rules = ruleRows.map(hydrateRule);
  const rulesSummary = {
    allowed: rules.filter((r) => r.policy === 'ALLOWED'),
    strictModFilter: rules.filter((r) => r.policy === 'STRICT_MOD_FILTER'),
    noSelfPromo: rules.filter((r) => r.policy === 'NO_SELF_PROMO'),
  };

  const launchedTools = matrix.filter((m) => m.launched).length;
  return {
    matrix,
    rules,
    rulesSummary,
    summary: {
      totalTools: matrix.length,
      launchedTools,
      unlaunchedTools: matrix.length - launchedTools,
    },
  };
}

/**
 * List LIVE HN and Reddit posts eligible for comment polling.
 */
export function listPollablePosts(db) {
  const rows = db.prepare(`
    SELECT
      p.*,
      t.maker_hn,
      t.maker_reddit
    FROM posts p
    JOIN tools t ON t.name = p.tool_name
    WHERE p.status = 'LIVE' AND p.platform IN ('hn', 'reddit')
    ORDER BY p.id ASC
  `).all();

  return rows.map((row) => ({
    ...hydratePost(row),
    makerHn: row.maker_hn,
    makerReddit: row.maker_reddit,
  }));
}

/**
 * Insert or update a polled comment without overwriting acked_at.
 */
export function upsertComment(db, comment) {
  db.prepare(`
    INSERT INTO comments (
      comment_id, post_id, tool_name, platform, target,
      author, body, permalink, created_at, is_maker, acked_at, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(comment_id) DO UPDATE SET
      body = excluded.body,
      permalink = excluded.permalink,
      is_maker = excluded.is_maker,
      fetched_at = excluded.fetched_at
  `).run(
    comment.commentId,
    comment.postId,
    comment.toolName,
    comment.platform,
    comment.target,
    comment.author,
    comment.body,
    comment.permalink,
    comment.createdAt,
    comment.isMaker ? 1 : 0,
    comment.fetchedAt,
  );
}

/**
 * Acknowledge a comment by full or bare ID (e.g. "hn:123", "123", "reddit:abc", "t1_abc").
 */
export function ackComment(db, rawId, nowIso = new Date().toISOString()) {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) throw new Error('Comment ID is required for --ack.');

  const strippedT1 = trimmed.startsWith('t1_') ? trimmed.slice(3) : trimmed;
  const candidates = [
    trimmed,
    `hn:${trimmed}`,
    `reddit:${trimmed}`,
    `reddit:${strippedT1}`,
  ];

  const row = db.prepare(`
    SELECT * FROM comments
    WHERE comment_id IN (?, ?, ?, ?)
    LIMIT 1
  `).get(...candidates);

  if (!row) {
    throw new Error(`Comment "${trimmed}" not found in inbox.`);
  }

  db.prepare('UPDATE comments SET acked_at = ? WHERE comment_id = ?').run(nowIso, row.comment_id);
  return hydrateComment(db.prepare('SELECT * FROM comments WHERE comment_id = ?').get(row.comment_id));
}

/**
 * List unacknowledged external comments needing maker replies.
 */
export function listUnackedComments(db) {
  const rows = db.prepare(`
    SELECT * FROM comments
    WHERE is_maker = 0 AND acked_at IS NULL
    ORDER BY created_at ASC, comment_id ASC
  `).all();
  return rows.map(hydrateComment);
}

function hydrateTool(row) {
  return {
    name: row.name,
    seq: row.seq,
    repoUrl: row.repo_url,
    npmPkg: row.npm_pkg,
    version: row.version,
    videoUrl: row.video_url,
    makerHn: row.maker_hn,
    makerReddit: row.maker_reddit,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function hydratePost(row) {
  return {
    id: row.id,
    tool: row.tool_name,
    platform: row.platform,
    target: row.target,
    url: row.url,
    status: row.status,
    postedAt: row.posted_at,
    updatedAt: row.updated_at,
  };
}

function hydrateRule(row) {
  return {
    id: row.id,
    platform: row.platform,
    target: row.target,
    policy: row.policy,
    flair: row.flair,
    notes: row.notes,
  };
}

function hydrateComment(row) {
  return {
    commentId: row.comment_id,
    postId: row.post_id,
    tool: row.tool_name,
    platform: row.platform,
    target: row.target,
    author: row.author,
    body: row.body,
    permalink: row.permalink,
    createdAt: row.created_at,
    isMaker: Boolean(row.is_maker),
    ackedAt: row.acked_at,
    fetchedAt: row.fetched_at,
  };
}
