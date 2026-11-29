// Fixture comment pages (phase1-design E56): X conversation pages (the post, its replies, the inline reply box) and TikTok
// video pages (a comment panel with replies, a Reply link per comment, the comment box). They mimic the structure the
// comment drivers rely on; the selectors themselves are unverified on the real sites. Loopback only.

export type CommentScenario = 'ok' | 'login_wall' | 'captcha' | 'reply_refused' | 'reply_no_confirm' | 'reply_rate_limited' | 'replies_restricted' | 'panel_open';
export const COMMENT_SCENARIOS: readonly CommentScenario[] = ['ok', 'login_wall', 'captcha', 'reply_refused', 'reply_no_confirm', 'reply_rate_limited', 'replies_restricted', 'panel_open'];

export interface FixtureComment {
  platform: 'x' | 'tiktok'; id: string; post_id: string; parent_id: string; author: string; name: string; text: string; created_at: string; hidden?: boolean;
}

const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const page = (title: string, body: string, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:sans-serif;margin:0}header{padding:8px;border-bottom:1px solid #ccc}main{padding:12px;max-width:640px}
article{border-bottom:1px solid #eee;padding:8px}[contenteditable]{min-height:40px;border:1px solid #aaa;padding:6px;white-space:pre-wrap}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50}.overlay iframe{width:300px;height:200px;margin:80px auto;display:block;background:#fff}
[data-testid=toast]{position:fixed;bottom:16px;left:16px;background:#1d9bf0;color:#fff;padding:8px;z-index:60}
.css-a1-DivCommentItemContainer{padding:6px 0;border-bottom:1px solid #eee}.css-b2-DivReplyContainer{margin-left:32px}
[role=button]{cursor:pointer;margin-left:8px;color:#555}.spacer{height:400px}</style></head><body>${body}<script>${script}</script></body></html>`;

// ---------- X ----------

export interface XArticle { id: string; author: string; name: string; text: string; created_at: string; replying_to: string | null }

function xArticle(item: XArticle) {
  return `<article data-testid="tweet">
<div data-testid="User-Name"><a href="/${esc(item.author)}">${esc(item.name)}</a> <span>@${esc(item.author)}</span></div>
${item.replying_to ? `<div class="replying">Replying to <a href="/${esc(item.replying_to)}">@${esc(item.replying_to)}</a></div>` : ''}
<div data-testid="tweetText" lang="en">${esc(item.text)}</div>
<a href="/${esc(item.author)}/status/${item.id}"><time datetime="${item.created_at}">${item.created_at}</time></a></article>`;
}

/** /x/:handle/status/:id — the focal post or reply, then its replies (and their replies), then the inline reply box. */
export function xConversation(viewer: string | null, focal: XArticle, replies: XArticle[], scenario: CommentScenario) {
  const navigation = viewer ? `<header role="banner"><nav aria-label="Primary"><a data-testid="AppTabBar_Home_Link" href="/home">Home</a>
<a data-testid="AppTabBar_Profile_Link" href="/${esc(viewer)}" aria-label="Profile">Profile</a></nav></header>`
    : `<header role="banner"><div>Don’t miss what’s happening</div><a data-testid="loginButton" href="/x/i/flow/login">Log in</a></header>`;
  const composer = scenario === 'replies_restricted'
    ? '<div class="who">Who can reply? Accounts @fixture_x mentioned can reply.</div>'
    : `<div id="reply-area"><div data-testid="tweetTextarea_0" role="textbox" contenteditable="true" aria-label="Post your reply" id="reply-text"></div>
<button data-testid="tweetButtonInline" role="button" aria-disabled="true" id="reply-btn">Reply</button></div>`;
  const captcha = scenario === 'captcha' ? '<div class="overlay" id="arkose-overlay"><iframe id="arkose_iframe" title="Verification" src="/x/__challenge/arkoselabs.com/fc"></iframe></div>' : '';
  return page(`${focal.author} on X`, `${navigation}<main>${xArticle(focal)}${viewer ? composer : ''}<section aria-label="Timeline: Conversation" id="replies">
${replies.map(xArticle).join('')}</section><div class="spacer"></div></main>${captcha}`, viewer ? `
const box = document.getElementById('reply-text'), button = document.getElementById('reply-btn');
if (box && button) {
  box.addEventListener('input', () => button.setAttribute('aria-disabled', box.innerText.trim() ? 'false' : 'true'));
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    const text = box.innerText.replace(/\\u00a0/g, ' ').trim();
    const response = await fetch('/x/i/api/graphql/abc/CreateTweet', { method: 'POST', body: JSON.stringify({ text, in_reply_to: ${JSON.stringify(focal.id)} }) });
    const body = await response.json();
    const id = body?.data?.create_tweet?.tweet_results?.result?.rest_id;
    const alert = document.createElement('div');
    if (id) {
      box.textContent = '';
      alert.setAttribute('data-testid', 'toast'); alert.setAttribute('role', 'alert');
      alert.innerHTML = 'Your post was sent. <a href="/${esc(viewer)}/status/' + id + '">View</a>';
    } else if (Array.isArray(body.errors) && body.errors.some(error => error.code === 185)) {
      alert.setAttribute('role', 'alert'); alert.textContent = 'You are over the daily limit for sending posts.';
    } else if (Array.isArray(body.errors)) {
      alert.setAttribute('role', 'alert'); alert.textContent = 'Your reply could not be sent.';
    } else return;
    document.body.appendChild(alert);
  });
}` : '');
}

export function xCommentsLogin() {
  return page('Log in to X / X', `<main><h1>Sign in to X</h1><button type="button" data-testid="loginButton">Next</button></main>`);
}

// ---------- TikTok ----------

function ttReply(item: FixtureComment) {
  return `<div class="css-c3-DivCommentContentContainer"><a href="/@${esc(item.author)}"><span data-e2e="comment-username-2">${esc(item.name)}</span></a>
<span data-e2e="comment-level-2">${esc(item.text)}</span> <span data-e2e="comment-time-2">1h</span> <span data-e2e="comment-reply-2" role="button" data-reply="${item.parent_id}">Reply</span></div>`;
}

function ttItem(item: FixtureComment, replies: FixtureComment[]) {
  return `<div class="css-a1-DivCommentItemContainer" data-id="${item.id}"><div class="css-c3-DivCommentContentContainer">
<a href="/@${esc(item.author)}"><span data-e2e="comment-username-1">${esc(item.name)}</span></a>
<p><span data-e2e="comment-level-1">${esc(item.text)}</span></p><span data-e2e="comment-time-1">2h ago</span>
<span data-e2e="comment-reply-1" role="button" data-reply="${item.id}">Reply</span></div>
<div class="css-b2-DivReplyContainer" id="replies-${item.id}">${replies.map(ttReply).join('')}</div></div>`;
}

/** /tiktok/@:handle/video/:id — the video with a comment panel (closed until the comment icon is pressed, unless panel_open). */
export function ttVideo(viewer: string, video: { id: string; author: string; text: string }, comments: FixtureComment[], scenario: CommentScenario) {
  const top = comments.filter(item => item.parent_id === video.id);
  const items = top.map(item => ttItem(item, comments.filter(reply => reply.parent_id === item.id))).join('');
  const captcha = scenario === 'captcha' ? '<div class="overlay"><div id="captcha_container">Drag the slider to fit the puzzle</div></div>' : '';
  return page(`${video.author} | TikTok`, `<header><nav><a data-e2e="nav-profile" href="/@${esc(viewer)}">Profile</a></nav></header>
<main><div data-e2e="video-desc">${esc(video.text)}</div><button data-e2e="comment-icon" id="toggle" type="button">Comments ${top.length}</button>
<section id="panel"${scenario === 'panel_open' ? '' : ' hidden'}>
<div id="list">${items || '<p id="empty">Be the first to comment!</p>'}</div><div class="spacer"></div>
<div data-e2e="comment-input"><div contenteditable="true" role="textbox" id="input" aria-label="Add comment..."></div></div>
<div data-e2e="comment-post" role="button" aria-disabled="true" id="post">Post</div></section></main>${captcha}`, `
const panel = document.getElementById('panel'), input = document.getElementById('input'), post = document.getElementById('post');
let replyTo = null;
document.getElementById('toggle').addEventListener('click', () => { panel.hidden = false; });
document.getElementById('list').addEventListener('click', event => {
  const target = event.target.closest('[data-reply]');
  if (!target) return;
  replyTo = target.getAttribute('data-reply');
  input.setAttribute('aria-label', 'Reply to ' + (target.closest('.css-a1-DivCommentItemContainer')?.querySelector('[data-e2e="comment-username-1"]')?.textContent ?? ''));
  input.focus();
});
input.addEventListener('input', () => post.setAttribute('aria-disabled', input.innerText.trim() ? 'false' : 'true'));
post.addEventListener('click', async () => {
  if (post.getAttribute('aria-disabled') === 'true') return;
  post.setAttribute('aria-disabled', 'true');
  const text = input.innerText.replace(/\\u00a0/g, ' ').trim();
  const response = await fetch('/tiktok/api/comment/publish/', { method: 'POST', body: JSON.stringify({ text, video_id: ${JSON.stringify(video.id)}, reply_to: replyTo }) });
  const body = await response.json();
  const notice = document.createElement('div');
  if (body.status_code === 0 && body.comment && !body.hidden) {
    input.textContent = '';
    const host = document.getElementById('replies-' + (replyTo ?? ''));
    const row = document.createElement('div');
    row.className = 'css-c3-DivCommentContentContainer';
    row.innerHTML = '<a href="/@' + body.comment.author + '"><span data-e2e="comment-username-2">' + body.comment.name + '</span></a> <span data-e2e="comment-level-2"></span> <span data-e2e="comment-time-2">just now</span>';
    row.querySelector('[data-e2e="comment-level-2"]').textContent = body.comment.text;
    host?.appendChild(row);
    return;
  }
  if (body.status_code === 0) return;
  notice.setAttribute('role', 'alert');
  notice.textContent = body.status_code === 2470 ? 'You’re commenting too fast. Take a break.' : 'Couldn’t post comment. Try again.';
  document.body.appendChild(notice);
});`);
}

export function ttCommentsLogin() {
  return page('Log in | TikTok', '<main><h1>Log in to TikTok</h1><button>Use phone / email / username</button></main>');
}
