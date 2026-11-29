# @smartsell/agent-relay

Local stdio MCP relay for Codex, Claude Code and WorkBuddy (phase1-design §6.1–§6.3, S5), and the `smartsell` command line (E52). Published to npm as **`smartsell-mcp`** from [`npm/`](npm/README.md) (the user-facing README, zh-Hant and English).

- Forwards every MCP message to `<hub>/mcp` with the agent connection token (JSON and SSE answers, `Mcp-Session-Id`, 16 MB limit, `serverInfo.name === 'smartsell'`).
- Handles `tools/call` for `media_upload` on this computer: absolute or `~/` path, deny list, magic-number type, SHA-256, resumable 1 MiB-chunk upload (1–8 chunks per PUT, adaptive), returns within `wait_seconds` (45 s default) and continues in the background.
- Parts, `complete` and status reads are retried on network errors, 5xx, 408 and 429 (1–16 s; in the background every 30 s for 30 minutes). A background run that finally gives up while the session is still receiving calls `abort {reason:'error'}`, so the hub fails the media and alerts the owner (`upload_failed`). A foreground failure goes to the model instead and the session stays resumable.
- Hand-off to the laptop App (C12) is asked again on every `media_upload` for a receiving session, and again while watching when no bytes arrive for 10 s (`handoffRecheckMs`). An earlier "yes" is never trusted: when the App is gone or no longer has the upload, this process uploads the rest itself.
- `media_upload {url}` (E52, `src/url-download.ts`): the relay downloads an http(s) link on this computer, then uploads it like `{path}`; the hub never fetches links. http/https only, no `user:password@`; `video/*`, `image/*`, or `application/octet-stream` whose magic number matches (HTML, JSON and text pages → `URL_NOT_MEDIA`); 4 GiB cap (`--url-max-bytes`), checked from Content-Length and while streaming; 30-minute total timeout (`--url-timeout`); at most 5 redirects, each checked again. The temp file (`<os tmp>/smartsell-url-*`, 0600) goes on failure, after the upload, or when the relay exits; files older than 24 h are pruned. Past `wait_seconds` the call answers `status: "downloading"` (no `media_id`); the same url joins the same download, and a finished download starts its upload by itself. URL uploads are not handed to the App (it could not know when to delete the temp file).

## Run

```
node dist/smartsell-relay.mjs --hub https://<hub>.ts.net --token-file ~/.smartsell/token
node dist/smartsell-relay.mjs --config "<userData>/agent-relay/config.json"     # token in ./credential (0600)
"<SmartSell Worker>" --mcp-relay                                                  # App mode (S9 calls relayMain)
npx -y smartsell-mcp@latest --hub https://<hub>.ts.net --token-file ~/.smartsell/token   # once smartsell-mcp is on npm
SMARTSELL_HUB_URL=https://<hub>.ts.net SMARTSELL_TOKEN=ss_command_… npx -y smartsell-mcp@latest   # E53: no flags
```

Without `--hub`/`--token-file` or `--config`, `node …` and npx read `SMARTSELL_HUB_URL` (an https origin; a trailing `/mcp` is accepted; `SMARTSELL_HUB` is the same) and then `SMARTSELL_TOKEN_FILE` (a file, mode 600) or `SMARTSELL_TOKEN` (the token itself). The WorkBuddy connector (`integrations/workbuddy/connector`) passes the values the owner typed into its connect form this way. Flags and `config.json` always win; App mode and `--config` never read the environment. `--url-max-bytes <size>` and `--url-timeout <seconds>` set the `{url}` download limits.

`pnpm --filter @smartsell/agent-relay build` writes `dist/smartsell-relay.mjs` and `dist/smartsell.mjs` (one ESM file each, Node 20+, only `node:` imports); the hub serves the relay at `GET /agent/relay.mjs`. Without a build, `bin/smartsell-relay.mjs` and `bin/smartsell.mjs` run the TypeScript sources directly on Node 22.18+.

## `smartsell` command line (E52, `src/smartsell-cli.ts`)

The posting tools for n8n, Dify and shell scripts: `overview`, `machines`, `channels`, `check`, `upload`, `schedule`, `update`, `posts`, `post`, `task`, `pause`, each with `--help`. It calls the same MCP tools on `<hub>/mcp` with the same settings and token as the relay, so every hub rule applies; `upload` runs this package's resumable upload (path or http(s) link) and waits until the media is ready. `schedule` refuses to run without the owner's caption or an explicit `--no-caption`. `--json` prints one stable object `{ok, exit_code, command, tool, result, error, needs_owner}` on stdout; diagnostics go to stderr. Exit codes: 0 ok, 1 unexpected, 2 bad arguments (including the hub's `INVALID_ARGUMENTS`), 3 the hub refused (`error.code`), 4 needs the owner (awaiting approval, click Post, outcome unknown, sign-in, owner-only errors). Details: [npm/README.md](npm/README.md).

## Publishing to npm (`smartsell-mcp`)

`npm/package.json` is the published manifest (bins `smartsell-mcp` and `smartsell-relay` → relay, `smartsell` → CLI; files: the two bundles, README.md, LICENSE.md). Its version must equal `src/version.ts`. `node scripts/build.mjs --npm` (also the manifest's `prepack`) builds `npm/dist/` and copies the root `LICENSE.md`; `test/npm-package.test.ts` checks the `npm pack --dry-run` contents. After a successful publish, set `RELAY_NPM_PUBLISHED` in `src/npm-package.ts` to `true` so the web app's Agent page shows the npx form.

```
cd packages/agent-relay/npm
npm pack --dry-run          # LICENSE.md, README.md, dist/smartsell-relay.mjs, dist/smartsell.mjs, package.json
npm login && npm publish    # publishConfig.access is public; prepack rebuilds dist/
```

## Library (Worker App, S9)

- `relayMain({ argv, stdin, stdout, stderr, defaultConfigPath })`: the `--mcp-relay` entry.
- `continueUpload({ hubOrigin, token, uploadId, path, sha256, bytes, mtimeMs, onProgress, signal })` (C5). Aborting `signal` (the App quitting or updating) stops without failing the session; giving up on its own aborts the hub session first, then rejects.
- `createHandoffServer(handoffSocketPath(dataDir), accept)` / `createHandoffClient(...)` (C12): one JSON line `{type:'handoff', upload_id, path, sha256, bytes, mtime_ms}`, answered by `{ok}`.
