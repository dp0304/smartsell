// E57 machine proxy: the Worker's local forwarder, for the two cases Chrome cannot sign in to a proxy by itself — a SOCKS5
// proxy with a password (Chrome has no SOCKS authentication), and an HTTP(S) proxy with a password in a dedicated profile's
// Chrome (no extension to answer the 407). Chrome's PAC sends only platform hosts to 127.0.0.1:<port>; the forwarder opens
// the tunnel through the owner's proxy with the credentials from the Worker's vault, so the password never enters Chrome.
//
// It listens on loopback only, accepts only CONNECT to port 443 of the platform hosts (never an open relay for other sites
// or ports), and stops with the Worker.
import { createServer, type Server, type Socket } from 'node:net';
import { PROXY_PLATFORM_HOSTS } from '../runtime/contracts.ts';
import { openTunnel, ProxyError, type Upstream } from './tunnel.ts';

export function platformHostAllowed(host: string, hosts: readonly string[] = PROXY_PLATFORM_HOSTS) {
  const value = host.toLowerCase();
  return hosts.some(allowed => value === allowed || value.endsWith(`.${allowed}`));
}

export interface ForwarderOptions {
  upstream(): Upstream | null;
  hosts?: readonly string[];
  /** Ports a CONNECT may ask for (443; fixture ports in tests). */
  ports?: readonly number[];
  log?(message: string, detail?: object): void;
}

export class LocalForwarder {
  #server?: Server;
  #port = 0;
  readonly #sockets = new Set<Socket>();
  constructor(private readonly options: ForwarderOptions) {}

  get port() { return this.#port; }
  get listening() { return Boolean(this.#server); }

  async listen() {
    if (this.#server) return this.#port;
    const server = createServer(socket => this.#accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    server.on('error', error => this.options.log?.('proxy forwarder error', { error: String(error) }));
    this.#server = server;
    this.#port = (server.address() as { port: number }).port;
    return this.#port;
  }

  #accept(client: Socket) {
    this.#sockets.add(client);
    client.on('close', () => this.#sockets.delete(client));
    client.on('error', () => client.destroy());
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > 16_384) client.destroy(); return; }
      client.off('data', onData);
      client.pause();
      const rest = head.subarray(end + 4);
      if (rest.length) client.unshift(rest);
      void this.#connect(client, head.subarray(0, end).toString('latin1'));
    };
    client.on('data', onData);
  }

  async #connect(client: Socket, head: string) {
    const answer = (status: string) => { client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`); };
    const match = /^CONNECT ([a-z0-9.-]+):(\d{1,5}) HTTP\/1\.[01]$/i.exec(head.split('\r\n')[0] ?? '');
    if (!match) { answer('405 Method Not Allowed'); return; }
    const [, host, portText] = match;
    const port = Number(portText);
    if (!platformHostAllowed(host, this.options.hosts) || !(this.options.ports ?? [443]).includes(port)) { answer('403 Forbidden'); return; }
    const upstream = this.options.upstream();
    if (!upstream) { answer('503 Service Unavailable'); return; }
    let tunnel: Socket;
    try { tunnel = await openTunnel(upstream, host.toLowerCase(), port, { timeoutMs: 20_000 }); }
    catch (error) {
      this.options.log?.('proxy forwarder could not open a tunnel', { host, code: error instanceof ProxyError ? error.code : 'unknown' });
      answer(error instanceof ProxyError && error.code === 'timeout' ? '504 Gateway Timeout' : '502 Bad Gateway');
      return;
    }
    if (client.destroyed) { tunnel.destroy(); return; }
    this.#sockets.add(tunnel);
    tunnel.on('close', () => { this.#sockets.delete(tunnel); client.destroy(); });
    tunnel.on('error', () => tunnel.destroy());
    client.on('close', () => tunnel.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    client.pipe(tunnel);
    tunnel.pipe(client);
    client.resume();
    tunnel.resume();
  }

  async close() {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    const server = this.#server;
    this.#server = undefined;
    this.#port = 0;
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
