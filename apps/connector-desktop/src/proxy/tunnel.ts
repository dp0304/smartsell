// E57 machine proxy: a TCP tunnel to one platform host through the owner's proxy — HTTP CONNECT (http, or https = TLS to
// the proxy) with optional Basic credentials, or SOCKS5 (RFC 1928) with optional username/password (RFC 1929). Used by the
// connection test and by the local forwarder; the password is only ever written to the proxy's own socket.
import { connect as tcpConnect, isIP, type Socket } from 'node:net';
import * as tls from 'node:tls';
import type { ProxyErrorCode, ProxyScheme } from '../runtime/contracts.ts';
import { hostForUrl } from './pac.ts';

export interface Upstream { scheme: ProxyScheme; host: string; port: number; username?: string | null; password?: string | null }

export class ProxyError extends Error {
  constructor(readonly code: ProxyErrorCode, message: string, readonly detail: string | null = null) { super(message); this.name = 'ProxyError'; }
}

/** The CA list for TLS: Node's bundled roots plus the operating system's (a company proxy's own CA is often only there). */
export function trustedCAs(): string[] {
  const system = (tls as { getCACertificates?: (type: string) => string[] }).getCACertificates;
  try { return [...new Set([...tls.rootCertificates, ...(system ? system('system') : [])])]; } catch { return [...tls.rootCertificates]; }
}

/** Buffered reads on a socket that is not flowing to anyone else yet. */
class Reader {
  #buffer = Buffer.alloc(0);
  #wait: { test(buffer: Buffer): number; resolve(bytes: Buffer): void; reject(error: Error): void } | null = null;
  #error: Error | null = null;
  readonly #onData = (chunk: Buffer) => { this.#buffer = Buffer.concat([this.#buffer, chunk]); this.#check(); };
  readonly #onEnd = () => this.#fail(new ProxyError('proxy_refused', 'The proxy closed the connection'));
  readonly #onError = (error: Error) => this.#fail(error);
  constructor(private readonly socket: Socket) {
    socket.on('data', this.#onData);
    socket.on('end', this.#onEnd);
    socket.on('error', this.#onError);
  }
  #fail(error: Error) { this.#error = error; const wait = this.#wait; this.#wait = null; wait?.reject(error); }
  #check() {
    const wait = this.#wait;
    if (!wait) return;
    const length = wait.test(this.#buffer);
    if (length < 0) { if (this.#buffer.length > 16_384) this.#fail(new ProxyError('proxy_refused', 'The proxy answer is too long')); return; }
    const bytes = this.#buffer.subarray(0, length);
    this.#buffer = this.#buffer.subarray(length);
    this.#wait = null;
    wait.resolve(bytes);
  }
  #read(test: (buffer: Buffer) => number) {
    if (this.#error) return Promise.reject(this.#error);
    return new Promise<Buffer>((resolve, reject) => { this.#wait = { test, resolve, reject }; this.#check(); });
  }
  bytes(count: number) { return this.#read(buffer => buffer.length >= count ? count : -1); }
  head() { return this.#read(buffer => { const end = buffer.indexOf('\r\n\r\n'); return end < 0 ? -1 : end + 4; }); }
  /** Stops reading; bytes already received go back to the socket for whoever reads next. */
  release() {
    this.socket.off('data', this.#onData);
    this.socket.off('end', this.#onEnd);
    this.socket.off('error', this.#onError);
    this.socket.pause();
    if (this.#buffer.length) this.socket.unshift(this.#buffer);
  }
}

function connectError(error: NodeJS.ErrnoException, upstream: Upstream): ProxyError {
  const where = `${hostForUrl(upstream.host)}:${upstream.port}`;
  if (error instanceof ProxyError) return error;
  if (error.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /certificate|self.signed|CERT_/i.test(String(error.code ?? error.message))) {
    return new ProxyError('tls_failed', `The HTTPS proxy ${where} presented a certificate this computer does not trust`, String(error.code ?? error.message));
  }
  return new ProxyError('proxy_unreachable', `Could not connect to the proxy ${where}`, String(error.code ?? error.message));
}

async function openSocket(upstream: Upstream, timeoutMs: number): Promise<Socket> {
  return await new Promise<Socket>((resolve, reject) => {
    const options = { host: upstream.host, port: upstream.port };
    const socket: Socket = upstream.scheme === 'https'
      ? tls.connect({ ...options, servername: isIP(upstream.host) ? undefined : upstream.host, ca: trustedCAs(), ALPNProtocols: ['http/1.1'] })
      : tcpConnect(options);
    const timer = setTimeout(() => { socket.destroy(); reject(new ProxyError('timeout', `The proxy ${hostForUrl(upstream.host)}:${upstream.port} did not answer in time`)); }, timeoutMs);
    timer.unref?.();
    socket.once(upstream.scheme === 'https' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); socket.removeAllListeners('error'); resolve(socket); });
    socket.once('error', error => { clearTimeout(timer); socket.destroy(); reject(connectError(error, upstream)); });
  });
}

const SOCKS_REPLY: Record<number, string> = {
  1: 'general failure', 2: 'connection not allowed by ruleset', 3: 'network unreachable', 4: 'host unreachable', 5: 'connection refused',
  6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported',
};

async function httpConnect(socket: Socket, reader: Reader, upstream: Upstream, host: string, port: number) {
  const target = `${hostForUrl(host)}:${port}`;
  const auth = upstream.username ? `Proxy-Authorization: Basic ${Buffer.from(`${upstream.username}:${upstream.password ?? ''}`).toString('base64')}\r\n` : '';
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
  const head = (await reader.head()).toString('latin1');
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]);
  if (status === 200) return;
  if (status === 407) {
    throw upstream.username
      ? new ProxyError('proxy_auth_failed', 'The proxy refused the username or password (HTTP 407)', '407')
      : new ProxyError('proxy_auth_required', 'The proxy asks for a username and password (HTTP 407)', '407');
  }
  throw new ProxyError('proxy_refused', `The proxy could not reach ${host} (HTTP ${Number.isFinite(status) ? status : 'unknown'})`, Number.isFinite(status) ? String(status) : head.slice(0, 40));
}

async function socks5Connect(socket: Socket, reader: Reader, upstream: Upstream, host: string, port: number) {
  const withAuth = Boolean(upstream.username);
  socket.write(Buffer.from(withAuth ? [5, 2, 0, 2] : [5, 1, 0]));
  const [version, method] = await reader.bytes(2);
  if (version !== 5) throw new ProxyError('proxy_refused', 'This is not a SOCKS5 proxy', `version ${version}`);
  if (method === 0xff) {
    throw withAuth ? new ProxyError('proxy_auth_failed', 'The SOCKS5 proxy accepted none of the sign-in methods', 'no acceptable methods')
      : new ProxyError('proxy_auth_required', 'The SOCKS5 proxy asks for a username and password', 'no acceptable methods');
  }
  if (method === 2) {
    if (!withAuth) throw new ProxyError('proxy_auth_required', 'The SOCKS5 proxy asks for a username and password');
    const user = Buffer.from(upstream.username!, 'utf8'), pass = Buffer.from(upstream.password ?? '', 'utf8');
    if (user.length > 255 || pass.length > 255) throw new ProxyError('proxy_auth_failed', 'The SOCKS5 username or password is longer than 255 bytes');
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    const [, status] = await reader.bytes(2);
    if (status !== 0) throw new ProxyError('proxy_auth_failed', 'The SOCKS5 proxy refused the username or password', `status ${status}`);
  } else if (method !== 0) throw new ProxyError('proxy_refused', 'The SOCKS5 proxy wants a sign-in method SmartSell does not support', `method ${method}`);
  const family = isIP(host);
  const address = family === 4 ? Buffer.from([1, ...host.split('.').map(Number)])
    : family === 6 ? Buffer.concat([Buffer.from([4]), ipv6Bytes(host)])
      : Buffer.concat([Buffer.from([3, Buffer.byteLength(host)]), Buffer.from(host, 'ascii')]);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address, Buffer.from([port >> 8, port & 0xff])]));
  const [, reply, , type] = await reader.bytes(4);
  if (reply !== 0) throw new ProxyError('proxy_refused', `The SOCKS5 proxy could not reach ${host} (${SOCKS_REPLY[reply] ?? `code ${reply}`})`, `reply ${reply}`);
  const rest = type === 1 ? 4 : type === 4 ? 16 : (await reader.bytes(1))[0];
  await reader.bytes(rest + 2);
}

function ipv6Bytes(host: string) {
  const [head, tail = ''] = host.split('::');
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return Buffer.from(groups.flatMap(group => { const value = parseInt(group || '0', 16); return [value >> 8, value & 0xff]; }));
}

/** Opens a tunnel to host:port through the proxy; resolves with the raw socket positioned at the start of the tunnel. */
export async function openTunnel(upstream: Upstream, host: string, port: number, options: { timeoutMs?: number } = {}): Promise<Socket> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const socket = await openSocket(upstream, timeoutMs);
  const reader = new Reader(socket);
  const timer = setTimeout(() => socket.destroy(new ProxyError('timeout', `The proxy did not open a connection to ${host} in time`)), timeoutMs);
  timer.unref?.();
  try {
    if (upstream.scheme === 'socks5') await socks5Connect(socket, reader, upstream, host, port);
    else await httpConnect(socket, reader, upstream, host, port);
    reader.release();
    return socket;
  } catch (error) {
    socket.destroy();
    throw error instanceof ProxyError ? error : connectError(error as NodeJS.ErrnoException, upstream);
  } finally { clearTimeout(timer); }
}

