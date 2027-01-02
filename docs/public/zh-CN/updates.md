---
slug: updates
category: 自托管
title: 更新服务器或回滚到上一版本
description: 应用正式版本、验证更新，并在失败时选择恢复或回滚步骤。
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "3b0e61da4037"
translatedFrom: "e1c0e639383b"
---

## 自 v1.12.2 Stable 以来的权限变更 {#permission-changes}

更新、重新连接或轮换密钥不会增加现有连接、API 密钥或旧版 `mcp` 授权的权限。

只能为自己添加个人字体。下载需要管理员允许并由本人明确勾选。两项权限默认均关闭。

- 使用 Remote MCP 或公共 MCP 时，请重新连接，在 Renderer 同意页面勾选 **允许获取和注册个人字体** (`mcp:fonts:prepare`)，批准后刷新工具列表。
- 新的 Local MCP 渲染密钥 — **搜索并添加我的字体** (`render:fonts:prepare`) + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`

管理员可以查看下次自动备份时间。旧设置可能不会显示该时间。

[字体设置和运行条件](/zh-CN/docs/server-setup/#font-status)

## 更新前的准备 {#更新する前に}

| 更改内容 | 操作位置 |
| --- | --- |
| 服务器应用 | **管理 → 软件更新** |
| TeX Live 版本或语言 | **管理 → TeX 环境**。参见[更改 TeX 环境](/zh-CN/docs/self-hosting/#tex環境の初期設定)。 |
| 本机 APT 软件包 `n624-latex` | [更新 APT 版](/zh-CN/docs/client/#apt-版の更新) |

[从 v1.6.9 或更早版本升级](/zh-CN/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)

1. [手动创建并验证加密备份](/zh-CN/docs/backups/#手動で作成する)。
2. 选择用户转换作业较少的时间段。
3. 维护模式保持 `normal`。

## 升级前检查 (v1.7.4–v1.7.8) {#update-preflight}

1. 从签名 APT 仓库安装 [`n624-latex`](/zh-CN/docs/client/#debian-ubuntu-の-apt-パッケージ)。仅安装软件包不会更改服务器。 [准备服务器](/zh-CN/docs/self-hosting/#準備するもの)
2. 运行 `sudo /usr/bin/n624-latex server update-preflight`，成功后运行 `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`。`VERSION` 为已发布的目标版本。
3. Updater 激活后，将应用更新到同一 [`VERSION`](#正式版を適用する)。如果之前已启用自动更新，预检会暂时改为仅通知。应用和 Updater 均更新成功后将恢复自动更新。保存策略或手动回滚会取消自动恢复。

如果单独安装的 Node.js 可执行文件和整个 Corepack 软件包与指定的官方归档文件内容一致，预检时会自动注册这两个工具。如果使用其他受支持的版本，或服务器无法联网，请[手动注册已验证的工具](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools)，然后重新运行预检。如果预检时无法复用所需版本的 GitHub CLI，服务器还需要访问 GitHub Releases 才能下载该版本。

## 更早的版本 {#旧版からの更新}

每步确认 Updater 版本。

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([保存副本、v1.7.2](/zh-CN/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [上述步骤](#update-preflight)

## 更新中断时 {#更新が失敗した場合}

页面会显示**失败的步骤**或**最后确认的步骤**、原因、当前版本以及接下来可执行的操作。可在**详细日志**中查看并复制操作 ID、技术错误和日志。

- 旧版提示 `Release vX has no latex-renderer-server-X.tar.gz asset` 时需预检。若已尝试应用，请先成功检查一次更新。
- `Update preflight paused.` 完成待办操作或恢复，用可信软件包修复或重装所列工具，再次运行预检命令。
- 如果更新程序切换中断，请先运行此命令恢复，再重试。

  ```sh
  sudo /usr/bin/n624-latex server updater-bootstrap recover
  ```

- **出现 `UPDATE_MAINTENANCE_ACTIVE`。** 维护结束后改回 `normal` 再更新。
- **出现 `Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`。** 按[更新失败后检查恢复点](/zh-CN/docs/backups/#更新失敗後の復旧点を確認する)中的步骤操作。

## 应用正式版本 {#正式版を適用する}

1. 以所有者账号登录，打开**管理 → 软件更新**（`/admin/updates/`）。
2. 选择**检查更新**。检查更新只会查找新版本。刷新列表可能会启动自动更新。
3. 选择推荐的版本，或通过**指定版本**输入并检查准确版本。核对目标版本，填写原因并选择**下载、验证并更新**。
4. 根据步骤和已用时间查看进度，直到状态变为**已成功完成**。
   - 如果显示应用已更新、等待切换更新程序，请检查同一操作的结果及更新程序详情。
   - 关闭浏览器不会中断更新。重启时如出现 `502`，请等待自动重连。重连之前，页面会保留最后确认的进度。
   - 如果执行操作的更新程序尚不支持记录步骤，则只显示状态和日志。管理页面中 TeX 环境的更新和回滚也以相同方式显示进度。
   - 如果未收到回复，所显示的操作可能由其他所有者或自动更新程序启动。重试前请检查当前版本和操作日志。
5. 在其他浏览器或隐私窗口中登录并转换一份典型文档，确认 PDF 可以下载，并检查应用和更新程序各自的版本。

如果 **Node.js, Corepack** 显示已恢复到之前的版本，请在服务器上查看所列服务在显示时间前后的日志。请单独检查当前候选版本的兼容性。

运行 `n624-latex admin update status --json` 可在 `toolchain.node` 中查看当前 Updater 使用的 Node.js 版本和支持的主版本。`toolchain.corepack` 显示已安装的 Corepack 版本，无法确定时为 `null`。

### 从 v1.7.2–v1.10.x 更新时的独立反向代理 {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

应用的 Updater 不会更改已安装的代理规则。更新后的 Renderer API 会把 v1.7.2 代理仍发送到 3100 端口的环境信息、PDF 比较和一次性 Source 下载请求转发到独立 Gateway。该转发路径对每个客户端地址允许每分钟 120 个请求、突发 20 个，超出后返回 HTTP `429`。

使用 v1.10.x 及更早版本的代理规则时，Renderer API 还会转发字体请求。上传时请保留 `Content-Length`。

如果管理网页的仪表板或系统页面、`n624-latex admin system status` 或 Admin API 的系统状态提示 **反向代理配置已过时**，请更新规则。如果由设置向导管理入口（包括 Akebi LAN HTTPS），请重新运行 `sudo /usr/bin/n624-latex server setup --web --ingress`，并应用核对后的设置。

如果自行管理 Nginx、Caddy 或 Apache，请从新版本的 `deploy/reverse-proxy/` 示例中合并相应规则，验证配置后重新加载代理。新规则会把 `/api/v1/fonts`、`/api/v1/fonts/*`、`/api/v1/environment`、`/api/v1/environment/*`、`/api/v1/pdf-inspections/compare` 和 `/api/v1/sources/downloads/*` 直接发送到 `127.0.0.1:3105`。请保留主机名、TLS 设置和访问控制。

## 通知和自动更新 {#通知と自動更新}

在**更新策略**中，可选择默认的**仅检查并通知**或**验证后自动应用**。

- 自动应用仅适用于正式版（Stable）。
- 自动更新开始后，其 systemd 服务会等待更新结束。应用和 Updater 都完成切换后，服务以成功结束；更新停止或失败时会记录错误。
- 要在专用验证环境试用候选版本（RC），请在版本栏明确指定形如 `vX.Y.Z-rc.N` 的已发布标签。

## 字体设置和运行条件 {#font-updates}

在[管理页面](/admin/fonts/)选择字体来源，查看共享字体和上次更新结果。在应用的[字体](/app/fonts/)页面查看个人存储用量。

每周更新仅适用于管理员和服务器所有者的字体。管理员允许从指定来源下载，所有者启用目标和每周常规更新。系统自动进行安全检查。固定版本和恢复后的暂停状态保持不变。

只有旧版本连续30天没有被引用，且服务器确认当前环境的备份已完成并通过验证，才可将其删除。

移除旧版本无需等待外部传输完成。传输失败时仍会发送通知。

查看自己的更新目标和历史记录（`admin:system:read`）。

```sh
n624-latex admin system font-updates --format text
```

仅启用每周更新。请替换编号、修订号和原因。保存不会立即启动更新（`admin:system:write`）。

```sh
n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes
```

## 回滚到上一版本 {#前の版へ戻す}

此版本不支持单独回滚应用。请使用更新前已验证的恢复点还原数据库和全部存储内容，并恢复恢复点清单中记录的、已通过来源验证的发行版。 [恢复数据](/zh-CN/docs/backups/#データを復旧する場合)

`schema_migrations.version` 的最大值必须与该版本 `deploy/migrations` 中最后一个文件的编号一致（v1.7.8 → 49、v1.7.3–v1.7.7 → 48、v1.7.2 → 32）。

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** 这些版本支持已签名的 TeX 安全公告。如有为 v1.7.2 设置的 Runtime 覆盖配置，请将其移除。如果保护已暂停，Image Manager 会在重新检查后解除暂停。在公告目录发布之前，暂停可能会持续。这种情况下，目录发布后或更新到 v1.8 及更高版本后即会解除。

仅在恢复到 **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** 时，才需要通过覆盖配置保留 Runtime，并将 `--record-recovery-pause` 的输出保存到恢复日志中。

v1.7.2 运行期间，签名 TeX 安全公告检查、启用时的保护、自动修复与重试以及镜像自动检查都会暂停。请避免使用**检查最新版本**、**应用更改** 和回滚 TeX 环境。这些手动操作可能会在未核对签名公告的情况下更换 Runtime。

要恢复保护，请更新到 v1.8 或更高版本。在 v1.7.3–v1.7.8 中，暂停状态可能会持续到公告目录发布为止。请在 **管理 → TeX 环境** 中查看重新检查的结果。Image Manager 会根据当前的签名检查点核对正在使用的 Runtime。如果无法安全更换受影响的 Runtime，转换会继续并显示警告。启用自动安全更新时，系统会重试。

构建和运行 TeX Runtime 时，系统信任工作进程账号及其 rootless Docker 守护进程。转换也使用同一守护进程，因此一旦该账号或守护进程遭到入侵，Image Manager 从中记录的签名修复证据也不再可信。由 Image Manager 拥有的构建器计划在 [issue #553](https://github.com/n624-dev/latex-renderer/issues/553) 中实现。

参见[旧版迁移与特殊恢复](/zh-CN/docs/reference/#旧版からの移行と特殊復旧)和[更新程序实现规范及保留策略](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)。
