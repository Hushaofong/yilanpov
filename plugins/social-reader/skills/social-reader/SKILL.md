---
name: social-reader
description: Read Instagram, Threads and Facebook posts, profiles and pages, including captions, authors, timestamps, like/comment counts, media URLs and replies, as structured JSON or Markdown. Use this when the user shares an instagram.com, threads.com/threads.net or facebook.com link, or asks to read, summarize, monitor or compare IG / Threads / FB posts or accounts (瀏覽、讀取、摘要 IG、Threads、臉書貼文或粉專). Read-only: it never posts, likes, comments or messages.
---

# social-reader

A headless-Chromium (Playwright) tool for reading Meta social posts. Normal HTTP fetches of these sites
return almost nothing, because the content is rendered by JavaScript or sits behind a login wall. This tool
loads the page like a browser, collects the JSON the page itself uses (inline `<script type="application/json">`
blobs and GraphQL/API responses), and turns it into clean post records.

## Setup

Nothing to do. On first use the script installs Playwright into `~/.social-reader/runtime` and downloads Chromium
(1-5 minutes, progress shown on stderr). After that it's instant. To do it ahead of time, run `node scripts/social.mjs setup`.

- If a global or local `playwright` is already installed, the script uses that instead.
- `SOCIAL_READER_CHROMIUM=/path/to/chrome` sets a specific browser binary.
- `SOCIAL_READER_NO_AUTO_INSTALL=1` turns off automatic installation.
- Node.js 18+ is the only requirement. If `node` is missing, tell the user to install the LTS version from https://nodejs.org.

## Commands

Run from the skill directory, or use the full path to `scripts/social.mjs`:

| Goal | Command |
|---|---|
| Read one post with its replies/comments | `node scripts/social.mjs read "<post url>"` |
| Search a topic, ranked | `node scripts/social.mjs search "<kw1,kw2,...>" [--platform threads\|instagram\|facebook\|all] [--since 7d] [--sort engagement\|discussion\|likes\|comments\|views\|recent] [--limit 5]` |
| Latest posts of an account/page | `node scripts/social.mjs feed ig:<user>` · `threads:<user>` · `fb:<page>` · or a profile URL |
| Markdown instead of JSON | add `--format md` |
| Add a screenshot (for vision) | add `--screenshot /tmp/post.png`, then view the PNG |
| Screenshot only | `node scripts/social.mjs shot "<url>" --out /tmp/p.png [--full]` |
| Include visible page text | add `--text` |
| More/fewer feed items | `--limit 20 --scrolls 12` |

Accepted URLs: `instagram.com/p|reel|tv/<code>`, `threads.com|threads.net/@user/post/<code>`,
`facebook.com/<page>/posts/...`, `story.php?story_fbid=...`, `permalink.php`, `/videos/`, `/reel/`, `/share/...`,
`fb.watch/...`, `m.`/`mbasic.` variants, and profile URLs. Tracking parameters are removed automatically.

## Searching and ranking ("熱門", "討論度最高", "本週")

`search` loads each platform's search page for every keyword, merges and de-duplicates the results, filters
them by `--since`, and ranks them. Each returned post gets an `engagement` object
(`likes, comments, shares, views, discussion, score`) and a `matched_query`.

How to turn the user's request into options:

| User says | Options |
|---|---|
| 「跟 X 有關的文章」 | `search "X"`; add 1-3 close synonyms, comma-separated |
| 「本週／這週」 | `--since 7d` · 「今天」 `--since 24h` · 「這個月」 `--since 30d` |
| 「熱門」「最紅」 | `--sort engagement` (default) |
| 「討論度最高」「最多人討論」 | `--sort discussion` (comments + reposts/quotes/shares) |
| 「最多讚」 / 「最新」 | `--sort likes` / `--sort recent` |
| 「N 篇」 | `--limit N` |
| 「某產業／類別」 | Expand the industry into 3-6 concrete keywords the public would actually write (e.g. 餐飲 → `咖啡廳,手搖飲,餐廳,早午餐`; 觀光 → `住宿,民宿,景點,旅遊`) and pass them together. Tell the user which keywords you used. |
| 「IG」「FB」「全部平台」 | `--platform instagram` / `facebook` / `all`. Default is Threads, which has the best logged-out search. |

What search can and can't do without login (tested Dec 2026):
- **Threads**: keyword search works, about 20 top results per keyword with dates and full stats. This is the best source.
- **Instagram**: hashtag pages work for **Latin-letter tags** only (`yilan`, `taiwanfood`). CJK tags (`宜蘭美食`) redirect to login.
  Tag results are "popular", not time-bounded, and dates are often unknown, so `--since` can't reliably filter them.
  The top results get likes and comments fetched one by one (`--enrich N`, default `2×limit`).
- **Facebook**: keyword search requires login. Without it, only `facebook.com/hashtag/<tag>` is tried, and results are sparse.
- There is **no global "trending" feed** without login. For 「本週熱門」 with no topic, ask for a topic, or run `feed` on a few relevant
  accounts and rank the results yourself.
- Results come from each platform's own top-results ranking, so they're a sample, not a complete census. Say so when you report
  "the most discussed". Keywords can be ambiguous across languages (`yilan` is also Turkish for "snake"). Drop off-topic hits before you answer.
- Each keyword is one page load. Keep keyword lists short (≤6).

When you report results, list them in rank order with author, date, a one-line summary, the key numbers
(💬 comments / 👍 likes / 🔁 shares) and the post URL.

## Output (JSON)

```jsonc
{
  "platform": "threads", "kind": "post", "url": "...", "final_url": "...",
  "logged_in_session": false,
  "posts": [{
    "platform": "threads", "id": "C1aBcD", "url": "...", "is_main": true,
    "author": { "username": "yilan_pov", "name": "...", "verified": false },
    "text": "full caption / post text",
    "created_at": "2025-01-01T00:00:00.000Z",
    "stats": { "likes": 42, "comments": 3, "reposts": 1 },
    "media": [{ "type": "image", "url": "https://..." }],
    "reply_to": "someone"          // Threads replies only
  }],
  "comments": [],                    // Facebook comments when visible
  "warnings": ["Login wall detected..."],
  "page_text": "...",                // only when nothing structured was found, or with --text
  "post_links": ["..."],             // feed fallback: permalinks to `read` one by one
  "embed_text": "..."                // public embed fallback text
}
```

On failure the script prints `{"error": "..."}` and exits with code 1.

## How to work with it

1. **Pick the command.** For a post link use `read`. For "what has X posted lately" use `feed`.
2. **Check `warnings` first.** If it says *Login wall detected*, the content needs a logged-in session
   (see below). Tell the user. Don't invent content.
3. **Fallback chain inside `read`:** page JSON → public embed (`/embed/captioned/` for IG, `/embed` for Threads,
   `plugins/post.php` for FB) → OpenGraph meta (`source: "opengraph"`, often a truncated caption) → `page_text`.
   If the result came from `opengraph` or `page_text`, say that the text may be incomplete.
4. **Images and videos:** `media[].url` values are signed CDN links that expire after a few hours. To *see* an image,
   download it or use `--screenshot` and view the PNG. Don't treat the URLs as permanent.
5. **Many posts:** run `feed` and then `read` on individual `url`s only when you need replies or the full text.
   Wait a few seconds between calls. Don't loop over hundreds of URLs.
6. **Summaries:** quote post text exactly when the user asks what a post says, and always give the post URL
   and `created_at` so the user can check the source.

## Logged-in sessions (needed for most Instagram profiles and many FB pages and groups)

What works without logging in (tested live in Dec 2026; Meta changes this often):

| | Without login | Needs login |
|---|---|---|
| Threads | posts, profiles, replies with full stats | — |
| Instagram post | caption, likes, comments, views (via public embed) | comments |
| Instagram profile | latest ~6 posts with dates and stats (public profile embed), plus pinned posts without stats | older posts |
| Facebook post | full text and date | comments, reactions |
| Facebook Page | latest ~5 posts with full text and reaction/comment/share counts (public Page plugin; relative time like `9h`, no per-post links) | older posts, groups, personal profiles |

Facebook sometimes redirects to its login page after a few quick logged-out visits from the same IP. Wait a few minutes or use a session.

Two ways to provide a session. Both stay on the user's machine:

- **Interactive** (desktop only): `node scripts/social.mjs login instagram` opens a window. The user logs in and
  presses Enter. The session is saved to `~/.social-reader/state.json` (mode 600) and used automatically afterwards.
  Override the location with `--state <file>` or `SOCIAL_READER_STATE`.
- **Cookie import:** the user exports cookies from their browser (for example with the *Cookie-Editor* extension → Export → JSON,
  or any Netscape `cookies.txt` exporter) and you pass `--cookies <file>`.

Rules for sessions:
- Only use a session the user explicitly gave you. Never ask for their password in chat.
- Cookie and state files are credentials. Never print them, commit them or send them anywhere. `.gitignore` already
  excludes `*.cookies.json`, `cookies.txt` and `state.json`.
- Prefer a secondary account. Heavy automated use can get an account rate-limited or checkpointed.

## Limits and etiquette

- Read-only by design. There are no write actions. Don't add any.
- Respect Meta's Terms and users' privacy. Use it for content the user could view themselves, at human-like volume.
  Don't use it to build bulk datasets of private individuals.
- The site markup and payloads change often. If parsing returns nothing but `page_text` has the content,
  answer from `page_text` or the screenshot, and suggest updating `scripts/lib/extract.mjs` (see
  `references/platforms.md` for the payload shapes it recognises).
- For production or high-volume needs, use the official APIs listed in `references/platforms.md`.

## Tests

`node --test tests/*.test.mjs` runs the unit tests for the parsers. They need no network and no browser.
