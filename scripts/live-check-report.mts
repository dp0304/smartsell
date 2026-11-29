// pnpm live-check (phase1-design E51): verdicts and the two report files. Pure functions, no IO; scripts/live-check.mts
// collects the data from the hub and writes the files.
//
// A channel is PASS_VERIFIED only with evidence for every point: the dry run finished, nothing past the Post click was ever
// recorded, every step used its primary selector, the media upload finished, the caption read back equals what was sent,
// the discarded draft is gone from the page, and every screenshot reached this machine. Anything else is NEEDS_ATTENTION
// (a person must act or look), FAIL (SmartSell could not walk the flow) or SKIPPED (not checked, with the reason).

export const REPORT_SCHEMA = 'smartsell.live-check.v1';
export type Verdict = 'PASS_VERIFIED' | 'NEEDS_ATTENTION' | 'FAIL' | 'SKIPPED';
export const VERDICTS: readonly Verdict[] = ['PASS_VERIFIED', 'NEEDS_ATTENTION', 'FAIL', 'SKIPPED'];
export const VERDICT_TEXT: Record<Verdict, [string, string]> = {
  PASS_VERIFIED: ['通過（有證據）', 'Passed, verified'],
  NEEDS_ATTENTION: ['要你處理', 'Needs attention'],
  FAIL: ['失敗', 'Failed'],
  SKIPPED: ['略過', 'Skipped'],
};
export const EXIT = { ok: 0, attention: 1, setup: 2 } as const;

/** The step whose match says the platform finished taking the video. */
export const UPLOAD_STEPS: Record<string, string> = { x: 'x.upload_done', tiktok: 'tt.uploaded' };

/** Blockers a person resolves (sign in, solve a challenge, look at a platform message, open Chrome). */
const OWNER_BLOCKERS = new Set(['captcha', 'two_factor', 'login_expired', 'identity_mismatch', 'risk_prompt', 'confirm_dialog', 'platform_error',
  'chrome_unavailable', 'profile_in_use', 'machine_paused', 'owner_stopped']);

export interface Reason { code: string; message: string }
export interface TraceStep { step: string; ms: number; matched: 'primary' | 'fallback' | 'none' }
export interface Screenshot { label: string; sha256: string; file: string | null; bytes: number; error?: string }

/** What the hub's GET /hub/dry-runs/:id returned (the fields live-check reads). */
export interface DryRunView {
  job_id: string; status: string; terminal: boolean; caption_sent: string; post_clicked: boolean;
  driver: { provider?: string; version?: string } | null;
  started_at: string | null; finished_at: string | null; created_at: string;
  blocker: { code: string; phase: string; message: string; step: string | null; url: string | null; resumable_by: string } | null;
  failure: { code?: string; message?: string | null } | null;
  trace: TraceStep[];
  diagnostics: { caption?: { expected: string; readback: string | null; matches: boolean };
    discard?: { confirmed: boolean; marker_visible: boolean | null; media_attached: boolean; evidence_sha256: string | null } } | null;
  evidence: { file_id: string; sha256: string; label: string; bytes: number }[];
  evidence_missing: string[];
}

export interface ChannelInput {
  channel_id: string; provider: string; handle: string | null; label: string;
  machine: { id: string; name: string; online: boolean; app_version?: string | null; driver_config_version?: string | null } | null;
  login: string;
  skip?: Reason | null;
  /** The dry run could not be started (hub refused); the hub's code and message. */
  start_error?: Reason & { status: number } | null;
  dry_run?: DryRunView | null;
  /** The wait ended before the dry run did (timeout or Ctrl-C). */
  wait_ended?: 'timeout' | 'interrupted' | null;
  timeout_min?: number;
  screenshots?: Screenshot[];
}

export interface ChannelResult {
  channel_id: string; provider: string; handle: string | null; label: string;
  machine: ChannelInput['machine'];
  verdict: Verdict; reasons: Reason[];
  preflight: { login: string; skip: Reason | null };
  dry_run: null | {
    job_id: string; status: string; started_at: string | null; finished_at: string | null; duration_ms: number | null;
    driver: string | null; selectors_version: string | null; post_clicked: boolean;
    blocker: DryRunView['blocker']; failure: DryRunView['failure'];
    steps: (TraceStep & { fallback: boolean })[]; fallback_steps: string[]; missing_steps: string[];
    caption: { sent: string; expected: string | null; readback: string | null; matches: boolean | null };
    media_upload: { step: string | null; finished: boolean | null; matched: TraceStep['matched'] | null };
    discard: { confirmed: boolean; marker_visible: boolean | null; media_attached: boolean } | null;
    screenshots: Screenshot[]; screenshots_missing: string[];
  };
}

const reason = (code: string, message: string): Reason => ({ code, message });
const ms = (from: string | null, to: string | null) => from && to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to)) ? Math.max(0, Date.parse(to) - Date.parse(from)) : null;

/** One channel's verdict and its reasons (each reason says what happened and what to do). */
export function judgeChannel(input: ChannelInput): ChannelResult {
  const base = { channel_id: input.channel_id, provider: input.provider, handle: input.handle, label: input.label, machine: input.machine,
    preflight: { login: input.login, skip: input.skip ?? null } };
  const where = input.machine?.name ?? '那台機器';
  if (input.skip) return { ...base, verdict: 'SKIPPED', reasons: [input.skip], dry_run: null };
  if (input.start_error) {
    const { code, message } = input.start_error;
    if (code === 'MACHINE_BINDING_REQUIRED' || code === 'DRIVER_UNAVAILABLE') return { ...base, verdict: 'SKIPPED', reasons: [reason(code, message)], dry_run: null };
    const text = code === 'DRY_RUN_IN_PROGRESS' ? `${message}。等它結束（最多 30 分鐘）再執行一次 pnpm live-check。` : `中樞沒有開始試跑：${message}`;
    return { ...base, verdict: 'NEEDS_ATTENTION', reasons: [reason(code, text)], dry_run: null };
  }
  const run = input.dry_run;
  if (!run) return { ...base, verdict: 'FAIL', reasons: [reason('no_dry_run', '沒有取得試跑結果。請再執行一次；仍然失敗就把 report.json 交給開發端。')], dry_run: null };

  const reasons: { fail: Reason[]; attention: Reason[] } = { fail: [], attention: [] };
  const trace = Array.isArray(run.trace) ? run.trace : [];
  const steps = trace.map(step => ({ ...step, fallback: step.matched === 'fallback' }));
  const fallback = steps.filter(step => step.fallback).map(step => step.step);
  const missing = steps.filter(step => step.matched === 'none').map(step => step.step);
  const uploadStep = UPLOAD_STEPS[input.provider] ?? null;
  const upload = uploadStep ? [...trace].reverse().find(step => step.step === uploadStep) : undefined;
  const caption = run.diagnostics?.caption;
  const discard = run.diagnostics?.discard ?? null;
  const shots = input.screenshots ?? [];
  const downloaded = shots.filter(shot => shot.file && !shot.error);
  const shotProblems = [...run.evidence_missing, ...shots.filter(shot => !shot.file || shot.error).map(shot => shot.sha256)];

  // A dry run must never reach the Post click. If the hub recorded anything past it, that is the first thing to say.
  if (run.post_clicked) {
    reasons.fail.push(reason('post_clicked', `中樞記錄到這次試跑按了「發布」之後的事件。請立刻到 ${input.provider === 'x' ? 'X' : 'TikTok'} 確認有沒有發出，有就刪除，並把 report.json 交給開發端。`));
  }
  if (input.wait_ended === 'timeout' && !run.terminal && run.status !== 'needs_owner') {
    reasons.fail.push(reason('timeout', `${input.timeout_min ?? ''} 分鐘內沒有結果（目前狀態 ${run.status}）。確認 ${where} 開著、Worker 在線、Chrome 已連上，再執行一次。這次試跑不會發出。`));
  } else if (input.wait_ended === 'interrupted' && !run.terminal && run.status !== 'needs_owner') {
    reasons.attention.push(reason('interrupted', `檢查被中斷，試跑還在 ${where} 進行（目前狀態 ${run.status}），它會停在「發布」前。`));
  }
  if (run.blocker) {
    const b = run.blocker;
    const text = `${b.message}${b.step ? `（停在 ${b.step}）` : ''}`;
    if (OWNER_BLOCKERS.has(b.code)) reasons.attention.push(reason(b.code, text));
    else reasons.fail.push(reason(b.code, b.code === 'driver_outdated' ? `${text}。先看截圖與步驟，再請開發端更新 selectors.json；修好後執行 pnpm hub:update 再檢查一次。` : text));
    if (b.phase === 'before_submit' && !discard) {
      reasons.attention.push(reason('composer_left_open', `試跑停下時沒有捨棄草稿：到 ${where} 的 SmartSell Chrome 視窗看一下，關掉撰寫視窗並選「捨棄」，不要按「發布」。`));
    }
  }
  if (discard && !discard.confirmed) {
    const seen = [discard.marker_visible === true ? '還看得到試跑標記' : null, discard.media_attached ? '還有附加的影片' : null,
      discard.marker_visible === null ? '讀不到頁面文字' : null].filter(Boolean).join('、');
    reasons.attention.push(reason('discard_unconfirmed', `捨棄草稿後${seen}。到 ${where} 的 SmartSell Chrome 視窗確認撰寫視窗已關閉並捨棄，不要按「發布」。`));
  }
  if (run.status === 'failed' && !run.blocker) {
    reasons.fail.push(reason(run.failure?.code ?? 'failed', run.failure?.message || '試跑失敗，沒有發出。請看截圖與步驟。'));
  } else if (['missed', 'cancelled', 'superseded'].includes(run.status)) {
    reasons.fail.push(reason(run.status, `試跑沒有執行（${run.status}）。確認 ${where} 在線後再執行一次。`));
  }

  if (run.status === 'succeeded') {
    if (missing.length) reasons.fail.push(reason('step_missing', `這些步驟沒有找到頁面元素：${missing.join('、')}。`));
    if (fallback.length) reasons.attention.push(reason('fallback_selector', `這些步驟用了後備選擇器：${fallback.join('、')}。平台頁面可能改版，請把截圖與步驟交給開發端校準 selectors.json。`));
    if (!uploadStep || !upload) reasons.fail.push(reason('upload_unknown', '步驟裡找不到影片上傳完成的紀錄。'));
    else if (upload.matched === 'none') reasons.fail.push(reason('upload_unfinished', '影片上傳沒有完成。'));
    if (!run.diagnostics) {
      reasons.attention.push(reason('diagnostics_missing', `${where} 的 Worker 沒有回報文案讀回與捨棄檢查（版本較舊）。請更新那台機器的 SmartSell Worker 後再檢查。`));
    } else {
      if (!caption) reasons.attention.push(reason('caption_unread', '沒有讀回文案。'));
      else if (!caption.matches) reasons.fail.push(reason('caption_mismatch', `讀回的文案和送出的不一樣：讀到「${caption.readback ?? '（空）'}」。`));
      if (!discard) reasons.attention.push(reason('discard_unchecked', `沒有檢查草稿是否已捨棄。到 ${where} 的 SmartSell Chrome 視窗看一下撰寫視窗是否已關閉（不要按「發布」）。`));
    }
    if (!downloaded.length) reasons.attention.push(reason('no_screenshot', '沒有拿到任何截圖。'));
  }
  if (shotProblems.length) reasons.attention.push(reason('screenshot_missing', `有 ${shotProblems.length} 張截圖沒有下載到（Worker 可能還在上傳）。等一下再到網頁的帳號頁看試跑紀錄。`));

  const verdict: Verdict = reasons.fail.length ? 'FAIL' : reasons.attention.length || run.status !== 'succeeded' ? 'NEEDS_ATTENTION' : 'PASS_VERIFIED';
  const all = [...reasons.fail, ...reasons.attention];
  if (verdict === 'NEEDS_ATTENTION' && !all.length) all.push(reason(run.status, `試跑還沒結束（狀態 ${run.status}）。`));
  return {
    ...base, verdict, reasons: all,
    dry_run: {
      job_id: run.job_id, status: run.status, started_at: run.started_at, finished_at: run.finished_at, duration_ms: ms(run.started_at ?? run.created_at, run.finished_at),
      driver: run.driver?.version ?? null, selectors_version: input.machine?.driver_config_version ?? null, post_clicked: run.post_clicked,
      blocker: run.blocker, failure: run.failure, steps, fallback_steps: fallback, missing_steps: missing,
      caption: { sent: run.caption_sent, expected: caption?.expected ?? null, readback: caption?.readback ?? null, matches: caption ? caption.matches : null },
      media_upload: { step: uploadStep, finished: upload ? upload.matched !== 'none' : null, matched: upload?.matched ?? null },
      discard: discard ? { confirmed: discard.confirmed, marker_visible: discard.marker_visible, media_attached: discard.media_attached } : null,
      screenshots: shots, screenshots_missing: [...new Set(shotProblems)],
    },
  };
}

export interface RunInfo {
  run_id: string; marker: string; caption: string; hub: string; workspace_id: string; started_at: string; finished_at: string;
  tool: { version: string; git: string | null }; options: { channels: string[]; timeout_min: number; media_id: string | null };
  out_dir: string;
}

export function summarize(results: ChannelResult[]) {
  const counts = Object.fromEntries(VERDICTS.map(verdict => [verdict, results.filter(result => result.verdict === verdict).length])) as Record<Verdict, number>;
  return { ...counts, checked: results.length - counts.SKIPPED };
}

/** 0: every checked channel passed with evidence. 1: any needs attention or failed. 2: nothing could be checked. */
export function exitCodeFor(results: ChannelResult[]): 0 | 1 | 2 {
  const checked = results.filter(result => result.verdict !== 'SKIPPED');
  if (!checked.length) return EXIT.setup;
  return checked.every(result => result.verdict === 'PASS_VERIFIED') ? EXIT.ok : EXIT.attention;
}

export function buildReport(info: RunInfo, results: ChannelResult[]) {
  return {
    schema: REPORT_SCHEMA, run_id: info.run_id, marker: info.marker, caption: info.caption, hub: info.hub, workspace_id: info.workspace_id,
    started_at: info.started_at, finished_at: info.finished_at, tool: info.tool, options: info.options,
    summary: summarize(results), exit_code: exitCodeFor(results),
    never_posted: results.every(result => !result.dry_run?.post_clicked),
    channels: results,
  };
}
export type LiveCheckReport = ReturnType<typeof buildReport>;

// ---------- report.md (Traditional Chinese, for the owner) ----------

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const MATCHED: Record<string, string> = { primary: '主要', fallback: '**後備**', none: '**沒找到**' };
const ICON: Record<Verdict, string> = { PASS_VERIFIED: '✅', NEEDS_ATTENTION: '⚠️', FAIL: '❌', SKIPPED: '⏭️' };
const yesNo = (value: boolean | null | undefined, yes: string, no: string, unknown = '沒有資料') => value === true ? yes : value === false ? no : unknown;

function localTime(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-TW', { hour12: false }) : iso;
}

export function renderMarkdown(report: LiveCheckReport): string {
  const s = report.summary;
  const lines: string[] = [
    '# SmartSell 實機試跑檢查（live-check）', '',
    `- 執行編號：\`${report.run_id}\``,
    `- 中樞：${report.hub}`,
    `- 時間：${localTime(report.started_at)} – ${localTime(report.finished_at)}`,
    `- 結果：通過 ${s.PASS_VERIFIED}、要你處理 ${s.NEEDS_ATTENTION}、失敗 ${s.FAIL}、略過 ${s.SKIPPED}；結束碼 **${report.exit_code}**`,
    '',
    `> **這個檢查從不按「發布」。**每個帳號都在自己的機器上走一遍發文流程，停在「發布」前並捨棄草稿。文案裡的標記 \`${report.marker}\` 只出現在撰寫視窗，草稿捨棄後就不見了，不會出現在平台上。`,
    ...(report.never_posted ? [] : ['', '> ❌ **注意：有帳號記錄到「發布」之後的事件，請立刻照下方說明到平台確認。**']),
    ...(report.exit_code === EXIT.setup ? ['', '> 沒有任何帳號完成檢查（全部略過），所以這次不算通過。照下方的原因處理後再執行一次。'] : []),
    '', '## 總覽', '', '| 帳號 | 機器 | 結果 | 原因 |', '|---|---|---|---|',
  ];
  for (const channel of report.channels) {
    lines.push(`| ${cell(channel.label)} | ${cell(channel.machine?.name ?? '—')} | ${ICON[channel.verdict]} ${channel.verdict} ${VERDICT_TEXT[channel.verdict][0]} | ${cell(channel.reasons.map(item => item.message).join('；') || '—')} |`);
  }
  lines.push('', '結果的意思：**PASS_VERIFIED** 每一項都有證據；**NEEDS_ATTENTION** 要你處理或看一下；**FAIL** SmartSell 沒能走完流程；**SKIPPED** 沒有檢查（原因寫在旁邊）。');
  for (const channel of report.channels) {
    lines.push('', `## ${channel.label}（${channel.machine?.name ?? '沒有綁定機器'}）— ${channel.verdict} ${VERDICT_TEXT[channel.verdict][0]}`, '');
    if (channel.reasons.length) {
      lines.push('**要怎麼做：**', '');
      for (const item of channel.reasons) lines.push(`- \`${item.code}\`：${item.message}`);
      lines.push('');
    }
    const run = channel.dry_run;
    if (!run) { lines.push(`- 登入狀態：${channel.preflight.login}`); continue; }
    lines.push(
      `- 試跑工作：\`${run.job_id}\`，狀態 \`${run.status}\`${run.duration_ms !== null ? `，用時 ${Math.round(run.duration_ms / 1000)} 秒` : ''}`,
      `- Worker：${channel.machine?.app_version ?? '版本不明'}；驅動 ${run.driver ?? '不明'}；選擇器資料 ${run.selectors_version ?? '不明'}`,
      `- 有沒有按「發布」：${run.post_clicked ? '**有記錄（請立刻到平台確認）**' : '沒有（停在「發布」前）'}`,
      `- 文案讀回：${run.caption.matches === null ? '沒有資料' : run.caption.matches ? '一致' : '**不一致**'}（送出「${cell(run.caption.sent)}」${run.caption.readback !== null ? `，讀到「${cell(run.caption.readback)}」` : ''}）`,
      `- 影片上傳：${yesNo(run.media_upload.finished, '完成', '**沒有完成**')}${run.media_upload.step ? `（${run.media_upload.step}${run.media_upload.matched ? `，${MATCHED[run.media_upload.matched].replace(/\*/g, '')}選擇器` : ''}）` : ''}`,
      `- 草稿捨棄：${run.discard ? run.discard.confirmed ? '已確認（頁面上看不到標記，也沒有附加的影片）' : '**沒有確認**' : '沒有檢查'}`,
    );
    if (run.blocker) lines.push(`- 停下的原因：\`${run.blocker.code}\`（${run.blocker.phase}）${run.blocker.step ? `，步驟 \`${run.blocker.step}\`` : ''}：${run.blocker.message}`);
    const files = run.screenshots.filter(shot => shot.file);
    lines.push(`- 截圖：${files.length ? files.map(shot => `[${shot.label}](${shot.file})`).join('、') : '沒有'}${run.screenshots_missing.length ? `；${run.screenshots_missing.length} 張沒拿到` : ''}`);
    if (run.steps.length) {
      lines.push('', '| 步驟 | 用時 | 選擇器 |', '|---|---|---|');
      for (const step of run.steps) lines.push(`| \`${step.step}\` | ${step.ms} ms | ${MATCHED[step.matched] ?? step.matched} |`);
    }
  }
  lines.push('', '---', '', `機器可讀的同一份結果在 \`report.json\`（schema \`${REPORT_SCHEMA}\`）。回報問題時附上這個資料夾即可；裡面沒有密碼或權杖，但截圖可能有帳號畫面，分享前請先看過。`, '');
  return lines.join('\n');
}
