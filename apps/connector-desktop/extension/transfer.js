// E57: the extension's own page for the moments SmartSell needs a permission from the owner (Chrome only grants optional
// permissions inside a user gesture on an extension page). It never reads cookies itself: the service worker does, after the
// owner pressed the button here and Chrome granted the permission.
const params = new URLSearchParams(location.search);
const mode = params.get('mode');
const transferId = params.get('t') ?? '';
const platform = params.get('p') === 'tiktok' ? 'TikTok' : 'X';
const handle = params.get('h');
const account = handle ? `${platform} @${handle}` : platform;
const machine = params.get('m') ?? '';
const domains = (params.get('d') ?? '').split(',').filter(Boolean);
const origins = (params.get('o') ?? '').split(' ').filter(Boolean);
const $ = id => document.getElementById(id);

function show(text, tone) { $('result').textContent = text; $('result').className = tone ?? ''; }

if (mode === 'export') {
  $('title').textContent = '從這個 Chrome 複製登入？ / Copy the sign-in from this Chrome?';
  $('what').textContent = `你在 SmartSell Worker 確認了：把 ${account} 的登入從這台電腦的 Chrome 複製到 ${machine}。如果這個 Chrome 設定檔登入的是 ${account}，按下面的按鈕；不是的話按「不要」或關掉這頁。`
    + ` / You confirmed in the SmartSell Worker: copy the ${account} sign-in from this computer's Chrome to ${machine}. If this Chrome profile is signed in to ${account}, press the button below; otherwise press No or close this page.`;
  $('allow').textContent = '從這個 Chrome 複製 / Copy from this Chrome';
  $('note').textContent = 'Chrome 會問你是否允許 SmartSell Worker 讀取這些網站的 Cookie，按「允許」。讀完後 SmartSell 會把權限還回去。資料會加密給目標機器，中樞看不到內容。'
    + ' / Chrome asks whether SmartSell Worker may read these sites\' cookies; press Allow. SmartSell gives the permission back right after reading. The data is encrypted for the target machine; the hub cannot read it.';
} else if (mode === 'import') {
  $('title').textContent = '允許把登入寫入這個 Chrome？ / Allow storing a sign-in in this Chrome?';
  $('what').textContent = `SmartSell 要把 ${account} 的登入從 ${machine} 複製到這個 Chrome，需要你允許 SmartSell Worker 寫入這些網站的 Cookie。`
    + ` / SmartSell is copying the ${account} sign-in from ${machine} into this Chrome and needs your permission to store these sites' cookies.`;
  $('allow').textContent = '允許 / Allow';
  $('note').textContent = `${platform} 可能會發現登入換到另一台裝置並要你再驗證一次，這是正常的。 / ${platform} may notice the sign-in moved to another device and ask you to verify; that is expected.`;
  $('keep-row').hidden = false;
} else {
  $('title').textContent = 'SmartSell Worker';
  $('what').textContent = '這個連結已經失效。 / This link is no longer valid.';
  $('allow').hidden = true;
}
$('domains').textContent = domains.length ? `只限這些網域 / Only these domains: ${domains.join('、')}` : '';

async function answer(type, extra = {}) {
  await chrome.runtime.sendMessage({ type, transfer_id: transferId, ...extra });
}

$('allow').addEventListener('click', async () => {
  $('allow').disabled = true;
  let granted = false;
  try { granted = await chrome.permissions.request({ permissions: ['cookies'], origins }); }
  catch (error) { show(`Chrome 沒有給權限：${error?.message ?? error} / Chrome did not grant the permission.`, 'warn'); }
  if (!granted) {
    await answer('transfer-declined').catch(() => {});
    show('沒有給權限，SmartSell 沒有讀取或寫入任何 Cookie。可以關閉這頁。 / Not allowed; SmartSell read or stored no cookie. You can close this page.', 'warn');
    return;
  }
  await answer('transfer-approved', { keep: $('keep').checked }).catch(() => {});
  show('好了，已交給 SmartSell Worker。這頁會自動關閉。 / Done, handed to the SmartSell Worker. This page closes by itself.', 'ok');
  setTimeout(() => window.close(), 2500);
});
$('deny').addEventListener('click', async () => {
  await answer('transfer-declined').catch(() => {});
  show('沒有複製任何資料。可以關閉這頁。 / Nothing was copied. You can close this page.');
  setTimeout(() => window.close(), 1500);
});
