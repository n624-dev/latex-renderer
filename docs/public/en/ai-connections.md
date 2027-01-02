---
slug: ai-connections
category: AI and MCP
title: AI connections (Your own server)
description: Connect ChatGPT or Claude to your own Renderer and manage access.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "dd4081f6445c"
translatedFrom: "dfd0754ec736"
---

Use this guide to connect to your own server through the public gateway. [AI connections (This site)](/en/docs/mcp/)

The hosted gateway relays requests from your AI app. You need an account on a self-hosted LaTeX Renderer with AI connections enabled. That server processes your documents. Your Renderer stores the documents, jobs and output files.

## Add the app {#アプリを追加する}

An administrator needs to enable the HTTPS relay or the agent once.

### Add it from the Claude directory {#claude-のディレクトリから追加する}

1. Open [LaTeX Renderer in the Claude directory](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) and add it. This includes a skill that shows Claude how to use it.
2. Connect the included connector. When the gateway page opens, continue with [Choose how to reach Renderer](#renderer-への接続方式を選ぶ).

### Register it manually {#手動で登録する}

For ChatGPT, or if you cannot use the Claude directory, register the public gateway URL. For HTTPS, enter your own server address later on the gateway page.

| Field | ChatGPT | Claude |
| --- | --- | --- |
| Start | In the web app settings, enable developer mode and create an app. | Open **Plugins** → **Add** and choose a custom connector. |
| Name | Any name you haven’t used yet | Any name |
| MCP server URL | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Authentication | OAuth | OAuth (detected automatically) |
| Client ID and secret | Leave both empty | — |
| OAuth client | — | `Claude's OAuth client (CIMD)` |
| Extra headers | — | None |

The ChatGPT directory does not list the integration yet. If you cannot add it, check your plan and workspace settings.

## Choose how to reach Renderer {#renderer-への接続方式を選ぶ}

Check who is asking for access and where the browser will return. If the domains match, you’ll see the domain once. The app supplies its own name under **Name given by the app (not verified)**. Choose **Cancel** if you were not expecting this request or a return to an app on this computer.

### HTTPS {#https}

If your administrator has enabled the relay over public HTTPS on port 443, enter a host like `latex.example.com` or paste the page URL from your browser under **Your LaTeX Renderer address**. Choose **Continue**, sign in to Renderer and check the account at the top right before approving access.

### Agent {#エージェント}

Make sure you can open your Renderer, for example over your LAN or VPN.

1. For a private server, your administrator must register and run an agent that connects out to the gateway. Choose **Get a connection code**.
2. Sign in to Renderer and open **AI connections** from your account menu. If it’s missing, add `/oauth/relay` to the end of your server address and open that page. Enter the eight digits under **Connection code** and choose **Continue**. By default, you have five minutes to approve access from the moment the consent page opens. The code expires at that deadline.
3. Review the app and permissions and choose **Approve access**. Return to the original browser and choose **Check approval**.

### Permissions {#権限}

The defaults are `mcp:read` and `mcp:render`.

- **View documents and results** (`mcp:read`) — The app can also read logs and settings and download files.
- **Create, edit and convert documents** (`mcp:render`) — The app can also add and remove files within a document.
- **Allow stopping conversions** (`mcp:cancel`) — The app can stop queued and running conversions.
- **Allow deleting projects and conversion results** (`mcp:delete`) — The app can also delete revisions, change how long results are kept and choose the final version.
- **Allow personal font downloads and registration** (`mcp:fonts:prepare`) — The app can only download and register fonts for your personal use. If you skip this option, the related tools won’t appear in the list. Off by default. This version saves your choice only. It does not download or register fonts. [Permission changes since v1.12.2 Stable](/en/docs/updates/#permission-changes)

On Renderer, choose separately whether the app can cancel jobs or delete saved projects and results. Both start off. Deletion needs read or render access, which you can grant at the same time. Connect again to add permissions. Only permitted tools are listed. If the app shows an old list, refresh it.

With older HTTPS Renderers, the gateway shows an unchecked cancellation box only if the app requested it. Deletion requires an explicit request and existing read or render access.

If asked to select a permission, go back and choose one. When you connect by code through an older agent, Renderer shows an unchecked cancellation box only if the app requested it. You can’t grant deletion this way.

At the gateway, check **Server**, **Account** and **Permissions**. If the address or account name is missing, expand the entry to check its ID. Choose **Allow connection** if the details match.

**First message to check the connection**

> Can I use LuaLaTeX and TikZ on this server? Please check before compiling anything.

## Attachments and downloads {#添付とダウンロード}

For **ChatGPT**, your administrator must enable imports from file URLs. Renderer fetches attachments over the HTTPS route. The gateway fetches them for the agent.

Attach one TeX ZIP, 2–100 loose files or one PDF for inspection. PDFs are limited to 20 MiB. The original and report remain accessible for one hour after acceptance.

[Recover an attachment import](/en/docs/mcp/#添付の取り込み結果を確認する) / [Inspect a PDF attached in ChatGPT](/en/docs/mcp/#chatgptに添付したpdfを検査する)

Native file transfers in **Claude** require a published connector, approved file hosts and an eligible account. A custom connector alone cannot enable transfers. Turn on file transfers in Claude. Native uploads are off by default. Your profile needs gateway approval and `mcp:render`.

Where enabled, Claude accepts one ZIP, 1–10 nonempty loose files or one PDF for inspection per upload, and offers up to ten downloads per reply.

If the app cannot send files, upload a ZIP in the [Renderer web app](/en/docs/web/) or [send it in chunks](/en/docs/mcp/#chunked-upload).

Renderer defaults to 20 MiB per ZIP and 100 MiB across at most 500 extracted files.

The example configuration allows 20 MiB total per agent import and 200 MiB per download. Client and server limits also apply. Open protected PDF or TeX ZIP links in the approving browser and keep them private. Ask for a fresh link after expiry (ten minutes by default). For larger files use the Renderer web app.

## Manage connections {#接続を管理する}

Open [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) on the gateway in the browser you used for approval. Access lasts up to 30 days. Once it expires, reconnect from your AI app.

- **Disconnect** — Stops this connection and leaves saved documents in place. Then use **Forget connection** to remove the record.
- **Change connection method** — Approve the other method on the same Renderer with the same account and confirm the switch. This cannot add permissions or extend access.
- **Sign in again** — When prompted for HTTPS, approve the existing permissions with the original account and choose **Confirm sign-in**.

The gateway stores connection details, account IDs, display names when supplied by Renderer, authorizations and encrypted HTTPS credentials. The agent’s private key stays on your server. The gateway processes source files, attachments and results in transit without saving them permanently. Check your AI provider’s data policy as well.

## Troubleshooting {#接続できないとき}

- If two identical confirmation pages open together after you sign in over HTTPS, confirm the connection on only one of them.
- **Renderer connection could not be verified** — Check the public HTTPS URL, Renderer version and relay settings, then try again.
- `agent_upgrade_required` / `renderer_upgrade_required` — Ask the administrator to update the agent and Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Imports are disabled. Ask your administrator to enable them. [ChatGPT attachments](/en/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Check whether the delivery origin is allowed. [ChatGPT attachments](/en/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — If an attachment link expires, check whether the import succeeded before attaching the same files again. [Recover an attachment import](/en/docs/mcp/#添付の取り込み結果を確認する)
- For `gateway_busy`, wait `retryAfterSeconds` seconds. If you lost the reply, check whether the change took effect before sending it again.
- `SVG_NOT_RETRYABLE` — Retry SVG only if the PDF succeeded and SVG failed.
- `RETENTION_CONFLICT` — Check storage mode and current holds. Pin only unheld results in individual mode. Release only existing holds. Change expiry only for available, unprotected results no longer in use.
- For `invalid_client`, check the URL and register the app again.
- If the code is invalid, start over. For **Offline**, ask the administrator to check the agent.
- For **Under maintenance** or `429`, wait before retrying. If the response was interrupted, check the job before resubmitting.

## For server operators {#管理者向けの操作}

- [Connect Renderer to the public gateway](/en/docs/self-hosting/#ai-relay)
- [ChatGPT attachments](/en/docs/self-hosting/#chatgpt-attachments)
- [Operating your own public gateway](/en/docs/self-hosting/#public-mcp-gateway)
