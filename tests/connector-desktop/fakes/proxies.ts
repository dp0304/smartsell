// Test helpers for E57's machine proxy: a local HTTP CONNECT proxy and a local SOCKS5 proxy, each with optional
// username/password, that route a host name to a local port (so "x.com:443" reaches a local TLS fixture, never the real
// site), and a TLS fixture with a throwaway self-signed certificate for x.com and www.tiktok.com (made with openssl).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';

export interface FakeProxy { port: number; connects: string[]; authorizations: string[]; close(): Promise<void> }
type Routes = Map<string, number>;

const listen = (server: Server | TlsServer) => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
const closing = (server: Server | TlsServer, sockets: Set<Socket>) => async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>(resolve => server.close(() => resolve()));
};

function pipeTo(client: Socket, port: number | undefined, onOpen: () => void, onFail: () => void, sockets: Set<Socket>) {
  if (!port) { onFail(); return; }
  const upstream = connect({ host: '127.0.0.1', port }, () => { onOpen(); client.pipe(upstream); upstream.pipe(client); client.resume(); });
  sockets.add(upstream);
  upstream.on('error', () => client.destroy());
  upstream.on('close', () => client.destroy());
  client.on('close', () => upstream.destroy());
}

export async function startHttpProxy(routes: Routes, auth?: { username: string; password: string }): Promise<FakeProxy> {
  const connects: string[] = [], authorizations: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(client => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    let head = '';
    const onData = (chunk: Buffer) => {
      head += chunk.toString('latin1');
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.off('data', onData);
      client.pause();
      const lines = head.slice(0, end).split('\r\n');
      const [method, target] = lines[0].split(' ');
      const authorization = lines.find(line => /^proxy-authorization:/i.test(line))?.split(': ')[1] ?? '';
      authorizations.push(authorization);
      const authorized = !auth || authorization === `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
      if (method !== 'CONNECT') {
        // A plain http:// request through the proxy (what Chrome sends for an http URL): answered by the proxy itself.
        connects.push(target);
        client.end(authorized ? 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 10\r\nConnection: close\r\n\r\nproxied-ok'
          : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        return;
      }
      connects.push(target);
      if (auth && authorization !== `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`) {
        client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\n\r\n');
        return;
      }
      const host = target.replace(/:\d+$/, '');
      pipeTo(client, routes.get(host), () => client.write('HTTP/1.1 200 Connection Established\r\n\r\n'),
        () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'), sockets);
    };
    client.on('data', onData);
  });
  const port = await listen(server);
  return { port, connects, authorizations, close: closing(server, sockets) };
}

export async function startSocks5Proxy(routes: Routes, auth?: { username: string; password: string }): Promise<FakeProxy> {
  const connects: string[] = [], authorizations: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(client => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    let buffer = Buffer.alloc(0);
    let stage: 'greeting' | 'auth' | 'request' | 'done' = 'greeting';
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (stage === 'greeting') {
          if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
          const methods = [...buffer.subarray(2, 2 + buffer[1])];
          buffer = buffer.subarray(2 + buffer[1]);
          const wanted = auth ? 2 : 0;
          if (!methods.includes(wanted)) { client.end(Buffer.from([5, 0xff])); stage = 'done'; return; }
          client.write(Buffer.from([5, wanted]));
          stage = auth ? 'auth' : 'request';
        } else if (stage === 'auth') {
          if (buffer.length < 2) return;
          const ulen = buffer[1];
          if (buffer.length < 3 + ulen || buffer.length < 3 + ulen + buffer[2 + ulen]) return;
          const plen = buffer[2 + ulen];
          const username = buffer.subarray(2, 2 + ulen).toString(), password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString();
          buffer = buffer.subarray(3 + ulen + plen);
          authorizations.push(`${username}:${password}`);
          if (username !== auth!.username || password !== auth!.password) { client.end(Buffer.from([1, 1])); stage = 'done'; return; }
          client.write(Buffer.from([1, 0]));
          stage = 'request';
        } else if (stage === 'request') {
          if (buffer.length < 5 || buffer[3] !== 3 || buffer.length < 7 + buffer[4]) return;
          const host = buffer.subarray(5, 5 + buffer[4]).toString();
          const port = buffer.readUInt16BE(5 + buffer[4]);
          buffer = buffer.subarray(7 + buffer[4]);
          stage = 'done';
          client.off('data', onData);
          client.pause();
          connects.push(`${host}:${port}`);
          const reply = (code: number) => Buffer.from([5, code, 0, 1, 127, 0, 0, 1, 0, 0]);
          pipeTo(client, routes.get(host), () => client.write(reply(0)), () => client.end(reply(4)), sockets);
          return;
        } else return;
      }
    };
    client.on('data', onData);
  });
  const port = await listen(server);
  return { port, connects, authorizations, close: closing(server, sockets) };
}

/** A self-signed certificate for x.com and www.tiktok.com, or undefined when openssl is not installed. */
export function fixtureCertificate(): { cert: string; key: string } | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'ss-proxy-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'key.pem'),
      '-out', join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=x.com', '-addext', 'subjectAltName=DNS:x.com,DNS:www.tiktok.com'], { stdio: 'ignore' });
    return { cert: readFileSync(join(dir, 'cert.pem'), 'utf8'), key: readFileSync(join(dir, 'key.pem'), 'utf8') };
  } catch { return undefined; } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A TLS server that answers any request with HTTP 200 (the "platform" behind the proxy). */
export async function startTlsTarget(certificate: { cert: string; key: string }) {
  const sockets = new Set<Socket>();
  const server = createTlsServer({ ...certificate }, socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  });
  const port = await listen(server);
  return { port, close: closing(server, sockets) };
}
