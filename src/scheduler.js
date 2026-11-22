import { getStatusData } from './db.js';

const MS_PER_DAY = 86_400_000;

/**
 * Recommend the next unlaunched tool, compute cooldown status, list allowed communities, and generate preflight checks.
 */
export function recommendNextLaunch(db, options = {}) {
  const cooldownDays = options.cooldownDays !== undefined ? Number(options.cooldownDays) : 2;
  if (!Number.isFinite(cooldownDays) || cooldownDays < 0) {
    throw new Error('--cooldown-days must be a finite number >= 0.');
  }

  const nowIso = options.now || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid timestamp: ${nowIso}`);
  }

  const statusData = getStatusData(db);
  const unlaunched = statusData.matrix.filter((entry) => !entry.launched);

  let lastLaunch = null;
  for (const entry of statusData.matrix) {
    for (const post of entry.posts) {
      if (post.status !== 'LIVE') continue;
      if (!lastLaunch || post.postedAt > lastLaunch.postedAt) {
        lastLaunch = {
          tool: entry.tool,
          platform: post.platform,
          target: post.target,
          url: post.url,
          postedAt: post.postedAt,
        };
      }
    }
  }

  let earliestLaunchAt = nowIso;
  let cooldownActive = false;
  let remainingHours = 0;

  if (lastLaunch && cooldownDays > 0) {
    const lastMs = Date.parse(lastLaunch.postedAt);
    if (!Number.isNaN(lastMs)) {
      const earliestMs = lastMs + cooldownDays * MS_PER_DAY;
      earliestLaunchAt = new Date(earliestMs).toISOString();
      if (nowMs < earliestMs) {
        cooldownActive = true;
        remainingHours = Math.round(((earliestMs - nowMs) / 3_600_000) * 10) / 10;
      }
    }
  }

  const nextEntry = unlaunched[0] || null;
  const allowedCommunities = statusData.rulesSummary.allowed.map((r) => ({
    platform: r.platform,
    target: r.target,
    flair: r.flair,
    notes: r.notes,
  }));
  const strictFilterCommunities = statusData.rulesSummary.strictModFilter.map((r) => ({
    platform: r.platform,
    target: r.target,
    flair: r.flair,
    notes: r.notes,
  }));
  const skippedCommunities = statusData.rulesSummary.noSelfPromo.map((r) => ({
    platform: r.platform,
    target: r.target,
    notes: r.notes,
  }));

  const preflightChecklist = nextEntry
    ? [
        {
          id: 'repo_url',
          ready: Boolean(nextEntry.repoUrl),
          item: `Verify public GitHub repo (${nextEntry.repoUrl || 'missing'}) has MIT LICENSE, clean CI, and v${nextEntry.version || '0.1.0'} release tag.`,
        },
        {
          id: 'npm_tryout',
          ready: Boolean(nextEntry.npmPkg),
          item: `Verify zero-setup 1-command tryout works cleanly: npx ${nextEntry.npmPkg || nextEntry.tool} --demo`,
        },
        {
          id: 'demo_video',
          ready: Boolean(nextEntry.videoUrl),
          item: `Verify 15.0s 1280x720 30fps H.264 yuv420p +faststart MP4 (${nextEntry.videoUrl || 'upload release video'}).`,
        },
        {
          id: 'show_hn',
          ready: true,
          item: 'Draft Show HN title (<= 80 chars), link direct to GitHub repo, and post 60s Maker Comment immediately.',
        },
        {
          id: 'x_bluesky',
          ready: true,
          item: 'Attach native 15s MP4 to X root post with NO outbound link (link in Reply #1); keep Bluesky post <= 300 graphemes.',
        },
        {
          id: 'reddit_flairs',
          ready: true,
          item: 'Apply required subreddit flairs + explicit author disclosure; skip no-self-promo subs (r/Anthropic, r/programming).',
        },
        {
          id: 'zero_em_dash',
          ready: true,
          item: 'Verify zero em dashes (U+2014) in README, release notes, and launch copy.',
        },
      ]
    : [];

  return {
    recommendedTool: nextEntry
      ? {
          name: nextEntry.tool,
          version: nextEntry.version,
          repoUrl: nextEntry.repoUrl,
          npmPkg: nextEntry.npmPkg,
          videoUrl: nextEntry.videoUrl,
        }
      : null,
    readyNow: Boolean(nextEntry) && !cooldownActive,
    cooldownDays,
    cooldownActive,
    remainingHours,
    now: nowIso,
    lastLaunch,
    earliestLaunchAt,
    remainingUnlaunchedCount: unlaunched.length,
    allowedCommunities,
    strictFilterCommunities,
    skippedCommunities,
    preflightChecklist,
  };
}
