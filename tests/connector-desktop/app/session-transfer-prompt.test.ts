// E57: the source machine's local confirmation names the account, the target machine and the domains, shows the safety code,
// says the hub cannot read the data and that the platform may ask to verify; only 「複製」 answers yes, and a cancelled or
// expired transfer closes the dialog.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askTransfer, transferPromptCopy } from '../../../apps/connector-desktop/src/app/transfer-prompt.ts';

const prompt = {
  transfer_id: 'tr-1', provider: 'x' as const, channel_label: 'X @lurelab_x', source: 'Win-A', target: 'Mac-B', domains: ['x.com', 'twitter.com'],
  safety_code: '482 913', expires_at: '2026-11-29T10:10:00.000Z', own_chrome: true,
};

test('the dialog names the account, the target machine, the domains and the safety code', () => {
  const copy = transferPromptCopy(prompt, Date.parse('2026-11-29T10:01:00.000Z'));
  assert.equal(copy.message, '要把 X @lurelab_x 的登入從這台電腦複製到 Mac-B 嗎？');
  for (const text of ['帳號：X @lurelab_x', '複製到：Mac-B', 'x.com、twitter.com', '其他網站一律不碰', '安全碼：482 913', '中樞看不到內容',
    'X 可能會發現登入換到另一台裝置並要你再驗證一次，這是正常的', '9 分鐘後失效', '從這個 Chrome 複製', 'Safety code 482 913']) {
    assert.ok(copy.detail.includes(text), text);
  }
  assert.deepEqual(copy.buttons, ['不要 / No', '複製到 Mac-B / Copy']);
  assert.ok(!transferPromptCopy({ ...prompt, own_chrome: false }).detail.includes('從這個 Chrome 複製'), 'the Chrome page step only in own-Chrome mode');
});

test('only 「複製」 is a yes; No is the default and the cancel answer; an aborted signal closes it as No', async () => {
  const shown: Record<string, unknown>[] = [];
  const dialog = (response: number) => ({ showMessageBox: async (_window: unknown, options: Record<string, unknown>) => { shown.push(options); return { response }; } });
  const window = { show() {}, focus() {} };
  assert.equal(await askTransfer(dialog(1), window, prompt, new AbortController().signal), true);
  assert.equal(await askTransfer(dialog(0), window, prompt, new AbortController().signal), false);
  assert.equal(shown[0].defaultId, 0);
  assert.equal(shown[0].cancelId, 0);
  const abort = new AbortController();
  abort.abort();
  assert.equal(await askTransfer(dialog(1), window, prompt, abort.signal), false);
  assert.equal(shown[2].signal, abort.signal, 'the signal is handed to Electron so it can close the box');
});
