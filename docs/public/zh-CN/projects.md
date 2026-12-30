---
slug: projects
category: 项目
title: 准备 TeX 文件和 ZIP 压缩包
description: 了解可上传的文件和大小限制，并为各引擎设置模板和参考文献。
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "a7b907121d36"
translatedFrom: "e33ba17897df"
---

## 项目目录结构 {#構成}

- **单文件文档。** 在 Web 应用中直接上传 `.tex`，或在 CLI 中运行 `n624-latex main.tex`。
- **包含图片、参考文献或多个源文件的文档。** 保留相对路径。在 Web 应用中，可一次选中所有文件或选择整个文件夹，也可以打包为**一个 ZIP**。CLI 支持直接指定目录。
- **创建 ZIP。** 选择项目目录中的 `main.tex`、`images/` 等内容进行压缩。如果把外层目录也打包了，转换时请将入口设为 `project/main.tex` 这样的相对路径。

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**入口文件和相对路径**
默认入口是项目根目录下的 `main.tex`。即使选择子目录中的 `.tex` 文件（例如 `docs/main.tex`）作为入口，**编译工作目录仍然是项目根目录**。例如，要从 `docs/main.tex` 引入同目录下的 `body.tex`，应写作 `\input{docs/body.tex}`。如果写作 `\input{body.tex}`，编译器会在项目根目录下查找 `body.tex`。

## 最简日文示例 {#日本語の最小例}

默认引擎为 **LuaLaTeX**。将以下日文文档以 UTF-8 编码保存为 `main.tex` 即可试用。

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

[渲染环境](/app/environment/)可以搜索可用宏包和字体。这份清单在部署时从实际的渲染器容器生成，与 Remote MCP 搜索使用同一数据源。如果缺少宏包，请将 `compile.log` 中的相关消息告知服务器管理员。

- **宏包和文档类** — `\documentclass{article}`, `\usepackage{tikz}`
- **字体** — `Harano Aji`

## 各引擎的模板与参考文献 {#エンジン別のテンプレートと書誌}

请从 UTF-8 编码的 `main.tex` 开始。文档为空时，编辑器提供 `article` 和 `report` 模板。选择 pLaTeX 或 upLaTeX 后，还可以使用日文模板 `jsarticle`。上文 LuaLaTeX 示例中的 `ltjsarticle` 需要包含日文集合的环境。

| 引擎 | 文档类示例 | 字体设置示例 | 传统 BibTeX 参考文献 | 使用 `biblatex` 的 Biber 参考文献 |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` 或 `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | 日文运行环境的字体映射 | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | 日文运行环境的字体映射 | pBibTeX, `jplain` | Biber |

pLaTeX 和 upLaTeX 需要日文集合。`fontspec` 可用于 LuaLaTeX 和 XeLaTeX。表中的示例以 UTF-8 进行验证。如需在编辑器中编辑 Shift_JIS 或 EUC-JP 文件，请参阅[准备 UTF-8 副本](/zh-CN/docs/web/#ブラウザーで文書を編集する)。

参考文献的处理方式由文档决定。传统方式使用 `\bibliographystyle{plain}`（日文示例使用 `jplain`）和 `\bibliography{references}`。使用 Biber 时，请在导言区加入 `\usepackage[backend=biber]{biblatex}` 和 `\addbibresource{references.bib}`，并在正文中加入 `\printbibliography`。两种方式都需要 `\cite{sample}` 以及包含相应条目的 `.bib` 文件。表中的组合是渲染器镜像 CI 用来检查引用和参考文献是否正确解析的代表性示例。

## 已保存的项目和修订版 {#保存projectと改訂}

再次转换前，请在修订版菜单中查看固定字体的文件名、版本和 ID。在转换历史或字体检查中展开附加字体。如果可以查看同一条注册记录，还会显示字体系列和样式。无法确认的版本不会用当前版本替代。

在 Web 应用（`/app/`）中转换的文档会保存到项目中。

- **自动保存修订版。** 当同一项目的内容、主文档、引擎和输出格式构成新的组合时，系统会创建新版本。已有版本仍保留在项目历史中。更改所选字体或创作配置也会生成新版本。
- **转换以前的版本。** 点击**重新转换**，使用已保存的文档和引擎再次运行。此处选择其他输出格式，只会向同一版本的转换记录添加新结果。
- **跨工具共享和删除。** 同一用户可在 Web、CLI、HTTP API 和 MCP 中访问相同的项目和版本。删除项目会将其从列表中隐藏，已有输入数据和输出文件按各自的保留期限清理。需要立即彻底删除时，请联系管理员。有效版本引用的输入数据也计入用户存储配额。参见[项目共享和保留规则](/zh-CN/docs/reference/#保存プロジェクトの共有-保持)。删除后将无法下载各版本的源文件 ZIP。请先保存所需的版本。

从修订版菜单（…）查看转换记录并指定最终版。删除项目也会删除草稿。最新修订版的 ZIP 不含未保存的更改。

**[存储空间和修订版清理](/app/storage/)**

若空间仍不足，请选择项目并删除旧修订版。 修订版将立即删除，无法恢复。保留期和备份保护结束后才会释放空间。

### 更改输出保留设置 {#project-output-retention}

**删除未受保护的结果** — 请在 15 分钟内确认。只有本页标记为删除的结果会立即变为不可用。稍后清理时才可能释放空间。每页均显示应用更改的截止时间。各结果的保留期限单独显示。

选择“**不删除，前往下一页**”会保留本页的结果。删除按钮只显示本页要删除的结果数。确认后会显示实际删除的数量。如果还有下一页，请选择“**查看剩余的候选结果**”。

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` 设置新任务的保留时间，`inherit` 恢复当前默认值。用 `target` 更改单个任务前，请检查 `plan.job`。缩短时间可能导致立即过期。

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

设置适用于新作业。已有保留项持续到解除为止，所有模式都保留最终版。失败或部分成功不会替换上次成功的结果。只备份长期保留的输出。日志和预览另有期限。

- `timed`：定期保留
- `final`：仅最终版（默认）
- `latest`：在同一策略下成功的作业中，保留最后受理的作业。先受理的作业即使较晚完成，仍按原期限到期。 `immediate=true`：后受理的任务成功后，上一份结果将排队删除。最终版本和有 PDF 审阅记录的任务除外。
- `all`：全部成功结果
- `individual`：先应用 `individual`，再用 `pin`。任何模式都可以用 `release`。

如果管理员禁止新增长期保留，仍会显示当前模式。你可以切换到 `timed` 或 `final`，也可以解除现有的保留。

如果服务器或用户设置不允许无限期保留，无论默认设置如何，新项目的转换结果都会到期。已设为无限期保留的结果不受影响。

先预览并说明影响，确认后再带上 `planHash` 重发。取消保留可能导致输出立即过期。 `release-all` 取消所有单独保留。最终版本仍受保护。

`{"change":"release-all"}`：删除项目前，请在 `plan.releaseAll` 中查看所有页面的作业数（`count`）、字节数（`bytes`）和立即到期的作业数（`expireNow`）。保留模式不变。若作业有变，请重新预览。

`GET` / `PATCH`：`/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### 项目最终版本 {#project-final-version}

项目所有者可以将某个已保存修订的已完成任务标为最终版本，前提是该任务已发布的 PDF 尚未过期。选中的任务会无限期保留 PDF 和已发布的 SVG。更改最终版本不会取消单独保留。删除作业或项目或重试 SVG 前，请解除这两种保护。

在 Web 的项目页面中，可在转换历史中选择 **设为最终版本**，或使用 **取消最终版本** 取消选择。如果没有其他保留设置，原文件将恢复原到期时间，已过期的文件可能会立即删除。在 MCP 中，用 `get_project_final_version` 读取当前选择，用 `update_project_final_version` 更改。通过直接 Remote MCP 和公共 MCP 更改时需要 `mcp:delete`。AI 客户端在更换或取消选择之前，必须说明影响并获得您的确认。

用 [`projects final`](/zh-CN/docs/cli/#project-final-version)读取当前 `selectionRevision`。更换最终版本时，将该令牌传给 `projects mark-final`，取消时传给 [`projects unmark-final`](/zh-CN/docs/cli/#project-final-version)。只有从未更改过选择时，标记命令才可以省略令牌。

项目所有者也可以使用 API 密钥向 `/api/v1/projects/{projectId}/final-version`，或使用浏览器会话向 `/app/api/v1/projects/{id}/final-version` 发送 `GET` 和 `PATCH`。读取时，API 密钥必须有 `render:project:state:read` 权限。修改时必须有 `render:project:state:write` 权限。使用浏览器会话发送 PATCH 时，Web 应用要求 `Origin` 请求头与应用同源，并要求通过 `X-CSRF-Token` 请求头发送 CSRF 令牌。PATCH 请求中的 `expectedSelectionRevision` 使用读取到的值（如果从未更改选择，则为 `null`），`target` 包含 `revisionId` 和 `jobId`。取消选择时使用 `target: null`。收到 `409 FINAL_VERSION_CHANGED` 时，请重新读取当前选择。

### 共享项目的作业访问权限 {#共有-project-の-job-アクセス}

此表适用于关联到已保存修订版的普通作业。项目所有者可以在历史记录中看到通过这四种方式创建的作业。MCP 和 HTTP 历史记录中的 `detailAccess: "different_connection"` 表示当前连接无法打开该作业的详细信息。其他用户的作业和项目均不可访问。即使条目标为 `available`，仍需具备相应操作的权限范围，且作业必须处于允许该操作的状态。

| 访问方式   | 修订版历史       | 作业状态                                             | 输出文件             | 对现有作业的操作                                                                                |
| ---------- | ------------------ | ---------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| Web        | 已登录的项目所有者 | 该用户拥有的所有作业                                 | 该用户拥有的所有作业 | 用户可取消或删除自己的作业。重试需要作业当前有效的渲染凭据，适用时包括 Remote MCP 的内部身份。  |
| Remote MCP | `mcp:read`         | `mcp:read` 和该用户专用的 Remote MCP 服务账户        | 与查询状态相同       | 使用同一服务账户，取消需要 `mcp:cancel`，删除需要 `mcp:delete`，重试需要 `mcp:render`。         |
| Local MCP  | `render:read:own`  | 使用与作业原始密钥处于同一轮换链的密钥续发的作业令牌 | 与查询状态相同       | 使用同一密钥轮换链。取消或删除需要续发的作业令牌，重试需要 `render:create`。                    |
| HTTP API   | `render:read:own`  | 针对该作业的有效令牌                                 | 与查询状态相同       | 取消或删除需要有效的作业令牌。重试需要 `render:create` 以及与作业原始密钥处于同一轮换链的密钥。 |

使用续期票据取消或删除任务时，密钥还需要 `render:create` 权限。

通过 HTTP 续发作业令牌需要 `render:read:own` 以及与作业原始密钥处于同一轮换链的密钥。创建作业时，可以凭借 `render:create` 获取令牌。启用轮换追踪后，正常轮换 API 密钥时，仍然有效的后继密钥会在自身权限范围内继承访问权限。旧密钥及其令牌随即失效。同一服务账户独立签发的密钥拥有读取权限时可查看共享历史，拥有创建权限时可从共享修订版创建新作业。对现有作业的操作仍限于原始密钥的轮换链。仅撤销密钥不会转移访问权限。启用追踪之前发生的轮换同样不会产生权限继承。

作业状态和输出文件的保留期限仍然适用。草稿预览有单独的读取规则。

### 在浏览器中编辑 {#ブラウザーで編集する}

打开已保存的项目，选择**编辑 TeX**。修改会自动保存到草稿。暂停输入后开始编译，成功时更新 PDF。预览编译失败时，仍可查看上次成功显示的 PDF 及对应的草稿版本。

新项目会打开空白的 `main.tex`。正文为空时，也可以选择模板。若要基于以前的版本继续编辑，请选择**基于此版本编辑**。若已有草稿，系统会在替换前请你确认。

如需手动编译，请关闭**自动编译**并点击**编译**。选择**⋯** → **保存版本** → **保存版本的输出设置**后，点击**保存版本**，即可保留当前草稿和输出设置。需要 SVG 时，打开已保存的版本并选择**重新转换**。
编辑时可在编辑器中查看编译进度和预览。

## 上传时排除的文件 {#送信から除外されるもの}

- **自动排除。** CLI 自动排除 `.git`, `node_modules`, `.n624-latex.json`、`.render` 和 LaTeX 生成的辅助文件（如 `.aux`），并拒绝符号链接。
- **不支持的文件。** 上传目录时，若发现不支持的扩展名，CLI 会显示路径并停止。若希望将 `README.md` 等文件留在项目中但不上传，请在项目根目录的 `.latexrenderignore` 中写入 `README.md`。服务器会按相同的扩展名规则验证 ZIP。
- **支持的扩展名**（不区分大小写）
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst` 是 BibTeX 参考文献样式文件，也可放在子目录中。如果自定义样式文件的扩展名未在列表中，请联系管理员，避免直接修改扩展名。

## 限制 {#制限}

- **文件数量。** 最多 500 个文件。
- 路径最多 10 级，含文件名。每个名称最多 200 个字符且不超过 255 个 UTF-8 字节。仅大小写或 Unicode 规范化形式不同的路径需要重命名。
- **默认大小限制。** 上传 ZIP 为 20 MiB，解压后总计 100 MiB，单文件 20 MiB。
- **入口文件。** 输入包中 `.tex` 文件的相对路径，默认为根目录的 `main.tex`。
- **安全限制。** 禁用 shell escape（包括 `\write18`）、外部命令执行和外部网络通信。无法使用调用外部程序的功能。
- **资源限制。** 处理时间、每用户存储量及输出保留期均受管理员设置的上限约束。
