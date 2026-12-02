// Pure extraction helpers: no browser, no network. Everything here is unit-testable.

export const PLATFORMS = ['instagram', 'threads', 'facebook'];

/** Detect platform from a URL or shorthand ("ig:user", "threads:user", "fb:page"). */
export function resolveTarget(input) {
  const s = String(input).trim();
  const short = s.match(/^(ig|instagram|threads|th|fb|facebook):@?(.+)$/i);
  if (short) {
    const p = short[1].toLowerCase();
    const id = short[2].replace(/^@/, '');
    if (p === 'ig' || p === 'instagram') return { platform: 'instagram', url: `https://www.instagram.com/${id}/`, kind: 'profile' };
    if (p === 'th' || p === 'threads') return { platform: 'threads', url: `https://www.threads.com/@${id}`, kind: 'profile' };
    return { platform: 'facebook', url: `https://www.facebook.com/${id}`, kind: 'profile' };
  }
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { throw new Error(`Not a URL: ${s}`); }
  const host = u.hostname.replace(/^(www|m|mbasic|web|l)\./, '');
  let platform;
  if (/(^|\.)instagram\.com$|^instagr\.am$/.test(host)) platform = 'instagram';
  else if (/(^|\.)threads\.(net|com)$/.test(host)) platform = 'threads';
  else if (/(^|\.)facebook\.com$|^fb\.(com|watch)$/.test(host)) platform = 'facebook';
  else throw new Error(`Unsupported host: ${u.hostname} (supported: instagram.com, threads.com/.net, facebook.com)`);

  if (platform === 'threads') u.hostname = 'www.threads.com';
  if (platform === 'instagram') u.hostname = 'www.instagram.com';
  if (platform === 'facebook' && /^(m|mbasic)\./.test(u.hostname)) u.hostname = 'www.facebook.com';

  const path = u.pathname;
  let kind = 'profile';
  let code = null;
  if (platform === 'instagram') {
    const m = path.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    if (m) { kind = 'post'; code = m[2]; }
  } else if (platform === 'threads') {
    const m = path.match(/\/post\/([A-Za-z0-9_-]+)/) || path.match(/\/t\/([A-Za-z0-9_-]+)/);
    if (m) { kind = 'post'; code = m[1]; }
  } else {
    if (/\/(posts|videos|photos|reel|permalink\.php|story\.php|watch|share)\b|\/groups\/[^/]+\/(posts|permalink)\//.test(path) || u.searchParams.has('story_fbid') || u.searchParams.has('fbid') || host === 'fb.watch') kind = 'post';
  }
  // Strip tracking params (keep FB ids that live in the query string)
  const keep = new Set(['story_fbid', 'id', 'fbid', 'v', 'set']);
  for (const k of [...u.searchParams.keys()]) if (!keep.has(k)) u.searchParams.delete(k);
  u.hash = '';
  return { platform, url: u.toString(), kind, code };
}

/** Parse a response body that may be JSON, "for (;;);"-prefixed JSON, or newline-delimited JSON. */
export function parseJsonish(text) {
  if (!text) return [];
  let t = String(text).trim().replace(/^for\s*\(;;\);/, '');
  if (!t || (t[0] !== '{' && t[0] !== '[')) return [];
  try { return [JSON.parse(t)]; } catch { /* fall through to NDJSON */ }
  const out = [];
  for (const line of t.split('\n')) {
    const l = line.trim();
    if (!l || (l[0] !== '{' && l[0] !== '[')) continue;
    try { out.push(JSON.parse(l)); } catch { /* ignore */ }
  }
  return out;
}

/**
 * Pull JSON that is embedded as a *string* inside a JS bundle, e.g. Instagram embeds:
 *   requireLazy([...], function(){ ... "contextJSON":"{\"context\":{...}}" ... })
 * Any key ending in "JSON" whose value is a JSON-encoded object is decoded.
 */
export function embeddedJsonFromScript(text) {
  const out = [];
  if (!text || !text.includes('JSON":"')) return out;
  const re = /"(\w*JSON)":("(?:[^"\\]|\\.)*")/g;
  let m;
  while ((m = re.exec(text))) {
    try {
      const inner = JSON.parse(m[2]);
      if (typeof inner !== 'string' || !/^\s*[{[]/.test(inner)) continue;
      const obj = JSON.parse(inner);
      fillOwnerFromContext(obj);
      out.push(obj);
    } catch { /* not JSON */ }
  }
  return out;
}

/** IG profile embeds list posts under context.graphql_media without owner.username; copy it from the context. */
function fillOwnerFromContext(obj) {
  const ctx = obj?.context;
  if (!ctx?.username || !Array.isArray(ctx.graphql_media)) return;
  for (const item of ctx.graphql_media) {
    const media = item?.shortcode_media || item;
    if (media && typeof media === 'object') {
      media.owner = { ...(media.owner || {}), username: media.owner?.username || ctx.username, full_name: media.owner?.full_name || ctx.full_name };
    }
  }
}

/** Depth-first walk over a JSON value, calling visit(obj) for every object. */
export function walk(root, visit, maxNodes = 500000) {
  const stack = [root];
  const seen = new Set();
  let n = 0;
  while (stack.length && n < maxNodes) {
    const v = stack.pop();
    if (!v || typeof v !== 'object' || seen.has(v)) continue;
    seen.add(v); n++;
    if (!Array.isArray(v)) visit(v);
    const vals = Array.isArray(v) ? v : Object.values(v);
    for (let i = vals.length - 1; i >= 0; i--) if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
  }
}

const iso = (sec) => (typeof sec === 'number' && sec > 0 ? new Date(sec * 1000).toISOString() : null);
const firstUrl = (cands) => (Array.isArray(cands) && cands.length ? cands[0].url || cands[0].src || null : null);

function metaMedia(o) {
  const items = Array.isArray(o.carousel_media) && o.carousel_media.length ? o.carousel_media : [o];
  const media = [];
  for (const it of items) {
    const video = firstUrl(it.video_versions);
    const image = firstUrl(it.image_versions2?.candidates) || it.display_uri || null;
    if (video) media.push({ type: 'video', url: video, thumbnail: image });
    else if (image) media.push({ type: 'image', url: image, alt: it.accessibility_caption || undefined });
  }
  return media;
}

function legacyIgMedia(o) {
  const edges = o.edge_sidecar_to_children?.edges;
  const items = Array.isArray(edges) && edges.length ? edges.map((e) => e.node) : [o];
  return items.map((it) => (it.is_video && it.video_url
    ? { type: 'video', url: it.video_url, thumbnail: it.display_url }
    : { type: 'image', url: it.display_url, alt: it.accessibility_caption || undefined })).filter((m) => m.url);
}

/** Recognise Instagram / Threads post objects (modern API + legacy GraphQL). */
export function toMetaPost(o, platformHint) {
  // Modern shape (IG web API v1 & Threads): { code, user:{username}, caption:{text}, taken_at, ... }
  if (typeof o.code === 'string' && o.user && typeof o.user.username === 'string' && ('caption' in o || 'taken_at' in o)) {
    const isThreads = platformHint === 'threads' || !!o.text_post_app_info;
    const username = o.user.username;
    const tpa = o.text_post_app_info || {};
    return {
      platform: isThreads ? 'threads' : 'instagram',
      id: o.code,
      url: isThreads ? `https://www.threads.com/@${username}/post/${o.code}` : `https://www.instagram.com/p/${o.code}/`,
      author: { username, name: o.user.full_name || null, verified: o.user.is_verified ?? undefined },
      text: o.caption?.text ?? '',
      created_at: iso(o.taken_at),
      stats: clean({
        likes: o.like_count,
        comments: o.comment_count ?? tpa.direct_reply_count,
        reposts: tpa.repost_count,
        quotes: tpa.quote_count,
        views: o.play_count ?? o.view_count,
      }),
      media: metaMedia(o),
      reply_to: tpa.reply_to_author?.username || undefined,
      link: tpa.link_preview_attachment?.url || undefined,
    };
  }
  // Legacy IG GraphQL shape: { shortcode, owner:{username}, edge_media_to_caption, taken_at_timestamp }
  if (typeof o.shortcode === 'string' && o.owner && (o.edge_media_to_caption || o.taken_at_timestamp)) {
    return {
      platform: 'instagram',
      id: o.shortcode,
      url: `https://www.instagram.com/p/${o.shortcode}/`,
      author: { username: o.owner.username || null, name: o.owner.full_name || null },
      text: o.edge_media_to_caption?.edges?.[0]?.node?.text ?? '',
      created_at: iso(o.taken_at_timestamp),
      stats: clean({
        likes: o.edge_media_preview_like?.count ?? o.edge_liked_by?.count,
        comments: o.edge_media_to_comment?.count ?? o.edge_media_to_parent_comment?.count,
        views: o.video_view_count,
      }),
      media: legacyIgMedia(o),
    };
  }
  return null;
}

/** Recognise Facebook story objects (best effort — FB's Comet payloads are deeply nested). */
export function toFacebookPost(o) {
  const text = o.message?.text;
  if (typeof text !== 'string' || !text.trim()) return null;
  // Skip comment objects masquerading as stories when we can tell
  if (o.__typename === 'Comment') return null;
  const actor = Array.isArray(o.actors) ? o.actors[0] : null;
  const url = o.url || o.wwwURL || o.permalink_url || null;
  return {
    platform: 'facebook',
    id: o.post_id || o.id || null,
    url: typeof url === 'string' ? url : null,
    author: actor ? { name: actor.name || null, url: actor.url || null } : null,
    text,
    created_at: iso(o.creation_time),
    stats: {},
    media: [],
  };
}

function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (typeof v === 'number') out[k] = v;
  return out;
}

/** Facebook comments (useful on single-post pages). */
export function toFacebookComment(o) {
  if (o.__typename !== 'Comment') return null;
  const text = o.body?.text;
  if (typeof text !== 'string' || !text.trim()) return null;
  return { author: o.author?.name || null, text, created_at: iso(o.created_time) };
}

/** Run all recognisers over a list of parsed JSON roots, deduping by id/text. */
export function extractPosts(roots, platform) {
  const posts = new Map();
  const comments = new Map();
  // Items inside a multi-photo post (IG sidecar children) look like posts themselves; skip them.
  const children = new Set();
  for (const root of roots) {
    walk(root, (o) => {
      for (const e of o.edge_sidecar_to_children?.edges || []) if (e?.node) children.add(e.node);
      for (const c of Array.isArray(o.carousel_media) ? o.carousel_media : []) if (c) children.add(c);
    });
  }
  for (const root of roots) {
    walk(root, (o) => {
      if (children.has(o)) return;
      if (platform === 'facebook') {
        const c = toFacebookComment(o);
        if (c) { comments.set(c.text, c); return; }
        const p = toFacebookPost(o);
        if (p) {
          const key = p.text;
          const prev = posts.get(key);
          // merge: keep the richest record seen for this text
          posts.set(key, prev ? mergePost(prev, p) : p);
        }
        // creation_time/actors often live on an ancestor of `message`; capture loose metadata too
        return;
      }
      const p = toMetaPost(o, platform);
      if (p) {
        const prev = posts.get(p.id);
        posts.set(p.id, prev ? mergePost(prev, p) : p);
      }
    });
  }
  return { posts: [...posts.values()], comments: [...comments.values()] };
}

/** Parse "7d", "24h", "2w", "30m" (minutes), or an ISO date into a Date; null if empty. */
export function parseSince(value, now = new Date()) {
  if (!value || value === true) return null;
  const m = String(value).trim().match(/^(\d+)\s*(m|h|d|w)$/i);
  if (m) {
    const ms = { m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[m[2].toLowerCase()];
    return new Date(now.getTime() - Number(m[1]) * ms);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad --since value: ${value} (use e.g. 7d, 24h, 2w or 2026-11-25)`);
  return d;
}

/** "1.7K" / "2.3萬" / "1,234" -> number */
export function parseCount(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return 0;
  const m = v.replace(/,/g, '').trim().match(/^([\d.]+)\s*([KkMm萬千]?)/);
  if (!m) return 0;
  const mult = { k: 1e3, K: 1e3, m: 1e6, M: 1e6, 萬: 1e4, 千: 1e3 }[m[2]] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}

/** Normalised engagement numbers for a post, whatever platform it came from. */
export function engagement(p) {
  const s = p.stats || {};
  const likes = parseCount(s.likes ?? s.reactions_text ?? s.likes_text);
  const comments = parseCount(s.comments ?? s.comments_text);
  const shares = parseCount(s.reposts ?? s.shares_text) + parseCount(s.quotes);
  const views = parseCount(s.views);
  return {
    likes, comments, shares, views,
    discussion: comments + shares, // 討論度: people replying / quoting / sharing
    score: likes + 3 * comments + 5 * shares + views / 100,
  };
}

/**
 * Filter by date and rank.
 * sort: "engagement" (default) | "discussion" | "likes" | "comments" | "views" | "recent"
 * Posts with unknown dates are kept unless requireDate is set (they are flagged by the caller).
 */
export function rankPosts(posts, { sort = 'engagement', since = null, limit = 10, requireDate = false } = {}) {
  let list = posts.filter((p) => (p.text || p.media?.length) && !p.reply_to);
  if (since) list = list.filter((p) => (p.created_at ? new Date(p.created_at) >= since : !requireDate));
  const key = {
    engagement: (p) => engagement(p).score,
    discussion: (p) => engagement(p).discussion * 1e6 + engagement(p).score,
    likes: (p) => engagement(p).likes,
    comments: (p) => engagement(p).comments,
    views: (p) => engagement(p).views,
    recent: (p) => (p.created_at ? Date.parse(p.created_at) : 0),
  }[sort];
  if (!key) throw new Error(`Unknown --sort ${sort} (engagement|discussion|likes|comments|views|recent)`);
  return list
    .map((p) => ({ ...p, engagement: engagement(p) }))
    .sort((a, b) => key(b) - key(a))
    .slice(0, limit);
}

/** Merge two lists of posts by id: fill missing fields of `base` from `extra`, append the rest; newest first, undated last. */
export function mergePostLists(base, extra) {
  const byId = new Map(base.map((p) => [p.id, p]));
  const out = base.map((p) => (byId.get(p.id) === p && extra.find((e) => e.id === p.id) ? mergePost(p, extra.find((e) => e.id === p.id)) : p));
  for (const e of extra) if (!byId.has(e.id)) out.push(e);
  const dated = out.filter((p) => p.created_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return [...dated, ...out.filter((p) => !p.created_at)];
}

function mergePost(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (v == null || v === '') continue;
    if (k === 'stats') out.stats = { ...v, ...(a.stats || {}) };
    else if (k === 'media') out.media = (a.media?.length || 0) >= v.length ? a.media : v;
    else if (k === 'author') out.author = { ...(a.author || {}), ...Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) };
    else if (out[k] == null || out[k] === '') out[k] = v;
  }
  return out;
}

const COUNT_RE = /^[\d.,]+\s*[KkMm萬千]?$/;
const DURATION_RE = /^\d{1,2}:\d{2}(:\d{2})?$/;
const RELTIME_RE = /^(\d+\s*(s|m|h|d|w|y|mo|min|hr|hrs|分鐘|小時|天|週|周|個月|年)|Just now|剛剛|昨天.*|Yesterday.*|\d{1,2}月\d{1,2}日.*|\d{4}年.*|[A-Z][a-z]{2,8} \d{1,2}(, \d{4})?( at .*)?)$/;

/**
 * Facebook's public Page plugin (plugins/page.php?tabs=timeline) renders each post as a card whose
 * [dir=auto] texts are: author, time, [shared-from author, time], text, [video duration], reactions, comments, shares.
 * `cards` is an array of those text lists.
 */
export function postsFromFacebookPluginCards(cards, pageUrl) {
  const posts = [];
  for (const raw of cards) {
    const spans = raw.map((s) => String(s || '').trim()).filter(Boolean);
    if (spans.length < 3 || !RELTIME_RE.test(spans[1])) continue;
    const author = spans[0];
    const time = spans[1];
    let rest = spans.slice(2);
    let sharedFrom;
    if (rest.length >= 2 && RELTIME_RE.test(rest[1]) && !COUNT_RE.test(rest[0])) {
      sharedFrom = rest[0];
      rest = rest.slice(2);
    }
    const counts = [];
    while (rest.length && COUNT_RE.test(rest[rest.length - 1]) && counts.length < 3) counts.unshift(rest.pop());
    const textParts = rest.filter((s) => !DURATION_RE.test(s));
    const hasVideo = rest.some((s) => DURATION_RE.test(s));
    const stats = {};
    const [reactions, comments, shares] = counts.length === 3 ? counts : counts.length === 2 ? [counts[0], counts[1], undefined] : [counts[0]];
    if (reactions) stats.reactions_text = reactions;
    if (comments) stats.comments_text = comments;
    if (shares) stats.shares_text = shares;
    posts.push({
      platform: 'facebook',
      id: null,
      url: pageUrl,
      author: { name: author },
      text: textParts.join('\n\n'),
      created_at: null,
      posted_ago: time,
      stats,
      media: hasVideo ? [{ type: 'video', url: null }] : [],
      shared_from: sharedFrom,
      source: 'facebook-page-plugin',
    });
  }
  return posts;
}

/** Turn OpenGraph meta into a minimal post (fallback when no JSON payload was found). */
export function postFromOpenGraph(og, platform, url) {
  const title = og['og:title'] || og['twitter:title'] || '';
  const desc = og['og:description'] || og['description'] || og['twitter:description'] || '';
  if (!title && !desc) return null;
  let username = null;
  let name = null;
  let m = title.match(/^(.*?)\s*\(@([\w.]+)\)/); // "Name (@user) on Threads" / "Name (@user) • Instagram ..."
  if (m) { name = m[1].trim() || null; username = m[2]; }
  let text = desc;
  // IG og:description: '123 likes, 4 comments - user on March 1, 2025: "caption"'
  const ig = desc.match(/^([\d,.KMkm萬]+)\s+likes?,\s*([\d,.KMkm萬]+)\s+comments?\s*-\s*([\w.]+)\s+on\s+([^:]+):\s*"([\s\S]*)"\.?\s*$/);
  const stats = {};
  if (ig) {
    username = username || ig[3];
    text = ig[5];
    stats.likes_text = ig[1];
    stats.comments_text = ig[2];
  }
  const image = og['og:image'] || og['twitter:image'];
  const video = og['og:video'] || og['og:video:url'] || og['og:video:secure_url'];
  return {
    platform,
    id: null,
    url: og['og:url'] || url,
    author: { username, name: name || (platform === 'facebook' ? title || null : null) },
    text,
    created_at: null,
    stats,
    media: [video && { type: 'video', url: video }, image && { type: 'image', url: image }].filter(Boolean),
    source: 'opengraph',
  };
}

/** Detect login walls from the final URL and a page text sample. */
export function detectLoginWall(finalUrl, pageText = '') {
  if (/\/accounts\/login|\/login(\.php)?[/?]|\/checkpoint\//.test(finalUrl)) return true;
  const t = pageText.slice(0, 4000);
  return /(log in|sign up|登入|註冊)/i.test(t) && /(to see|to continue|查看|繼續|You must log in|必須登入)/i.test(t);
}

/** Render results as compact Markdown for agents that prefer prose. */
export function toMarkdown(result) {
  const lines = [];
  if (result.kind === 'search') {
    lines.push(`# Search: ${result.queries.join(', ')} · ${result.platforms.join('+')} · sort=${result.sort}${result.since ? ` · since ${result.since.slice(0, 10)}` : ''} · ${result.posts.length}/${result.candidates} posts`);
  } else lines.push(`# ${result.platform} · ${result.kind} · ${result.url}`);
  if (result.warnings?.length) lines.push('', ...result.warnings.map((w) => `> ⚠️ ${w}`));
  result.posts.forEach((p, i) => {
    const who = `${result.kind === 'search' ? `[${p.platform}] ` : ''}${p.author?.username ? `@${p.author.username}` : p.author?.name || 'unknown'}`;
    const when = p.created_at || (p.posted_ago ? `${p.posted_ago} ago` : '');
    lines.push('', `## ${i + 1}. ${who}${when ? ` — ${when}` : ''}${p.is_main ? ' (main post)' : ''}`);
    if (p.url) lines.push(p.url);
    if (p.shared_from) lines.push(`(shared from ${p.shared_from})`);
    if (p.text) lines.push('', p.text);
    const st = Object.entries(p.stats || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
    if (st) lines.push('', `_${st}_`);
    if (p.media?.length) lines.push('', ...p.media.map((m) => (m.url ? `- [${m.type}](${m.url})` : `- (${m.type})`)));
  });
  if (result.comments?.length) {
    lines.push('', '## Comments');
    for (const c of result.comments) lines.push(`- **${c.author || '?'}**: ${c.text}`);
  }
  if (!result.posts.length && result.page_text) lines.push('', '## Visible page text', '', result.page_text);
  if (result.screenshot) lines.push('', `Screenshot: ${result.screenshot}`);
  return lines.join('\n');
}
