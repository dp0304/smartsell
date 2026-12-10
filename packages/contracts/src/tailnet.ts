/**
 * A Tailscale address (100.64.0.0/10, the CGNAT range Tailscale assigns to every device). Plain http to such an address
 * still travels inside Tailscale's WireGuard tunnel, so it is encrypted and only devices in the owner's tailnet can reach
 * it. Used for a hub that listens directly on its Tailscale address (SMARTSELL_HUB_TAILNET_HTTP=1) instead of behind
 * `tailscale serve` with HTTPS.
 */
export function tailnetAddress(hostname: string): boolean {
  const match = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const [second, third, fourth] = match.slice(1).map(Number) as [number, number, number];
  return second >= 64 && second <= 127 && third <= 255 && fourth <= 255;
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** http is allowed for a hub on this computer (tests) or on a Tailscale address; everything else must be https. */
export function plainHttpHub(hostname: string): boolean {
  return loopbackHosts.has(hostname) || tailnetAddress(hostname);
}
