#!/usr/bin/env node
// social-reader: read-only browsing of Instagram, Threads and Facebook posts for AI agents.
//
//   node social.mjs read  <post-url>                 # one post (+ replies/comments when visible)
//   node social.mjs feed  <profile-url | ig:user | threads:user | fb:page> [--limit 12]
//   node social.mjs shot  <url> --out page.png       # screenshot only (for vision models)
//   node social.mjs login <instagram|threads|facebook> [--state file]   # headed login, saves session
//   node social.mjs setup                            # download browser engine now (otherwise done on first use)
//   node social.mjs search "<keyword>[,keyword2...]" [--platform threads|instagram|facebook|all]
//                         [--since 7d] [--sort engagement|discussion|likes|comments|views|recent] [--limit 5]
//
// Common options:
//   --state <file>      Playwright storage-state JSON (default: $SOCIAL_READER_STATE or ~/.social-reader/state.json if it exists)
//   --cookies <file>    Import cookies: JSON array (Cookie-Editor / EditThisCookie export) or Netscape cookies.txt
//   --format json|md    Output format (default json)
//   --screenshot <png>  Also save a screenshot
//   --limit <n>         Max posts for `feed` (default 12)
//   --scrolls <n>       Max scroll passes for `feed` (default 8)
//   --text              Include visible page text (always included when nothing structured was found)
//   --headed            Show the browser window
//   --timeout <ms>      Navigation timeout (default 30000)
//   --locale <tag>      Browser locale (default zh-TW)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveTarget, parseJsonish, embeddedJsonFromScript, extractPosts, postFromOpenGraph, postsFromFacebookPluginCards, mergePostLists, parseSince, rankPosts, detectLoginWall, toMarkdown,
} from './lib/extract.mjs';

// ---------- args ----------
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const [cmd, target] = args._;
const HELP = fs.readFileSync(new URL(import.meta.url)).toString().split('\n').slice(1, 25).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');

if (!cmd || args.help || cmd === 'help') { console.log(HELP); process.exit(cmd ? 0 : 1); }

// ---------- playwright loading (auto-installs on first run) ----------
// Dependencies go to a per-user folder, so this works even when the skill folder itself
// is read-only (e.g. installed as a Claude Code plugin).
const RUNTIME_DIR = process.env.SOCIAL_READER_HOME || path.join(os.homedir(), '.social-reader', 'runtime');

function tryRequire(fromDir) {
  try { return createRequire(path.join(fromDir, 'x.js'))('playwright'); } catch { return null; }
}

function run(command, cmdArgs, cwd) {
  const r = spawnSync(command, cmdArgs, { cwd, stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`Setup step failed: ${command} ${cmdArgs.join(' ')}`);
}

async function loadPlaywright() {
  try { return await import('playwright'); } catch { /* try CJS resolution (honours NODE_PATH / global installs) */ }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const found = tryRequire(here) || tryRequire(process.cwd()) || tryRequire(RUNTIME_DIR);
  if (found) return found;
  if (process.env.SOCIAL_READER_NO_AUTO_INSTALL) {
    console.error(`Playwright not found. Run: npm install playwright --prefix "${RUNTIME_DIR}"`);
    process.exit(2);
  }
  // Progress goes to stderr; stdout stays clean JSON/Markdown.
  console.error(`[social-reader] First run: installing the browser engine into ${RUNTIME_DIR} (1-5 minutes, only once)...`);
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  if (!fs.existsSync(path.join(RUNTIME_DIR, 'package.json'))) {
    fs.writeFileSync(path.join(RUNTIME_DIR, 'package.json'), JSON.stringify({ name: 'social-reader-runtime', private: true }, null, 2));
  }
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', 'playwright@1'], RUNTIME_DIR);
  await installChromium();
  const pw = tryRequire(RUNTIME_DIR);
  if (!pw) throw new Error(`Automatic setup finished but Playwright still cannot be loaded from ${RUNTIME_DIR}`);
  console.error('[social-reader] Setup complete.');
  return pw;
}

/** Find the installed playwright package folder (the same copy loadPlaywright() picked up). */
function playwrightRoot() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of [here, process.cwd(), RUNTIME_DIR]) {
    try { return path.dirname(createRequire(path.join(dir, 'x.js')).resolve('playwright/package.json')); } catch { /* next */ }
  }
  return null;
}

async function installChromium() {
  const root = playwrightRoot();
  if (!root) throw new Error('Cannot locate Playwright to download Chromium. Run: npx playwright install chromium');
  run(process.execPath, [path.join(root, 'cli.js'), 'install', 'chromium'], path.dirname(root));
}

/** Launch Chromium; if the browser binary is missing, download it once and retry. */
async function launchChromium(pw, opts) {
  try {
    return await pw.chromium.launch(opts);
  } catch (err) {
    if (opts.executablePath || !/Executable doesn't exist|playwright install/i.test(String(err?.message))) throw err;
    console.error('[social-reader] Downloading the Chromium browser (only once, 1-3 minutes)...');
    await installChromium();
    return pw.chromium.launch(opts);
  }
}

// ---------- cookies ----------
function normSameSite(v) {
  const s = String(v || '').toLowerCase();
  if (s.startsWith('strict')) return 'Strict';
  if (s === 'lax') return 'Lax';
  return 'None';
}

function loadCookies(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let data = JSON.parse(raw);
    if (!Array.isArray(data)) data = data.cookies || [];
    return data.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      expires: Math.floor(c.expires ?? c.expirationDate ?? -1),
      httpOnly: !!c.httpOnly,
      secure: c.secure !== false,
      sameSite: normSameSite(c.sameSite),
    })).filter((c) => c.name && c.domain);
  }
  // Netscape cookies.txt
  return raw.split('\n').filter((l) => l && (!l.startsWith('#') || l.startsWith('#HttpOnly_'))).map((l) => {
    const httpOnly = l.startsWith('#HttpOnly_');
    const parts = l.replace(/^#HttpOnly_/, '').split('\t');
    if (parts.length < 7) return null;
    const [domain, , p, secure, expires, name, value] = parts;
    return { name, value, domain, path: p, expires: Number(expires) || -1, httpOnly, secure: secure === 'TRUE', sameSite: 'None' };
  }).filter(Boolean);
}

function defaultStatePath() {
  return process.env.SOCIAL_READER_STATE || path.join(os.homedir(), '.social-reader', 'state.json');
}

// ---------- browser helpers ----------
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function openContext(pw, { headed = false } = {}) {
  const launchOpts = { headless: !headed };
  if (process.env.SOCIAL_READER_CHROMIUM) launchOpts.executablePath = process.env.SOCIAL_READER_CHROMIUM;
  const browser = await launchChromium(pw, launchOpts);
  const statePath = args.state || defaultStatePath();
  const ctxOpts = {
    userAgent: UA,
    locale: args.locale || 'zh-TW',
    viewport: { width: 1280, height: 1600 },
  };
  if (fs.existsSync(statePath) && cmd !== 'login') ctxOpts.storageState = statePath;
  const context = await browser.newContext(ctxOpts);
  if (args.cookies) await context.addCookies(loadCookies(args.cookies));
  return { browser, context, statePath, loggedInState: !!ctxOpts.storageState || !!args.cookies };
}

const DISMISS = [
  'Allow all cookies', 'Decline optional cookies', 'Only allow essential cookies', 'Accept All',
  '允許所有 Cookie', '拒絕選用 Cookie', '只允許必要 Cookie', '允許所有Cookie',
  'Not now', 'Not Now', '稍後再說', '以後再說', 'Close', '關閉',
];

async function dismissDialogs(page) {
  for (const name of DISMISS) {
    const btn = page.getByRole('button', { name, exact: true }).first();
    try { if (await btn.isVisible({ timeout: 150 })) await btn.click({ timeout: 1000 }); } catch { /* ignore */ }
  }
  try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
}

/** Capture JSON-ish network responses so lazy-loaded posts are seen too. */
function captureJson(page) {
  const pending = [];
  page.on('response', (res) => {
    const u = res.url();
    const ct = res.headers()['content-type'] || '';
    if (!/graphql|\/api\/|\/ajax\//.test(u) && !ct.includes('json')) return;
    if (res.request().resourceType() === 'image') return;
    pending.push(res.text().then(parseJsonish).catch(() => []));
  });
  return async () => (await Promise.all(pending)).flat();
}

async function inlineJson(page) {
  const scripts = await page.$$eval('script', (els) => els.map((e) => [e.type || '', e.textContent || '']));
  const out = [];
  for (const [type, text] of scripts) {
    if (/json/.test(type)) out.push(...parseJsonish(text));
    else out.push(...embeddedJsonFromScript(text)); // e.g. Instagram embed "contextJSON"
  }
  return out;
}

async function openGraph(page) {
  return page.$$eval('meta[property], meta[name]', (els) => {
    const o = {};
    for (const e of els) {
      const k = e.getAttribute('property') || e.getAttribute('name');
      if (k && !(k in o)) o[k] = e.getAttribute('content') || '';
    }
    return o;
  });
}

async function visibleText(page, max = 6000) {
  const t = await page.evaluate(() => {
    const arts = [...document.querySelectorAll('[role="article"], article')];
    const src = arts.length ? arts.map((a) => a.innerText).join('\n\n---\n\n') : (document.querySelector('main') || document.body).innerText;
    return src || '';
  }).catch(() => '');
  return t.replace(/\n{3,}/g, '\n\n').slice(0, max);
}

async function settle(page, ms = 2500) {
  try { await page.waitForLoadState('networkidle', { timeout: ms }); } catch { /* fine */ }
}

async function goto(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Number(args.timeout || 30000) });
  await settle(page);
  await dismissDialogs(page);
}

// ---------- embed fallbacks (public, no login) ----------
async function instagramEmbed(context, code) {
  const page = await context.newPage();
  try {
    await goto(page, `https://www.instagram.com/p/${code}/embed/captioned/`);
    const data = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const cap = q('.Caption');
      let text = cap ? cap.innerText : '';
      const user = (q('.UsernameText') || q('.CaptionUsername'))?.innerText?.trim() || null;
      if (user && text.startsWith(user)) text = text.slice(user.length).trim();
      text = text.replace(/\n*(View all|查看全部)\s*\d+.*$/s, '').trim();
      const imgs = [...document.querySelectorAll('img.EmbeddedMediaImage, .EmbeddedMedia img')].map((i) => i.src).filter(Boolean);
      const video = q('video')?.src || null;
      return { text, user, imgs, video };
    });
    const extra = extractPosts(await inlineJson(page), 'instagram').posts.find((p) => p.id === code);
    if (extra) return { ...extra, source: 'instagram-embed' };
    if (!data.text && !data.user) return null;
    return {
      platform: 'instagram', id: code, url: `https://www.instagram.com/p/${code}/`,
      author: { username: data.user }, text: data.text, created_at: null, stats: {},
      media: [...(data.video ? [{ type: 'video', url: data.video }] : []), ...data.imgs.map((u) => ({ type: 'image', url: u }))],
      source: 'instagram-embed',
    };
  } catch { return null; } finally { await page.close(); }
}

/** Instagram's public profile embed lists the latest ~6 posts without login. */
async function instagramProfileEmbed(context, profileUrl) {
  const username = new URL(profileUrl).pathname.split('/').filter(Boolean)[0];
  if (!username) return [];
  const page = await context.newPage();
  try {
    await goto(page, `https://www.instagram.com/${username}/embed/`);
    return extractPosts(await inlineJson(page), 'instagram').posts.map((p) => ({ ...p, source: 'instagram-profile-embed' }));
  } catch { return []; } finally { await page.close(); }
}

/** Facebook's public Page plugin shows the latest ~5 posts of a Page without login. */
async function facebookPagePlugin(context, pageUrl) {
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 500, height: 3000 });
    await goto(page, `https://www.facebook.com/plugins/page.php?href=${encodeURIComponent(pageUrl)}&tabs=timeline&width=500&height=3000&small_header=true&hide_cover=true`);
    const cards = await page.evaluate(() => [...document.querySelectorAll('a[target="_blank"]')]
      .map((a) => [...a.querySelectorAll('[dir="auto"]')].filter((s) => !s.querySelector('[dir="auto"]')).map((s) => s.textContent))
      .filter((spans) => spans.length >= 3));
    return postsFromFacebookPluginCards(cards, pageUrl);
  } catch { return []; } finally { await page.close(); }
}

async function threadsEmbed(context, url) {
  const page = await context.newPage();
  try {
    await goto(page, url.replace(/\/?$/, '/embed'));
    const text = await page.evaluate(() => document.body.innerText || '');
    return text.trim() ? text.trim().slice(0, 4000) : null;
  } catch { return null; } finally { await page.close(); }
}

async function facebookEmbed(context, url) {
  const page = await context.newPage();
  try {
    await goto(page, `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(url)}&show_text=true&width=500`);
    const text = await page.evaluate(() => document.body.innerText || '');
    return text.trim() ? text.trim().slice(0, 4000) : null;
  } catch { return null; } finally { await page.close(); }
}

// ---------- commands ----------
async function cmdRead(pw) {
  const t = resolveTarget(target);
  const { browser, context, loggedInState } = await openContext(pw, { headed: !!args.headed });
  const warnings = [];
  const result = { platform: t.platform, kind: 'post', url: t.url, fetched_at: new Date().toISOString(), logged_in_session: loggedInState, posts: [], comments: [], warnings };
  try {
    const page = await context.newPage();
    const collect = captureJson(page);
    await goto(page, t.url);
    // Scroll a little so replies/comments load
    for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, 2500); await settle(page, 1500); }

    const roots = [...(await inlineJson(page)), ...(await collect())];
    const { posts, comments } = extractPosts(roots, t.platform);
    const og = await openGraph(page);
    const text = await visibleText(page);
    const login = detectLoginWall(page.url(), text);

    let ordered = posts;
    if (t.code) {
      const main = posts.find((p) => p.id === t.code);
      if (main) ordered = [{ ...main, is_main: true }, ...posts.filter((p) => p !== main).map((p) => ({ ...p, is_reply: true }))];
    }
    if (t.platform === 'facebook' && ordered.length > 1) {
      // On a permalink page the first long story is normally the post itself; keep the rest as related
      ordered[0] = { ...ordered[0], is_main: true };
    }

    if (!ordered.some((p) => p.is_main) || !ordered.length) {
      if (t.platform === 'instagram' && t.code) {
        const e = await instagramEmbed(context, t.code);
        if (e) ordered = [{ ...e, is_main: true }, ...ordered];
      }
      if (!ordered.length) {
        const ogPost = postFromOpenGraph(og, t.platform, t.url);
        if (ogPost) ordered = [{ ...ogPost, is_main: true }];
      }
      if (!ordered.length && t.platform === 'threads') {
        const e = await threadsEmbed(context, t.url);
        if (e) result.embed_text = e;
      }
      if (!ordered.length && t.platform === 'facebook') {
        const e = await facebookEmbed(context, t.url);
        if (e) result.embed_text = e;
      }
    }
    if (login) {
      warnings.push(ordered.length
        ? 'The site showed a login prompt; public content was still extracted, but comments/replies and some details may be missing. Use --cookies or `login` for full access.'
        : 'Login wall detected. Provide a session with --cookies or run `login` first (see SKILL.md).');
    }
    result.posts = ordered;
    result.comments = comments;
    result.final_url = page.url();
    if (args.text || !ordered.length) result.page_text = text;
    if (!ordered.length && !result.embed_text) warnings.push('No structured post data found; see page_text and/or use --screenshot with a vision model.');
    if (args.screenshot) { await page.screenshot({ path: args.screenshot, fullPage: false }); result.screenshot = path.resolve(args.screenshot); }
  } finally {
    await browser.close();
  }
  return result;
}

async function cmdFeed(pw) {
  const t = resolveTarget(target);
  const limit = Number(args.limit || 12);
  const scrolls = Number(args.scrolls || 8);
  const { browser, context, loggedInState } = await openContext(pw, { headed: !!args.headed });
  const warnings = [];
  const result = { platform: t.platform, kind: 'feed', url: t.url, fetched_at: new Date().toISOString(), logged_in_session: loggedInState, posts: [], warnings };
  try {
    const page = await context.newPage();
    const collect = captureJson(page);
    await goto(page, t.url);
    let roots = await inlineJson(page);
    let posts = [];
    for (let i = 0; i < scrolls; i++) {
      posts = extractPosts([...roots, ...(await collect())], t.platform).posts;
      if (posts.length >= limit) break;
      await page.mouse.wheel(0, 4000);
      await settle(page, 2000);
      await dismissDialogs(page);
      roots = [...roots, ...(await inlineJson(page))];
    }
    posts = extractPosts([...roots, ...(await collect())], t.platform).posts;
    const text = await visibleText(page, 10000);
    const walled = detectLoginWall(page.url(), text);
    if (t.platform === 'instagram' && (!posts.length || posts.some((p) => !p.created_at))) {
      // Logged-out profile pages give a lite record (no date/likes); the public embed has full data for the latest ~6.
      const hadPosts = posts.length > 0;
      posts = mergePostLists(posts, await instagramProfileEmbed(context, t.url));
      if (!hadPosts && posts.length) warnings.push(`Instagram requires login for the full profile; showing the ${posts.length} most recent posts from the public profile embed. Use --cookies or \`login\` for more.`);
      if (posts.some((p) => !p.created_at)) warnings.push('Some Instagram posts (often pinned ones) have no date or like counts without login; they are listed last.');
    }
    if (t.platform === 'facebook' && posts.length < limit) {
      const plugin = await facebookPagePlugin(context, t.url);
      const key = (p) => (p.text || '').slice(0, 60);
      const byKey = new Map(posts.map((p) => [key(p), p]));
      const extra = [];
      for (const p of plugin) {
        const prev = byKey.get(key(p));
        if (!prev) { extra.push(p); continue; }
        // same post from both sources: keep the richer record, add what the plugin knows
        prev.posted_ago = prev.posted_ago || p.posted_ago;
        prev.stats = { ...p.stats, ...prev.stats };
        if (!prev.author?.name) prev.author = { ...(prev.author || {}), name: p.author?.name };
      }
      if (extra.length) {
        posts = [...posts, ...extra];
        if (walled) warnings.push(`Facebook requires login for the full Page; showing posts from the public Page plugin (no exact dates or per-post links). Use --cookies or \`login\` for more.`);
      }
    }
    if (walled && !posts.length) warnings.push('Login wall detected. Provide a session with --cookies or run `login` first (see SKILL.md).');

    if (!posts.length) {
      // Fall back to permalinks found in the DOM so the agent can `read` them one by one
      const links = await page.$$eval('a[href]', (as) => [...new Set(as.map((a) => a.href))]);
      const re = t.platform === 'instagram' ? /instagram\.com\/(?:[\w.]+\/)?(p|reel)\/[\w-]+/ : t.platform === 'threads' ? /threads\.(com|net)\/@[\w.]+\/post\/[\w-]+$/ : /facebook\.com\/.+\/(posts|videos|reel)\/|story_fbid=|permalink\.php/;
      result.post_links = links.filter((h) => re.test(h)).slice(0, limit);
      result.page_text = text;
      if (!result.post_links.length) warnings.push('No posts found; see page_text and/or use --screenshot.');
    }
    const allDated = posts.every((p) => p.created_at);
    result.posts = (allDated ? [...posts].sort((a, b) => b.created_at.localeCompare(a.created_at)) : posts).slice(0, limit);
    if (args.text) result.page_text = text;
    result.final_url = page.url();
    if (args.screenshot) { await page.screenshot({ path: args.screenshot }); result.screenshot = path.resolve(args.screenshot); }
  } finally {
    await browser.close();
  }
  return result;
}

async function cmdShot(pw) {
  const t = resolveTarget(target);
  const out = args.out || args.screenshot || 'social-shot.png';
  const { browser, context } = await openContext(pw, { headed: !!args.headed });
  try {
    const page = await context.newPage();
    await goto(page, t.url);
    await page.screenshot({ path: out, fullPage: !!args.full });
    return { platform: t.platform, url: t.url, final_url: page.url(), screenshot: path.resolve(out) };
  } finally { await browser.close(); }
}

async function cmdLogin(pw) {
  const where = { instagram: 'https://www.instagram.com/accounts/login/', threads: 'https://www.threads.com/login', facebook: 'https://www.facebook.com/login' }[String(target || '').toLowerCase()];
  if (!where) throw new Error('Usage: login <instagram|threads|facebook>');
  const { browser, context, statePath } = await openContext(pw, { headed: true });
  try {
    const page = await context.newPage();
    await page.goto(where);
    console.error(`A browser window is open. Log in, then press Enter here to save the session to ${statePath}`);
    await new Promise((r) => process.stdin.once('data', r));
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    await context.storageState({ path: statePath });
    fs.chmodSync(statePath, 0o600);
    return { saved: statePath };
  } finally { await browser.close(); }
}

async function cmdSetup(pw) {
  const browser = await launchChromium(pw, { headless: true });
  const version = browser.version();
  await browser.close();
  return { ok: true, chromium: version, runtime: RUNTIME_DIR };
}

// ---------- search ----------
async function collectFromPage(context, url, platform, { scrolls = 4 } = {}) {
  const page = await context.newPage();
  try {
    const collect = captureJson(page);
    await goto(page, url);
    for (let i = 0; i < scrolls; i++) { await page.mouse.wheel(0, 4000); await settle(page, 1800); }
    const roots = [...(await inlineJson(page)), ...(await collect())];
    const text = await visibleText(page, 3000);
    return { posts: extractPosts(roots, platform).posts, finalUrl: page.url(), walled: detectLoginWall(page.url(), text) };
  } catch (e) {
    return { posts: [], finalUrl: url, walled: false, error: String(e.message || e).slice(0, 200) };
  } finally { await page.close(); }
}

async function cmdSearch(pw) {
  const queries = String(target).split(/[,，、]/).map((q) => q.trim()).filter(Boolean);
  const platforms = String(args.platform || 'threads').toLowerCase() === 'all' ? ['threads', 'instagram', 'facebook'] : String(args.platform || 'threads').toLowerCase().split(',');
  const limit = Number(args.limit || 5);
  const sort = args.sort || 'engagement';
  const since = parseSince(args.since);
  const scrolls = Number(args.scrolls || 4);
  const { browser, context, loggedInState } = await openContext(pw, { headed: !!args.headed });
  const warnings = [];
  const sources = [];
  let all = [];
  try {
    for (const platform of platforms) {
      for (const q of queries) {
        let url;
        if (platform === 'threads') url = `https://www.threads.com/search?q=${encodeURIComponent(q)}&serp_type=default`;
        else if (platform === 'instagram') url = `https://www.instagram.com/explore/tags/${encodeURIComponent(q.replace(/^#/, '').replace(/\s+/g, ''))}/`;
        else if (platform === 'facebook') url = `https://www.facebook.com/hashtag/${encodeURIComponent(q.replace(/^#/, '').replace(/\s+/g, ''))}`;
        else throw new Error(`Unknown --platform ${platform}`);
        const r = await collectFromPage(context, url, platform, { scrolls });
        sources.push({ platform, query: q, url, final_url: r.finalUrl, found: r.posts.length, error: r.error });
        if (r.walled && !r.posts.length) warnings.push(`${platform} "${q}": login required for search. Use --cookies or \`login\`.`);
        if (platform === 'facebook' && !loggedInState) warnings.push('Facebook keyword search needs a logged-in session; without it only hashtag pages are tried and results are sparse.');
        all.push(...r.posts.map((p) => ({ ...p, matched_query: q })));
      }
    }
    // de-duplicate across queries
    const seen = new Map();
    for (const p of all) { const k = `${p.platform}:${p.id || (p.text || '').slice(0, 60)}`; if (!seen.has(k)) seen.set(k, p); }
    all = [...seen.values()];

    // Instagram tag pages give lite records (no date/likes): fetch details for the most promising few.
    const lite = all.filter((p) => p.platform === 'instagram' && !p.created_at && p.id);
    if (lite.length) {
      const budget = Math.min(lite.length, Number(args.enrich ?? Math.max(limit * 2, 6)));
      lite.sort((a, b) => (b.stats?.views || 0) - (a.stats?.views || 0));
      for (const p of lite.slice(0, budget)) {
        const full = await instagramEmbed(context, p.id);
        if (full) Object.assign(p, { created_at: full.created_at || p.created_at, stats: { ...p.stats, ...full.stats }, text: p.text || full.text });
      }
      if (lite.length > budget) warnings.push(`Instagram: fetched details for ${budget} of ${lite.length} tag results (raise with --enrich N).`);
    }
  } finally {
    await browser.close();
  }
  const undated = since ? all.filter((p) => !p.created_at).length : 0;
  if (undated) warnings.push(`${undated} result(s) have no known date and were kept; check created_at before calling them "this week".`);
  const posts = rankPosts(all, { sort, since, limit, requireDate: !!args['strict-date'] });
  if (!posts.length) warnings.push('No matching posts. Try other keywords, a longer --since, or a logged-in session.');
  return {
    kind: 'search', queries, platforms, sort, since: since?.toISOString() || null, logged_in_session: loggedInState,
    fetched_at: new Date().toISOString(), candidates: all.length, posts, sources, warnings,
  };
}

// ---------- main ----------
const handlers = { read: cmdRead, feed: cmdFeed, shot: cmdShot, login: cmdLogin, setup: cmdSetup, search: cmdSearch };
if (!handlers[cmd]) { console.error(`Unknown command: ${cmd}\n\n${HELP}`); process.exit(1); }
if (cmd !== 'login' && cmd !== 'setup' && !target) { console.error(`Missing target.\n\n${HELP}`); process.exit(1); }

try {
  const pw = await loadPlaywright();
  const result = await handlers[cmd](pw);
  if (args.format === 'md' && result.posts) console.log(toMarkdown(result));
  else console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.log(JSON.stringify({ error: String(err?.message || err), command: cmd, target }, null, 2));
  process.exit(1);
}
