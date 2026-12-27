---
slug: ai-connections
category: AI and MCP
title: AI connections (Your own server)
description: Connect ChatGPT or Claude to your own Renderer and manage access.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "e9bcf3ec06e7"
translatedFrom: "73262aaff6c1"
---

Use this guide to connect to your own server through the public gateway. [AI connections (This site)](/en/docs/mcp/)

The hosted gateway relays requests from your AI app. You need an account on a self-hosted LaTeX Renderer with AI connections enabled. That server processes your documents. Your Renderer stores the documents, jobs and output files.

## Add the app {#アプリを追加する}

An administrator needs to enable the HTTPS relay or the agent once. The URL in both tables belongs to the **public gateway**.

**ChatGPT** — In the web app settings, enable developer mode and create an app.

| Field | Value |
| --- | --- |
| Name | Any name you haven’t used yet |
| MCP server URL | `https://latex-mcp.n624.jp/mcp` |
| Authentication | OAuth |
| Client ID and secret | Leave both empty |

**Claude** — Open **Plugins** → **Add** and choose a custom connector.

| Field | Value |
| --- | --- |
| Server URL | `https://latex-mcp.n624.jp/mcp` |
| Name | Any name |
| Sign-in method | OAuth (detected automatically) |
| OAuth client | `Claude's OAuth client (CIMD)` |
| Extra headers | None |

Neither directory lists the integration yet. If you cannot add it, check your plan and workspace settings.

For either app, the gateway page asks for **your own LaTeX Renderer address**, for example `latex.example.com`. Sign in with your LaTeX Renderer account. For a private server, use a connection code instead.

Check who is asking for access and where the browser will return. If the domains match, you’ll see the domain once. The app supplies its own name under **Name given by the app (not verified)**. Choose **Cancel** if you were not expecting this request or a return to an app on this computer.

## Choose how to reach Renderer {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

If your administrator has enabled the relay over public HTTPS on port 443, enter a host like `latex.example.com` or paste the page URL from your browser under **Your LaTeX Renderer address**. Choose **Continue**, sign in to Renderer and approve access.

### Agent {#エージェント}

Make sure you can open your Renderer, for example over your LAN or VPN.

1. For a private server, your administrator must register and run an agent that connects out to the gateway. Choose **My server is not reachable from the internet** → **Get a connection code**.
2. Sign in to Renderer and open **AI connections** from your account menu. If it’s missing, add `/oauth/relay` to the end of your server address and open that page. Enter the eight digits under **Connection code** and choose **Continue**. By default, you have five minutes to approve access from the moment the consent page opens. The code expires at that deadline.
3. Review the app and permissions and choose **Approve access**. Return to the original browser and choose **Check approval**.

### Permissions {#権限}

The defaults are `mcp:read` and `mcp:render`. On Renderer, choose separately whether the app can cancel jobs or delete saved projects and results. Both start off. Deletion needs read or render access, which you can grant at the same time. Connect again to add permissions. Only permitted tools are listed. If the app shows an old list, refresh it.

- **View documents and results** (`mcp:read`) — The app can also read logs and settings and download files.
- **Create, edit and convert documents** (`mcp:render`) — The app can also add and remove files within a document.
- **Allow stopping conversions** (`mcp:cancel`) — The app can stop queued and running conversions.
- **Allow deleting projects and conversion results** (`mcp:delete`) — The app can also delete revisions, change how long results are kept and choose the final version.

With older HTTPS Renderers, the gateway shows an unchecked cancellation box only if the app requested it. Deletion requires an explicit request and existing read or render access.

If asked to select a permission, go back and choose one. When you connect by code through an older agent, Renderer shows an unchecked cancellation box only if the app requested it. You can’t grant deletion this way.

At the gateway, check **Server**, **Account** and **Permissions**. Choose **Confirm connection**.

**First message to check the connection**

> Can I use LuaLaTeX and TikZ on this server? Please check before compiling anything.

## Attachments and downloads {#添付とダウンロード}

If imports are enabled in ChatGPT, attach one TeX ZIP, 2–100 loose files or one PDF for inspection. PDFs are limited to 20 MiB. The original and report remain accessible for one hour after acceptance.

Renderer defaults to 20 MiB per ZIP and 100 MiB across at most 500 extracted files.

Renderer fetches attachments over the HTTPS route. The gateway fetches them for the agent.

Claude native file transfers require a directory listing, host approval and an eligible account. A custom connector alone cannot enable them. Where enabled, Claude accepts one ZIP, 1–10 nonempty loose files or one PDF for inspection per upload, and offers up to ten downloads per reply.

The example configuration allows 20 MiB total per agent import and 200 MiB per download. Client and server limits also apply. Open protected PDF or TeX ZIP links in the approving browser and keep them private. Ask for a fresh link after expiry (ten minutes by default). For larger files use the Renderer web app.

## Manage connections {#接続を管理する}

Open [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) on the gateway in the browser you used for approval. Access lasts up to 30 days. Once it expires, reconnect from your AI app.

- **Disconnect** — Stops this connection and leaves saved documents in place. Then use **Forget connection** to remove the record.
- **Change connection method** — Approve the other method on the same Renderer with the same account and confirm the switch. This cannot add permissions or extend access.
- **Sign in again** — When prompted for HTTPS, approve the existing permissions with the original account and choose **Confirm sign-in**.

The gateway stores connection details, account IDs, display names when supplied by Renderer, authorizations and encrypted HTTPS credentials. The agent’s private key stays on your server. The gateway processes source files, attachments and results in transit without saving them permanently. Check your AI provider’s data policy as well.

## Troubleshooting {#接続できないとき}

- **Renderer connection could not be verified** — Check the public HTTPS URL, Renderer version and relay settings, then try again.
- `agent_upgrade_required` / `renderer_upgrade_required` — Ask the administrator to update the agent and Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Ask your administrator to check the import settings. If an attachment link expires, check whether the import succeeded before attaching the same files again.
- For `invalid_client`, check the URL and register the app again.
- If the code is invalid, start over. For **Offline**, ask the administrator to check the agent.
- For **Under maintenance** or `429`, wait before retrying. If the response was interrupted, check the job before resubmitting.

## For server operators {#管理者向けの操作}

Open **HTTPS relay** in server setup to check your public address. HTTPS on port 443 must serve `/mcp` and `/.well-known/oauth-protected-resource/mcp`.

You can also check with `sudo n624-latex server ai https status --json`. Preview with `sudo n624-latex server ai https enable` or `sudo n624-latex server ai https disable`, then repeat the command with `--approval ID` to approve. Remote MCP normally restarts. If Remote MCP has stopped or failed, you can turn the relay off without starting the service. The relay stays off at the next start. The agent keeps its shared key.

`server ai` also accepts its earlier name `server chatgpt`. Use `--skip` to defer setup. Register with `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, then configure and start the service separately. Check it with `sudo n624-latex server ai --status`.

`--stop` stops and disables the service. `--retire-key` revokes the key first, then stops and disables the service. To rotate the key, add `--rotate-agent-key` to the registration command. After rotation succeeds, restart the agent service. If you register again after `--retire-key`, run `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` instead.
