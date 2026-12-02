# Platform notes

Read this only when extraction breaks or you need the official APIs.

## Payload shapes recognised by `scripts/lib/extract.mjs`

The extractor walks every JSON object found on the page (inline `<script type="application/json">` and
network responses whose URL contains `graphql`, `/api/` or `/ajax/`, or whose content type is JSON). It
recognises these shapes:

| Shape | Detected by | Platform |
|---|---|---|
| Modern Meta media (IG web v1, Threads `thread_items[].post`) | `code` (string) + `user.username` + (`caption` or `taken_at`) | IG / Threads (`text_post_app_info` ⇒ Threads) |
| Legacy IG GraphQL (`shortcode_media`, timeline edges) | `shortcode` + `owner` + (`edge_media_to_caption` or `taken_at_timestamp`) | IG |
| FB Comet story | `message.text` (string), with `post_id`/`id`, `url`/`wwwURL`/`permalink_url`, `creation_time`, `actors[0]` | FB |
| FB comment | `__typename == "Comment"` + `body.text` | FB |

Useful fields on modern Meta media objects: `like_count`, `comment_count`, `play_count`, `carousel_media[]`,
`image_versions2.candidates[0].url`, `video_versions[0].url`, `accessibility_caption`,
`text_post_app_info.{direct_reply_count, repost_count, quote_count, reply_to_author, link_preview_attachment}`.

When Meta renames fields, add a new recogniser function and a fixture-based test in `tests/extract.test.mjs`.

## Public, no-login entry points

- IG post embed: `https://www.instagram.com/p/<code>/embed/captioned/`. Post data is in a `"contextJSON":"<JSON string>"` inside a JS bundle (legacy GraphQL shape). DOM fallback: `.Caption`, `.UsernameText`, `.EmbeddedMediaImage`
- IG profile embed: `https://www.instagram.com/<user>/embed/`. `contextJSON.context.graphql_media[].shortcode_media` gives the latest 6 posts with `taken_at_timestamp`, `edge_liked_by`, `edge_media_to_comment`, and sidecar children. Owner username comes from `context.username`
- IG logged-out profile page: lite `XIGPolaris*Media` objects (`code`, `caption`, `user`, `display_uri`), with no date or likes. Merged with the profile embed by `code`
- FB Page plugin: `https://www.facebook.com/plugins/page.php?href=<page url>&tabs=timeline`. It's server-rendered HTML; each post is an `a[target=_blank]` card whose leaf `[dir=auto]` texts are author, time, [shared-from, time], text, [duration], reactions, comments, shares (see `postsFromFacebookPluginCards`)
- Threads post embed: `https://www.threads.com/@<user>/post/<code>/embed`
- FB post embed: `https://www.facebook.com/plugins/post.php?href=<urlencoded post url>&show_text=true`
- OpenGraph meta on all three platforms, served to normal browsers (IG `og:description` format:
  `"N likes, M comments - user on <date>: "caption""`)

## Official APIs (for production or high-volume use)

These need a Meta developer app and tokens, and mostly cover **your own** or **business** accounts:

- **Instagram Graph API**: media, comments and insights for IG Business/Creator accounts you manage. *Business Discovery*
  reads basic public data of other Business/Creator accounts.
- **Threads API** (`graph.threads.net`): your own posts, replies and insights, plus publishing. Keyword search is available to approved apps.
- **Facebook Graph API / Pages API**: posts on Pages you manage. Reading other public pages needs *Page Public Content Access* review.
- **oEmbed** (`/instagram_oembed`, `/oembed_post`, `/oembed_video`): embed HTML for public posts. Needs an app token.
- **Meta Content Library**: researcher access to public content across FB/IG/Threads.
