import { addTool, logPost, upsertRule } from './db.js';

export const ROUND1_TOOLS = [
  {
    seq: 1,
    name: 'kvdiff',
    repo: 'https://github.com/flipcyde101/kvdiff',
    npm: '@drod915/kvdiff',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/kvdiff/releases/download/v0.1.0/kvdiff-demo.mp4',
  },
  {
    seq: 2,
    name: 'boxcheck',
    repo: 'https://github.com/flipcyde101/boxcheck',
    npm: 'boxcheck',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/boxcheck/releases/download/v0.1.0/boxcheck-demo.mp4',
  },
  {
    seq: 3,
    name: 'killdiff',
    repo: 'https://github.com/flipcyde101/killdiff',
    npm: 'killdiff',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/killdiff/releases/download/v0.1.0/killdiff-demo.mp4',
  },
  {
    seq: 4,
    name: 'stagepin',
    repo: 'https://github.com/flipcyde101/stagepin',
    npm: 'stagepin',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/stagepin/releases/download/v0.1.0/stagepin-demo.mp4',
  },
  {
    seq: 5,
    name: 'traceguide',
    repo: 'https://github.com/flipcyde101/traceguide',
    npm: 'traceguide',
    version: '0.1.1',
    video: 'https://github.com/flipcyde101/traceguide/releases/download/v0.1.1/traceguide-demo.mp4',
  },
  {
    seq: 6,
    name: 'pixgrep',
    repo: 'https://github.com/flipcyde101/pixgrep',
    npm: 'pixgrep',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/pixgrep/releases/download/v0.1.0/pixgrep-demo.mp4',
  },
  {
    seq: 7,
    name: 'planflare',
    repo: 'https://github.com/flipcyde101/planflare',
    npm: 'planflare',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/planflare/releases/download/v0.1.0/planflare-demo.mp4',
  },
  {
    seq: 8,
    name: 'swarmprof',
    repo: 'https://github.com/flipcyde101/swarmprof',
    npm: 'swarmprof',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/swarmprof/releases/download/v0.1.0/swarmprof-demo.mp4',
  },
  {
    seq: 9,
    name: 'commitbench',
    repo: 'https://github.com/flipcyde101/commitbench',
    npm: 'commitbench',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/commitbench/releases/download/v0.1.0/commitbench-demo.mp4',
  },
  {
    seq: 10,
    name: 'q9s',
    repo: 'https://github.com/flipcyde101/q9s',
    npm: '@drod915/q9s',
    version: '0.1.0',
    video: 'https://github.com/flipcyde101/q9s/releases/download/v0.1.0/q9s-demo.mp4',
  },
];

export const KVDIFF_LIVE_POSTS = [
  {
    tool: 'kvdiff',
    platform: 'hn',
    target: 'Show HN',
    url: 'https://news.ycombinator.com/item?id=45991001',
    status: 'LIVE',
    postedAt: '2026-11-21T12:00:00.000Z',
  },
  {
    tool: 'kvdiff',
    platform: 'x',
    target: '@flipcyde101',
    url: 'https://x.com/flipcyde101/status/199184001001',
    status: 'LIVE',
    postedAt: '2026-11-21T12:05:00.000Z',
  },
  {
    tool: 'kvdiff',
    platform: 'bluesky',
    target: 'bsky.app',
    url: 'https://bsky.app/profile/flipcyde101.bsky.social/post/3lbkvdiff01',
    status: 'LIVE',
    postedAt: '2026-11-21T12:10:00.000Z',
  },
  {
    tool: 'kvdiff',
    platform: 'reddit',
    target: 'r/ClaudeCode',
    url: 'https://www.reddit.com/r/ClaudeCode/comments/1gwkv01/i_built_kvdiff_local_llm_prompt_cache_debugger/',
    status: 'LIVE',
    postedAt: '2026-11-21T12:15:00.000Z',
  },
  {
    tool: 'kvdiff',
    platform: 'reddit',
    target: 'r/codex',
    url: 'https://www.reddit.com/r/codex/comments/1gwkv02/i_built_kvdiff_mit_local_wire_level_proxy_for/',
    status: 'LIVE',
    postedAt: '2026-11-21T12:20:00.000Z',
  },
];

export const DEFAULT_RULES = [
  {
    platform: 'hn',
    target: 'Show HN',
    policy: 'ALLOWED',
    flair: 'Show HN:',
    notes: 'Title <= 80 chars, link direct to GitHub repo, post 60s Maker Comment immediately, target Tue-Wed 12:00 UTC.',
  },
  {
    platform: 'x',
    target: 'X Thread',
    policy: 'ALLOWED',
    flair: null,
    notes: 'Attach native 15s 1280x720 H.264 MP4 to root post with zero outbound links; place GitHub + npx command in Reply #1.',
  },
  {
    platform: 'bluesky',
    target: 'Bluesky Feed',
    policy: 'ALLOWED',
    flair: null,
    notes: 'Keep under 300 graphemes, attach native 15s MP4; direct GitHub repo link allowed without ranker penalty.',
  },
  {
    platform: 'reddit',
    target: 'r/ClaudeCode',
    policy: 'ALLOWED',
    flair: 'Showcase / Tool',
    notes: 'Allowed with Showcase / Tool flair, full author disclosure, and concrete Claude Code workflow + npx demo.',
  },
  {
    platform: 'reddit',
    target: 'r/codex',
    policy: 'ALLOWED',
    flair: 'Tools / Workflow',
    notes: 'Allowed with Tools / Workflow flair, author disclosure, and local Codex CLI reproduction command.',
  },
  {
    platform: 'reddit',
    target: 'r/mcp',
    policy: 'ALLOWED',
    flair: 'MCP Server / Release',
    notes: 'Allowed with MCP Server / Release flair; include drop-in mcpServers JSON config and MIT repo link.',
  },
  {
    platform: 'reddit',
    target: 'r/ChatGPTCoding',
    policy: 'ALLOWED',
    flair: 'Project / Tool',
    notes: 'Allowed with Project / Tool flair and practical AI coding workflow explanation.',
  },
  {
    platform: 'reddit',
    target: 'r/ClaudeMCP',
    policy: 'ALLOWED',
    flair: 'Server / Showcase',
    notes: 'Allowed with Server / Showcase flair; highlight stdio MCP tool surface and zero-setup npx tryout.',
  },
  {
    platform: 'reddit',
    target: 'r/LocalLLaMA',
    policy: 'STRICT_MOD_FILTER',
    flair: 'Resources / Local Tools',
    notes: 'Strict Automod and mod-queue filter on external links; only post genuine local llama.cpp/vLLM tools from aged karma.',
  },
  {
    platform: 'reddit',
    target: 'r/Anthropic',
    policy: 'NO_SELF_PROMO',
    flair: null,
    notes: 'No self-promotion of personal repos or third-party tools; skip direct launch posts.',
  },
  {
    platform: 'reddit',
    target: 'r/programming',
    policy: 'NO_SELF_PROMO',
    flair: null,
    notes: 'No self-promo or raw repo submissions; only neutral data-backed engineering studies qualify.',
  },
];

/**
 * Seed the 10 Round 1 tools, kvdiff sample launch records, and platform/subreddit rulebook.
 *
 * Seeding only fills gaps. Anything that already exists is preserved untouched: a tool with the same
 * name, a rule for the same platform and target, and sample posts for any tool and platform that
 * already has a logged post. Real records logged with `log-post` or `add-tool` are never overwritten.
 */
export function seedDatabase(db, options = {}) {
  const nowIso = options.now || new Date().toISOString();
  const counts = {
    toolsInserted: 0,
    toolsPreserved: 0,
    postsInserted: 0,
    postsPreserved: 0,
    postSamplesSkipped: 0,
    rulesInserted: 0,
    rulesPreserved: 0,
  };

  const hasRule = db.prepare('SELECT 1 FROM rules WHERE platform = ? AND lower(target) = lower(?)');
  const hasTool = db.prepare('SELECT 1 FROM tools WHERE name = ?');
  const countPosts = db.prepare('SELECT COUNT(*) AS total FROM posts WHERE tool_name = ? AND platform = ?');
  const samplesByChannel = Map.groupBy(KVDIFF_LIVE_POSTS, (post) => `${post.tool}|${post.platform}`);

  db.exec('BEGIN');
  try {
    for (const rule of DEFAULT_RULES) {
      if (hasRule.get(String(rule.platform).toLowerCase(), rule.target)) {
        counts.rulesPreserved += 1;
        continue;
      }
      upsertRule(db, rule);
      counts.rulesInserted += 1;
    }

    for (const tool of ROUND1_TOOLS) {
      if (hasTool.get(tool.name)) {
        counts.toolsPreserved += 1;
        continue;
      }
      addTool(db, { ...tool, now: nowIso });
      counts.toolsInserted += 1;
    }

    // One existing post can suppress several samples. Count the rows once,
    // before inserting any samples for that tool and platform.
    for (const samples of samplesByChannel.values()) {
      const { tool, platform } = samples[0];
      const { total } = countPosts.get(tool, platform);
      if (total > 0) {
        counts.postsPreserved += total;
        counts.postSamplesSkipped += samples.length;
        continue;
      }
      for (const post of samples) {
        logPost(db, { ...post, now: nowIso });
        counts.postsInserted += 1;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    dbPath: db.resolvedPath || null,
    toolsSeeded: counts.toolsInserted,
    postsSeeded: counts.postsInserted,
    rulesSeeded: counts.rulesInserted,
    ...counts,
  };
}
