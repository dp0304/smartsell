// E57 session transfer, the cookies: only the platform's own domains (SESSION_COOKIE_DOMAINS) are ever read, sealed or
// written, on both machines. Conversions between the payload's TransferCookie, chrome.cookies (own Chrome, through the
// extension) and CDP Storage.* (a dedicated profile's Chrome). Partitioned cookies are left out: they belong to an embedding
// site, not to the platform's sign-in.
import { SESSION_TRANSFER_MAX_COOKIES, cookieDomainAllowed, type DriverProvider, type TransferCookie } from '../runtime/contracts.ts';

const SAME_SITE = new Set(['no_restriction', 'lax', 'strict', 'unspecified']);
const NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/;

export class CookieRejected extends Error {
  constructor(message: string) { super(message); this.name = 'CookieRejected'; }
}

/** Validates one payload cookie; throws CookieRejected for anything outside the allowlist or malformed. */
export function checkCookie(provider: DriverProvider, cookie: TransferCookie): TransferCookie {
  if (!cookie || typeof cookie !== 'object') throw new CookieRejected('Not a cookie');
  if (!cookieDomainAllowed(provider, cookie.domain)) throw new CookieRejected(`Cookie domain ${String(cookie.domain)} is not on the ${provider} allowlist`);
  if (typeof cookie.name !== 'string' || !NAME.test(cookie.name)) throw new CookieRejected('Invalid cookie name');
  if (typeof cookie.value !== 'string' || cookie.value.length > 8192 || /[\u0000-\u001f\u007f;]/.test(cookie.value)) throw new CookieRejected(`Invalid value for ${cookie.name}`);
  if (typeof cookie.path !== 'string' || !cookie.path.startsWith('/') || cookie.path.length > 1024) throw new CookieRejected(`Invalid path for ${cookie.name}`);
  if (!SAME_SITE.has(cookie.same_site)) throw new CookieRejected(`Invalid SameSite for ${cookie.name}`);
  if (cookie.expires !== null && (typeof cookie.expires !== 'number' || !Number.isFinite(cookie.expires))) throw new CookieRejected(`Invalid expiry for ${cookie.name}`);
  if (cookie.host_only && cookie.domain.startsWith('.')) throw new CookieRejected(`Host-only cookie ${cookie.name} has a domain`);
  return {
    name: cookie.name, value: cookie.value, domain: cookie.domain.toLowerCase(), host_only: cookie.host_only === true, path: cookie.path,
    secure: cookie.secure === true, http_only: cookie.http_only === true, same_site: cookie.same_site, expires: cookie.expires,
  };
}

/** Keeps only allowed, valid cookies (the export side drops, the import side refuses the whole payload). */
export function allowedCookies(provider: DriverProvider, cookies: TransferCookie[]) {
  const kept: TransferCookie[] = [];
  for (const cookie of cookies) {
    try { kept.push(checkCookie(provider, cookie)); } catch { /* not this platform's, or malformed: never copied */ }
  }
  if (kept.length > SESSION_TRANSFER_MAX_COOKIES) throw new CookieRejected(`More than ${SESSION_TRANSFER_MAX_COOKIES} cookies`);
  return kept;
}

/** The import side: every cookie must pass, or nothing is written. */
export function importableCookies(provider: DriverProvider, cookies: unknown): TransferCookie[] {
  if (!Array.isArray(cookies) || cookies.length > SESSION_TRANSFER_MAX_COOKIES) throw new CookieRejected('Invalid cookie list');
  return cookies.map(cookie => checkCookie(provider, cookie as TransferCookie));
}

/** Which allowlisted domains the cookies cover (for the owner and the audit: names of domains, never values). */
export function cookieDomains(cookies: TransferCookie[]) {
  return [...new Set(cookies.map(cookie => cookie.domain.replace(/^\./, '')))].sort();
}

// ---------- chrome.cookies (the extension) ----------

export interface ChromeCookie {
  name: string; value: string; domain: string; hostOnly: boolean; path: string; secure: boolean; httpOnly: boolean;
  sameSite: string; session: boolean; expirationDate?: number; partitionKey?: unknown; storeId?: string;
}
export function fromChromeCookie(cookie: ChromeCookie): TransferCookie | null {
  if (cookie.partitionKey) return null;
  return {
    name: cookie.name, value: cookie.value, domain: cookie.domain, host_only: cookie.hostOnly === true, path: cookie.path || '/',
    secure: cookie.secure === true, http_only: cookie.httpOnly === true,
    same_site: SAME_SITE.has(cookie.sameSite) ? cookie.sameSite as TransferCookie['same_site'] : 'unspecified',
    expires: cookie.session || typeof cookie.expirationDate !== 'number' ? null : Math.floor(cookie.expirationDate),
  };
}
/** chrome.cookies.set details. A host-only cookie has no domain (Chrome derives it from the URL). */
export function toChromeSet(cookie: TransferCookie) {
  const host = cookie.domain.replace(/^\./, '');
  return {
    url: `https://${host}${cookie.path}`, name: cookie.name, value: cookie.value, path: cookie.path, secure: cookie.secure, httpOnly: cookie.http_only,
    sameSite: cookie.same_site, ...(cookie.host_only ? {} : { domain: cookie.domain }), ...(cookie.expires !== null && { expirationDate: cookie.expires }),
  };
}

// ---------- CDP Storage.getCookies / Storage.setCookies (a dedicated profile) ----------

export interface CdpCookie {
  name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; session: boolean; expires: number;
  sameSite?: 'Strict' | 'Lax' | 'None'; partitionKey?: unknown;
}
const CDP_SAME_SITE: Record<string, TransferCookie['same_site']> = { Strict: 'strict', Lax: 'lax', None: 'no_restriction' };
export function fromCdpCookie(cookie: CdpCookie): TransferCookie | null {
  if (cookie.partitionKey) return null;
  return {
    name: cookie.name, value: cookie.value, domain: cookie.domain, host_only: !cookie.domain.startsWith('.'), path: cookie.path || '/',
    secure: cookie.secure === true, http_only: cookie.httpOnly === true, same_site: cookie.sameSite ? CDP_SAME_SITE[cookie.sameSite] ?? 'unspecified' : 'unspecified',
    expires: cookie.session || !(cookie.expires > 0) ? null : Math.floor(cookie.expires),
  };
}
export function toCdpCookieParam(cookie: TransferCookie) {
  const host = cookie.domain.replace(/^\./, '');
  const sameSite = cookie.same_site === 'strict' ? 'Strict' : cookie.same_site === 'lax' ? 'Lax' : cookie.same_site === 'no_restriction' ? 'None' : undefined;
  return {
    name: cookie.name, value: cookie.value, path: cookie.path, secure: cookie.secure, httpOnly: cookie.http_only,
    ...(cookie.host_only ? { url: `https://${host}${cookie.path}` } : { domain: cookie.domain }),
    ...(sameSite && { sameSite }), ...(cookie.expires !== null && { expires: cookie.expires }),
  };
}
