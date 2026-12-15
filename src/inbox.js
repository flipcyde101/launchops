import {
  FETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  MAX_RESPONSE_BYTES,
  isHnItemId,
  validateHnApiUrl,
  validatePostUrl,
  validateRedditJsonUrl,
} from './channels.js';
import {
  ackComment,
  listPollablePosts,
  listUnackedComments,
  upsertComment,
} from './db.js';

/**
 * Extract numeric Hacker News item ID from an HN URL or raw numeric string.
 * @param {string} url
 * @returns {string | null}
 */
export function extractHnItemId(url) {
  const raw = String(url || '').trim();
  if (/^\d+$/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    const idParam = parsed.searchParams.get('id');
    if (idParam && /^\d+$/.test(idParam)) return idParam;
    const match = parsed.pathname.match(/\/item\/(\d+)/);
    if (match) return match[1];
  } catch {
    const fallback = raw.match(/(?:id=|\/)(\d+)(?:$|[&#?])/);
    if (fallback) return fallback[1];
  }
  return null;
}

/**
 * Convert a Reddit post URL into its `<url>.json` endpoint.
 * @param {string} url
 * @returns {string}
 */
export function buildRedditJsonUrl(url) {
  const raw = String(url || '').trim();
  try {
    const parsed = new URL(raw);
    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname.endsWith('.json')) {
      pathname = `${pathname}.json`;
    }
    parsed.pathname = pathname;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const clean = raw.split(/[?#]/)[0].replace(/\/+$/, '');
    return clean.endsWith('.json') ? clean : `${clean}.json`;
  }
}

/**
 * Strip basic HN HTML markup and entities into readable plain text.
 * @param {string} html
 * @returns {string}
 */
export function stripHtml(html) {
  return String(html || '')
    .replace(/<p\s*\/?>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;|&#39;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&quot;/gi, '"')
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * GET a JSON document from an allowlisted channel. The initial URL and every redirect target must
 * pass `validate`; redirects are never followed automatically.
 */
async function fetchJson(fetchFn, url, init, validate) {
  let current = validate(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchFn(current, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response) {
      throw new Error(`HTTP NO_RESPONSE for ${current}`);
    }

    const status = Number(response.status);
    if (status >= 300 && status < 400) {
      const location = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('location')
        : null;
      if (!location) {
        throw new Error(`HTTP ${status} redirect without Location for ${current}`);
      }
      let target;
      try {
        target = new URL(location, current).toString();
        current = validate(target);
      } catch (err) {
        throw new Error(`Redirect from ${new URL(current).host} rejected: ${err instanceof Error ? err.message : String(err)}`);
      }
      continue;
    }

    if (!response.ok) {
      const label = response.status === undefined ? 'NO_RESPONSE' : response.status;
      throw new Error(`HTTP ${label} for ${current}`);
    }

    const lengthHeader = response.headers && typeof response.headers.get === 'function'
      ? Number(response.headers.get('content-length'))
      : NaN;
    if (Number.isFinite(lengthHeader) && lengthHeader > MAX_RESPONSE_BYTES) {
      throw new Error(`Response too large (${lengthHeader} bytes) for ${current}`);
    }
    return response.json();
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) for ${url}`);
}

function isSameHandle(a, b) {
  if (!a || !b) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

async function pollHnPost(post, fetchFn, fetchedAt, maxItems = 50) {
  validatePostUrl('hn', post.url, { allowBareHnId: true });
  const itemId = extractHnItemId(post.url);
  if (!itemId) {
    throw new Error(`Could not extract HN item ID from URL: ${post.url}`);
  }

  const rootUrl = `https://hacker-news.firebaseio.com/v0/item/${itemId}.json`;
  const story = await fetchJson(fetchFn, rootUrl, {
    headers: { Accept: 'application/json' },
  }, validateHnApiUrl);
  if (!story || typeof story !== 'object') {
    return [];
  }

  const storyAuthor = story.by || null;
  const queue = Array.isArray(story.kids) ? [...story.kids] : [];
  const visited = new Set();
  const collected = [];

  while (queue.length > 0 && visited.size < maxItems) {
    const kidId = String(queue.shift());
    // Ids come from a remote response: only plain numeric ids may reach a URL path.
    if (!isHnItemId(kidId) || visited.has(kidId)) continue;
    visited.add(kidId);

    const itemUrl = `https://hacker-news.firebaseio.com/v0/item/${kidId}.json`;
    const item = await fetchJson(fetchFn, itemUrl, {
      headers: { Accept: 'application/json' },
    }, validateHnApiUrl);
    if (!item || item.deleted || item.dead) continue;

    if (Array.isArray(item.kids)) {
      for (const nestedId of item.kids) {
        if (!visited.has(String(nestedId))) queue.push(nestedId);
      }
    }

    if (item.type && item.type !== 'comment') continue;
    const author = String(item.by || '').trim();
    const body = stripHtml(item.text || '');
    if (!author || !body) continue;

    const isMaker = isSameHandle(author, storyAuthor) || isSameHandle(author, post.makerHn);
    const createdAt = typeof item.time === 'number'
      ? new Date(item.time * 1000).toISOString()
      : fetchedAt;

    collected.push({
      commentId: `hn:${item.id}`,
      postId: post.id,
      toolName: post.tool,
      platform: 'hn',
      target: post.target,
      author,
      body,
      permalink: `https://news.ycombinator.com/item?id=${item.id}`,
      createdAt,
      isMaker,
      fetchedAt,
    });
  }

  return collected;
}

function collectRedditListingChildren(children, context, out) {
  if (!Array.isArray(children)) return;
  for (const entry of children) {
    if (!entry || entry.kind !== 't1' || !entry.data) continue;
    const data = entry.data;
    const author = String(data.author || '').trim();
    const rawBody = String(data.body || '').trim();

    const deletedOrBot =
      !author ||
      author === '[deleted]' ||
      author.toLowerCase() === 'automoderator' ||
      !rawBody ||
      rawBody === '[deleted]' ||
      rawBody === '[removed]';

    if (!deletedOrBot && data.id) {
      const isMaker =
        Boolean(data.is_submitter) ||
        isSameHandle(author, context.postAuthor) ||
        isSameHandle(author, context.makerReddit);

      const createdAt = typeof data.created_utc === 'number'
        ? new Date(data.created_utc * 1000).toISOString()
        : context.fetchedAt;

      const permalink = data.permalink
        ? (data.permalink.startsWith('http') ? data.permalink : `https://www.reddit.com${data.permalink}`)
        : context.postUrl;

      out.push({
        commentId: `reddit:${data.id}`,
        postId: context.postId,
        toolName: context.toolName,
        platform: 'reddit',
        target: context.target,
        author,
        body: rawBody,
        permalink,
        createdAt,
        isMaker,
        fetchedAt: context.fetchedAt,
      });
    }

    if (data.replies && typeof data.replies === 'object' && data.replies.data) {
      collectRedditListingChildren(data.replies.data.children, context, out);
    }
  }
}

async function pollRedditPost(post, fetchFn, fetchedAt) {
  validatePostUrl('reddit', post.url);
  const jsonUrl = buildRedditJsonUrl(post.url);
  const payload = await fetchJson(fetchFn, jsonUrl, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'launchops/0.1.0 (local OSS launch CRM)',
    },
  }, validateRedditJsonUrl);

  const postListing = Array.isArray(payload) ? payload[0] : null;
  const commentListing = Array.isArray(payload) ? payload[1] : payload;
  const postAuthor = postListing?.data?.children?.[0]?.data?.author || null;

  const collected = [];
  collectRedditListingChildren(
    commentListing?.data?.children,
    {
      postId: post.id,
      toolName: post.tool,
      target: post.target,
      postUrl: post.url,
      postAuthor,
      makerReddit: post.makerReddit,
      fetchedAt,
    },
    collected,
  );
  return collected;
}

/**
 * Poll live HN and Reddit posts (or acknowledge a stored comment) and list unacknowledged external comments.
 */
export async function syncInbox(db, options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const nowIso = options.now || new Date().toISOString();
  let acked = null;

  if (options.ack !== undefined && options.ack !== null) {
    acked = ackComment(db, options.ack, nowIso);
  }

  const shouldPoll = options.poll !== undefined ? Boolean(options.poll) : !acked;
  const errors = [];
  let polledPosts = 0;
  let storedCount = 0;

  if (shouldPoll) {
    if (typeof fetchFn !== 'function') {
      throw new Error('No fetchFn available to poll HN/Reddit endpoints.');
    }
    const posts = listPollablePosts(db);
    for (const post of posts) {
      polledPosts += 1;
      try {
        const fetched = post.platform === 'hn'
          ? await pollHnPost(post, fetchFn, nowIso, options.maxHnItems ?? 50)
          : await pollRedditPost(post, fetchFn, nowIso);

        db.exec('BEGIN');
        try {
          for (const comment of fetched) {
            upsertComment(db, comment);
            storedCount += 1;
          }
          db.exec('COMMIT');
        } catch (dbErr) {
          db.exec('ROLLBACK');
          throw dbErr;
        }
      } catch (err) {
        errors.push({
          postId: post.id,
          tool: post.tool,
          platform: post.platform,
          target: post.target,
          url: post.url,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const comments = listUnackedComments(db);
  return {
    acked,
    polledPosts,
    storedCount,
    errors,
    comments,
  };
}
