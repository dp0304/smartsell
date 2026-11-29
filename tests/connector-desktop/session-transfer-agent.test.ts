// E57 session transfer, one Worker's agent against a fake hub: what it reports when it cannot go on (a restart lost the
// one-time key, the target key is not signed by the target, the source has no session, the extension is outdated), and that a
// transfer the hub no longer lists (cancelled, expired) closes the owner's prompt and sends nothing more.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import type { SessionTransferStep, SessionTransferTask, TransferCookie } from '../../packages/contracts/src/index.ts';
import { TransferAgent, type TransferPrompt } from '../../apps/connector-desktop/src/session-transfer/agent.ts';
import { devicePublicKey, TargetKey } from '../../apps/connector-desktop/src/session-transfer/crypto.ts';
import { OwnChromeCookies, type CookieStore } from '../../apps/connector-desktop/src/session-transfer/stores.ts';
import { BridgeRequestError } from '../../apps/connector-desktop/src/browser-bridge/bridge.ts';
import { BrowserBindings } from '../../apps/connector-desktop/src/browser-bridge/launcher.ts';

const keys = () => { const { privateKey } = generateKeyPairSync('ed25519'); return { key: privateKey, public: devicePublicKey(privateKey) }; };
const winA = keys(), macB = keys(), stranger = keys();
const until = async (check: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };

function task(over: Partial<SessionTransferTask>): SessionTransferTask {
  return {
    transfer_id: 'tr-1', role: 'source', status: 'awaiting_source', provider: 'x', handle: 'lurelab_x', channel_label: 'X @lurelab_x', profile_key: 'ch-0123456789ab',
    source: { id: 'win-a', name: 'Win-A', public_key: winA.public }, target: { id: 'mac-b', name: 'Mac-B', public_key: macB.public },
    domains: ['x.com', 'twitter.com'], created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString(), target_key: null, ...over,
  };
}
function harness(role: 'source' | 'target', store: Partial<CookieStore> = {}, confirm?: (prompt: TransferPrompt, signal: AbortSignal) => Promise<boolean>) {
  const steps: SessionTransferStep[] = [];
  const prompts: TransferPrompt[] = [];
  const agent = new TransferAgent({
    workspaceId: 'ws-1', deviceId: role === 'source' ? 'win-a' : 'mac-b', deviceKey: role === 'source' ? winA.key : macB.key,
    hub: { sessionTransferStep: async body => { steps.push(body); return { transfer_id: body.transfer_id, status: 'awaiting_source' }; } },
    store: () => ({ read: async () => [], prepare: async () => {}, write: async () => 0, ...store }),
    confirm: confirm ?? (async prompt => { prompts.push(prompt); return true; }),
  });
  return { agent, steps, prompts };
}
const signedKey = (signer: { key: import('node:crypto').KeyObject }, base = task({})) => {
  const key = TargetKey.create({ workspace_id: 'ws-1', transfer_id: base.transfer_id, source_device_id: 'win-a', target_device_id: 'mac-b', provider: 'x', expires_at: base.expires_at });
  return { public_key: key.publicKey, signature: key.signature(signer.key) };
};

test('target: a Worker that restarted mid-transfer has no one-time key and says so', async () => {
  const { agent, steps } = harness('target');
  agent.update([task({ role: 'target', status: 'awaiting_source' })]);
  await until(() => steps.length > 0);
  assert.deepEqual(steps.map(step => step.step === 'failed' ? step.code : step.step), ['WORKER_RESTARTED']);
});

test('source: a target key not signed by the target machine is refused before the owner is even asked', async () => {
  const base = task({});
  const { agent, steps, prompts } = harness('source');
  agent.update([{ ...base, target_key: signedKey(stranger, base) }]);
  await until(() => steps.length > 0);
  assert.equal(prompts.length, 0);
  assert.deepEqual(steps.map(step => step.step === 'failed' ? step.code : step.step), ['BAD_TARGET_KEY']);
});

test('source: no sign-in cookies for the platform → NO_SESSION; other sites\' cookies never count', async () => {
  const base = task({});
  const google: TransferCookie = { name: 'SID', value: 'v', domain: '.google.com', host_only: false, path: '/', secure: true, http_only: true, same_site: 'lax', expires: null };
  const { agent, steps } = harness('source', { read: async () => [google] });
  agent.update([{ ...base, target_key: signedKey(macB, base) }]);
  await until(() => steps.some(step => step.step === 'failed'));
  const failed = steps.find(step => step.step === 'failed') as Extract<SessionTransferStep, { step: 'failed' }>;
  assert.equal(failed.code, 'NO_SESSION');
});

test('cancelled or expired on the hub: the open prompt closes and nothing more is sent', async () => {
  const base = task({});
  let aborted = false;
  const { agent, steps } = harness('source', {}, (_prompt, signal) => new Promise(resolve => signal.addEventListener('abort', () => { aborted = true; resolve(true); })));
  agent.update([{ ...base, target_key: signedKey(macB, base) }]);
  await new Promise(resolve => setTimeout(resolve, 20));
  agent.update([]);
  await until(() => aborted);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(steps, [], 'no seal, no failure report: the hub ended it');
  assert.deepEqual(agent.active, []);
});

test('own Chrome with the extension from before E57: the owner is told to reload it', async () => {
  const browser = { request: async (op: string) => { throw new BridgeRequestError(`Unknown operation ${op}`, op); } };
  const store = new OwnChromeCookies({ bridge: { browsers: () => [browser as never], browser: () => undefined, waitForBrowser: async () => browser as never, onChange: () => () => {} },
    bindings: new BrowserBindings('/nonexistent/bindings.json'), sleep: async () => {} });
  const base = task({});
  const { agent, steps } = harness('source', { read: (...args) => store.read(...args) });
  agent.update([{ ...base, target_key: signedKey(macB, base) }]);
  await until(() => steps.some(step => step.step === 'failed'));
  const failed = steps.find(step => step.step === 'failed') as Extract<SessionTransferStep, { step: 'failed' }>;
  assert.equal(failed.code, 'EXTENSION_OUTDATED');
  assert.match(failed.message, /重新載入/);
});
