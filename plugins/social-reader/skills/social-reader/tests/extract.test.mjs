// Run: node --test .claude/skills/social-reader/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveTarget, parseJsonish, extractPosts, postFromOpenGraph, detectLoginWall, toMarkdown,
} from '../scripts/lib/extract.mjs';

test('resolveTarget: URLs and shorthands', () => {
  assert.deepEqual(resolveTarget('https://www.instagram.com/p/C0x8_ZsP1oD/?igsh=abc'),
    { platform: 'instagram', url: 'https://www.instagram.com/p/C0x8_ZsP1oD/', kind: 'post', code: 'C0x8_ZsP1oD' });
  assert.equal(resolveTarget('instagram.com/reel/Abc-123/').code, 'Abc-123');
  const th = resolveTarget('https://www.threads.net/@zuck/post/C1aBcD?xmt=1');
  assert.equal(th.platform, 'threads');
  assert.equal(th.url, 'https://www.threads.com/@zuck/post/C1aBcD');
  assert.equal(th.kind, 'post');
  assert.equal(resolveTarget('threads:@zuck').url, 'https://www.threads.com/@zuck');
  assert.equal(resolveTarget('ig:natgeo').url, 'https://www.instagram.com/natgeo/');
  assert.equal(resolveTarget('fb:yilan').kind, 'profile');
  const fb = resolveTarget('https://m.facebook.com/story.php?story_fbid=123&id=456&mibextid=x');
  assert.equal(fb.kind, 'post');
  assert.equal(fb.url, 'https://www.facebook.com/story.php?story_fbid=123&id=456');
  assert.equal(resolveTarget('https://www.facebook.com/somepage/posts/pfbid0abc').kind, 'post');
  assert.throws(() => resolveTarget('https://x.com/foo'));
});

test('parseJsonish: plain, for(;;) prefix, NDJSON, non-JSON', () => {
  assert.equal(parseJsonish('{"a":1}').length, 1);
  assert.equal(parseJsonish('for (;;);{"a":1}')[0].a, 1);
  assert.equal(parseJsonish('{"a":1}\n{"b":2}\n').length, 2);
  assert.equal(parseJsonish('<html>').length, 0);
});

test('extractPosts: Threads thread_items with replies, deduped', () => {
  const user = { username: 'yilan_pov', full_name: '宜蘭視角', is_verified: false };
  const payload = {
    data: { data: { edges: [{ node: { thread_items: [
      { post: { code: 'MAIN1', taken_at: 1735689600, like_count: 42, user, caption: { text: '頭城的日出 🌅' },
        text_post_app_info: { direct_reply_count: 3, repost_count: 1 },
        image_versions2: { candidates: [{ url: 'https://cdn/img1.jpg' }] } } },
    ] } }, { node: { thread_items: [
      { post: { code: 'REPLY1', taken_at: 1735693200, like_count: 2, user: { username: 'friend' }, caption: { text: '好美!' },
        text_post_app_info: { reply_to_author: { username: 'yilan_pov' } } } },
    ] } }] } },
  };
  // same post seen twice (inline + network) must dedupe
  const { posts } = extractPosts([payload, payload], 'threads');
  assert.equal(posts.length, 2);
  const main = posts.find((p) => p.id === 'MAIN1');
  assert.equal(main.platform, 'threads');
  assert.equal(main.url, 'https://www.threads.com/@yilan_pov/post/MAIN1');
  assert.equal(main.text, '頭城的日出 🌅');
  assert.equal(main.created_at, '2025-01-01T00:00:00.000Z');
  assert.deepEqual(main.stats, { likes: 42, comments: 3, reposts: 1 });
  assert.equal(main.media[0].url, 'https://cdn/img1.jpg');
  assert.equal(posts.find((p) => p.id === 'REPLY1').reply_to, 'yilan_pov');
});

test('extractPosts: Instagram modern carousel + legacy GraphQL', () => {
  const modern = { items: [{ code: 'IGC1', taken_at: 1700000000, like_count: 10, comment_count: 2, user: { username: 'u1' },
    caption: { text: 'carousel' },
    carousel_media: [
      { image_versions2: { candidates: [{ url: 'https://cdn/a.jpg' }] } },
      { video_versions: [{ url: 'https://cdn/b.mp4' }], image_versions2: { candidates: [{ url: 'https://cdn/b.jpg' }] } },
    ] }] };
  const legacy = { graphql: { shortcode_media: { shortcode: 'OLD1', owner: { username: 'u2' }, taken_at_timestamp: 1600000000,
    edge_media_to_caption: { edges: [{ node: { text: 'legacy caption' } }] }, edge_media_preview_like: { count: 5 },
    edge_media_to_comment: { count: 1 }, display_url: 'https://cdn/old.jpg', is_video: false } } };
  const { posts } = extractPosts([modern, legacy], 'instagram');
  assert.equal(posts.length, 2);
  const c = posts.find((p) => p.id === 'IGC1');
  assert.equal(c.url, 'https://www.instagram.com/p/IGC1/');
  assert.deepEqual(c.media.map((m) => m.type), ['image', 'video']);
  assert.deepEqual(c.stats, { likes: 10, comments: 2 });
  const o = posts.find((p) => p.id === 'OLD1');
  assert.equal(o.text, 'legacy caption');
  assert.equal(o.stats.likes, 5);
});

test('extractPosts: Facebook stories and comments', () => {
  const payload = { data: { node: { comet_sections: { content: { story: {
    post_id: '999', url: 'https://www.facebook.com/page/posts/999', creation_time: 1735689600,
    actors: [{ name: '宜蘭某粉專', url: 'https://www.facebook.com/page' }],
    message: { text: '本週末礁溪活動資訊' },
  } } }, feedback: { comments: { edges: [
    { node: { __typename: 'Comment', author: { name: 'A' }, body: { text: '去!' }, created_time: 1735690000 } },
  ] } } } } };
  const { posts, comments } = extractPosts([payload], 'facebook');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].text, '本週末礁溪活動資訊');
  assert.equal(posts[0].author.name, '宜蘭某粉專');
  assert.equal(posts[0].id, '999');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].text, '去!');
});

test('postFromOpenGraph: Instagram description format', () => {
  const p = postFromOpenGraph({
    'og:title': '宜蘭視角 (@yilan_pov) • Instagram photos and videos',
    'og:description': '1,234 likes, 56 comments - yilan_pov on January 1, 2025: "龜山島 🐢".',
    'og:image': 'https://cdn/og.jpg',
  }, 'instagram', 'https://www.instagram.com/p/X/');
  assert.equal(p.author.username, 'yilan_pov');
  assert.equal(p.text, '龜山島 🐢');
  assert.equal(p.stats.likes_text, '1,234');
  assert.equal(p.media[0].url, 'https://cdn/og.jpg');
  assert.equal(postFromOpenGraph({}, 'instagram', 'u'), null);
});

test('detectLoginWall', () => {
  assert.ok(detectLoginWall('https://www.instagram.com/accounts/login/?next=/x/'));
  assert.ok(detectLoginWall('https://www.facebook.com/x', 'You must log in to continue.'));
  assert.ok(!detectLoginWall('https://www.threads.com/@x', 'just a normal post'));
});

test('toMarkdown renders posts and warnings', () => {
  const md = toMarkdown({ platform: 'threads', kind: 'post', url: 'u', warnings: ['w'], comments: [],
    posts: [{ author: { username: 'a' }, text: 'hello', stats: { likes: 1 }, media: [], is_main: true }] });
  assert.match(md, /@a/);
  assert.match(md, /hello/);
  assert.match(md, /likes: 1/);
  assert.match(md, /⚠️ w/);
});

test('embeddedJsonFromScript: Instagram profile embed contextJSON', async () => {
  const { embeddedJsonFromScript } = await import('../scripts/lib/extract.mjs');
  const context = { context: { username: 'natgeo', full_name: 'National Geographic', graphql_media: [
    { shortcode_media: { shortcode: 'ABC123', taken_at_timestamp: 1796166651, owner: { id: '1' },
      edge_media_to_caption: { edges: [{ node: { text: 'Pictures of the Year' } }] },
      edge_liked_by: { count: 27537 }, edge_media_to_comment: { count: 98 }, display_url: 'https://cdn/x.jpg' } },
  ] } };
  // Same nesting Instagram uses: a JS call whose argument holds JSON encoded as a string
  const script = `requireLazy(["X"],function(m){m.handle({"isProfileEmbed":true,"contextJSON":${JSON.stringify(JSON.stringify(context))}})});`;
  const roots = embeddedJsonFromScript(script);
  assert.equal(roots.length, 1);
  const { posts } = extractPosts(roots, 'instagram');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].author.username, 'natgeo');
  assert.equal(posts[0].text, 'Pictures of the Year');
  assert.equal(posts[0].stats.likes, 27537);
  assert.equal(embeddedJsonFromScript('var a = 1;').length, 0);
});

test('postsFromFacebookPluginCards: plain, shared and video cards', async () => {
  const { postsFromFacebookPluginCards } = await import('../scripts/lib/extract.mjs');
  const posts = postsFromFacebookPluginCards([
    ['NASA', '9h', 'As December arrives...', '3:02', '573', '19', '129'],
    ['NASA', '1d', 'NASA Science', '1d', "We're living in a Golden Age", '845', '42', '58'],
    ['宜蘭某粉專', '2天', '週末市集 🎉', '1.7K', '77'],
    ['Header only'],
    ['NASA', 'not a time', 'x', '1'],
  ], 'https://www.facebook.com/NASA');
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[0].stats, { reactions_text: '573', comments_text: '19', shares_text: '129' });
  assert.equal(posts[0].media[0].type, 'video');
  assert.equal(posts[0].text, 'As December arrives...');
  assert.equal(posts[1].shared_from, 'NASA Science');
  assert.equal(posts[1].text, "We're living in a Golden Age");
  assert.equal(posts[2].posted_ago, '2天');
  assert.deepEqual(posts[2].stats, { reactions_text: '1.7K', comments_text: '77' });
});

test('extractPosts: IG sidecar children are not separate posts', () => {
  const parent = { shortcode: 'P1', owner: { username: 'u' }, taken_at_timestamp: 1700000000,
    edge_media_to_caption: { edges: [{ node: { text: 'parent' } }] },
    edge_sidecar_to_children: { edges: [
      { node: { shortcode: 'C1', owner: { username: 'u' }, edge_media_to_caption: { edges: [{ node: { text: 'child' } }] }, display_url: 'https://cdn/c1.jpg' } },
      { node: { shortcode: 'C2', owner: { username: 'u' }, edge_media_to_caption: { edges: [] }, display_url: 'https://cdn/c2.jpg' } },
    ] } };
  const { posts } = extractPosts([{ data: parent }], 'instagram');
  assert.deepEqual(posts.map((p) => p.id), ['P1']);
  assert.equal(posts[0].media.length, 2);
});

test('mergePostLists: fills lite IG records from embed data, undated last', async () => {
  const { mergePostLists } = await import('../scripts/lib/extract.mjs');
  const lite = [
    { id: 'PIN', text: 'pinned', created_at: null, stats: {}, media: [] },
    { id: 'A', text: 'a', created_at: null, stats: {}, media: [] },
  ];
  const full = [
    { id: 'B', text: 'b', created_at: '2026-12-02T00:00:00.000Z', stats: { likes: 2 }, media: [] },
    { id: 'A', text: 'a', created_at: '2026-12-01T00:00:00.000Z', stats: { likes: 1 }, media: [] },
  ];
  const out = mergePostLists(lite, full);
  assert.deepEqual(out.map((p) => p.id), ['B', 'A', 'PIN']);
  assert.equal(out[1].stats.likes, 1);
});

test('parseSince / parseCount / rankPosts', async () => {
  const { parseSince, parseCount, rankPosts } = await import('../scripts/lib/extract.mjs');
  const now = new Date('2026-12-02T00:00:00Z');
  assert.equal(parseSince('7d', now).toISOString(), '2026-11-25T00:00:00.000Z');
  assert.equal(parseSince('24h', now).toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(parseSince(undefined), null);
  assert.throws(() => parseSince('soon'));
  assert.equal(parseCount('1.7K'), 1700);
  assert.equal(parseCount('2.3萬'), 23000);
  assert.equal(parseCount('1,234'), 1234);
  const posts = [
    { id: 'old', text: 'old hit', created_at: '2026-11-01T00:00:00Z', stats: { likes: 9999, comments: 999 } },
    { id: 'talk', text: 'debate', created_at: '2026-12-01T00:00:00Z', stats: { likes: 10, comments: 80, reposts: 5 } },
    { id: 'liked', text: 'pretty', created_at: '2026-11-30T00:00:00Z', stats: { likes: 500, comments: 2 } },
    { id: 'fb', text: 'fb post', created_at: null, stats: { reactions_text: '1.2K', comments_text: '30' } },
    { id: 'reply', text: 're', created_at: '2026-12-01T00:00:00Z', reply_to: 'x', stats: { likes: 1e6 } },
  ];
  const since = parseSince('7d', now);
  assert.deepEqual(rankPosts(posts, { sort: 'discussion', since, limit: 3 }).map((p) => p.id), ['talk', 'fb', 'liked']);
  assert.deepEqual(rankPosts(posts, { sort: 'likes', since, limit: 3 }).map((p) => p.id), ['fb', 'liked', 'talk']);
  assert.deepEqual(rankPosts(posts, { sort: 'likes', since, limit: 3, requireDate: true }).map((p) => p.id), ['liked', 'talk']);
  assert.deepEqual(rankPosts(posts, { sort: 'recent', limit: 2 }).map((p) => p.id), ['talk', 'liked']);
});
