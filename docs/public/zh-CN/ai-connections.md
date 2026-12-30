---
slug: ai-connections
category: AI 和 MCP
title: AI 连接（自己的服务器）
description: 将 ChatGPT 或 Claude 连接到自己的 Renderer 并管理访问权限。
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "3619b7f5d900"
translatedFrom: "c8b74e2519c7"
---

如果你要通过公共网关连接自己的服务器，请按以下步骤操作。 [AI 连接（本站）](/zh-CN/docs/mcp/)

托管网关负责转发请求。要处理文档，你需要在自托管的 LaTeX Renderer 上拥有账号，且服务器已启用 AI 连接。文档、任务和输出文件保存在所连接的 Renderer 上。

## 添加应用 {#アプリを追加する}

管理员只需启用一次 HTTPS 中继或代理。使用 HTTPS 时，稍后在网关页面填写自己的服务器地址。

**Claude 公共目录**

打开 `Connectors` → `Discover`，选择 `LaTeX Renderer`，然后选择 `Connect` 或 `Install` 进行连接。

**也可以使用自定义连接器**

1. 在连接器页面选择 `Add` → `Custom` → `Web`。
2. 输入名称和公共网关网址 `https://latex-mcp.n624.jp/mcp`，然后选择 `Continue`。
3. 保留自动检测到的 OAuth 设置，在 `OAuth client` 中选择 `Use Claude’s published identity (Recommended)`。无需添加请求头，直接选择 `Add`。

ChatGPT 目录尚未收录 LaTeX Renderer。下表用于手动配置 ChatGPT 或 Claude 的自定义连接器。

| 字段 | ChatGPT | Claude |
| --- | --- | --- |
| 第一步 | 在网页版的应用设置中启用开发者模式并创建应用。 | 在连接器页面选择 `Add` → `Custom` → `Web`。 |
| 名称 | 任意尚未用过的名称 | 任意名称 |
| MCP 服务器网址 | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| 身份验证 | OAuth | OAuth（自动检测） |
| 客户端 ID 和密钥 | 两项都留空 | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| 额外的请求头 | — | 无 |

如果无法添加，请检查套餐和工作区设置。

## 选择连接 Renderer 的方式 {#renderer-への接続方式を選ぶ}

核对请求访问的网站和批准后返回的网站。如果域名相同，只显示一次。不要仅凭 **应用自报的名称（未经验证）** 判断。如果请求并非由你发起，或意外跳转到本机应用，请选择 **取消**。

### HTTPS {#https}

如果管理员已为网关配置公网 HTTPS 访问（443 端口），请在 **你的 LaTeX Renderer 地址** 中输入常用地址（例如 `latex.example.com`），也可以粘贴浏览器中的页面网址。选择**继续**，登录 Renderer。授权前请确认右上角的账号。

### 代理 {#エージェント}

请确认能通过局域网或 VPN 等方式打开自己的 Renderer。

1. 对于非公开服务器，管理员需要注册并启动主动连接网关的代理。选择 **获取连接码**。
2. 登录 Renderer，从账号菜单中打开 **AI 连接**。如果菜单中没有此项，请在服务器地址末尾加上 `/oauth/relay` 并打开该地址。在 **连接码** 中输入 8 位数字，选择 **继续**。默认情况下，请在打开授权页面后的 5 分钟内完成授权。到期时连接码也会失效。
3. 核对应用和权限，选择 **允许访问**。返回原来的浏览器，选择 **查看审批状态**。

### 权限 {#権限}

默认权限为 `mcp:read` 和 `mcp:render`。

- **查看文档和结果** (`mcp:read`) — 应用还可以查看日志和设置，并下载文件。
- **创建、编辑和转换文档** (`mcp:render`) — 还可以在文档中添加和删除文件。
- **允许停止转换** (`mcp:cancel`) — 应用可以停止排队中或正在进行的转换。
- **允许删除项目和转换结果** (`mcp:delete`) — 还可以删除修订版、更改结果的保存期限和指定最终版本。
- **允许获取和注册个人字体** (`mcp:fonts:prepare`) — 只能获取和注册你自己的个人字体。不勾选此项，相关工具就不会出现在列表中。默认不勾选。此版本只保存你的选择，不会获取或注册字体。 [自 v1.12.2 Stable 以来的权限变更](/zh-CN/docs/updates/#permission-changes)

在 Renderer 中，可分别允许取消任务和删除已保存的项目及结果。两项默认均关闭。删除需要读取或渲染权限，可同时授予。要添加权限，请重新连接。列表只显示可用工具。如果应用显示旧列表，请刷新。

通过 HTTPS 连接旧版 Renderer 时，仅当应用请求取消权限时，网关才会显示默认未选中的复选框。删除权限需要应用明确请求，并且已有读取或渲染权限。

如果提示选择权限，请返回上一页选择。通过旧版代理使用连接码时，只有应用请求取消权限，Renderer 才会显示默认未选中的取消选项。此方式无法授予删除权限。

在网关核对 **服务器**、**账号** 和 **权限**，选择 **确认连接**。

**用第一条消息检查连接**

> 这台服务器支持 LuaLaTeX 和 TikZ 吗？请先检查，暂时不要编译任何内容。

## 附件和下载 {#添付とダウンロード}

**ChatGPT** 需要启用通过文件网址导入的功能。使用 HTTPS 时由 Renderer 获取附件，使用代理时由网关获取。

每次可提交一个 TeX ZIP 压缩包、2 至 100 个独立文件，或一个待检查的 PDF（上限 20 MiB）。PDF 原件和报告自受理起可访问 1 小时。

[恢复附件导入结果](/zh-CN/docs/mcp/#添付の取り込み結果を確認する) / [检查 ChatGPT 中的 PDF 附件](/zh-CN/docs/mcp/#chatgptに添付したpdfを検査する)

**Claude** 原生文件传输需要目录收录、文件主机获批和符合条件的账号。只有自定义连接器还不够。请在 Claude 中启用文件传输。原生上传默认关闭，仅向网关允许且具有 `mcp:render` 权限的配置文件开放。

启用后，Claude 每次可上传一个 ZIP、1 至 10 个非空文件或一个待检查的 PDF，每条回复最多提供 10 个文件下载。

无法添加附件时，可在 [Renderer 网页端](/zh-CN/docs/web/)上传 ZIP，或[分块上传](/zh-CN/docs/mcp/#chunked-upload)。

Renderer 默认限制为每个 ZIP 20 MiB，解压后合计 100 MiB，最多 500 个文件。

示例配置中，经代理导入的附件每次合计最多 20 MiB，下载每个文件最多 200 MiB。客户端和服务器的限制也适用。在授权时使用的浏览器中打开受保护的 PDF 或 ZIP 链接，请勿分享。链接过期（默认 10 分钟）后可请求新链接。大文件请从 Renderer 网页下载。

## 管理连接 {#接続を管理する}

在授权时使用的浏览器中打开网关的 [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection)。授权最长有效 30 天，到期后从 AI 应用重新连接。

- **断开连接**：停止此次连接的访问，保留已保存的文档。随后可用 **删除连接记录** 删除记录。
- **更改连接方式**：在同一台 Renderer 上使用原账号批准另一种方式并确认切换。不能增加权限或延长有效期。
- **重新登录**：HTTPS 提示重新登录时，用原账号批准原有权限并选择 **确认登录**。

网关保存连接信息、账号标识符、Renderer 提供的显示名称（如有）、授权记录和加密的 HTTPS 凭据。代理私钥留在自己的服务器上。网关转发源文件、附件和结果，不做永久保存。另请查阅 AI 服务的数据政策。

## 排查问题 {#接続できないとき}

- 通过 HTTPS 登录后，如果同时打开了两个相同的确认页面，只需在其中一个页面上确认连接。
- **无法验证与 Renderer 的连接**：请检查公开的 HTTPS 网址、Renderer 版本和中继设置，然后重试。
- `agent_upgrade_required` / `renderer_upgrade_required`：请管理员更新代理和 Renderer。
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — 导入已关闭，请管理员启用。 [ChatGPT 附件](/zh-CN/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — 检查是否允许该文件来源。 [ChatGPT 附件](/zh-CN/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — 链接过期时，先确认是否已成功导入，再重新附上相同文件。 [恢复附件导入结果](/zh-CN/docs/mcp/#添付の取り込み結果を確認する)
- 遇到 `gateway_busy` 时，请等待 `retryAfterSeconds` 秒。如果没有收到响应，请先核对结果，再决定是否重复写入。
- `SVG_NOT_RETRYABLE` — 仅在 PDF 已成功生成而 SVG 生成失败时重试 SVG。
- `RETENTION_CONFLICT` — 检查存储模式和现有保护。仅在单独存储模式下才能固定未受保护的结果。只能解除已有的保护。要更改到期时间，结果必须可用、未受保护且已停止使用。
- 遇到 `invalid_client` 时，请核对地址并重新注册应用。
- 连接码无效时请重新开始。显示 **离线** 时，请管理员检查代理。
- 显示 **维护中** 或 `429` 时请稍后重试。如果响应中断，重新提交前先检查任务状态。

## 服务器管理 {#管理者向けの操作}

- [将 Renderer 连接到公共网关](/zh-CN/docs/self-hosting/#ai-relay)
- [ChatGPT 附件](/zh-CN/docs/self-hosting/#chatgpt-attachments)
- [自行运营公共网关](/zh-CN/docs/self-hosting/#public-mcp-gateway)
