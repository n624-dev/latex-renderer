---
slug: api
category: API
title: 公开 API
description: 通过 HTTP 上传 ZIP、查询转换状态并获取 PDF。
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "d335361c839a"
translatedFrom: "ce91cc588729"
---

## 使用流程 {#利用の流れ}

准备渲染 API 密钥（`lrk_...`）和[符合要求的 ZIP](/zh-CN/docs/projects/#構成)。若想直接试用，请参见文末的 [curl 示例](#curlの例)。

1. **预约输入包（Source）。** 在本机计算 ZIP 的字节数和 SHA-256，通过 `POST /api/v1/source-tickets` 预约输入包。
2. **上传 ZIP。** 仅当响应中的 `uploadRequired` 为 `true` 时，才使用返回的 URL 和短期 `uploadTicket` 通过 `PUT` 上传 ZIP。如果同一用户已有相同且有效的 ZIP，可直接复用。
3. **创建作业。** 指定就绪的 `sourceId` 和主文档的相对路径（`entrypoint`），通过 `POST /api/v1/render-tickets` 创建作业。单次转换也可使用将前三步合并的[旧版流程](#ジョブ作成)。
4. **查询状态并获取输出。** 使用返回的短期 `jobTicket` 轮询 `GET /api/v1/jobs/{jobId}`，完成后获取 PDF 等文件。

OpenAPI 定义见[预约与作业创建（gateway.openapi.yaml）](/openapi/gateway.openapi.yaml)及[上传与结果获取（renderer.openapi.yaml）](/openapi/renderer.openapi.yaml)。

## 身份验证和权限范围 {#認証とスコープ}

所有认证信息均通过 HTTP 请求头 `Authorization: Bearer <TOKEN>` 发送。

- **使用 API 密钥（`lrk_...`）的操作**包括预约输入、创建作业、操作已保存项目、重新签发作业令牌（`job-tickets`）及重试 SVG。
  - `render:create`：创建作业，创建、重命名和删除项目，保存修订版，以及设置修订版保护。
  - `render:read:own`：刷新自有作业的短期令牌，查看项目及历史记录。
  - `render:project:read`：读取已保存修订版的文件、差异和 Source ZIP，查看项目存储用量，并规划修订版清理。签发密钥时请明确选择。
  - `render:project:state:read`：读取文档条件、已采用的修订版和 PDF 审阅记录。
  - `render:project:state:write`：更改文档条件、采用修订版并记录 PDF 审阅。
  - `render:project:delete`：执行已保存修订版的清理。
  - `render:draft:read`：读取共享草稿的元数据和文件。
  - `render:draft:write`：打开、编辑和保存共享草稿。
  - `render:pdf:inspect`：为该密钥拥有的作业请求并读取 PDF 检查结果。
  - `render:fonts:prepare`：Local MCP 仅获取并注册密钥所有者的个人字体。不勾选时，工具不会出现在列表中。该工具还需要 `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`。轮换密钥、更新或重新连接不会为现有密钥添加此权限。 [自 v1.12.2 Stable 以来的权限变更](/zh-CN/docs/updates/#permission-changes)
- **使用短期令牌（`uploadTicket` 和 `jobTicket`）的操作**包括上传 ZIP、查询作业状态、取消作业、获取输出和删除作业。使用续期票据取消或删除任务时，密钥还需要 `render:create` 权限。

读取或更改文档状态以及执行修订版清理的权限，需要在签发密钥时明确选择。

> [!WARNING]
> 请勿将 API 密钥、`uploadTicket` 或 `jobTicket` 放入日志、URL 查询参数或待上传的源 ZIP。

在管理界面轮换 API 密钥后，新密钥可以为现有作业刷新令牌、使用相同的 `Idempotency-Key` 重新获取创建响应，并重试 SVG 提取。旧密钥及其令牌立即失效。如果新密钥具有渲染权限，排队中的作业可以继续。这适用于升级后进行的轮换。

单独签发的密钥执行这些操作时会收到 `404`，即使它们属于同一服务账号。密钥泄露时请将其撤销。同一用户的各个密钥共享输入和已保存的项目，并可使用共享输入创建新作业。如果历史记录条目显示 `detailAccess: "different_connection"`，请使用拥有该作业的连接打开详情。

## API 端点 {#apiエンドポイント}

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | 任务历史 (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | 检查网关是否响应。无需身份验证。HEAD 不返回正文 |
| `GET` | `/api/v1/source-tickets` | 使用渲染 API 密钥读取当前 ZIP 限制 |
| `POST` | `/api/v1/source-tickets` | 预约输入包或复用同一用户的已有 ZIP |
| `PUT` | `/api/v1/sources/{sourceId}/content` | 上传并验证输入 ZIP |
| `GET` | `/api/v1/sources/downloads/list` | 按从新到旧的顺序列出单次渲染的源文件（`cursor`、`pageSize`） |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | 获取单次渲染源文件的状态、到期时间和文件列表 |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | 下载为单次渲染创建的源文件的原始 ZIP |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | 使用 `path` 按原始字节下载单个文件 |
| `POST` | `/api/v1/render-tickets` | 从已有输入创建作业、重试 SVG，或预约旧版单作业上传 |
| `POST` | `/api/v1/job-tickets/{jobId}` | 为自有作业重新签发 `jobTicket` |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | 以一个 ZIP 获取已结束作业的输出（`includeSource=true` 时附带源文件） |
| `PUT` | `/api/v1/jobs/{jobId}/source` | 在旧版单作业流程中直接上传 ZIP |
| `GET` | `/api/v1/jobs/{jobId}` | 查询作业状态和错误信息 |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | 取消排队或处理中的作业 |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | 获取 PDF、日志、结构化错误和 SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | 获取 `page-N.png` 页面预览（例如 `page-2.png?dpi=300`） |
| `DELETE` | `/api/v1/jobs/{jobId}` | 将已结束的作业标记为待删除 |
| `GET` / `POST` | `/api/v1/projects` | 列出或创建已保存的项目 |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | 查看项目详情与版本历史、重命名或删除项目（隐藏记录） |
| `GET` | `/api/v1/projects/{projectId}/draft` | 获取共享草稿的元数据和文件列表 |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | 读取指定草稿版本中的文本 |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | 打开共享草稿 |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | 对指定的确切草稿版本批量应用更改 |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | 生成或复用指定版本的 PDF 预览 |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | 将草稿保存为不可变的修订版 |

### 环境、字体和诊断 {#api-environment}

标有 `not_checked` 的搜索结果未经验证。 宏包搜索还可能匹配发行包名称和辅助文件。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | 读取渲染环境和限制 |
| `GET` | `/api/v1/environment/profiles` | 读取写作配置及其验证状态 |
| `POST` | `/api/v1/environment/packages/check` | 检查指定宏包是否已安装 |
| `GET` | `/api/v1/environment/packages/search` | 搜索宏包名称 |
| `GET` | `/api/v1/fonts` | 列出字体 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | 检查字体依赖 (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | 导入字体包 (仅限管理员、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | 导出字体包 (仅限管理员、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | 检查字体存储 (仅限管理员、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | 上传字体 (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | 查看字体详情 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | 与所有人共享（仅管理员） (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | 禁用字体 (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | 删除字体 (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | 检查指定字体是否已安装 |
| `GET` | `/api/v1/environment/fonts/search` | 搜索字体名称 |
| `POST` | `/api/v1/environment/requirements/check` | 将文档要求与 Runtime 进行比较 |
| `POST` | `/api/v1/environment/requirements/probe` | 将小型测试文档加入队列，或读取其结果 |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | 使用已结束作业保留的输入和设置，将新作业加入队列 |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | 读取部分诊断信息 |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | 按字节偏移或行号读取日志 |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | 读取作业输入、Runtime 和输出文件的标识符 |
| `POST` | `/api/v1/pdf-inspections/compare` | 比较两个 PDF 的检查结果 |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | 读取或请求指定 PDF 的检查 |

如需获取执行详情，请使用 `Prefer: render-production-v1`。如需同时获取字体信息，请改用 `Prefer: render-production-v2`。旧版服务器可能会忽略不支持的偏好设置并返回 HTTP 200。如果使用 v2 时清单中缺少 `production` 或 PDF 比较结果中缺少 `executionComparison`，请使用 v1 重新发送相应请求。

`fontEvidence` / `fontDiff` — PDF 字体名称、嵌入和子集情况与每个任务固定的注册字体版本分开比较。不会启动新检查。缺失或不完整的记录不参与比较。

- `GET /api/v1/job-tickets/{jobId}/manifest`：查看输入、条件和各阶段的测量值。用 `limit` 指定数量，下一页将 `page.nextOffset` 传给 `offset`。 (`Prefer: render-production-v5`) 有了 `render:pdf:inspect` 权限，还可以查看已保存的 qpdf 消息。 即使结构检查失败，PDF 也可能正常打开。
  - **PDF 结构检查**
    - `passed` — 通过
    - `failed` — 失败
    - `requires_review` — 需要复核
    - `not_checked` — 无法检查 PDF 结构。 第 8 版之前的检查可能因读取错误而显示失败。请重新请求报告。
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — 报告最多显示六行 qpdf 消息，并标明是否有省略。 `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare`：先分别请求检查两个 PDF，等待两份报告生成。用任务 ID 和 PDF 的 SHA-256 指定两份检查报告，分别比较元数据、正文和页面图像。 仅凭摘要无法保证复现。PDF 和 SVG 可能不同。

### 修订版和存储空间 {#api-revisions}

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | 将就绪输入保存为不可变的修订版 |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | 查看指定版本的作业历史 |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | 列出已保存修订版的文件，或通过 `path` 读取文本 |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | 比较同一项目的两个已保存修订版中的一个文件。使用 `nextOffset` 继续读取 |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | 重新渲染指定版本 |
| `GET` | `/api/v1/projects/{projectId}/document-state` | 读取条件、采用状态以及可选的修订版更改历史 |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | 在预期版本上替换条件 |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | 设置或清除已采用的修订版 |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [查看项目输出保留设置](/zh-CN/docs/projects/#project-output-retention)（`render:project:state:read`） |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — 删除未受保护的结果 (`plan.cleanup`). 先预览并说明影响，确认后再带上 `planHash` 重发。取消保留可能导致输出立即过期。 `release-all` 取消所有单独保留。最终版本仍受保护。（`render:project:state:write`） |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [项目最终版本](/zh-CN/docs/projects/#project-final-version)（`render:project:state:read`） |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [项目最终版本](/zh-CN/docs/projects/#project-final-version)（`render:project:state:write`） |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | 列出或记录项目的 PDF 审阅 |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | 读取项目存储用量、所有者可见的 Source 引用和账号配额 |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | 设置或清除已保存修订版的显式保护 |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | 规划清理所选的已保存修订版 |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | 使用当前计划的哈希执行清理。24 小时内以相同的选择和哈希重新提交，会返回原有结果 |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | 通过查询参数 `planHash`，可在清理后 24 小时内查看哪些修订版已删除。结果不存在或已过期时返回 `{"cleanup":null}` |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | 下载已保存的原始 Source ZIP |

> [!DETAILS] 已保存项目的 API 及维护模式下的行为
>
> - **共享草稿预览。** 使用具有 `render:create` 和 `render:draft:write` 权限的 API 密钥发送 `version`。获取所返回 `jobId` 的令牌后，同一用户可以读取预览的状态和输出文件。共享预览的令牌没有取消或删除权限。
> - 列表使用 `cursor` 和 `pageSize` 分页。保存版本（`POST .../revisions`）需要 `sourceId`、`entrypoint`、`displayName` 和 `originalFilename`。此操作会复用同一项目中没有创作配置且 `sourceId`、`entrypoint`、`engine`、`outputs` 和 `fontIds` 均匹配的版本。渲染版本（`POST .../render`）必须提供长度为 16 至 200 个字符的 `Idempotency-Key`。省略 `outputs` 时沿用该版本的初始设置。
> - **维护模式限制**
>   - `reject-new-jobs`：可查看、重命名和删除项目，保存版本并准备输入。不能创建新作业。
>   - `read-only`：允许查看。禁止修改项目和写入源文件，包括已预约的上传。
>   - `lockdown` (`503 LOCKDOWN`)：拒绝新请求、查看和下载，并中断传输。正在运行的渲染任务会返回队列，等待管理员解除暂停。即使只暂停片刻，预览生成、PDF 检查和文档测试也会返回队列。

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — 设置 `pageSize`（1–50）可分页列出草稿文件。将 `nextCursor` 传给 `cursor`，直到 `nextCursor` 为 `null`。遇到 `DRAFT_VERSION_CONFLICT` 时，丢弃已读页面，移除 `cursor` 并从头读取。

`GET /api/v1/job-tickets/list?status=failed&pageSize=20`：可按状态筛选账户任务，包括一次性渲染，不含草稿预览。 下一页：`status=failed&cursor=<nextCursor>`.

自动清理输出后，任务会保留在历史记录中，直到记录过期。`status` 和 `detailAccess` 均为 `expired` 时，无法查看详情。

**`POST /api/v1/projects`** `Idempotency-Key` 请求头可选。在 24 小时内使用相同的名称和密钥重试即可获取原项目 ID。 更改 `displayName` 会返回 `409 IDEMPOTENCY_CONFLICT`。如果项目已删除，服务器会返回 `410 IDEMPOTENT_RESOURCE_GONE`。

## 下载为单次渲染创建的源文件 {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — 可按文件路径片段、项目名称或 ID、创建日期（UTC）组合筛选。 即使页面为空，也请保留筛选条件并使用 `nextCursor` 继续。 `nextCursor` → `cursor`.

可用两个 UTC 时间代替 `date`。包含开始时间 `createdFrom`，不含结束时间 `createdBefore`。

`skippedFileNameCount` — 按文件名搜索时，每页会显示因缺少文件列表而跳过的源文件包数量。

`retentionReason=project` — 项目使用期间保留。 `retentionReason=job` — 任务使用期间保留。

`retention.state=none`、`retention.reasons=["revision"]` — 项目使用期间保留。 `retention.reasons=["job"]` — 任务使用期间保留。

使用具有 `render:read:own` 权限的渲染 API 密钥，并提供源文件 ID。该 ID 可从源文件预留、作业状态或直连 Remote MCP 的 `create_source` 结果（`source.id`）中获取。只要源文件仍被保留，便可下载自己拥有的、已就绪且符合单次渲染下载条件的源文件，即使尚未创建作业或作业已失败。系统会在创建时记录下载资格。编辑或保存项目时创建的源文件需通过项目 API 获取。

`create_source` 优先复用可下载的匹配源文件。如果只有来源不明的旧源文件，并且存储配额允许，工具会保存一个可下载的副本。如果副本会超出所有者的存储配额，工具会返回旧源文件，并将可选字段 `source.downloadUnavailableReason` 设为 `"legacy_origin"`。该 ID 仍可用于渲染，但两个单次渲染下载接口都会对该 ID 返回 `404 SOURCE_NOT_FOUND`。

下载单个文件时，将文件在 ZIP 中的完整相对路径进行 URL 编码后作为查询参数 `path` 的值，并保留原始拼写和大小写。两个接口均以附件形式返回内容，并提供 SHA-256 `Content-Digest`、带引号的十六进制 SHA-256 `ETag`，以及以字节为单位的 `X-Source-Download-Size`。下载的 ZIP 可以重新上传。

源文件不存在、无权访问或指定文件缺失时返回 `404`。`409 SOURCE_NOT_READY` 表示上传尚未完成。`410` 通过 `SOURCE_EXPIRED`、`SOURCE_DELETED` 和 `SOURCE_ARCHIVE_UNAVAILABLE` 分别表示已过期、已删除和归档缺失或未通过完整性验证。`429 SOURCE_DOWNLOAD_LIMIT` 表示所有者或服务的并行下载数已达上限。请在一次传输结束后重试。

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` 会将已结束作业的输出和原始源文件（`source.zip`）放入同一个 ZIP。需要使用拥有该作业且具有 `render:read:own` 权限的渲染 API 密钥，不需要 `jobTicket`。省略 `includeSource` 时，ZIP 只包含输出。仅包含仍在保留期内的输出，预览和日志可能比 PDF 更早过期。服务器会在开始传输前检查所有文件，只要有一个不可用，整个请求就会失败。作业仍在运行时返回 `409 JOB_NOT_FINISHED`，输出不可用时返回 `410 ARTIFACT_NOT_AVAILABLE`。如果连接提前中断，ZIP 不完整，请丢弃并重试。

`manifest.json` 记录任务、引擎、时间、生成信息、文件大小、SHA-256 和缺少文件的原因。`source.zip` 保持原样。

对于已保存的项目，压缩包中的 `source.zip` 来自该作业实际使用的修订版。 下载该修订版还需要 `render:project:read` 权限。 对于草稿，`omitted` 会记录 `unsaved_draft` 和获取方法。如果仍是同一版本，请将其保存为修订版后下载。

## 创建作业 {#ジョブ作成}

### 方法一：先准备可复用的输入，再创建作业（推荐） {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. 预约输入包。

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**对同一操作使用仍有效的同一个 `Idempotency-Key` 重发 `POST` 请求时**

大小或 SHA-256 有变化 → `409 IDEMPOTENCY_CONFLICT`。请求内容相同时，响应取决于 Source 的状态。

- 预约仍有效且 nonce 可用 → `200` (`uploadRequired: true`, `uploadTicket`)
- 正在上传 → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — 已保存的 ZIP 存在且大小与记录一致 → `200` (`uploadRequired: false`)
- `ready` — 已保存的 ZIP 缺失或大小与记录不符 → `409 SOURCE_NOT_READY`。请使用新键重新预约。

2. 仅当 `uploadRequired: true` 时上传 ZIP，大小和 SHA-256 必须与预约值完全一致。 `PUT` 成功时返回 HTTP `204`。

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. 使用就绪的 `sourceId` 创建作业。`entrypoint` 默认为 `main.tex`，`outputs` 默认为 `["pdf"]`，不允许单独请求 `["svg"]`。可用空间低于设定下限时，新的作业请求会返回 `503 STORAGE_PRESSURE`。渲染已保存的修订版、新的草稿预览以及仅重试 SVG 时也是如此。旧版单作业流程中的预约会在上传时检查空间。如果管理员启用了自动限制，在资源长时间不足期间，新的作业请求会返回 `503 RESOURCE_SHORTAGE`。已接受的作业以及使用相同 `Idempotency-Key` 重发的请求不受影响。

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

ZIP 已上传，因此响应不含 `uploadTicket` 和 `uploadUrl`。

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### 方法二：旧版单作业流程（预约后直接上传） {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

向返回的 `uploadUrl`（`/api/v1/jobs/{jobId}/source`）发起上传，使用 `uploadTicket` 以 `PUT` 发送 ZIP。成功返回 HTTP `204`。

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] 输入保留期与 Idempotency-Key
>
> - **孤立输入与引用保护**。以原始过期时间（默认 1 小时，可通过 `source_orphan_retention_minutes` 设为 5 分钟到 24 小时）和渲染保留期限中的较晚者为准。受理单次渲染作业时会记录输入的保留时长（默认 7 天）。后续使用同一输入的单次渲染作业可以延长保留期限。已保存的项目版本、草稿输入和未记录输入保留策略的旧版作业可以让输入在期限过后仍可复用。最后一个此类引用消失时，如果已过期，输入就无法使用，并会进入清理范围。引用不会让上传中或删除中的输入重新变为就绪。
> - **`expiresAt` 的含义。**`uploadRequired` 为 `true` 时，输入票据返回上传预约的过期时间（10 分钟）。输入就绪后，票据返回上文所述的有效期限。[Web 应用的输入页面](/zh-CN/docs/web/#source-downloads)在下载元数据中使用相同的期限。如果引用使输入仍可复用，或输入无法下载，则下载元数据中的 `expiresAt` 为 `null`。MCP 的 `sourceRef` 最长有效 15 分钟，不会延长输入的保留期。
> - 源文件是否可下载取决于其创建方式。如果能确认旧源文件是为单次渲染创建的，也可以下载。来源不明的旧源文件仍可能用于渲染。项目修订的输入文件通过项目下载接口获取。
> - **`Idempotency-Key` 的处理。** 复用相同 ZIP 时，该键自受理起保留 24 小时，重发不会续期。有效期内用同一键提交不同内容返回 `409`；原输入过期返回 `410`，已删除返回 `404`，仍在上传返回 `409`。24 小时后可复用该键，无需等待定期清理，也不会恢复原输入。

### 提前获取 PDF 与重试 SVG {#pdfの先行公開とsvgの再試行}

Web 和 CLI 的具体步骤参见[获取 PDF、PNG 和 SVG](/zh-CN/docs/outputs/)。

- **提前获取 PDF 与 `stages`。** 对于 PDF 和 SVG 作业，在 SVG 完成前即可获取验证通过的 PDF 和预览。作业 `status` 表示所有请求输出的总体结果。`stages.pdf`（含 `sha256`）和 `stages.svg`（含 `attempt`）分别返回各阶段状态、完成时间和错误。旧版作业不会被推断补全这些字段。
- **仅重试 SVG。** 使用 API 密钥向 `POST /api/v1/render-tickets` 发送请求（不能用 `jobTicket` 认证），提供 `{"retrySvgJobId":"job_..."}` 和 `Idempotency-Key`。服务器返回原 `jobTicket`，仅重新执行 SVG 提取，不重新编译 PDF 或延长保留期。在原输入、PDF 和运行环境一致时，包括首次在内最多 8 次。SVG 诊断位于 `svg/compile.log`、`svg/errors.json` 和 `svg/dependencies.json`。

> [!DETAILS] svg/manifest.json 的坐标与结构（schemaVersion 2）
>
> SVG 保存为 `svg/objects/math-NNNNNN.svg` 或 `tikz-NNNNNN.svg`，带有 `Content-Type: image/svg+xml` 和 `Content-Disposition: attachment`。若对象数量不符，或含外部引用、脚本、事件属性等主动内容，整个作业将失败。`svg/manifest.json` 记录对应关系。新输出始终使用 `schemaVersion: 2`，同时保留对旧版本 `1` 的读取兼容。没有可提取的内容时，`objects` 为空数组。
>
> - **坐标系（`coordinateSystem`）。** `id` 和 `page` 从 1 开始。单位是 PDF 点（1/72 英寸），原点在页面左上角，x 向右、y 向下。
> - **位置已确定（`placementStatus: "known"`）**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **位置不确定（`placementStatus: "unknown"`）。** 如同一行有多个公式而 SyncTeX 无法区分位置，系统不会返回推测坐标，将省略 `page`、`x`、`y`。此时的 `width` 和 `height` 是提取出的 SVG 自身尺寸。在 PDF 上叠加前必须检查 `schemaVersion` 和 `placementStatus`。
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## 上传 ZIP {#zipアップロード}

此端点用于旧版单作业流程中已预约的作业。如果先准备独立输入，请使用 `PUT /api/v1/sources/{sourceId}/content`。

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## 作业状态 {#ジョブ状態}

| 状态 | 含义 | 客户端操作 |
| --- | --- | --- |
| `reserved` / `uploading` | 已预约或上传中 | 在有效期内发送 ZIP |
| `queued` / `validating` / `running` | 排队、验证或转换中 | 间隔一段时间后再次查询 |
| `succeeded` | 成功 | 获取 PDF 及其他所需文件 |
| `failed` / `timeout` / `rejected` | 失败、超时或拒绝 | 检查错误信息 |
| `canceled` | 已取消 | 必要时创建新作业 |
| `deleting` / `deleted` / `expired` | 删除中、已删除或已过期 | 必要时重新创建 |

### 输出保留期与下载保护 {#render-retention}

`retention.deadline`, `retention.reasons` — 源文件或结果的保存期限和原因。链接单独到期。 `none` = 无期限, `unknown` = 未知.

一次性任务的输出被自动清理后，只要 Source 和任务历史仍可用，就能重试。

新作业的产物从 PDF 发布时间起计算保留期限，单次渲染默认保留 7 天，项目修订渲染默认保留 30 天。未记录发布时间时以完成时间或最后更新时间为准。到期后，即使磁盘文件仍待清理，也不能开始新下载。Web、API、渲染器和 Remote MCP 均遵循此规则。在过期前开始的下载、ZIP 获取和 MCP 读取仅在传输期间自动续订防删除保护，完成或断开后释放。异常退出时，保护自上次续订起 5 分钟后到期。如果续订失败，传输中止，不会恢复已过期的输出。

每个新任务在受理时记录保留设置。更改适用于新任务。[项目最终版本](/zh-CN/docs/projects/#project-final-version)会无限期保留所选 PDF 和已发布的 SVG。请参阅[管理端的保留设置](/zh-CN/docs/server-setup/#render-retention-controls)更改最终版本不会取消单独保留。删除作业或项目或重试 SVG 前，请解除这两种保护。

## 常见错误 {#共通エラー}

报告错误时，请提供响应头 `X-Request-Id` 的值。标准 JSON 错误中的 `error.requestId` 也包含相同的值。对于 MCP 和 OAuth，请查看响应头。

无论请求成功还是失败，HTTP API 都会返回此响应头。传入的 ID 可包含 1 至 128 个 ASCII 字符（字母、数字、`_`、`-`、`=`）。如果 ID 缺失、无效或符合已知的凭据格式，API 会生成一个 UUID。此头字段的值会记录在日志中，因此切勿在其中填写凭据或文档内容。公共 MCP 网关始终分配新的 UUID，并在经过身份验证的 HTTPS 调用中将其传给 Renderer。

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP 状态 | 含义 | 何时重试 |
| --- | --- | --- |
| `400` | 输入、请求头或 ZIP 内容无效 | 修正输入后执行 |
| `401` / `403` | 令牌无效、过期或权限不足 | 检查凭据及权限后执行 |
| `404` / `410` | 作业或输出不存在（含其他密钥所有的作业），或原数据过期 | 必要时创建新作业 |
| `408` | `UPLOAD_TIMEOUT` | 重新上传 |
| `409` | 作业状态不允许或 `Idempotency-Key` 冲突 | 先检查当前状态 |
| `429` / `503` | 限流、容量不足、队列已满或正在维护 | 等待后可重试 |

## curl 示例 {#curlの例}

以下完整示例适用于 Linux Bash。在 `source.zip` 所在目录中运行，依次预约、上传、每 2 秒查询一次（最多 60 次）并保存 PDF。需要 `curl`、`jq`、`sha256sum` 及 `uuidgen`。使用自托管服务时，请修改 `base`。

> [!DETAILS] 上传 ZIP 并获取 PDF
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

查询 60 次后若仍在等待，可稍后使用显示的 `jobId` 检查同一作业。若 `jobTicket` 已过期，请使用创建作业时的 API 密钥调用 `POST /api/v1/job-tickets/{jobId}` 获取新票据。以下各语言示例演示预约作业和上传 ZIP。

## PowerShell {#powershell}

> [!DETAILS] PowerShell 示例
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] JavaScript / TypeScript 示例
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python 示例
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## 附加字体 {#追加フォント}

上传后仅本人可用。只有管理员能共享自己的字体。其他用户可通过 TeX 读取原文件，因此只能共享允许再分发的字体。

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

使用 `POST /api/v1/fonts` 以 `application/octet-stream` 格式发送不超过 32 MiB 的 TTF、OTF、TTC 或 OTC 文件。`licenseText` 的上限为 64 KiB。服务器会记录原始的 `.otc` 文件名，并以 `.ttc` 为扩展名保存文件。若文件重名，整个导入操作都会停止。所有格式均按保存后的文件名比较，不区分大小写。

文件名使用 ASCII，含扩展名在内最多 128 字节。
依次发送一行 UTF-8 JSON、LF 和字体原始字节。将总字节数填入 Content-Length。

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

渲染 Source 和保存修订版时使用 `fontIds`。编辑和草稿预览继承已保存的选择。MCP 无法上传字体。 附加字体需要 LuaLaTeX 或 XeLaTeX. 最多选择 16 种字体 (64 MiB). `"fontIds": ["font_…"]`

重试保存草稿时，`fontIds` 的顺序不限。省略该字段可沿用字体，发送 `[]` 可清空选择。

同一字体系列的 Regular 和 Bold 可使用不同文件。文件名和样式名不能重复，字重、倾斜或宽度至少有一项不同。可变字体不能与同系列其他字体混用。

要检查字体，请向 `POST /api/v1/fonts/check` 发送 `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` 或 `{"projectId":"project_…","revisionId":"revision_…"}`。响应包含 `items`、`candidates`、`unavailable`、`truncated`。

添加 `"diagnosis":{"characters":"A字"}` 后，`diagnosis.items` 将按原顺序返回本地诊断结果。示例文本最多可含 32 个 UTF-16 代码单元。`not_checked` 表示未确认。此操作不会下载或选择字体。

在 `GET /api/v1/job-tickets/{jobId}/diagnostics` 中加入 `Prefer: diagnostics-fonts` 即可获取 `diagnostics.missingFonts`。

管理员可以向 `/fonts/export` 发送 `{"fontIds":["font_…"]}`，再将收到的 `application/octet-stream` 文件发送到 `/fonts/import` (≤ 16 种字体, 32 MiB)。 要清理已过期的上传，请向 `/fonts/diagnose` 发送 `{}`，并在 `{"repair":"…"}` 中使用返回的 `plan`。

保存时也会检查继承的字体是否与所选引擎兼容。 每个进程最多可同时导出两个字体包。 `503 FONT_EXPORT_BUSY` 表示需要等待 `Retry-After` 指定的秒数后重试。

请确认许可允许在服务器上使用、嵌入和共享。每次上传一个文件，不要打包。

可变字体请用 LuaLaTeX。不支持彩色字体。 `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

`faces[]` 中的 `version` 是文件内的版本，未知时为空字符串。仅在可读取时返回 `licenseName` 和 `licenseText`。`fsType` 非零也可注册。如果转换时禁止嵌入字体，诊断中可能出现 `font-embedding-restricted`。
