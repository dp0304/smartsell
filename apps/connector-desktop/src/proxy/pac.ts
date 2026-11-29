// E57 machine proxy: which traffic goes through it. Only the platform hosts SmartSell operates (PROXY_PLATFORM_HOSTS and
// their subdomains) are proxied; everything else — the owner's other sites, Google, the hub on the tailnet — goes DIRECT.
// The PAC script is built from validated values only (host names and one proxy directive), never from free text.
import { normaliseProxyHost, PROXY_PLATFORM_HOSTS, validProxyPort, type MachineProxySettings, type ProxyScheme } from '../runtime/contracts.ts';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** A proxy host (contracts normaliseProxyHost); throws for anything that is not a host name or IP literal. */
export function proxyHost(input: unknown) {
  const host = normaliseProxyHost(input);
  if (!host) throw new TypeError('host');
  return host;
}
export const hostForUrl = (host: string) => host.includes(':') ? `[${host}]` : host;

/** Host names a PAC may route (the platform list, plus fixture hosts in test mode). */
export function checkPacHosts(hosts: readonly string[]) {
  if (!hosts.length || hosts.length > 64) throw new TypeError('hosts');
  return hosts.map(host => {
    const value = host.toLowerCase();
    if (!HOSTNAME.test(value) && !IPV4.test(value)) throw new TypeError(`host ${host}`);
    return value;
  });
}

const DIRECTIVE: Record<ProxyScheme, string> = { http: 'PROXY', https: 'HTTPS', socks5: 'SOCKS5' };
/** The PAC directive for a proxy, e.g. `PROXY 10.0.0.2:3128`, `SOCKS5 [fd00::1]:1080`. */
export function pacDirective(scheme: ProxyScheme, host: string, port: number) {
  if (!validProxyPort(port)) throw new TypeError('port');
  return `${DIRECTIVE[scheme]} ${hostForUrl(proxyHost(host))}:${port}`;
}
const DIRECTIVE_SHAPE = /^(PROXY|HTTPS|SOCKS5) (\[[0-9a-f:]+\]|[a-z0-9.-]+):\d{1,5}$/;

/** PAC: the listed hosts and their subdomains use `directive`; all other traffic is DIRECT. */
export function pacScript(directive: string, hosts: readonly string[] = PROXY_PLATFORM_HOSTS) {
  if (!DIRECTIVE_SHAPE.test(directive)) throw new TypeError('directive');
  const list = checkPacHosts(hosts);
  return [
    '// SmartSell Worker (E57): only the platforms SmartSell operates go through this machine\'s proxy.',
    'function FindProxyForURL(url, host) {',
    '  host = host.toLowerCase();',
    `  var hosts = ${JSON.stringify(list)};`,
    '  for (var i = 0; i < hosts.length; i++) {',
    `    if (host === hosts[i] || dnsDomainIs(host, '.' + hosts[i])) return ${JSON.stringify(directive)};`,
    '  }',
    "  return 'DIRECT';",
    '}',
  ].join('\n');
}

export const pacDataUrl = (script: string) => `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(script, 'utf8').toString('base64')}`;

/** How the platform traffic of a machine reaches its proxy. */
export interface ProxyPlan {
  /** The PAC directive Chrome uses: the proxy itself, or the Worker's local forwarder. */
  directive: string;
  route: 'pac_direct' | 'pac_auth_provider' | 'local_forwarder';
}

/**
 * Chooses the route. Chrome cannot answer a SOCKS5 password at all, and a dedicated profile's Chrome has no extension to
 * answer an HTTP proxy's 407: both go through the Worker's local forwarder, which adds the credentials itself. In the owner's
 * Chrome an HTTP(S) proxy password is answered by the extension (webRequestAuthProvider).
 */
export function proxyPlan(settings: Pick<MachineProxySettings, 'scheme' | 'host' | 'port' | 'username'>, mode: 'own_chrome' | 'profiles', hasPassword: boolean,
  forwarderPort: () => number): ProxyPlan {
  const auth = Boolean(settings.username) && hasPassword;
  if (!auth) return { directive: pacDirective(settings.scheme, settings.host, settings.port), route: 'pac_direct' };
  if (mode === 'own_chrome' && settings.scheme !== 'socks5') return { directive: pacDirective(settings.scheme, settings.host, settings.port), route: 'pac_auth_provider' };
  return { directive: `PROXY 127.0.0.1:${forwarderPort()}`, route: 'local_forwarder' };
}

/** Launch flags for a dedicated profile's Chrome. Only proxy flags: nothing that changes how the browser identifies itself. */
export function chromeProxyArgs(plan: ProxyPlan | null, hosts: readonly string[] = PROXY_PLATFORM_HOSTS) {
  if (!plan) return [];
  return [`--proxy-pac-url=${pacDataUrl(pacScript(plan.directive, hosts))}`];
}
