function renderTable(headers, rows) {
  const widths = headers.map((h, col) =>
    Math.max(
      h.length,
      ...rows.map((r) => String(r[col] ?? '').length),
    ),
  );
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  const formatRow = (row) =>
    row.map((cell, col) => String(cell ?? '').padEnd(widths[col])).join('  ').trimEnd();

  return [
    formatRow(headers),
    sep,
    ...rows.map(formatRow),
  ].join('\n');
}

export function formatStatusReport(data, singleTool = false) {
  const lines = [];
  lines.push(
    `Launch Matrix (${data.summary.launchedTools}/${data.summary.totalTools} launched, ${data.summary.unlaunchedTools} unlaunched)`,
  );
  lines.push('');

  if (data.matrix.length === 0) {
    lines.push('No tools registered. Run "launchops seed" or "launchops add-tool <name> --repo <url>".');
  } else {
    const headers = ['TOOL', 'VER', 'HN', 'X', 'REDDIT', 'BLUESKY', 'VIDEO'];
    const rows = data.matrix.map((entry) => [
      entry.tool,
      entry.version || '-',
      entry.platforms.hn,
      entry.platforms.x,
      entry.platforms.reddit,
      entry.platforms.bluesky,
      entry.videoUrl ? 'ready' : '-',
    ]);
    lines.push(renderTable(headers, rows));
  }

  if (singleTool && data.matrix.length === 1) {
    const entry = data.matrix[0];
    lines.push('');
    lines.push(`Posts for ${entry.tool} (${entry.repoUrl}):`);
    if (entry.posts.length === 0) {
      lines.push('  (no posts logged)');
    } else {
      for (const p of entry.posts) {
        lines.push(`  - [${p.status}] ${p.platform} (${p.target}) -> ${p.url}`);
      }
    }
  }

  lines.push('');
  lines.push('Community & Platform Rules:');
  if (data.rules.length === 0) {
    lines.push('  (no rules configured)');
  } else {
    const allowedStr = data.rulesSummary.allowed
      .map((r) => (r.flair ? `${r.target} [${r.flair}]` : r.target))
      .join(', ');
    const strictStr = data.rulesSummary.strictModFilter
      .map((r) => (r.flair ? `${r.target} [${r.flair}]` : r.target))
      .join(', ');
    const blockedStr = data.rulesSummary.noSelfPromo
      .map((r) => r.target)
      .join(', ');

    if (allowedStr) lines.push(`  ALLOWED:           ${allowedStr}`);
    if (strictStr) lines.push(`  STRICT_MOD_FILTER: ${strictStr}`);
    if (blockedStr) lines.push(`  NO_SELF_PROMO:     ${blockedStr}`);
  }

  return lines.join('\n');
}

export function formatInboxReport(result) {
  const lines = [];
  if (result.acked) {
    lines.push(`Acknowledged ${result.acked.commentId} (@${result.acked.author} on ${result.acked.target}).`);
  }
  if (result.polledPosts > 0) {
    lines.push(`Polled ${result.polledPosts} live HN/Reddit post(s); synced ${result.storedCount} comment(s).`);
  }
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      lines.push(`Warning [${err.platform}:${err.target}]: ${err.error}`);
    }
  }

  if (result.comments.length === 0) {
    lines.push('Inbox clear: 0 unacknowledged external comments.');
    return lines.join('\n');
  }

  lines.push(`Unacknowledged external comments (${result.comments.length}):`);
  for (const c of result.comments) {
    const snippet = c.body.replace(/\s+/g, ' ').slice(0, 140);
    lines.push(`- [${c.commentId}] ${c.tool} | ${c.platform} (${c.target}) | @${c.author}`);
    lines.push(`  "${snippet}${c.body.length > 140 ? '...' : ''}"`);
    lines.push(`  ${c.permalink}`);
  }
  return lines.join('\n');
}

export function formatNextReport(plan) {
  if (!plan.recommendedTool) {
    return 'All registered tools have at least one LIVE launch post.';
  }

  const t = plan.recommendedTool;
  const lines = [];
  lines.push(`Next Unlaunched Tool: ${t.name} (v${t.version})`);
  lines.push(`Repo:                 ${t.repoUrl}`);
  if (t.npmPkg) lines.push(`npm:                  ${t.npmPkg}`);
  if (t.videoUrl) lines.push(`Demo Video:           ${t.videoUrl}`);

  if (plan.cooldownActive) {
    lines.push(
      `Schedule Status:      COOLDOWN (${plan.remainingHours}h remaining; earliest window ${plan.earliestLaunchAt})`,
    );
  } else {
    lines.push(`Schedule Status:      READY NOW (cooldown ${plan.cooldownDays}d satisfied)`);
  }

  if (plan.lastLaunch) {
    lines.push(
      `Last Live Launch:     ${plan.lastLaunch.tool} on ${plan.lastLaunch.platform} (${plan.lastLaunch.target}) at ${plan.lastLaunch.postedAt}`,
    );
  }

  lines.push('');
  lines.push('Allowed Target Communities:');
  for (const c of plan.allowedCommunities) {
    const flairLabel = c.flair ? ` [flair: ${c.flair}]` : '';
    lines.push(`  - ${c.platform}: ${c.target}${flairLabel} - ${c.notes}`);
  }

  if (plan.strictFilterCommunities.length > 0) {
    lines.push('');
    lines.push('Caution (Strict Mod Filter):');
    for (const c of plan.strictFilterCommunities) {
      const flairLabel = c.flair ? ` [flair: ${c.flair}]` : '';
      lines.push(`  - ${c.target}${flairLabel} - ${c.notes}`);
    }
  }

  if (plan.skippedCommunities.length > 0) {
    lines.push('');
    lines.push('Do Not Self-Promote:');
    for (const c of plan.skippedCommunities) {
      lines.push(`  - ${c.target} - ${c.notes}`);
    }
  }

  lines.push('');
  lines.push('Preflight Checklist:');
  for (const check of plan.preflightChecklist) {
    lines.push(`  [${check.ready ? 'x' : ' '}] ${check.item}`);
  }

  return lines.join('\n');
}
