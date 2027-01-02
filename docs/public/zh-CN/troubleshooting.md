---
slug: troubleshooting
category: 故障排查与安全
title: 故障排查
description: 诊断登录、安装、转换和下载问题。
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "dd47f33534e1"
translatedFrom: "ff0af188ed88"
---

## 排查顺序 {#確認する順序}

1. **检查[服务状态](/status/)**，确认是否有全局故障或维护。
2. **检查已有作业。** 如果已开始转换，请在 Web 应用的**历史记录**中打开同一作业，或在 CLI 中运行 `n624-latex jobs get <jobId>`。
3. **检查诊断与日志。** 在结果页面查看“诊断”，或在本地检查 `.render/errors.json` 和更详细的 `.render/compile.log`。如果自动生成的文件中出现错误，请修改诊断信息中指出的源文件。

在管理菜单中打开[通知](/admin/notifications/)，查看未解决的问题和历史记录。数字表示未解决且未读的通知数。可通过每条通知中的链接排查问题。为所有人标为已读不会关闭问题。

只有所有者能看到字体通知。过去 24 小时内的临时故障与已确认的损坏分开显示。许可和安全问题需完成审核，损坏和兼容性问题需通过复检。自动操作失败后需重试成功或明确处理。

管理员可运行 `n624-latex admin notifications list` 或在 `n624-latex admin` 菜单中选择 `notifications` 查看未解决的通知。加上 `--all` 可查看历史记录。用 `n624-latex admin notifications get ID` 查看详情，用 `n624-latex admin notifications seen ID --yes` 为所有人标为已读。恢复后通知自动关闭。仅所有者可查看备份通知。

[通知发送](/zh-CN/docs/server-setup/#notification-delivery) — 问题出现和解决时各发送一次，最多尝试五次。所有者可检查失败状态和排队数量，修正设置后发送测试。

## 常见问题 {#代表的な問題}

### 安装与登录 {#インストール-ログイン}

- **找不到 `n624-latex`。**
  打开新的终端或 PowerShell 窗口。如果问题仍然存在，在 Linux 和 macOS 上检查 [PATH 设置](/zh-CN/docs/client/#linux-macos)，在 Windows 上检查[安装步骤](/zh-CN/docs/windows/#インストール)。
- **无法登录 Web 应用。**
  确认使用已注册的账号，并按管理员指定的方式登录（密码、OIDC 或 Cloudflare Access）。若 ChatGPT 或 Claude 连接失败，请参见[检查 Remote MCP 连接](/zh-CN/docs/mcp/#chatgptなどの接続を確認する)。
- **CLI 返回 `401` 或 `403`。**
  运行 `n624-latex auth status` 检查密钥注册状态。请管理员确认密钥有效并具有 `render:create` 和 `render:read:own` 权限，必要时[重新注册密钥](/zh-CN/docs/cli/#認証)。自托管用户还应检查[服务器 URL（`LATEX_RENDER_BASE_URL`）](/zh-CN/docs/cli/#接続先サーバー)。

### 上传与转换 {#アップロード-変換}

- **ZIP 中找不到主文档。**
  默认入口为根目录下的 `main.tex`。检查是否将外层目录一并压缩，或手动指定主文件的相对路径。参见 [ZIP 目录结构](/zh-CN/docs/projects/#構成)。
- **文件大小或扩展名被拒绝。**
  移除不必要的生成文件和不支持的文件，或配置 `.latexrenderignore`。请检查[支持的文件和限制](/zh-CN/docs/projects/#制限)。
- **转换一直排队，或连接中断。**
  服务器可能仍在处理。请重新打开同一结果页面，或查询同一作业 ID，避免重复提交。
- **找不到宏包或字体，或编译超时。**
  在[渲染环境](/app/environment/)中搜索可用的宏包或字体。若超时，请检查日志停止位置附近的复杂宏、大图片和 TikZ 图形。

### 下载输出文件 {#成果物の取得}

- **已生成 PDF，但没有 SVG。**
  如果结果为**部分成功**，请先保存 PDF，再选择**仅重试 SVG**。参见 [SVG 提取失败时的处理方法](/zh-CN/docs/outputs/#pdf-はあるが-svg-が失敗した場合)。
- **PNG 预览一直显示准备中。**
  稍候或重新打开同一页面。此时可直接下载已完成的 PDF。
- **目标位置被占用，或出现 `OUTPUT_BUSY`。**
  关闭打开目标 PDF 的阅读器，或等待正在向同一目录写入的其他进程完成，再重新下载。
- **结果已过期或存储空间不足。**
  结果过期后，请使用已保存的版本或本地文件重新转换。个人配额已满时，可删除不需要的已结束作业。如果服务器磁盘已满，请联系管理员。也可以[先查看计划，再清理](/zh-CN/docs/cli/#revision-cleanup)不再需要的已保存版本。

## 自托管服务器的渲染输出存储 {#output-storage}

在管理网页中打开 **系统 → 状态**，或运行 `n624-latex admin system status --json`。比较**配置的输出模式**与**实际使用的输出模式**，再检查**输出保护**、两项上限和**最近一次输出验证**。如果原因已知，会显示在**回退或失败原因**中。设置检查页面、`sudo n624-latex server config status` 和 `sudo /usr/bin/n624-latex server setup --plan` 也会显示相同的信息。

- **自动模式显示“监控”。** 渲染可以继续。Worker 检测到输出超过上限时会停止作业，但在检测到之前，用量可能已超过上限。请检查主机是否有可用的 loop 设备，或现有的 ext4、XFS 文件系统是否强制执行项目配额。某些 LXC 客户机两者都不提供。请让 Docker 保持 rootless，并使用主机能够验证的模式。
- **明确指定的模式显示“不可用”，或最近一次检查失败。** 请查看失败原因以及输出服务和 Worker 的日志。对于预先准备的存储，请确认已挂载且可写，并确认 Worker 和容器映射的 UID 能够访问工作区。修复所选模式，或在服务器设置中选择其他模式。Worker 不会自行切换明确指定的模式。
- **ZFS、Btrfs 或外部存储显示“部分”或“仅监控”。** 请检查所报告的共享上限，以及这些上限是否针对配置的输出额度强制执行。分配空间过大、ZFS 异步统计项目用量，或容器主机隐藏配额信息时，写入期间可能只能依靠实时监控。
- **tmpfs 提示内存不足，或大型文档转换失败。** 预检会将 tmpfs 输出额度分别加到 TeX 内存上限和启动阈值上，再与主机内存上限进行比较。选择**自动**（推荐）后，渲染输出不会存放在 tmpfs 中。

满足主机条件后，以 root 身份运行以下命令。辅助脚本会先停止激活套接字，再停止 Worker，然后根据配置的模式启动 Worker 或其套接字。

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

重新检查实际使用的模式和验证结果。更改模式的方法和前提条件请参阅[渲染输出存储](/zh-CN/docs/self-hosting/#output-storage)。

## 服务因内存上限而重启 {#service-memory-limits}

运行 `systemctl show -p Result,NRestarts,MemoryCurrent UNIT`，并使用 `journalctl -u UNIT` 查看服务日志。公共 MCP 网关写入单独的日志命名空间，查看时请添加 `--namespace=latex-renderer-mcp-gateway`。

- **`Result=oom-kill`。** 内核终止了该单元中的进程。即使单元用量低于 `MemoryMax`，整个主机内存耗尽时也可能发生。
- **日志中出现 `Reached heap limit` 或 `JavaScript heap out of memory`。** Node.js 的 JavaScript 堆已耗尽，其大小受 `MemoryHigh` 限制。进程会自行停止，因此 `Result` 显示 `core-dump` 或 `signal`，而不是 `oom-kill`。
- **服务变慢但没有重启。** 其内存用量持续高于 `MemoryHigh`，内核正在回收内存。

因内存耗尽而终止时，请将 `/sys/fs/cgroup/system.slice/<unit>/memory.events` 的变化与重启时的内核日志（`journalctl -k`）进行对照。`oom_kill` 计数包括两类内存耗尽所终止的进程。`max` 增加表示单元正触及硬性上限。重新创建 cgroup 时，计数可能会清零。

- 如果日志显示 `Memory cgroup out of memory`，请确认受限的 cgroup 就是该单元本身。只有当单元超过自身上限且主机有富余内存时，才通过 drop-in 提高 `MemoryHigh` 和 `MemoryMax`。
- 如果日志显示全局 `Out of memory`，请降低负载或增加内存。提高单元上限无济于事。

对于公共 MCP 网关和代理程序，还应检查是否提高了 `GATEWAY_MAX_*` 或 `RENDERER_RELAY_MAX_*`。请参阅[服务内存上限](/zh-CN/docs/self-hosting/#service-memory-limits)。

## 作业正在等待服务器资源 {#resource-wait}

等待服务器资源的作业会留在队列中，条件满足后自动启动。仅仅等待不会导致作业失败。如果不再需要，可以取消作业。

Worker 处于空闲状态且没有任务在等待时，上次测量结果过期属于正常情况。下次转换开始前会重新测量资源。

管理员可以在[系统页面](/admin/system/)的**启动条件**一项，或 `n624-latex admin system status --json` 的 `rendering.admission` 中查看未满足的条件、测量值和所需值以及测量时间。可以使用以下命令检查主机。

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **可用内存不足。** 停止不需要的服务或增加内存。如果所需的可用内存超过主机内存，任何作业都无法启动。此时会显示警告，请检查该设置。
- **压力较高。** 使用 `vmstat 5` 检查是否有备份、大量复制或 swap 使用。请先查明原因，再提高上限。
- **测量失败。** 如果无法读取 PSI，作业最多等待 30 秒，然后跳过该项检查并启动。页面会显示**无测量值**。

## 联系支持 {#問い合わせ}

- **联系服务器管理员。** 提供发生时间、停止的操作、错误代码及已知的作业 ID（`job_...`）。
- **报告问题或提出改进建议**，请使用[公开的问题跟踪页面](https://github.com/n624-dev/latex-renderer/issues)。请说明当时的操作、重现问题的步骤和条件，以及出现的错误代码，并删除敏感信息。
- **如需官方 ChatGPT 插件的非公开支持**，请发送邮件至 [contact@n624.jp](mailto:contact@n624.jp)。隐私问题或删除连接数据的请求也可发送到该地址。请在第一封邮件中说明所执行的操作，如有错误代码也请一并附上。

请勿在公开报告或第一封邮件中包含 API 密钥、Cookie、原始文档、PDF 或未经编辑的完整日志。
