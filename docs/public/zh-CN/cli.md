---
slug: cli
category: CLI
title: 通过 CLI 转换文档并获取结果
description: 在终端编译 TeX，下载 PDF、日志和页面预览。
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "d7573d2149d3"
translatedFrom: "97c9b3fde5e1"
---

在 `main.tex` 所在目录运行 `n624-latex main.tex`，即可将 PDF 保存到同一目录。首次使用请参见[安装 CLI](/zh-CN/docs/client/)配置连接。

运行 `n624-latex render --help` 或 `n624-latex admin --help` 可用终端语言查看帮助。在服务器上运行 `sudo n624-latex server config --help --format text`。服务器配置默认输出 JSON。脚本中的文档和管理命令请加 `--json`。

在终端中运行不带参数的 `n624-latex`，或运行 `n624-latex menu` (`latex-render menu`)。输入数字选择操作，按 Esc 返回上一级菜单，按 Ctrl+C 或结束输入可退出。切换连接仅对本次会话有效。确认删除或替换时，按回车取消。使用 `--json` 或重定向输入或输出时不会打开菜单。

在终端运行 `n624-latex jobs download` 或 `n624-latex admin api-keys rotate` 时可省略 ID。用上下键移动 `>` 后按 Enter，或输入编号。删除或轮换前请确认名称。

在管理 CLI 中，`api-keys get` 显示所有密钥，`revoke` 包括已过期但未吊销的密钥，`rotate` 仅显示有效密钥。如果列表和详情均返回 403，请核对输入的 ID 后再确认更改。批准登录申请前，请核对姓名、邮箱和身份提供商。无法识别申请人时不能批准。关联已有账号时，还要核对该账号的姓名和邮箱。

批准或拒绝前，CLI 会将所选申请的详情与列表核对。请核对登录提供方和该提供方的账号 ID。批准前，确认是新建账号还是关联已有账号，核对权限后输入小写 y。

从列表选择 Project、保存版本、Job 或 Source。选择“更多”翻页。可按状态筛选账户任务，包括一次性渲染，不含草稿预览。选择 Source 可查看文件。上次选择或新建的项目排在首位，切换连接后清空选择。

菜单可添加缺失文件或继续转换。使用 `--check-files` 时，如发现缺失文件，会在上传前停止。可为每个提示的路径重复使用 `--add-file`。只修改上传副本。

可在安装菜单中预览并确认卸载或集成设置。卸载时默认保留连接、密钥和技能。

修改草稿或文档要求时，菜单会显示并使用当前版本。如有冲突，请先比较并合并两份内容再重试。渲染或试渲染后，可查看状态、下载结果或查看错误。清理时，选择保存版本并确认要删除和保留的内容。

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## 身份验证 {#認証}

通常可在浏览器中打开设置页面并保存 API 密钥。

```sh
n624-latex setup --gui
```

在 SSH 等无法打开浏览器的环境中，通过**标准输入**注册密钥，避免密钥出现在命令行参数中。以下示例适用于 Bash 和 Zsh。运行第一行后粘贴密钥并按 Enter，然后继续执行。

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Windows 用户也可使用[安装程序的不回显输入框](/zh-CN/docs/windows/#インストール)注册密钥。

以下命令分别用于检查密钥保存状态和删除密钥。

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` 显示实际连接的源站和凭据来源：已保存的配置名称、环境变量 `LATEX_RENDER_API_KEY` 或无凭据。使用 `--json` 可以查看 `origin` 和 `credentialSource` 字段。

- 如果未明确选择连接，`LATEX_RENDER_API_KEY` 优先于已保存的密钥。
- `logout` 删除选中的配置文件，并显示仍然存在的旧版凭据文件的路径（JSON：`legacyCredentialPath`）。成功时，`removed` 始终为 true。`profileRemoved` 和 `legacyRemoved` 表示实际删除的内容。
- `n624-latex auth logout --remove-legacy` 即使没有配置文件也会删除该文件。其他配置文件中的副本会保留。本地 MCP 每次调用都会检查凭据。已开始的操作仍可能完成。清除环境变量或在服务器上撤销密钥需要分别操作。

### 指定服务器 {#接続先サーバー}

运行 **`n624-latex connection`**，在终端菜单中管理连接。

1. 输入名称、服务器的 HTTPS URL 以及该服务器签发的 API 密钥，添加连接。输入的密钥不会显示在屏幕上。
2. 如果有多个连接，请将最常用的连接设为默认连接。

`n624-latex main.tex` 使用默认连接。运行 `n624-latex --profile work main.tex` 可仅为该命令选择其他连接。对于 Local MCP，请在其启动环境中设置 `LATEX_RENDER_PROFILE=work`。

要沿用旧版本保存的密钥，请选择 **Import saved key** 并确认密钥所属的服务器。自动化时可运行 `n624-latex connection migrate work https://latex.example.com --confirm-origin`。已保存的密钥只会用于已确认的服务器。

要以非交互方式注册服务器，请通过标准输入传递密钥。

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

在 CI 中，可以同时设置 `LATEX_RENDER_BASE_URL` 和 `LATEX_RENDER_API_KEY`。如果明确选择了连接，则使用该连接保存的密钥。

## 设置与诊断 {#セットアップと診断}

运行 `n624-latex setup` 配置连接与集成。连接失败时，先用以下命令检查状态。如果找不到 `n624-latex`，请参见[检查安装与 PATH](/zh-CN/docs/troubleshooting/#インストール-ログイン)。

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` 以只读方式检查安装和凭据，不会输出 API 密钥的值。发现问题时返回退出码 `2`。

| 安装方式 | 更新与修复 |
| --- | --- |
| APT | [使用 APT 更新](/zh-CN/docs/client/#apt-版の更新)，软件包损坏时[重新安装](/zh-CN/docs/client/#状態確認と修復)。Local MCP 需要[手动注册](/zh-CN/docs/mcp/#local-mcpの登録)。 |
| Homebrew | [使用 Homebrew 更新](/zh-CN/docs/client/#homebrew-版の更新)，软件包损坏时[重新安装](/zh-CN/docs/client/#状態確認と修復)。可用 `n624-latex setup` 配置 AI 工具集成。 |
| 独立安装程序 | [在设置页面更新](/zh-CN/docs/client/#配布インストーラー版の更新)。可用 `n624-latex setup repair` 修复受管理的集成配置和启动程序。 |

卸载时请遵循[相应安装方式的步骤](/zh-CN/docs/client/#アンインストール)。设置页面仅在本机打开，并随 CLI 退出而关闭。

## 渲染 {#レンダリング}

### 直接转换 TeX 文件 {#tex-ファイルを直接変換する}

可在项目目录中指定 `.tex` 文件来生成 PDF。图片、参考文献和本地 `.sty` 文件等可通过项目内的相对路径引用。

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- 省略 `-o` 时，会在执行命令的目录中生成与输入同名的 PDF（例如 `main.pdf`）。
- LaTeX 出错时，会显示可确定的文件名、行号及作业 ID。如果转换或下载失败，上次成功保存的 PDF 仍会保留。

#### 选择 LaTeX 引擎 {#latex-のエンジンを選ぶ}

若要使用 XeLaTeX，请将引擎名写在文件名前面。

```sh
n624-latex xelatex main.tex
```

未指定引擎时，CLI 会检查文档开头的 `% !TeX program = xelatex` 或
`% !TEX TS-program = xelatex`。若文档中未指定，则检查
项目根目录的 `.n624-latex.json`。将此文件提交到
Git，即可在其他设备上使用相同的引擎。

```json
{"engine":"xelatex"}
```

默认使用 LuaLaTeX。只有服务器的 TeX 运行环境
包含日语集合时，才能使用 pLaTeX 和 upLaTeX。

| 引擎 | 迁移文档时应检查的设置 |
| --- | --- |
| LuaLaTeX | 检查依赖 `fontspec` 或 LuaTeX-ja 的文档设置。 |
| pdfLaTeX | 不支持 `fontspec`。请使用适用于 pdfLaTeX 的字体设置。 |
| XeLaTeX | 支持 `fontspec`。请检查是否有 LuaTeX 专用宏包。 |
| pLaTeX / upLaTeX | 选择匹配引擎的日文文档类。用 upLaTeX 编译 `jsarticle` 时需指定类选项 `uplatex`。 |

参考文献按文档中的宏包及设置处理。请一并上传 `.bib` 文件和自定义 `.bst` 文件。使用 BibTeX 的 pLaTeX 和 upLaTeX 文档分别由 pBibTeX 和 upBibTeX 处理。可在[渲染环境](/app/environment/)中分别查看 PDF 和 SVG的验证情况。

### 转换 ZIP 或获取多种输出 {#zip-複数の出力を指定する}

要上传 ZIP 或获取包含日志、预览及 SVG 的完整输出，请使用 `render` 子命令。

在`render`或`projects save`中使用`--engine xelatex`。默认使用 LuaLaTeX。`projects render`在当前运行环境中使用已保存的引擎。`jobs get`显示`runtimeDigest`，若环境有变化，还会显示`previousRuntimeDigest`。

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**示例**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- 未指定路径时使用当前目录；未指定 `--entrypoint` 时使用 `main.tex`。CLI 准备最多包含 500 个文件的输入包，并等待作业完成。入口可以是任意相对 `.tex` 路径，服务器会验证该文件是否存在及路径是否安全。
- 指定 `--svg` 可在 PDF 之外，将最外层公式和顶层 TikZ 图形分别提取为独立的 SVG。即使没有可提取的公式或图形，转换也会成功，SVG 输出中只会生成 `manifest.json`。

### 复用同一份输入转换多个文档 {#同じ入力から複数の文書を作る-source-の再利用}

若同一目录或 ZIP 包含多个入口，先用 `source upload` 上传一次，再复用输入包 ID，能节省上传时间。每个作业应使用单独的输出目录（`--output`）。

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

还可以查看已上传输入包的到期时间和文件列表，并保存原始 ZIP 或单个文件。如果已有同名文件，命令会停止而不覆盖。已保存项目的修订版请使用 `projects source`。

可按文件路径片段、项目名称或 ID、创建日期（UTC）组合筛选。 即使页面为空，也请保留筛选条件并使用 `nextCursor` 继续。

可用两个 UTC 时间代替 `--date`。包含开始时间 `--created-from`，不含结束时间 `--created-before`。

`skippedFileNameCount` — 按文件名搜索时，每页会显示因缺少文件列表而跳过的源文件包数量。

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] 输出清理、排除规则和重复上传
>
> - 请使用专用的输出目录。客户端会在上传文件或提交任务前检查目标位置，保存时再次检查。客户端会复制其他文件的内容并替换整个目录。由于 inode 会改变，请重新启动文件监视程序。客户端不接受硬链接数大于 1 的文件。在 POSIX 系统上，替换后的目录权限为 0700。如果文件系统支持，客户端会恢复文件时间戳，但精度可能会降低。
> - **清理旧输出。** 再次下载同一任务的结果时，服务器不再列出的文件仍会保留在本地。如果成功任务的所有结果均已过期，命令会返回退出码 `1`，本地文件保持不变。下载其他任务的结果时，仅删除上次 `job.json` 中记录且新结果中没有的生成文件。
> - **输出目录安全检查。** 含符号链接的路径会被拒绝。POSIX 系统还会检查所有者及组和其他用户的写权限。Windows 不执行 POSIX 权限位检查。
> - **自动排除输出。** 若 `--output` 指定项目内的子目录，下次打包只排除该目录，名称相似的其他目录不受影响。不能将项目根目录用作输出目录。
> - **跳过重复上传。** 如果服务器已有同一用户的有效 ZIP，且 SHA-256 相同，将返回 `uploadRequired: false`，无需重传。返回的输入包 ID 仅可用于同一用户的后续作业。

## 已保存的项目和修订版 {#保存projectと改訂}

可通过 CLI 管理和重新转换服务器上的项目和修订版，同一用户的 Web、API、MCP 及其他 API 密钥也可访问。临时使用 `render` 或 `source upload` 无需创建项目。

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** 如果未收到响应，请在 24 小时内使用相同的名称和 `--idempotency-key` 重试 `projects create`。如果省略密钥，CLI 会自动生成并在连接出错时显示。
- **`save`** 将本地目录或 ZIP 准备为输入包，并在指定项目中保存为不可变的修订版。添加 `--svg` 可将初始输出设为 PDF 和 SVG。
- **`render`** 从已保存的版本创建作业。只有指定 `--svg` 才会覆盖该版本的输出设置。如果未收到提交响应，请在 24 小时内使用相同选项和错误中显示的 `--idempotency-key` 重复执行命令。要请求新作业，请使用新密钥。
- **`list`、`get` 和 `jobs`** 可用 `--cursor` 获取下一页。
- **`delete`** 将项目从列表中隐藏，已有作业不会被立即彻底删除。删除后将无法下载各版本的源文件 ZIP。请先保存所需的版本。

### 共享草稿 {#cli-draft}

使用 `show` 返回的版本。将 UTF-8 文本下载到新文件，在本地编辑后成对提交草稿路径和本地文件。用返回的版本预览或保存。如有冲突，请另存一份并先合并。

`draft show` — 设置 `--page-size`（1–50）可分页列出草稿文件。将 `nextCursor` 传给 `--cursor`，直到 `nextCursor` 为 `null`。遇到 `DRAFT_VERSION_CONFLICT` 时，丢弃已读页面，移除 `--cursor` 并从头读取。

`draft put`：每次最多 100 个文件，每个 1 MiB，总计 4 MiB。

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### 文档要求 {#cli-requirements}

`edit` 需要完整的 `conditions.entries` 数组及版本（未设置时为 0）。`check` 需要运行环境检查请求。

- `entries.json`：`[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json`：`{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### 渲染功能、宏包和字体 {#cli-renderer}

标有 `not_checked` 的搜索结果未经验证。 宏包搜索还可能匹配发行包名称和辅助文件。

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### 更改输出保留设置 {#project-output-retention}

`cleanup` — 删除未受保护的结果. 请在 15 分钟内逐页确认。受保护的结果会保留，其他结果将立即不可用。稍后清理时释放空间。

`hours` 设置新任务的保留时间，`inherit` 恢复当前默认值。用 `target` 更改单个任务前，请检查 `plan.job`。缩短时间可能导致立即过期。

[查看项目输出保留设置](/zh-CN/docs/projects/#project-output-retention). 先预览并说明影响，确认后再带上 `--plan-hash` 重发。取消保留可能导致输出立即过期。 `release-all` 取消所有单独保留。最终版本仍受保护。 先应用 `individual`，再用 `pin`。任何模式都可以用 `release`。

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### 项目最终版本 {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[项目最终版本](/zh-CN/docs/projects/#project-final-version)

### 查看存储用量并清理版本 {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

在终端中，`cleanup` 和 `set-retention` 可省略 `--plan-hash`。查看新计划后输入 y 应用。 使用 `--plan-hash` 时，请指定项目和所有目标的 ID。 在菜单中选择本次会话提交的清理操作。其他情况下请提供原始 `planHash`。

- **`storage`** 显示源文件、产物和预留空间的大小，使用各源文件的版本、草稿和作业，以及账户上限。它不测量实际磁盘用量。
- **`plan-cleanup`** 只检查所选版本，不删除任何内容。`reasons` 为空的版本可以删除。`estimatedSourceBytes` 是以后可以释放的空间。`sharedSourceBytes` 会保留，因为其他版本、草稿或作业仍在使用相同的源文件。
- **会保留的版本。** 最新版本、已采用的版本、用 `protect` 保护的版本、有 PDF 检查记录的版本、草稿的起始版本，以及作业历史仍在引用的版本，都不能删除。
- **`cleanup`** 需要与计划相同的版本及其 `planHash`。如果此后引用或保护发生变化，则不删除任何版本并显示原因。文件空间在保存期限和备份保护结束后释放。24 小时内可用 `cleanup-status` 查看结果。
- **权限。** 查看和计划需要 `render:project:read`，`cleanup` 需要 `render:project:delete`，更改保护需要 `render:create`。

## 作业操作 {#ジョブ操作}

在 Jobs 菜单中可以查看制作详情。比较 PDF 时，留空 SHA-256 字段即可从制作详情中读取对应的值。使用命令时必须提供两个哈希值。

`jobs list` 需要 `render:read:own` 权限。使用 `--cursor <nextCursor>` 获取下一页。`--page-size` 的范围为 1 至 100（默认 50）。

自动清理输出后，任务会保留在历史记录中，直到记录过期。`status` 和 `detailAccess` 均为 `expired` 时，无法查看详情。

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000)：查看输入、条件和各阶段的测量值。用 `--limit` 指定数量，下一页将 `page.nextOffset` 传给 `--offset`。 有了 `render:pdf:inspect` 权限，还可以查看已保存的 qpdf 消息。 即使结构检查失败，PDF 也可能正常打开。 执行 `projects render` 或 `jobs retry` 后，在同一连接中用返回的任务 ID 运行 `jobs manifest <jobId>`。`fontEvidence.pinned` 显示固定的版本和 ID。如果服务器在受理时返回这些信息，命令行会自动在终端的标准错误输出或菜单结果中显示，无需额外请求。 固定的字体不一定在 PDF 中使用。
  - **PDF 结构检查**
    - `passed` — 通过
    - `failed` — 失败
    - `requires_review` — 需要复核
    - `not_checked` — 无法检查 PDF 结构。 第 8 版之前的检查可能因读取错误而显示失败。请重新请求报告。
- `jobs compare` (`render:pdf:inspect`)：先分别请求检查两个 PDF，等待两份报告生成。用任务 ID 和 PDF 的 SHA-256 指定两份检查报告，分别比较元数据、正文和页面图像。 仅凭摘要无法保证复现。PDF 和 SVG 可能不同。
  PDF 字体名称、嵌入和子集情况与每个任务固定的注册字体版本分开比较。不会启动新检查。缺失或不完整的记录不参与比较。

- **下载与等待。** 操作作业时，CLI 使用 API 密钥更新短期令牌。`jobs download` 在作业完成后替换输出文件。若等待期间中断或失败，原有文件会保留。`delete` 仅适用于已结束的作业。
- **同时保存输入包。** `jobs download --include-source` 除输出文件外，还会将原始输入 ZIP 保存为 `<sourceId>.zip`。如果无法获取输入包，命令会说明原因，并且不保存任何文件。
- **`--bundle`** — 将原始输入和结果保存到同一个 ZIP。`manifest.json` 记录任务、引擎、时间、生成信息、文件大小、SHA-256 和缺少文件的原因。`source.zip` 保持原样。
  对于已保存的项目，压缩包中的 `source.zip` 来自该作业实际使用的修订版。 下载该修订版还需要 `render:project:read` 权限。 对于草稿，`omitted` 会记录 `unsaved_draft` 和获取方法。如果仍是同一版本，请将其保存为修订版后下载。
- **重试整个作业。** `jobs retry` 使用已结束作业的输入、入口文件、引擎和输出格式将新作业加入队列。输入必须仍然保留，并且该作业的有效渲染密钥（包括轮换后的后继密钥）需具有 `render:create` 权限。在 24 小时内重复使用相同的作业 ID 和 `--idempotency-key`，可取回同一个新作业。密钥由 16–200 个 ASCII 字母、数字、`.`、`_`、`:` 或 `-` 组成，并以字母或数字开头。如果省略密钥，CLI 会自动生成，并在无法确认提交时于错误中显示。使用 `--json` 时，结果包含 `jobId`、`retryOfJobId` 和当前 `status`。退出码 `0` 表示已接受或重复请求成功，`1` 表示 CLI 或 API 错误，`130` 表示提交期间按下了 Ctrl+C。请用新 ID 运行 `jobs get` 检查作业是否完成。
- **操作时限。** 上传、渲染和下载合计时限为 30 分钟。此后服务器仍可能继续处理已接受的作业。请使用同一作业 ID 通过 `jobs get` 或 `jobs download` 继续操作。
- **获取更多 PNG 预览。** 默认只生成第 1 页。常规下载仅获取已生成的 PNG。指定 `--preview-page 2 5` 可生成相应页面，验证大小和 SHA-256 后保存。此操作不会重新编译 PDF，也不会延长保留期。
- **提前获取 PDF 和重试 SVG。** 对于 PDF 和 SVG 作业，可用 `--pdf-only` 在 SVG 完成前下载 PDF。若仅 SVG 提取失败，系统会保留 PDF 并标记部分成功。`retry-svg` 只重试 SVG，保留原 PDF。包括首次尝试在内最多 8 次，不延长保留期。若运行环境已更新，请创建新作业。参见[提前发布 PDF 与重试 SVG](/zh-CN/docs/api/#pdfの先行公開とsvgの再試行)。
- **通信失败时重试。** 查询状态时遇到临时通信错误会自动重试，身份验证和权限错误则直接返回。CLI 停止等待后，服务器可能仍在处理。请检查同一个 `<jobId>`，避免重复创建作业。参见 [CLI 等待与重试](/zh-CN/docs/reference/#cliの待機と再試行)。

## 输出文件 {#成果物}

关于提前下载 PDF、获取指定页面的 PNG 和重试 SVG，请参见[获取 PDF、PNG 和 SVG](/zh-CN/docs/outputs/)。

| 路径 | 内容 |
| --- | --- |
| `.render/result.pdf` | 成功生成的 PDF |
| `.render/compile.log` | LaTeX 编译日志 |
| `.render/errors.json` | 所有轮次的错误和警告。之前各轮的警告单独计数。 |
| `.render/job.json` | 最终作业状态 |
| `.render/previews/page-N.png` | 页面预览图片（最多 100 页） |
| `.render/svg/manifest.json` | SVG 与源文件位置、PDF 坐标的对应关系 |
| `.render/svg/objects/*.svg` | 各个公式和 TikZ 图形的独立 SVG |

## JSON 输出 {#json出力}

为任意 CLI 命令添加 `--json` 后，标准输出只包含一个 JSON 对象，不混入进度消息。结果与普通显示使用相同的 `client-core` 处理逻辑，不含 API 密钥或短期令牌。

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

成功和失败时的结构及退出码见 [CLI JSON 格式](/zh-CN/docs/reference/#cliのjson形式)。

## 附加字体 {#追加フォント}

上传后仅本人可用。只有管理员能共享自己的字体。其他用户可通过 TeX 读取原文件，因此只能共享允许再分发的字体。

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>`：按 ID 选择字体。可重复使用。 附加字体需要 LuaLaTeX 或 XeLaTeX. 最多选择 16 种字体 (64 MiB).

同一字体系列的 Regular 和 Bold 可使用不同文件。文件名和样式名不能重复，字重、倾斜或宽度至少有一项不同。可变字体不能与同系列其他字体混用。
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read`：查看字体列表和详情
- `render:fonts:write`：上传、禁用和删除字体
- `render:fonts:share`：与所有人共享（仅管理员）

- 检查字体依赖 (`render:fonts:read` + `render:project:read`)：`fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - 只读诊断源文件或修订版 — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — 配合 `--diagnosis` 指定一个含 1–32 个 UTF-16 代码单元的样本。 仅在运行环境中能确定唯一字体时检查单个字符。未检查的字符也可能受支持。
  - `tex_environment` — 请管理员检查 TeX 宏包和语言支持后重试。
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- 仅限管理员 (`render:fonts:write` + `render:fonts:share`)
  - 导出字体包：`fonts export pack.bin <id> [ids...]`
  - 导入字体包：`fonts import pack.bin`
  - 检查字体存储：`fonts diagnose` → `plan`
  - 清理过期上传：`fonts diagnose --repair <plan>`

请确认许可允许在服务器上使用、嵌入和共享。每次上传一个文件，不要打包。

可变字体请用 LuaLaTeX。不支持彩色字体。 `fonts show <id>` → `engines`.

## 审计日志 {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` 列出失败，包括拒绝和超时。JSON 保留每条记录并添加 `outcome`。

如果所有者的密钥可读取审计日志和系统状态，文本输出可能会在备份创建失败的结果旁显示“备份期间数据量增加了”。
