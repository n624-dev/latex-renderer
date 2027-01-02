---
slug: server-setup
category: 自托管
title: 服务器设置向导
description: 从浏览器或终端为已准备好的服务器配置身份验证、HTTPS 和运行限制。
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "f26aa19339ac"
translatedFrom: "8d2377fb6e50"
---

## 选择设置方式 {#どの手順を使うか}

首次搭建时，请先[准备服务器](/zh-CN/docs/self-hosting/#準備するもの)，再用**浏览器**打开向导。已有服务器也可通过同一向导更改登录方式和运行限制。

- 在服务器上运行 `sudo /usr/bin/n624-latex server setup --plan`，检查所需软件包和可用磁盘空间。补齐缺少的项目后再运行一次。
- 首次安装分为五步。安装后，在概览中查看状态，每次应用一组设置。使用 `--ingress` 可直接打开“网络和 HTTPS”。自动检查不会延长会话。连续 10 分钟没有操作或启动满 30 分钟后，会话将关闭。
- 如果精简系统上的 Docker 提示缺少内核模块，请按提示准备后重试。例如，若需要 `nf_tables`，管理员可运行 `sudo modprobe nf_tables`。

## 在浏览器中打开 {#ブラウザで開く}

通过 SSH 以非 root 部署账号登录服务器并运行以下命令。**在设置完成前保持终端打开。**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. 首次搭建时，核对显示的准备工作，确认后输入 `PREPARE`。等待系统获取已签名的发行包、准备服务，并构建和验证首个 TeX 运行环境。
2. 查看终端显示的一次性专用 URL，有效期为 **5 分钟**。
3. 在服务器浏览器中打开，或通过 **SSH 端口转发**在本机访问同一端口。例如，若显示端口为 `41234`，请在本机另开终端运行以下命令，再在浏览器中打开向导给出的 URL。

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> 请勿与他人共享设置 URL，也不要将设置端口暴露到互联网或反向代理。

## 预览并应用设置 {#プレビューから適用まで}

1. **选择访问和登录方式。** 首次搭建时需设置 HTTPS 和首位所有者。请在专用的不回显输入框中填写密码或 OIDC 客户端密钥。
2. **查看预览。** 核对公开 URL 和登录方式。更改登录方式前，请趁当前仍可登录时准备好新方式所需的所有者身份信息。
3. **应用设置。** 等待服务启动或重启完成。
4. **登录并生成 PDF。** 在另一个浏览器窗口中[验证安装](/zh-CN/docs/self-hosting/#導入完了の確認)。

首次搭建并同时启用密码和 OIDC 时，先通过密码注册所有者，再为其注册 OIDC 的 `issuer` 和 `subject`。运行限制中的内存启动条件是作业启动前必须有的可用 RAM，运行内存上限是容器可用的 RAM。

Access 默认开启，OIDC 默认关闭。 `authentication.accessRequestsEnabled` (Cloudflare Access)、`authentication.oidc.requestsEnabled` (OIDC). 批准仅关联已验证的身份。提交申请要求同源，不创建会话。

如果向导提示无法写入审计日志，请检查操作结果。写入失败不会撤销已应用的更改。

在现有独立服务器上，从浏览器概览或终端菜单打开**更新由安装程序管理的 HTTPS 配置**。对于管理方已验证的专用 Nginx 配置，可以关闭或重新开启更新。没有管理记录的旧文件必须完全匹配，并由管理员确认一次。如果自行管理，请勿确认。只保存今后的更新策略。运行中的 Nginx 配置保持不变。

[Admin Web](/admin/system/) — **HTTPS 配置管理**

`n624-latex admin system status --json` 显示 HTTPS 管理状态。更新助手无法验证当前状态时，显示 `unavailable`。`managed` 本身并不表示可以自动更新。请继续单独管理自有代理。

- 在服务器上检查策略 — `sudo n624-latex server config ingress-policy status --format text`
- 设置中断后检查 — `sudo n624-latex server config status`
- 仅在需要恢复设置时执行 — `sudo n624-latex server config recover`

如果重新加载尚未完成或记录冲突，请停止操作并保留记录以供本地检查。

## 检查中断的变更 {#中断した変更を確認する}

- 若开始应用设置后浏览器等连接中断，请先检查同一操作的结果。
- 若向导进程已退出，请针对相同目标重启向导，在网页选择 **Recover** 或在终端选择 **`RECOVER`**。若所有者已注册，将沿用该注册信息并恢复至确认步骤。配置恢复不会将数据库回滚到旧备份。
- 恢复文件可能包含 TLS 或 OIDC 机密配置，请勿手动编辑。联系支持时，仅提供界面显示的错误码和出错阶段。

## 在终端中打开 {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

打开类别并选择要更改的设置。按 Enter 保留当前值。返回菜单查看更改。要使用自动 LAN HTTPS，请在网络与 HTTPS 类别中选择。

首次设置会显示前提条件和可用空间。可以注册代理或跳过。已安装的服务器可查看就绪状态和更新后的恢复状态，管理代理或选择本地恢复。输入 `APPLY` 前请核对目标。撤销所有外部密钥也会禁用渲染密钥。在 `n624-latex admin` 中选择 `tex` → `history` 查看原因和结果。

在终端执行 `config apply`、切换 HTTPS 中继、轮换或移除票据密钥时可省略 `--approval`。核对内容后输入 `y` 应用。执行 `restore apply` 时须准确输入备份名称。

恢复中断后，即使无法加载备份列表，也可在恢复菜单中选择 `RECOVER`，再输入 `RECOVER` 确认。

### 非交互式设置 {#non-interactive-server-settings}

使用这些命令进行首次自定义 HTTPS 或 Cloudflare 安装，也可修改身份验证、公开范围、运行限制和空闲策略。查看设置架构，并检查预览中的差异和影响。将返回的审批 ID 保存到 `approval`，然后提交同样的变更。

[首次设置](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress)（`--scope initial`）时，请省略 `--reason`。以下示例更改现有服务器的队列上限。

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

默认输出 JSON。使用 `--format text` 查看表格。退出代码为 0 成功，2 输入或审批无效，3 身份验证或权限不足，4 操作失败，5 需要恢复。中断后先检查 `server config status`，必要时运行 `server config recover`。切换身份验证方式前，用 `server auth prepare-owner` 为现有所有者准备新方式。通过标准输入或私有文件传递机密。 [首次安装、机密输入和 JSON 说明](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### 交互式登录恢复 {#interactive-auth-recovery}

用 `server auth oidc status` 查看 OIDC 状态。在终端运行 `server auth oidc confirm --owner-id ID`，所有者重新登录后再确认。用 `server auth oidc discard` 删除上一个密钥的本地副本。 如果密钥泄露，请立即在提供商处撤销该密钥，并删除本地保留的副本。

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

请使用私密且不记录会话的 root 终端。使用 OIDC 前，先禁止边缘节点记录正文、查询参数、标头和响应。 输入 `POLICY` 恢复先前的登录策略，或输入 `RETAINED` 恢复已确认的上一个 OIDC 密钥。输入内容不可见。批准前可按 `Ctrl+C` 取消。

**OIDC**  在隐私窗口中打开可信公共站点的 `/login/recovery/`。核对 HTTPS 主机和端口后再输入一次性代码。登录前请核对提供商地址。

### 更改运行中服务器的队列上限 {#稼働中のキュー上限を変更する}

`system config` 会显示每项设置的实际值、来源、主机默认值、单位和允许范围。例如，要将排队中和运行中的所有未完成作业限制为 50 个，请运行以下命令。

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

以下命令会清除覆盖值并恢复主机默认值。

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[设置](/admin/settings/) → **队列长度上限** → **编辑**。要清除覆盖值，请选择**恢复主机默认值**，输入原因并确认。设置和清除覆盖值需要 Admin API 的写入权限。只有所有者可以提高上限。

在管理页面的用户菜单中打开**用量和上限**，查看存储空间和未完成任务的用量、上限及设置来源。只有所有者可以提高上限，包括重置后上限变高的情况。降低上限会保留文件和已接受的任务。用户可在存储页面或通过 `n624-latex projects storage <project-id>` 查看自己的上限。

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### 渲染的启动条件 {#start-conditions}

启动前，Worker 会检查可用内存、内存压力、磁盘 I/O 压力和可用存储空间。只要有一项不满足，新作业就会留在队列中，待所有条件满足后自动启动。正在运行的作业会继续。这些检查不会预留内存，也不会改变正在运行的渲染的内存上限。

压力（Linux PSI）是指最近 10 秒内，所有活动进程因等待内存或磁盘 I/O 而停顿的时间比例。默认上限为内存 10%、磁盘 I/O 50%。可以输入大于 0 且不超过 100 的百分比，或输入 `off` 跳过该项检查。可用内存检查仍然有效。

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

内存压力的键为 `renderer_memory_psi_limit_percent`。如果上限较高或设为 `off`，作业可能在主机内存不足或存储过载时启动。此时渲染可能使其他服务变慢，或耗尽内存。只有 Owner 可以提高上限或关闭检查。在不支持 PSI 的主机上会跳过这些检查。

定期备份、TeX 定期更新、镜像自动清理以及过期文件的额外清理在开始前也会检查这一负载，并避免备份与镜像处理同时开始。定期备份最多等待 30 分钟，TeX 更新和镜像清理最多等待 24 小时，之后即使负载较高也会开始。但如果可用存储空间仍然不足，TeX 更新不会开始，而是显示错误。文件的额外清理会留给每小时必定运行的清理。安全更新、恢复、应用更新以及手动启动的任务不会等待。可在[系统页面](/admin/system/)查看等待中的任务和原因。

### 运行状态与指标 {#operating-states}

管理网页系统页面的**运行状态**面板，以及 `n624-latex admin system status --json` 中的 `health`，会分别显示各项服务、Worker、Docker、新作业的接收和渲染的启动。

- 待机是正常的停止状态。收到下一个请求或作业时，服务会启动。
- 主机资源不足时，渲染会等待，资源恢复后自动开始。这不是故障，无需重启任何服务。
- **未检查**表示没有当前信息。只有 Worker 使用 Docker 时才会检查 Docker。

服务器还可以为监控系统提供 Prometheus 指标，默认关闭。启用后，只有此主机的管理员能通过本地套接字读取，网站和 API 均不提供。服务器不保存历史记录，也不向外发送任何内容。应用此设置会重启 Worker。

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

各项值的含义、Prometheus node exporter 的连接示例和限制，请参阅[运行状态与指标（英文）](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md)。

### 使用 Image Manager 构建 {#runtime-builder}

默认关闭。启用前请先准备构建环境。当前 Runtime 将继续使用。 [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md)、`renderer.env`、`RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### 保留旧渲染镜像用于预览 {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — 关闭可节省磁盘空间。如果原镜像已删除，新预览将使用当前镜像，显示效果可能有所不同。已保存的 PDF 和已有的预览不会改变。

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### 资源长时间不足时限制新作业 {#shortage-limit}

默认情况下，资源不足时服务器仍会接受作业并让其等待。也可以设置为：连续指定的分钟数内没有任何作业能够开始时，停止接受新作业。请输入 5 到 1440 分钟。默认值 `0` 表示关闭。

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

限制生效期间，新作业、新的草稿预览和重试会返回 `503 RESOURCE_SHORTAGE`。已接受的作业会继续等待，仍可查看和取消作业以及下载结果。当测量显示可以开始处理、无法读取资源，或两分钟内没有测量时，限制即结束。只有再次经过完整的指定时间后，限制才会重新生效。维护模式与此无关，限制不会改变维护模式。

可以在[系统页面](/admin/system/)查看限制是否生效。只有所有者可以延长时间或关闭限制。上面的 30 分钟只是示例，并非基于测量的建议值。请观察该页面上的**等待时间**，并选择比该主机通常的资源不足更长的时间。

### 渲染结果和源文件保留 {#render-retention-controls}

**将保留设置应用于现有数据** — `POST /system/retention`、`admin:jobs:write`

- **要更改的数据** — 转换结果 (`outputs`) / 输入文件 (`sources`)
- **适用范围** — 一位用户 (`--user <user-id>`) / 所有用户

在管理界面中跳过某一页，该页的数据将保持不变。应用更改时，只会缩短本页计入更改数量的项目的期限。如果数据发生变化，请重新查看同一页并确认新方案。

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

在用户限制中设置保留时间和长期保存权限。只有所有者可延长历史记录保留期，包括重置。

- 下次清理 — 输入历史保留期 (`source_history_retention_days`), 审计日志保留期 (`audit_log_retention_days`).
- 新项目 (`project_output_mode`) — 限时保留 `timed`, 仅最终版 `final`, 选定的转换 `individual`, 最近一次成功转换 `latest`, 所有成功转换 `all`
- 允许无限期保留转换结果 (`allow_project_artifact_pinning`) — 是 `allow`, 否 `deny`

如果服务器或用户设置不允许无限期保留，无论默认设置如何，新项目的转换结果都会到期。已设为无限期保留的结果不受影响。

用 `--user` 在服务器上限内设置用户限制。将 `allow_project_artifact_pinning` 设为 `deny` 可禁止新增长期保留。现有保留不变。只有所有者能解除禁令。

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

在[管理端的设置页面](/admin/settings/)查看当前设置和更改影响，也可以使用 `n624-latex admin system config preview <key> [value]`。单次渲染结果、项目渲染结果和单次源文件的保留时长可分别设置，新任务在受理时记录这些值。草稿预览也会在受理时记录保留设置。适用于新接收的任务。清理未记录保留设置的旧条目时，使用主机的默认值。请参阅[输出保留期与下载保护](/zh-CN/docs/api/#render-retention)。

### 旧版本和手动部署 {#旧版-手動配置の場合}

> [!DETAILS] 直接运行 server-setup.mjs
>
> 如果未使用 APT，而是自行准备专用用户、Node.js 和 rootless Docker，并将验证过的发行包放在 `/opt/latex-renderer/current`，可直接运行 `server-setup.mjs`。新服务器的准备过程见[手动部署说明](/zh-CN/docs/self-hosting/#現在の提供状況)。
>
> | 操作                   | 启动参数     | 条件                                                       |
> | ---------------------- | ------------ | ---------------------------------------------------------- |
> | 修改现有认证或运行限制 | `--existing` | 已注册所有者，服务运行正常                                 |
> | 首次配置并注册所有者   | `--initial`  | 已准备发行包和运行环境，尚无运行中的配置或数据库           |
> | 修改受管理的专用 HTTPS | `--ingress`  | 已使用专用 standalone HTTPS。从共享 Nginx 迁移需单独处理。 |
>
> - **在终端中打开**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **在浏览器中打开**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

实现细节见[向导输入格式和恢复规范](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md)。

## 票据签名密钥 {#ticket-keys}

在服务器设置中轮换密钥。 `server setup --web` / `server setup --cui`. 重启 API 需要几分钟。正在进行的渲染会继续。 通常在 35 分钟后删除旧密钥。 如有泄露，所有者应立即在管理 → 系统中吊销旧密钥。该密钥签发的未过期票据将失效。

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

等待恢复：`sudo n624-latex server config recover`

## 字体设置和运行条件 {#font-status}

在已安装的服务器上，终端菜单中的“**字体设置和运行条件**”会说明如何查看更新。

**以管理员身份登录 → [字体](/admin/fonts/) → 从外部下载字体**

即使是现有服务器，外部下载和普通用户访问也默认关闭。初始只选中 Google Fonts。保存不会启动下载或自动更新。即使关闭下载，也能从文件添加字体。

选择来源，允许下载并保存。普通用户的下载权限需单独开启。

管理员允许从指定来源下载，所有者启用目标和每周常规更新。系统自动进行安全检查。固定版本和恢复后的暂停状态保持不变。

仍被引用的旧版本会受到保护。连续 30 天没有引用后才可移除。服务器会确认备份归档已创建、检查并发布，且创建备份的进程已读完字体数据。同一归档还必须在当前代中通过验证。

移除旧版本无需等待外部传输完成。传输失败时仍会发送通知。

要查看自己的更新目标和历史记录，请使用自己的管理员密钥执行以下命令。密钥需要读取系统信息的权限 `admin:system:read`。返回的回收设置是固定值，不能说明回收功能是否正在运行。

`n624-latex admin system font-updates --format text`

## 通知发送 {#notification-delivery}

默认不发送。安装后，服务器所有者可以在浏览器或终端中为每个目标选择事件，保存并发送测试。使用 HTTPS 和至少 32 个字符的 HMAC 密钥，或使用 SMTP。SMTP 可选择从连接开始使用 TLS（通常为端口 465），或使用 STARTTLS（通常为端口 587）。

可单独选择每种字体事件。消息不含个人字体名、文件名、文档名或项目名。

选择事件。所有地址字段留空可保留当前目标。更换或停用目标会清除待发消息。保留目标时，仅删除已取消选择的事件所对应的待发消息。

测试通知会发往已保存的目标。请先应用此渠道的更改，确认前请核对 ID。替换目标时 ID 会改变，ID 不包含地址。

已排队表示服务器已接受测试请求。请在目标端确认是否收到。如果无法确认请求是否已被接受，请先在管理网页的通知页面查看发送状态，再重试。

如果在核对期间此渠道已保存的目标或所选事件发生变化，设置向导会取消保存、停用或测试操作。请重新打开通知发送设置，核对当前配置。

问题出现和解决时各发送一次，最多尝试五次。所有者可检查失败状态和排队数量，修正设置后发送测试。

**Webhook (JSON)**

| 字段 | 含义 |
| --- | --- |
| `id` | 事件 ID |
| `kind` | 通知类型 |
| `state` | 状态 |
| `severity` | 严重程度 |
| `time` | 事件时间 |
| `text` | 消息 |
| `link` | 通知页面链接 |
| `backupFailure` | [失败原因（可选）](/zh-CN/docs/backups/)。示例：`data_growth`（备份期间数据量增加了） |
| `nextBackupAt` | 下次自动备份时间（UTC，可选） |

只有状态为 `opened` 的 `backup_failed` 事件才可能包含最后两个字段。

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
