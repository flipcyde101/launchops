/**
 * Official outbound channel allowlist. launchops only ever sends GET requests to these hosts and
 * path shapes, and rejects redirects that leave them.
 */

export const HN_API_HOST = 'hacker-news.firebaseio.com';
export const HN_SITE_HOST = 'news.ycombinator.com';
export const REDDIT_HOSTS = new Set(['www.reddit.com', 'old.reddit.com', 'reddit.com']);
export const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']);
export const BLUESKY_HOSTS = new Set(['bsky.app']);

export const MAX_REDIRECTS = 3;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

const HN_ITEM_PATH_RE = /^\/v0\/item\/\d{1,12}\.json$/;
const SAFE_SEGMENT = '[A-Za-z0-9_%~.-]';
const REDDIT_JSON_PATH_RE = new RegExp(
  `^/r/[A-Za-z0-9_]{1,50}/comments/[a-z0-9]{1,16}(?:/${SAFE_SEGMENT}*){0,2}\\.json$`,
);
const HN_ITEM_ID_RE = /^\d{1,12}$/;

function parseUrl(raw) {
  try {
    return new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
}

function describeHost(parsed) {
  return parsed ? parsed.host || parsed.protocol : 'unparseable';
}

function baseChecks(parsed, label) {
  if (!parsed) {
    throw new Error(`${label}: not a valid absolute URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label}: only https is allowed (got ${parsed.protocol || 'none'})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label}: credentials in URLs are not allowed`);
  }
  if (parsed.port) {
    throw new Error(`${label} requires the default HTTPS port`);
  }
}

export function isHnItemId(value) {
  return HN_ITEM_ID_RE.test(String(value));
}

/** Validate a Hacker News API item URL. Returns the normalized URL string. */
export function validateHnApiUrl(url) {
  const parsed = parseUrl(url);
  baseChecks(parsed, 'HN API URL');
  if (parsed.hostname !== HN_API_HOST) {
    throw new Error(`HN API URL: host ${describeHost(parsed)} is not ${HN_API_HOST}`);
  }
  if (!HN_ITEM_PATH_RE.test(parsed.pathname) || parsed.search || parsed.hash) {
    throw new Error('HN API URL: path must be /v0/item/<id>.json with no query or fragment');
  }
  return parsed.toString();
}

/** Validate a Reddit `.json` thread URL. Returns the normalized URL string. */
export function validateRedditJsonUrl(url) {
  const parsed = parseUrl(url);
  baseChecks(parsed, 'Reddit URL');
  if (!REDDIT_HOSTS.has(parsed.hostname)) {
    throw new Error(`Reddit URL: host ${describeHost(parsed)} is not an official Reddit host`);
  }
  if (!REDDIT_JSON_PATH_RE.test(parsed.pathname) || parsed.search || parsed.hash) {
    throw new Error('Reddit URL: path must be /r/<sub>/comments/<id>[/<slug>].json with no query or fragment');
  }
  return parsed.toString();
}

/**
 * Validate a stored post URL for a platform. Used when logging posts and again before polling,
 * because the database may contain rows written by older versions or edited by hand.
 */
export function validatePostUrl(platform, url, options = {}) {
  const raw = String(url ?? '').trim();
  const label = `${platform} post URL`;

  if (platform === 'hn' && options.allowBareHnId && isHnItemId(raw)) {
    return raw;
  }

  const parsed = parseUrl(raw);
  baseChecks(parsed, label);

  if (platform === 'hn') {
    if (parsed.hostname !== HN_SITE_HOST || parsed.pathname !== '/item') {
      throw new Error(`${label}: expected https://${HN_SITE_HOST}/item?id=<id>`);
    }
    if (!isHnItemId(parsed.searchParams.get('id') ?? '')) {
      throw new Error(`${label}: missing numeric id parameter`);
    }
  } else if (platform === 'reddit') {
    if (!REDDIT_HOSTS.has(parsed.hostname) || !/^\/r\/[A-Za-z0-9_]{1,50}\/comments\/[a-z0-9]{1,16}(?:\/|$)/.test(parsed.pathname)) {
      throw new Error(`${label}: expected an official reddit.com /r/<sub>/comments/<id> thread URL`);
    }
  } else if (platform === 'x') {
    if (!X_HOSTS.has(parsed.hostname)) {
      throw new Error(`${label}: host ${describeHost(parsed)} is not x.com or twitter.com`);
    }
  } else if (platform === 'bluesky') {
    if (!BLUESKY_HOSTS.has(parsed.hostname)) {
      throw new Error(`${label}: host ${describeHost(parsed)} is not bsky.app`);
    }
  }
  return raw;
}
