import os from 'node:os';
import path from 'node:path';

export const VERSION = '0.1.0';

export const PLATFORMS = ['hn', 'x', 'reddit', 'bluesky'];

export const POST_STATUSES = ['LIVE', 'REMOVED', 'SKIPPED', 'QUEUED'];

export const RULE_POLICIES = ['ALLOWED', 'NO_SELF_PROMO', 'STRICT_MOD_FILTER'];

/**
 * Resolve SQLite database path from explicit flag, LAUNCHOPS_DB env var, or ~/.launchops/launchops.db.
 * @param {string | undefined} explicitPath
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveDbPath(explicitPath, env = process.env) {
  if (explicitPath) {
    return explicitPath === ':memory:' ? ':memory:' : path.resolve(explicitPath);
  }
  if (env && env.LAUNCHOPS_DB) {
    return env.LAUNCHOPS_DB === ':memory:' ? ':memory:' : path.resolve(env.LAUNCHOPS_DB);
  }
  return path.join(os.homedir(), '.launchops', 'launchops.db');
}
