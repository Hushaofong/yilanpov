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
