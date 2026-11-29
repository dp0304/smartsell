// The npm package of the relay and the `smartsell` CLI (E52). No imports: the web app's Agent page reads this file too.

/** npm package name; `npx -y smartsell-mcp@latest` runs the relay (its bin `smartsell-mcp`). */
export const RELAY_NPM_PACKAGE = 'smartsell-mcp';

/**
 * Whether `smartsell-mcp` is on npm. Until it is, the web app and the docs show the download-from-the-hub command
 * (`curl …/agent/relay.mjs`, then `node ~/.smartsell/relay.mjs …`). Set it to true only after `npm publish` succeeded
 * (`npm view smartsell-mcp version` prints the version).
 */
export const RELAY_NPM_PUBLISHED: boolean = false;

/** The relay command after `npx`: `-y smartsell-mcp@latest`. */
export const RELAY_NPX_ARGS = ['-y', `${RELAY_NPM_PACKAGE}@latest`] as const;
