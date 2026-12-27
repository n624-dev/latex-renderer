---
slug: ai-connections
category: AI 和 MCP
title: AI 连接（自己的服务器）
description: 将 ChatGPT 或 Claude 连接到自己的 Renderer 并管理访问权限。
navOrder: 46
updated: "2026-12-26"
since: "v1.9.0"
revision: "c611131c84e4"
translatedFrom: "e34a0483e4c0"
---

如果你要通过公共网关连接自己的服务器，请按以下步骤操作。 [AI 连接（本站）](/zh-CN/docs/mcp/)

托管网关负责转发请求。要处理文档，你需要在自托管的 LaTeX Renderer 上拥有账号，且服务器已启用 AI 连接。文档、任务和输出文件保存在所连接的 Renderer 上。

## 添加应用 {#アプリを追加する}

管理员只需启用一次 HTTPS 中继或代理。下方两个表格中的网址都属于**公共网关**。

**ChatGPT**　在网页版的应用设置中启用开发者模式并创建应用。

| 字段 | 填写内容 |
| --- | --- |
| 名称 | 任意尚未用过的名称 |
| MCP 服务器网址 | `https://latex-mcp.n624.jp/mcp` |
| 身份验证 | OAuth |
| 客户端 ID 和密钥 | 两项都留空 |

**Claude**　打开插件页面，在添加菜单中选择自定义连接器。

| 字段 | 填写内容 |
| --- | --- |
| 服务器网址 | `https://latex-mcp.n624.jp/mcp` |
| 名称 | 任意名称 |
| 登录方式 | OAuth（自动检测） |
| OAuth 客户端 | `Claude's OAuth client (CIMD)` |
| 额外的请求头 | 无 |

两个目录都尚未收录此集成。如果无法添加，请检查套餐和工作区设置。

无论使用哪个应用，接下来的网关页面都需要填写**你自己的 LaTeX Renderer 地址**（例如 `latex.example.com`），并使用 LaTeX Renderer 账号登录。非公开服务器请改用连接码。

核对请求访问的网站和批准后返回的网站。如果域名相同，只显示一次。不要仅凭 **应用自报的名称（未经验证）** 判断。如果请求并非由你发起，或意外跳转到本机应用，请选择 **取消**。

## 选择连接 Renderer 的方式 {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

如果管理员已为网关配置公网 HTTPS 访问（443 端口），请在 **你的 LaTeX Renderer 地址** 中输入常用地址（例如 `latex.example.com`），也可以粘贴浏览器中的页面网址。选择**继续**，登录 Renderer 并授权。

### 代理 {#エージェント}

请确认能通过局域网或 VPN 等方式打开自己的 Renderer。

1. 对于非公开服务器，管理员需要注册并启动主动连接网关的代理。选择 **无法从互联网访问我的服务器** → **获取连接码**。
2. 登录 Renderer，从账号菜单中打开 **AI 连接**。如果菜单中没有此项，请在服务器地址末尾加上 `/oauth/relay` 并打开该地址。在 **连接码** 中输入 8 位数字，选择 **继续**。默认情况下，请在打开授权页面后的 5 分钟内完成授权。到期时连接码也会失效。
3. 核对应用和权限，选择 **允许访问**。返回原来的浏览器，选择 **查看审批状态**。

### 权限 {#権限}

默认权限为 **读取文档** 和 **创建、编辑和渲染文档**。如果显示 **允许取消渲染任务**，可按需勾选。授予读取或渲染权限后，仍需单独批准 **删除已保存的内容**。

在网关核对 **服务器**、**账号** 和 **权限**，选择 **确认连接**。

**用第一条消息检查连接**

> 这台服务器支持 LuaLaTeX 和 TikZ 吗？请先检查，暂时不要编译任何内容。

## 附件和下载 {#添付とダウンロード}

启用从 ChatGPT 导入附件的功能后，每次可提交一个 TeX ZIP 压缩包、2 至 100 个独立文件，或一个待检查的 PDF（上限 20 MiB）。PDF 原件和报告自受理起可访问 1 小时。

Renderer 默认限制为每个 ZIP 20 MiB，解压后合计 100 MiB，最多 500 个文件。

使用 HTTPS 时由 Renderer 获取附件，使用代理时由网关获取。

Claude 原生文件传输需要目录收录、文件主机获批和符合条件的账号。启用后，Claude 每次可上传一个 ZIP、1 至 10 个非空文件或一个待检查的 PDF，每条回复最多提供 10 个文件下载。

示例配置中，经代理导入的附件每次合计最多 20 MiB，下载每个文件最多 200 MiB。客户端和服务器的限制也适用。在授权时使用的浏览器中打开受保护的 PDF 或 ZIP 链接，请勿分享。链接过期（默认 10 分钟）后可请求新链接。大文件请从 Renderer 网页下载。

## 管理连接 {#接続を管理する}

在授权时使用的浏览器中打开网关的 [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection)。授权最长有效 30 天，到期后从 AI 应用重新连接。

- **断开连接**：停止此次连接的访问，保留已保存的文档。随后可用 **删除连接记录** 删除记录。
- **更改连接方式**：在同一台 Renderer 上使用原账号批准另一种方式并确认切换。不能增加权限或延长有效期。
- **重新登录**：HTTPS 提示重新登录时，用原账号批准原有权限并选择 **确认登录**。

网关保存连接信息、账号标识符、Renderer 提供的显示名称（如有）、授权记录和加密的 HTTPS 凭据。代理私钥留在自己的服务器上。网关转发源文件、附件和结果，不做永久保存。另请查阅 AI 服务的数据政策。

## 排查问题 {#接続できないとき}

- **无法验证与 Renderer 的连接**：请检查公开的 HTTPS 网址、Renderer 版本和中继设置，然后重试。
- `agent_upgrade_required` / `renderer_upgrade_required`：请管理员更新代理和 Renderer。
- `attachment_unsupported` / `ATTACHMENT_EXPIRED`：请管理员检查附件导入设置。链接过期时，先确认是否已成功导入，再重新附上相同文件。
- 遇到 `invalid_client` 时，请核对地址并重新注册应用。
- 连接码无效时请重新开始。显示 **离线** 时，请管理员检查代理。
- 显示 **维护中** 或 `429` 时请稍后重试。如果响应中断，重新提交前先检查任务状态。

## 服务器管理 {#管理者向けの操作}

在服务器设置中打开 **HTTPS 中继**，检查公开地址。`/mcp` 和 `/.well-known/oauth-protected-resource/mcp` 必须可通过 HTTPS 端口 443 访问。

也可以用 `sudo n624-latex server ai https status --json` 查看状态。用 `sudo n624-latex server ai https enable` 或 `sudo n624-latex server ai https disable` 预览更改，再在同一命令后加上 `--approval ID` 确认。Remote MCP 将重新启动。停用中继后，仍会保留与代理共享的密钥。

`server ai` 仍支持旧名称 `server chatgpt`。用 `--skip` 跳过设置。用 `sudo n624-latex server ai --connect https://latex-mcp.n624.jp` 注册代理，然后另行配置并启动服务。用 `sudo n624-latex server ai --status` 查看状态。

`--stop` 停止并禁用服务。`--retire-key` 会先撤销密钥再停止并禁用服务。如需轮换密钥，请在注册命令后加上 `--rotate-agent-key`。成功轮换密钥后，请重启代理服务。如果在 `--retire-key` 之后重新注册，请改为运行 `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`。
