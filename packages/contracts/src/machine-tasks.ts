// E57: two owner-only features between the hub and a machine's Worker, delivered on one signed long poll
// (POST /api/v1/device/machine-tasks/next):
//
// - Session transfer: copy a platform sign-in (only that platform's cookies) from one of the owner's paired machines to
//   the machine the channel is bound to, end-to-end encrypted to the target Worker; the hub only relays ciphertext.
// - Machine proxy: one proxy per machine for platform traffic only (PAC in the owner's Chrome, launch flags for dedicated
//   profiles). The password lives only in the Worker's vault; the web can set it but never read it.
//
// Neither is available to an Agent (HUMAN_ONLY) and neither changes how the browser identifies itself.
import type { DriverProvider } from './phase1.js';

// ---------- Session transfer ----------

/** A transfer must finish within 10 minutes of the owner starting it; then it is expired and can never be used. */
export const SESSION_TRANSFER_TTL_MS = 10 * 60_000;
/** Largest sealed payload the hub relays (a platform's cookies are a few KB). */
export const SESSION_TRANSFER_MAX_SEALED_BYTES = 256 * 1024;
export const SESSION_TRANSFER_MAX_COOKIES = 300;
export const SESSION_TRANSFER_ALG = 'X25519-HKDF-SHA256-AES-256-GCM' as const;

/**
 * The only cookie domains copied for each platform: a cookie whose domain is one of these, or a subdomain of one.
 * Never anything else. TikTok's web sign-in (sessionid, sid_tt, sid_guard, uid_tt, ttwid, tt_csrf_token, msToken…) lives
 * on .tiktok.com; its API and CDN hosts (tiktokv.com, tiktokcdn.com…) hold no sign-in cookies, so they are not copied.
 */
export const SESSION_COOKIE_DOMAINS: Readonly<Record<DriverProvider, readonly string[]>> = {
  x: ['x.com', 'twitter.com'],
  tiktok: ['tiktok.com'],
};

/** Chrome host patterns of the cookie domains (the extension's optional_host_permissions must equal their union). */
export function sessionHostPatterns(provider: DriverProvider) {
  return SESSION_COOKIE_DOMAINS[provider].flatMap(domain => [`https://${domain}/*`, `https://*.${domain}/*`]);
}

const DOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** Whether a cookie's domain (with or without the leading dot) belongs to the platform's allowlist. */
export function cookieDomainAllowed(provider: DriverProvider, domain: unknown) {
  if (typeof domain !== 'string') return false;
  const bare = domain.trim().toLowerCase().replace(/^\./, '');
  if (!DOMAIN.test(bare)) return false;
  return (SESSION_COOKIE_DOMAINS[provider] ?? []).some(allowed => bare === allowed || bare.endsWith(`.${allowed}`));
}

export type SessionTransferStatus =
  | 'awaiting_target'    // the target Worker has not published its one-time key yet (or waits for the owner in its Chrome)
  | 'awaiting_source'    // the source Worker asks the owner to confirm, then reads and seals the cookies
  | 'sealed'             // ciphertext waits on the hub (memory only) for the target
  | 'importing'          // the target took the ciphertext (once) and writes the cookies
  | 'verifying'          // imported; the channel's check_login job runs on the target
  | 'completed' | 'session_rejected' | 'failed' | 'declined' | 'cancelled' | 'expired';
export const SESSION_TRANSFER_TERMINAL: readonly SessionTransferStatus[] = ['completed', 'session_rejected', 'failed', 'declined', 'cancelled', 'expired'];

/** What a side is waiting for, shown on the web so the owner knows where to click. */
export type SessionTransferWaiting = 'source_confirm' | 'source_chrome' | 'target_chrome';

export interface SessionTransferMachine { id: string; name: string }

/** One transfer as one of its two Workers sees it (machine-tasks poll). */
export interface SessionTransferTask {
  transfer_id: string; role: 'source' | 'target'; status: SessionTransferStatus;
  provider: DriverProvider; handle: string | null; channel_label: string;
  /** channel_settings.chrome_profile_key: the dedicated profile (profiles mode) or the own-Chrome binding key. */
  profile_key: string;
  source: SessionTransferMachine & { public_key: string };
  target: SessionTransferMachine & { public_key: string };
  domains: string[]; created_at: string; expires_at: string;
  /** The target's one-time X25519 key, signed with the target's device key (for the source). */
  target_key: { public_key: string; signature: string } | null;
}

/** A cookie as it travels inside the encrypted payload (chrome.cookies and CDP map onto it). */
export interface TransferCookie {
  name: string; value: string;
  /** As stored: `.x.com` for a domain cookie, `x.com` for a host-only cookie. */
  domain: string; host_only: boolean; path: string;
  secure: boolean; http_only: boolean; same_site: 'no_restriction' | 'lax' | 'strict' | 'unspecified';
  /** Unix seconds; null for a session cookie. */
  expires: number | null;
}
export interface SessionPayload { v: 1; transfer_id: string; provider: DriverProvider; exported_at: string; cookies: TransferCookie[] }

/** The ciphertext the source uploads; the signature is the source device's Ed25519 signature over the envelope. */
export interface SealedSession {
  v: 1; alg: typeof SESSION_TRANSFER_ALG;
  source_public_key: string; iv: string; ciphertext: string; tag: string; signature: string;
}

export type SessionTransferStep =
  | { transfer_id: string; step: 'key'; public_key: string; signature: string }
  | { transfer_id: string; step: 'waiting'; waiting: SessionTransferWaiting }
  | { transfer_id: string; step: 'declined' }
  | { transfer_id: string; step: 'seal'; sealed: SealedSession; cookies: number; domains: string[] }
  | { transfer_id: string; step: 'fetch' }
  | { transfer_id: string; step: 'imported'; cookies: number; domains: string[] }
  | { transfer_id: string; step: 'failed'; code: string; message: string };
export interface SessionTransferStepResponse { transfer_id: string; status: SessionTransferStatus; sealed?: SealedSession; source_public_key?: string }

/** Who and what one transfer is about; every signature and the AEAD binds to these. */
export interface SessionTransferBinding { workspace_id: string; transfer_id: string; source_device_id: string; target_device_id: string; provider: DriverProvider; expires_at: string }
const bound = (tag: string, b: SessionTransferBinding) => [tag, b.workspace_id, b.transfer_id, b.source_device_id, b.target_device_id, b.provider, b.expires_at];
/** Signed by the target's device key: "this one-time key is mine, for this transfer only". */
export const transferKeyStatement = (b: SessionTransferBinding, publicKey: string) => JSON.stringify([...bound('smartsell.session-transfer.key.v1', b), publicKey]);
/** Hashed (SHA-256) into the seal statement. */
export const sealedDigestInput = (sealed: Pick<SealedSession, 'source_public_key' | 'iv' | 'ciphertext' | 'tag'>) =>
  `${sealed.source_public_key}.${sealed.iv}.${sealed.ciphertext}.${sealed.tag}`;
/** Signed by the source's device key over the SHA-256 (hex) of sealedDigestInput. */
export const transferSealStatement = (b: SessionTransferBinding, digestHex: string) => JSON.stringify([...bound('smartsell.session-transfer.seal.v1', b), digestHex]);
/** Additional data of the AES-GCM payload. */
export const transferPayloadAad = (b: SessionTransferBinding) => JSON.stringify(bound('smartsell.session-transfer.payload.v1', b));
export const transferKdfInfo = (sourcePublicKey: string, targetPublicKey: string) => `smartsell.session-transfer.v1|${sourcePublicKey}|${targetPublicKey}`;

/** The web's view of one transfer (no cookie values, ever). */
export interface SessionTransferView {
  transfer_id: string; status: SessionTransferStatus; waiting: SessionTransferWaiting | null;
  channel: { id: string; provider: DriverProvider; handle: string | null };
  source: SessionTransferMachine; target: SessionTransferMachine; domains: string[];
  created_at: string; created_by: string | null; expires_at: string; finished_at: string | null;
  cookies: number | null; error: { code: string; message: string } | null;
  check: { task_id: string; login: string; checked_at: string | null } | null;
  /** zh-Hant, then English: what happened and what to do. */
  message: [string, string];
}

// ---------- Machine proxy ----------

export type ProxyScheme = 'http' | 'https' | 'socks5';
/** The non-secret part of a machine's proxy, kept on the hub. The password is only in that machine's vault. */
export interface MachineProxySettings {
  enabled: boolean; scheme: ProxyScheme; host: string; port: number; username: string | null;
  /** Increases with every change; the Worker reports which generation it applied. */
  generation: number; updated_at: string | null;
}
export const MACHINE_PROXY_OFF: MachineProxySettings = { enabled: false, scheme: 'http', host: '', port: 0, username: null, generation: 0, updated_at: null };

/**
 * The platform hosts (and their subdomains) that go through a machine's proxy. Everything else, including the hub on the
 * tailnet, goes DIRECT. Seen on x.com/login and www.tiktok.com/login, /tiktokstudio/upload (2026-11): X loads from
 * x.com, twimg.com (abs, pbs, video, ton) and t.co; TikTok from tiktok.com, tiktokv.com, tiktokcdn(-us/-eu).com and
 * ttwstatic.com, and uploads video to ByteDance storage hosts (byteoversea.com, ibytedtos.com, ibyteimg.com).
 */
export const PROXY_PLATFORM_HOSTS: readonly string[] = [
  'x.com', 'twitter.com', 'twimg.com', 't.co',
  'tiktok.com', 'tiktokv.com', 'tiktokv.us', 'tiktokw.us', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ttwstatic.com',
  'byteoversea.com', 'ibytedtos.com', 'ibyteimg.com', 'muscdn.com',
];

const PROXY_HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const PROXY_IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
/** A proxy host as the owner typed it: a host name, IPv4 or IPv6 literal (brackets optional); null for anything else. */
export function normaliseProxyHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let value = input.trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (PROXY_IPV4.test(value) || PROXY_HOSTNAME.test(value)) return value;
  if (/^[0-9a-f:]{2,39}$/.test(value) && value.includes(':') && value.split(':').length <= 8 && (value.match(/::/g) ?? []).length <= 1) return value;
  return null;
}
export const validProxyPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;

export type ProxyRoute = 'pac_direct' | 'pac_auth_provider' | 'local_forwarder';
export type ProxyErrorCode = 'proxy_unreachable' | 'proxy_auth_failed' | 'proxy_auth_required' | 'proxy_refused' | 'tls_failed' | 'timeout'
  | 'not_controllable' | 'needs_chrome_permission' | 'socks_auth_unsupported' | 'invalid_settings' | 'no_chrome';
export interface MachineProxyStatus {
  generation: number; applied: boolean; password_set: boolean; route: ProxyRoute | null;
  error: { code: ProxyErrorCode | string; message: string } | null; reported_at: string;
}
export interface ProxyTestResult {
  test_id: string; at: string; generation: number;
  results: { provider: DriverProvider; host: string; ok: boolean; code: ProxyErrorCode | 'ok'; message: string; ms: number }[];
}
/** What the Worker gets on its poll. `password` is present only while a password set on the web waits for delivery. */
export interface MachineProxyTask {
  settings: MachineProxySettings;
  password?: { generation: number; value: string | null };
  test?: { test_id: string };
}
/** The Worker's report. It never contains the password. */
export interface MachineProxyReport {
  status?: Omit<MachineProxyStatus, 'reported_at'>;
  /** The password generation the Worker stored in its vault (the hub then forgets it). */
  password_ack?: number;
  test?: ProxyTestResult;
  /** The owner changed the settings in the Worker App (the password stays in that machine's vault). */
  local_update?: Pick<MachineProxySettings, 'enabled' | 'scheme' | 'host' | 'port' | 'username'> & { password_set: boolean };
}

// ---------- The poll ----------

export interface MachineTasksRequest {
  wait_ms: number;
  /** The token of the last answer; the hub holds the poll until something changes (or wait_ms passes). */
  known: string | null;
  capabilities: { browser_mode: 'own_chrome' | 'profiles'; session_transfer: boolean; proxy: boolean };
}
export interface MachineTasksResponse { token: string; transfers: SessionTransferTask[]; proxy: MachineProxyTask; server_time: string }
