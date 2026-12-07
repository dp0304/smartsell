# SmartSell

[繁體中文](README.md)

[![CI](https://github.com/dp0304/smartsell/actions/workflows/ci.yml/badge.svg)](https://github.com/dp0304/smartsell/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE.md)

A self-hosted tool for posting to many social accounts. You tell the AI assistant on your laptop (Codex, Claude Code or WorkBuddy) what to post; SmartSell hands it to the computer the account lives on, which posts it in that computer's everyday Chrome and reports back.

It currently supports video posts on X and TikTok.

![Today page](docs/images/web-today-en.png)

## Features

- Scheduled posts, published on time by the computer the account is bound to, with the post URL read back
- Per account: post right away, or wait for your approval in the web app
- Or just prepare the post and stop before "Post" so you click it yourself; on TikTok, save it as a draft or set a cover image
- Stops and notifies you on sign-in prompts, captchas and two-factor checks; a post whose result is unknown is not re-posted
- Reads views, likes and reposts of published posts, reads comments, and replies once you allow it
- Remote control: let the assistant operate a computer's Chrome or an Android phone plugged into it (off by default, limited to the sites and apps you allow)
- Copy an account's sign-in from one computer to another; set one proxy per computer
- Product ideas: starting from one sentence, the assistant gathers market evidence and drafts the concept, specification, unit economics, compliance flags and supplier enquiry, then tests demand with posts that were really published; you approve each step and send the enquiry yourself
- Web dashboard: what needs you today, a calendar, and the state of every computer and account

## How it works

```
Laptop: Codex / Claude Code / WorkBuddy
   │ MCP
   ▼
Hub (an always-on computer)
   │ sends each post to the computer its account is bound to
   ├──▶ Mac-B: SmartSell Worker → Chrome → X
   └──▶ Win-C: SmartSell Worker → Chrome → TikTok
```

The hub schedules posts, hands them out and serves the dashboard. Each posting computer runs the SmartSell Worker, which drives your own Chrome through a Chrome extension, using the accounts you are already signed in to. All computers are on one Tailscale network and nothing is exposed to the internet. Videos are uploaded from the laptop to the hub in chunks and never pass through the AI model.

## Platform rules

X's automation rules forbid scripting the website and TikTok's terms restrict automation, so accounts that post through SmartSell may be limited or suspended. SmartSell does not spoof browser fingerprints, evade detection or solve captchas. Before the Worker may click "Post" for an account, you confirm that risk for that account in the web app; otherwise the Worker only prepares the post and you click it yourself. Whether to use it, and on which accounts, is up to you.

## Status

Early release, still being checked on real machines and accounts.

- There are no prebuilt installers; the hub and the Worker are built from source by the install script
- The installers are not code-signed, so the OS warns the first time you open them
- The page elements used by drafts, covers, metrics and comments have not been verified on real accounts yet

The full list is under "目前的限制" (current limits) in the [manual](docs/user-guide.md#13-目前的限制).

## Install

You need:

- An always-on Mac or Windows computer for the hub, with git, Node.js 24, ffmpeg and Tailscale
- Google Chrome on each posting computer
- Codex, Claude Code or WorkBuddy on your laptop

On the hub:

```bash
git clone https://github.com/dp0304/smartsell.git ~/smartsell   # Gitee mirror: https://gitee.com/yueshutech/smartsell.git
cd ~/smartsell
bash scripts/install-hub.sh
```

On Windows, run `powershell -ExecutionPolicy Bypass -File scripts\install-hub.ps1 -Mode boot` in an administrator PowerShell.

The script ends by printing a setup URL. Open it in a browser on your Tailscale network, create the owner account, then follow "Get started" in the web app to pair the posting computers, add accounts and connect your AI assistant. The [manual](docs/user-guide.md) (Traditional Chinese) covers every step with screenshots; hub details are in [docs/hub-setup.md](docs/hub-setup.md).

## Usage

On a Mac laptop you can install the SmartSell App and choose "this is my laptop"; it writes the Codex or Claude Code configuration for you. To connect by hand, download a token file from the web app's Agent page and run (Claude Code shown):

```bash
mkdir -p ~/.smartsell
curl -fsSL https://<hub>/agent/relay.mjs -o ~/.smartsell/relay.mjs
mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token
claude mcp add --scope user smartsell -- node ~/.smartsell/relay.mjs --hub https://<hub> --token-file ~/.smartsell/token
```

For Codex and WorkBuddy, see [section 7 of the manual](docs/user-guide.md#7-連接你的-ai-助手). Then just ask:

```
Post ~/Movies/video.mp4 tomorrow at 9:00 to X on Mac-B and TikTok on Win-C, caption "New lure test"
```

The assistant reports each post's time, computer, status and URL. Decisions such as approvals and risk confirmations can only be made by you in the web app.

The assistant sees 26 tools (12 for posting, 2 for comments, 3 for remote control, 9 for product ideas); see the [agent guide](docs/agent-guide.md). Tools without MCP support, such as n8n, Dify or shell scripts, can use the [`smartsell` command line](packages/agent-relay/npm/README.md).

## Documentation

Most documents are in Traditional Chinese.

- [Manual](docs/user-guide.md)
- [Hub setup and maintenance](docs/hub-setup.md)
- [SmartSell Worker](apps/connector-desktop/README.md)
- [Agent guide](docs/agent-guide.md)
- [Acceptance checklist](docs/restructure/phase1-owner-checklist.md)
- [Phase 1 design](docs/restructure/phase1-design.md)
- [Legacy features](docs/legacy.md)

## Development

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm dev      # API on 127.0.0.1:3401, web on 127.0.0.1:5173
pnpm verify   # the same checks as CI
```

Requires Node.js 24 and pnpm 10. See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute and [SECURITY.md](SECURITY.md) to report security issues.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md). This is not an OSI-approved open-source license.

You may use, change and share it for free for any noncommercial purpose. Running accounts or a shop that make money, managing accounts for clients, or offering it as a paid service is commercial use and needs a separate license: open an issue on GitHub or Gitee titled "Commercial license".
