---
slug: projects
category: Projects
title: Prepare TeX files and ZIP archives
description: Choose files to upload, check limits, and set up templates and bibliographies for each engine.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "0656c4156a70"
translatedFrom: "e33ba17897df"
---

## Project layout {#構成}

- **Single-file document.** Upload the `.tex` file directly in the web app or run `n624-latex main.tex` in the CLI.
- **Images, bibliographies, or multiple source files.** Preserve the relative paths. In the web app, select the files together or choose a whole folder. You can also put everything in **one ZIP**. The CLI can take a directory directly.
- **Creating the ZIP.** Select the contents of the project folder, such as `main.tex` and `images/`, when creating the archive. If you include the parent folder, specify an entrypoint such as `project/main.tex` when compiling.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Entrypoints and relative paths**
By default, the main document (the entrypoint) is `main.tex` in the project root. Even when you select an entrypoint in a subfolder, such as `docs/main.tex`, **the working directory during compilation is always the project root**. To include `docs/body.tex` from `docs/main.tex`, write `\input{docs/body.tex}`. Writing `\input{body.tex}` looks for `body.tex` in the root.

## Minimal Japanese document {#日本語の最小例}

The default engine is **LuaLaTeX**. Try this Japanese document by saving it as `main.tex` in UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Search [Rendering environment](/app/environment/) for available packages and fonts. Deployment generates this list from the actual renderer container. Remote MCP searches the same list. If a package is missing, send your server administrator the relevant message from `compile.log`.

- **Packages and classes** — `\documentclass{article}`, `\usepackage{tikz}`
- **Fonts** — `Harano Aji`

## Templates and bibliographies by engine {#エンジン別のテンプレートと書誌}

Start with `main.tex` in UTF-8. For an empty document, the editor offers `article` and `report` templates. It also offers a Japanese `jsarticle` template when you select pLaTeX or upLaTeX. The LuaLaTeX class `ltjsarticle` shown above needs an environment with the Japanese collection.

| Engine | Example document class | Example font setup | Traditional BibTeX bibliography | Biber bibliography with `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` or `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Font maps in the Japanese runtime | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Font maps in the Japanese runtime | pBibTeX, `jplain` | Biber |

pLaTeX and upLaTeX need the Japanese collection. `fontspec` works with LuaLaTeX and XeLaTeX. The examples in the table are tested in UTF-8. To edit Shift_JIS or EUC-JP files in the editor, see [preparing a UTF-8 copy](/en/docs/web/#ブラウザーで文書を編集する).

The document chooses how its bibliography is processed. A traditional bibliography uses `\bibliographystyle{plain}` (`jplain` in the Japanese examples) and `\bibliography{references}`. For Biber, put `\usepackage[backend=biber]{biblatex}` and `\addbibresource{references.bib}` in the preamble and `\printbibliography` in the body. Both need `\cite{sample}` and a `.bib` file with the matching entry. The combinations in the table are the representative ones for which the renderer image CI checks resolved citations and bibliographies.

## Saved projects and revisions {#保存projectと改訂}

Open a revision’s menu to check the pinned filenames, versions and IDs before converting again. Expand additional fonts in conversion history or the font check to see the family and style when the same registration is accessible. Unverified versions are never replaced with current ones.

The web app (`/app/`) saves converted documents in projects.

- **Automatic revisions.** A new combination of content, main document, engine, and output formats creates a new revision in the project. Existing revisions remain in its history. Changing the font selection or authoring profile also creates a new revision.
- **Compile a previous revision.** Choose **Convert again** to use the saved document and engine. Changing the output formats at this point adds a result to the same revision’s conversion history.
- **Sharing and deletion.** The web app, CLI, HTTP API, and MCP share saved projects and revisions for the same user. Deleting a project removes its listing. Existing input and output files are cleaned up according to their retention periods. Ask an administrator if you need immediate complete deletion. Inputs referenced by active revisions count toward your storage quota. See [Project sharing and retention](/en/docs/reference/#保存プロジェクトの共有-保持). Save any revision source ZIPs first. Deletion ends download access.

Open a revision’s menu (…) to view conversions and choose a final version. Deleting the project removes its draft. The latest revision ZIP excludes unsaved changes.

**[Storage and revision cleanup](/app/storage/)**

Still short of space? Choose a project to remove old revisions. Revisions disappear immediately and cannot be restored. Space is released after expiry and backup protection end.

### Change Project output retention {#project-output-retention}

**Delete unprotected results** — Confirm within 15 minutes. Only results marked for deletion on this page become unavailable immediately. Cleanup may free space later. Each page shows the deadline for applying the changes separately from the retention deadlines for individual results.

**Next page without deleting** leaves this page unchanged. The delete button shows how many results it will remove from this page only. After confirmation, check the number deleted. If another page is available, choose **Review remaining candidates**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` sets the lifetime for new Jobs. `inherit` restores the current default. With `target`, check `plan.job` before changing one Job. A shorter lifetime can expire it immediately.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

New Jobs use the selected mode. Existing holds stay until released. Final versions stay in every mode. A failed or partial render never replaces the last success. Only retained outputs enter backups. Logs and previews expire separately.

- `timed` — Timed
- `final` — Final only (default)
- `latest` — Of the successful Jobs under the same policy, the most recently admitted Job is kept. An older Job that finishes later keeps its original deadline. `immediate=true` — When a newer Job succeeds, queue the previous result for deletion unless it is final or has a PDF review.
- `all` — All successes
- `individual` — Apply `individual` before using `pin`. You can `release` a hold in any mode.

If an administrator blocks new long-term holds, the current mode stays visible. You can switch to `timed` or `final` and release existing holds.

If server or user settings block indefinite storage, new projects start with timed results regardless of the default. Existing holds remain.

Preview first. Explain the effect and repeat with `planHash` only after confirmation. Release can expire outputs immediately. `release-all` removes all separate holds. The final version stays protected.

`{"change":"release-all"}` — Before deleting a Project, check `plan.releaseAll`. Its totals cover every page. They include the number of Jobs (`count`), their output size (`bytes`) and how many expire immediately (`expireNow`). The mode stays the same. If the set changes, preview again.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Project final version {#project-final-version}

A Project owner can mark one finished Job from an exact saved revision. The Job must have an unexpired published PDF. The PDF and any published SVG outputs are kept without expiry while selected. Separate holds survive a change of final version. Clear both protections before deleting a Job or Project or retrying SVG.

On the web project page, choose **Set as final version** in the conversion history or **Clear final version** to remove the selection. Without other protection, the previous files return to their original expiry and may be deleted immediately. In MCP, read the selection with `get_project_final_version` and change it with `update_project_final_version`. Changes through direct Remote MCP and public MCP require `mcp:delete`. An AI client must explain the effect and get your confirmation before it replaces or clears the selection.

Use [`projects final`](/en/docs/cli/#project-final-version) to read the current `selectionRevision`. Pass that token to `projects mark-final` when changing the selection or to [`projects unmark-final`](/en/docs/cli/#project-final-version) when clearing it. Omit the token when marking only if the Project’s selection has never changed.

The same Project owner can use `GET` and `PATCH` on `/api/v1/projects/{projectId}/final-version` with an API key (`render:project:state:read` for reads, `render:project:state:write` for changes), or on `/app/api/v1/projects/{id}/final-version` with a browser session and the app’s same-origin check (`Origin`) and CSRF token header (`X-CSRF-Token`) for writes. In a PATCH body, send `expectedSelectionRevision` from the read (`null` if the selection has never changed) and `target` as `{ "revisionId": "...", "jobId": "..." }` or `null` to clear. If you receive `409 FINAL_VERSION_CHANGED`, read the selection again before retrying.

### Shared Project Job access {#共有-project-の-job-アクセス}

This matrix applies to ordinary Jobs in a saved revision. The Project owner’s history includes Jobs created through all four surfaces. In MCP and HTTP history, `detailAccess: "different_connection"` marks a Job whose details are unavailable to the current connection. Jobs and Projects owned by another user are unavailable. An entry marked `available` still requires the operation’s scope and a Job in an eligible state.

| Surface    | Revision history        | Job status                                                     | Artifacts                  | Existing Job mutations                                                                                                                        |
| ---------- | ----------------------- | -------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Web        | Signed-in Project owner | Any Job owned by that user                                     | Any Job owned by that user | Cancel or delete the user’s Jobs. Retry requires the Job’s active rendering credential (including the Remote MCP principal where applicable). |
| Remote MCP | `mcp:read`              | `mcp:read` and the user’s dedicated Remote MCP service account | Same as status             | The same service account, with `mcp:cancel` for cancel, `mcp:delete` for delete, or `mcp:render` for retry.                                   |
| Local MCP  | `render:read:own`       | Job ticket renewed by the owning key lineage                   | Same as status             | The same key lineage, using a renewed Job ticket for cancel or delete and `render:create` for retry.                                          |
| HTTP API   | `render:read:own`       | Valid Job ticket for that Job                                  | Same as status             | Valid Job ticket for cancel or delete. Retry requires `render:create` and the owning key lineage.                                             |

To cancel or delete a Job with a renewed ticket, the key also needs `render:create`.

HTTP ticket renewal requires `render:read:own` and the owning key lineage. Job creation can issue a ticket under `render:create`. A normal API key rotation after the rollout of rotation tracking transfers access to the active successor, subject to its scopes. The old key and its tickets stop working. Independent keys in the same service account can see shared history with the read scope and can use shared revisions to create new Jobs with the create scope. Existing Job operations stay with the original lineage. Revocation alone gives no successor access, and rotations before tracking was introduced give no inheritance.

Job state and artifact retention still apply. Draft previews have separate read rules.

### Edit in the browser {#ブラウザーで編集する}

Open a saved project and choose **Edit TeX**. The editor saves changes as a draft. When you pause typing, it compiles the document and updates the PDF on success. If a preview fails, you can still see the last available PDF and the draft version that produced it.

A new project opens with an empty `main.tex`. While the main document is empty, you can start from a template. To work from a saved version, choose **Edit from this revision**. If you have a working draft, confirm before replacing it.

To compile on demand, turn off **Auto compile** and choose **Compile**. Select **⋯** → **Save a revision** → **Outputs for the saved revision**, then **Save a revision** to save the current draft and settings. If you need SVGs, open the saved revision and choose **Convert again**.
The editor displays compilation progress and previews while you work.

## Files excluded from uploads {#送信から除外されるもの}

- **Automatic exclusions.** The CLI excludes `.git`, `node_modules`, `.n624-latex.json`, `.render`, and LaTeX auxiliary files such as `.aux`. It rejects symbolic links.
- **Unsupported files.** If a directory upload contains an unsupported extension, the CLI shows the path and stops. To keep a file such as `README.md` in the project while excluding it from uploads, add `README.md` to `.latexrenderignore` in the project root. The server checks ZIP uploads against the same extension rules.
- **Supported extensions** (case-insensitive)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  A `.bst` file is a BibTeX bibliography style and may reside in a subfolder. If a custom style or other file has an unlisted extension, ask your administrator before changing the extension.

## Limits {#制限}

- **File count.** Up to 500 files.
- Paths allow 10 components including the file, each up to 200 characters and 255 UTF-8 bytes. Rename paths that differ only by case or Unicode normalization.
- **Default size limits.** 20 MiB for the uploaded ZIP, 100 MiB total after extraction, and 20 MiB per file.
- **Entrypoint.** A relative `.tex` path within the source. The default is `main.tex` in the root.
- **Security.** Shell escape (including `\write18`), external command execution, and external network access are disabled. Package features that run external programs are unavailable.
- **Resource limits.** Your administrator sets limits on processing time, storage per user, and artifact retention.
