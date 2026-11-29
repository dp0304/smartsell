// E57: the local confirmation on the source machine before a platform sign-in leaves it. It names the account, the target
// machine and the cookie domains, shows the safety code the target machine shows too, and is answered only here (the web
// and the hub cannot answer it). The dialog closes on its own when the transfer is cancelled or expires.
import type { TransferPrompt } from '../session-transfer/agent.ts';

export interface TransferPromptCopy { message: string; detail: string; buttons: [string, string] }

export function transferPromptCopy(prompt: TransferPrompt & { own_chrome: boolean }, now = Date.now()): TransferPromptCopy {
  const platform = prompt.provider === 'x' ? 'X' : 'TikTok';
  const until = new Date(prompt.expires_at);
  const minutes = Math.max(1, Math.round((until.getTime() - now) / 60_000));
  const domains = prompt.domains.join('、');
  return {
    message: `要把 ${prompt.channel_label} 的登入從這台電腦複製到 ${prompt.target} 嗎？`,
    detail: [
      `帳號：${prompt.channel_label}`,
      `從：${prompt.source}（這台）　複製到：${prompt.target}`,
      `只複製這些網域的 Cookie：${domains}。其他網站一律不碰。`,
      `安全碼：${prompt.safety_code}。看得到 ${prompt.target} 的 SmartSell Worker 時，確認那裡顯示的一樣；不一樣就按「不要」。`,
      '',
      ...(prompt.own_chrome ? ['按「複製」後 Chrome 會開一頁 SmartSell 的頁面：在登入這個帳號的 Chrome 設定檔按「從這個 Chrome 複製」，Chrome 會再問一次權限。'] : []),
      `資料會加密給 ${prompt.target}，中樞看不到內容。${platform} 可能會發現登入換到另一台裝置並要你再驗證一次，這是正常的。`,
      `這個要求 ${minutes} 分鐘後失效。`,
      '',
      `Copy the ${prompt.channel_label} sign-in from this computer to ${prompt.target}? Only cookies of ${prompt.domains.join(', ')} are copied, encrypted for ${prompt.target}. `
        + `Safety code ${prompt.safety_code} — it must match the one ${prompt.target} shows. ${platform} may ask you to verify the new device; that is expected.`,
    ].join('\n'),
    buttons: ['不要 / No', `複製到 ${prompt.target} / Copy`],
  };
}

type Dialog = { showMessageBox(window: unknown, options: Record<string, unknown>): Promise<{ response: number }> };

/** Shows the dialog over the App window; resolves true only for 「複製」. An aborted signal closes it (as 「不要」). */
export async function askTransfer(dialog: Dialog, window: { show(): void; focus(): void } | null, prompt: TransferPrompt & { own_chrome: boolean }, signal: AbortSignal) {
  window?.show();
  window?.focus();
  const copy = transferPromptCopy(prompt);
  const { response } = await dialog.showMessageBox(window, {
    type: 'question', buttons: copy.buttons, defaultId: 0, cancelId: 0, noLink: true, message: copy.message, detail: copy.detail, signal,
  });
  return !signal.aborted && response === 1;
}
