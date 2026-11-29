// Fixture post pages with public counts (E55): an X status page with the post's action bar (and a reply by someone else
// with its own counts, which a metrics read must never take), and a TikTok video page with its action buttons, a comment
// list and a "more videos" list. Sign-in and captcha walls are switchable. Loopback only, like every fixture page.
import type { FixturePost } from './server.ts';

const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export interface FixtureMetrics {
  replies?: number; reposts?: number; likes?: number; bookmarks?: number; views?: number;
  comments?: number; shares?: number; saves?: number; plays?: number;
  /** Labels and rounded numbers in this language. */
  locale?: 'en' | 'zh_hant';
  /** X: no aria-label on the action bar (the driver falls back to each button's label). */
  noGroupLabel?: boolean;
  /** Someone else's reply (X) or comment (TikTok) under the post. */
  replyText?: string;
}
export type PostWall = 'login' | 'captcha' | null;

/** "1.2K" / "1.2萬" the way the platforms round visible counts. */
export function rounded(value: number, locale: 'en' | 'zh_hant' = 'en') {
  const cut = (n: number) => (Math.floor(n * 10) / 10).toString();
  if (locale === 'zh_hant') return value >= 1e8 ? `${cut(value / 1e8)}億` : value >= 1e4 ? `${cut(value / 1e4)}萬` : value.toLocaleString('en-US');
  return value >= 1e6 ? `${cut(value / 1e6)}M` : value >= 1e4 ? `${cut(value / 1e3)}K` : value.toLocaleString('en-US');
}

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:sans-serif;margin:0}main{padding:12px}article{border-bottom:1px solid #eee;padding:8px}
[role=group]{display:flex;gap:16px}.wall{position:fixed;left:0;right:0;bottom:0;background:#1d9bf0;color:#fff;padding:12px;z-index:30}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50}.overlay iframe{width:300px;height:200px;margin:80px auto;display:block;background:#fff}
.actions button{display:block;margin:6px 0}</style></head><body>${body}</body></html>`;

// ---------- X ----------

const X_WORDS = {
  en: { replies: ['reply', 'replies'], reposts: ['repost', 'reposts'], likes: ['like', 'likes'], bookmarks: ['bookmark', 'bookmarks'], views: ['view', 'views'] },
  zh_hant: { replies: ['則回覆', '則回覆'], reposts: ['次轉發', '次轉發'], likes: ['個喜歡', '個喜歡'], bookmarks: ['個書籤', '個書籤'], views: ['次觀看', '次觀看'] },
} as const;
const X_BUTTON = { en: { replies: 'Reply', reposts: 'Repost', likes: 'Like', bookmarks: 'Bookmark' }, zh_hant: { replies: '回覆', reposts: '轉發', likes: '喜歡', bookmarks: '書籤' } } as const;
type XKey = 'replies' | 'reposts' | 'likes' | 'bookmarks' | 'views';

function xGroupLabel(metrics: FixtureMetrics, locale: 'en' | 'zh_hant') {
  // Like X: zero counts are left out of the label; full numbers, no rounding.
  const parts = (['replies', 'reposts', 'likes', 'bookmarks', 'views'] as XKey[]).filter(key => (metrics[key] ?? 0) > 0)
    .map(key => locale === 'en' ? `${metrics[key]} ${X_WORDS.en[key][metrics[key] === 1 ? 0 : 1]}` : `${metrics[key]} ${X_WORDS.zh_hant[key][0]}`);
  return parts.join(locale === 'en' ? ', ' : '、');
}

function xActionBar(post: FixturePost, metrics: FixtureMetrics) {
  const locale = metrics.locale ?? 'en';
  const button = (key: Exclude<XKey, 'views'>, testid: string) => {
    const n = metrics[key] ?? 0;
    const word = X_BUTTON[locale][key];
    const labelText = n > 0 ? (locale === 'en' ? `${n} ${X_WORDS.en[key][1].replace(/^./, c => c.toUpperCase())}. ${word}` : `${n} ${X_WORDS.zh_hant[key][0]}。${word}`) : word;
    return `<div><button role="button" data-testid="${testid}" aria-label="${esc(labelText)}">${n > 0 ? `<span>${esc(rounded(n, locale))}</span>` : ''}</button></div>`;
  };
  const views = metrics.views ?? 0;
  const viewsLabel = locale === 'en' ? `${views} views. View post analytics` : `${views} 次觀看。查看貼文分析`;
  return `<div role="group"${metrics.noGroupLabel ? '' : ` aria-label="${esc(xGroupLabel(metrics, locale))}"`} id="action-bar-${post.id}">
${button('replies', 'reply')}${button('reposts', 'retweet')}${button('likes', 'like')}
<div><a href="/${post.author}/status/${post.id}/analytics" aria-label="${esc(viewsLabel)}"><span>${esc(rounded(views, locale))}</span></a></div>
${button('bookmarks', 'bookmark')}</div>`;
}

function xArticle(post: FixturePost, metrics: FixtureMetrics | undefined) {
  return `<article data-testid="tweet" tabindex="-1">
<div data-testid="User-Name"><a href="/${post.author}">Fixture ${esc(post.author)}</a> <span>@${esc(post.author)}</span></div>
<div data-testid="tweetText" lang="en">${esc(post.text)}</div>
<a href="/${post.author}/status/${post.id}"><time datetime="${post.created_at}">${post.created_at}</time></a>
${metrics ? `<span>${esc(rounded(metrics.views ?? 0, metrics.locale))} Views</span>${xActionBar(post, metrics)}` : ''}</article>`;
}

/** The status page of one post with its counts; a reply by another account carries its own (different) counts. */
export function xMetricsStatus(viewer: string, post: FixturePost, wall: PostWall) {
  const metrics = post.metrics;
  const reply: FixturePost = { platform: 'x', id: '1900000000000000099', author: 'someone_else', text: metrics?.replyText ?? 'Nice lure! 我也想要', media_sha256: null,
    created_at: post.created_at, job_hint: null };
  const replyMetrics: FixtureMetrics = { replies: 1, reposts: 0, likes: 777, bookmarks: 0, views: 9999, locale: metrics?.locale };
  const nav = wall === 'login' ? '<header role="banner"><a href="/i/flow/login">Sign in</a></header>'
    : `<header role="banner"><nav aria-label="Primary"><a data-testid="AppTabBar_Profile_Link" href="/${viewer}" aria-label="Profile">Profile</a></nav></header>`;
  return shell(`${post.author} on X`, `${nav}<main>${xArticle(post, metrics)}
<article data-testid="tweet"><div data-testid="User-Name"><a href="/someone_else">Someone</a> <span>@someone_else</span></div>
<div>Replying to <a href="/${post.author}">@${esc(post.author)}</a></div>${xArticle(reply, replyMetrics).replace(/^<article[^>]*>|<\/article>$/g, '')}</article></main>
${wall === 'login' ? '<div class="wall" data-testid="BottomBar"><p>Don’t miss what’s happening</p><a data-testid="loginButton" href="/i/flow/login">Log in</a></div>' : ''}
${wall === 'captcha' ? '<div class="overlay" id="arkose-overlay"><iframe id="arkose_iframe" title="Verification" src="/x/__challenge/arkoselabs.com/fc"></iframe></div>' : ''}`);
}

// ---------- TikTok ----------

/** A video page: its own action buttons, then comments (other people's names and like counts) and more videos. */
export function ttMetricsVideo(handle: string, post: FixturePost | null, wall: PostWall) {
  if (!post) return shell('TikTok', '<main><h1>Video currently unavailable</h1><p>Find more videos on TikTok.</p></main>');
  const metrics = post.metrics ?? {};
  const locale = metrics.locale ?? 'en';
  const n = (key: keyof FixtureMetrics) => rounded(Number(metrics[key] ?? 0), locale);
  // English pages use collect-count; the zh-Hant variant mimics the favourites button whose count is undefined-count.
  const saves = locale === 'en' ? `<button aria-label="Add to Favorites"><strong data-e2e="collect-count">${esc(n('saves'))}</strong></button>`
    : `<button aria-label="收藏"><strong data-e2e="undefined-count">${esc(n('saves'))}</strong></button>`;
  const own = metrics.plays !== undefined
    ? `<a href="/@${handle}/video/${post.id}" class="tile"><strong data-e2e="video-views">${esc(n('plays'))}</strong></a>` : '';
  return shell(`${post.text} | TikTok`, `<header>${wall === 'login'
    ? '<a data-e2e="top-login-button" href="/login">Log in</a><div id="loginContainer" role="dialog"><h2>Log in to TikTok</h2></div>'
    : `<a data-e2e="nav-profile" href="/@${handle}">@${esc(handle)}</a>`}</header>
<main><div data-e2e="browse-video"><video muted></video></div>
<a data-e2e="video-author-uniqueid" href="/@${handle}">${esc(handle)}</a><div data-e2e="video-desc">${esc(post.text)}</div>
<div class="actions">
<button aria-label="Like video"><strong data-e2e="like-count">${esc(n('likes'))}</strong></button>
<button aria-label="Read or add comments"><strong data-e2e="comment-count">${esc(n('comments'))}</strong></button>
${saves}
<button aria-label="Share video"><strong data-e2e="share-count">${esc(n('shares'))}</strong></button>
</div>
<section aria-label="Comments"><div data-e2e="comment-level-1"><span data-e2e="comment-username-1">lure_fan_42</span><p>${esc(metrics.replyText ?? 'Where can I buy this?')}</p>
<span data-e2e="comment-like-count">987</span></div></section>
<aside aria-label="Creator videos"><a href="/@${handle}/video/7399999999999999999" class="tile"><strong data-e2e="video-views">88.8K</strong></a>${own}</aside>
</main>${wall === 'captcha' ? '<div id="captcha_container" class="overlay"><p>Drag the slider</p></div>' : ''}`);
}
