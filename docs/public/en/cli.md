---
slug: cli
category: CLI
title: Compile and download results with the CLI
description: Compile TeX in a terminal and download PDFs, logs, and previews.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "bee32c8232b9"
translatedFrom: "97c9b3fde5e1"
---

Run `n624-latex main.tex` in the folder containing `main.tex` to save the PDF in that folder. If this is your first run, [install the CLI and configure the connection](/en/docs/client/).

For help in your terminal language, run `n624-latex render --help` or `n624-latex admin --help`. On the server, run `sudo n624-latex server config --help --format text`. Server configuration defaults to JSON. For scripts, use `--json` on document and admin commands.

Run `n624-latex` without arguments or use `n624-latex menu` (`latex-render menu`) in a terminal. Enter a number to choose an action. Esc goes back one menu. Ctrl+C or end of input exits. Switching connections lasts only for this session. Press Enter to decline deletion or replacement. The menu stays closed with `--json` or when either input or output is redirected.

In a terminal, omit the ID with `n624-latex jobs download` or `n624-latex admin api-keys rotate`. Move `>` with the arrow keys and press Enter, or type a number. Check the name before deleting or rotating.

In the admin CLI, `api-keys get` lists all keys, `revoke` includes expired keys that have not been revoked, and `rotate` lists only active keys. If both reads return 403, check the ID you entered before confirming the change. Before approving a sign-in request, check the name, email and provider. Approval stops if the requester cannot be identified. When linking an existing account, check its name and email too.

Before approval or rejection, the CLI checks the selected request’s details against the list. Check the sign-in provider and the ID at that provider. To approve, check whether the account will be created or linked, verify the role and type lowercase y.

Choose a Project, revision, Job or Source from the list. Select **More** for the next page. Filter account Jobs by status, including one-off renders. Draft previews are excluded. Select a Source to see its files. Your last choice or newly created item comes first until you switch connections.

The menu lets you add missing files or continue. With `--check-files`, a missing reference stops conversion before upload. Repeat `--add-file` for each reported path. Only the upload copy changes.

Review removal or integration settings in Installation before confirming. Removal keeps connections, keys and skills by default.

The menu shows and uses the current version for Draft and requirements changes. If versions conflict, compare and merge both copies before trying again. After a render or trial render, check the status and download results or view the error. For cleanup, select revisions and review what will be removed and kept.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Authentication {#認証}

Open setup in a browser to save your API key.

```sh
n624-latex setup --gui
```

If you cannot open a browser, for example over SSH, enter the key through **standard input** to keep it out of command-line arguments. In Bash or Zsh, run the first line, paste the key, and press Enter before continuing.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

On Windows you can also enter the key at the [installer’s hidden prompt](/en/docs/windows/#インストール).

Use the following commands to check whether a key is saved or remove it.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` shows the effective connection origin and the credential source: a saved profile name, the `LATEX_RENDER_API_KEY` environment variable, or none. With `--json`, look for `origin` and `credentialSource`.

- If you have not explicitly selected a connection, `LATEX_RENDER_API_KEY` takes precedence over the saved key.
- `logout` removes the selected profile and shows the path of any remaining legacy credential file (JSON: `legacyCredentialPath`). On success, `removed` is always true. `profileRemoved` and `legacyRemoved` show what was deleted.
- `n624-latex auth logout --remove-legacy` also deletes that file, even without a profile. Other profiles keep their copies. Local MCP checks credentials on each call. Calls already in progress may finish. Unset the environment variable or revoke the key on the server separately as needed.

### Choose a server {#接続先サーバー}

Run **`n624-latex connection`** to manage connections from a terminal menu.

1. Add a connection by entering a name, your server’s HTTPS URL, and an API key issued by that server. The terminal hides the key as you enter it.
2. If you have several connections, set the one you use most often as the default.

Run `n624-latex main.tex` for the default connection, or `n624-latex --profile work main.tex` to select another connection for one command. To select a connection in Local MCP, set `LATEX_RENDER_PROFILE=work` in its launch environment.

To reuse a key saved by an older version, choose **Import saved key** and confirm the server it belongs to. For automation, run `n624-latex connection migrate work https://latex.example.com --confirm-origin`. A saved key is used only with its confirmed server.

To register a server noninteractively, pass the key on standard input.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

In CI, you can set `LATEX_RENDER_BASE_URL` and `LATEX_RENDER_API_KEY` together. If you explicitly select a connection, the client uses that connection’s saved key.

## Setup and diagnostics {#セットアップと診断}

Run `n624-latex setup` to configure connections and integrations. If you cannot connect to the server, check the installation with the commands below. If your shell cannot find `n624-latex`, see [Installation and PATH](/en/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` checks your installation and credentials without changing them or printing the API key. It returns exit code `2` if it finds a problem.

| Installation method | Updates and repairs |
| --- | --- |
| APT | [Update with APT](/en/docs/client/#apt-版の更新) or [reinstall](/en/docs/client/#状態確認と修復) a damaged package. [Register Local MCP manually](/en/docs/mcp/#local-mcpの登録). |
| Homebrew | [Update with Homebrew](/en/docs/client/#homebrew-版の更新) or [reinstall](/en/docs/client/#状態確認と修復) a damaged package. Configure AI integrations with `n624-latex setup`. |
| Downloadable installer | [Update through setup](/en/docs/client/#配布インストーラー版の更新). Run `n624-latex setup repair` to repair managed integrations and launchers. |

To remove the CLI, follow the [instructions for your installation method](/en/docs/client/#アンインストール). The setup interface runs only on your computer and closes when the CLI exits.

## Rendering {#レンダリング}

### Compile a TeX file directly {#tex-ファイルを直接変換する}

Specify a `.tex` file in your project folder to generate a PDF. Use relative paths to reference images, bibliographies, and local `.sty` files in the project.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Without `-o`, the CLI writes a PDF with the input’s base name (for example, `main.pdf`) in the directory where you ran the command.
- For a LaTeX error, the CLI shows the file name, line number, and job ID it can identify. If compilation or download fails, it preserves the last successfully saved PDF.

#### Select a LaTeX engine {#latex-のエンジンを選ぶ}

To use XeLaTeX, place the engine name before the file name.

```sh
n624-latex xelatex main.tex
```

If you omit the engine, the CLI checks the beginning of the document for `% !TeX program = xelatex` or
`% !TEX TS-program = xelatex`. If neither directive is present, it checks
`.n624-latex.json` in the root of the project you are compiling.
Commit this file to Git to share the engine selection across computers.

```json
{"engine":"xelatex"}
```

The default is LuaLaTeX. pLaTeX and upLaTeX are available when the server’s
runtime includes the Japanese collection.

| Engine | What to check when moving a document |
| --- | --- |
| LuaLaTeX | Check the settings for documents that use `fontspec` or LuaTeX-ja. |
| pdfLaTeX | Use fonts configured for pdfLaTeX. This engine cannot use `fontspec`. |
| XeLaTeX | You can use `fontspec`. Check for packages specific to LuaTeX. |
| pLaTeX / upLaTeX | Choose a Japanese document class compatible with the engine. With upLaTeX and `jsarticle`, specify the `uplatex` class option. |

Bibliography processing follows the document’s packages and settings. Include `.bib` files and any custom `.bst` files. BibTeX documents compiled with pLaTeX or upLaTeX use pBibTeX or upBibTeX respectively. Check the server’s [rendering environment](/app/environment/) for verification of PDF and SVG output.

### Render a ZIP or request multiple outputs {#zip-複数の出力を指定する}

Use the `render` subcommand to compile a ZIP or retrieve the full set of artifacts, including logs, previews, and SVGs.

Use `--engine xelatex` with `render` or `projects save`. Both default to LuaLaTeX. `projects render` uses the saved engine on the current Runtime. `jobs get` shows `runtimeDigest` and, if it changed, `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Examples**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- The path defaults to the current directory and `--entrypoint` defaults to `main.tex`. The CLI prepares a source containing up to 500 files and waits for completion. You can specify any relative `.tex` path. The server verifies that the path is safe and the file exists.
- Add `--svg` to extract outermost math expressions and top-level TikZ diagrams as self-contained SVGs alongside the PDF. If there are no formulas or diagrams to extract, conversion succeeds and the SVG output contains only `manifest.json`.

### Reuse a source to compile multiple documents {#同じ入力から複数の文書を作る-source-の再利用}

To compile several entrypoints from one folder or ZIP, upload it once with `source upload` and reuse the source ID. Choose a different `--output` directory for each job.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

You can also check when an uploaded source expires, list its files, and save the original ZIP or a single file. The command stops instead of replacing an existing file. For a revision of a saved project, use `projects source`.

Search by part of a file path, project name or ID, or UTC creation date. You can combine filters. Keep the same filters and follow `nextCursor` even on an empty page.

Instead of `--date`, use both UTC timestamps. `--created-from` is inclusive and `--created-before` is exclusive.

`skippedFileNameCount` — Each page shows how many sources the file name search skipped because they had no file list.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] How the CLI handles output cleanup, exclusions, and duplicate uploads
>
> - Use a dedicated output directory. Before upload or job submission, the client checks the destination and checks it again when saving. It replaces the entire directory, copying the contents of unrelated files. Inodes change, so restart file watchers. Files with multiple hard links are rejected. On POSIX, replacement directories have mode 0700. The client restores file timestamps where supported, though they may lose precision.
> - **Old output files.** When you download the same job again, the CLI keeps local files the server no longer lists. If all results of a successful job have expired, the command exits with code `1` and leaves the files intact. For a different job, the CLI removes only generated files recorded in the previous `job.json` that are missing from the new result.
> - **Destination checks.** The CLI rejects destinations containing symbolic links. On POSIX it also checks ownership and write permissions for group and other users. Windows skips POSIX mode-bit checks.
> - **Output exclusion.** If `--output` names a project subfolder, the CLI excludes that exact folder from the next input ZIP. Similarly named folders remain eligible. The project root itself cannot be the output directory.
> - **Duplicate uploads.** When a valid ZIP with the same owner and SHA-256 already exists, the server returns `uploadRequired: false` and skips the upload. Only that owner can use the returned source ID for later jobs.

## Saved projects and revisions {#保存projectと改訂}

Use the CLI to manage and recompile saved projects and revisions. The web app, API, MCP, and other API keys belonging to the same user share them. One-off `render` and `source upload` operations do not require a saved project.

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

- **`create`** If the reply is lost, repeat `projects create` within 24 hours with the same name and `--idempotency-key`. If you omit the key, the CLI generates one and shows it on a connection error.
- **`save`** prepares a local directory or ZIP as a source and saves an immutable revision in the specified project. Add `--svg` to set the revision’s initial outputs to PDF and SVG.
- **`render`** creates a job from a saved revision. Only `--svg` overrides the saved output settings. If the submission reply is lost, repeat the command with the same options and the `--idempotency-key` shown in the error within 24 hours of submission. Use a fresh key to request a new Job.
- **`list`, `get`, and `jobs`** accept `--cursor` to retrieve the next page.
- **`delete`** hides the project from the list. Existing jobs are not immediately erased. Save any revision source ZIPs first. Deletion ends download access.

### Shared Draft {#cli-draft}

Use the version from `show`. Download UTF-8 text to a new file, edit locally and send pairs of Draft paths and local files. Use the returned version to preview or save. On conflict, download a separate copy and merge first.

`draft show` — To list Draft files in pages, set `--page-size` (1–50). Pass `nextCursor` as `--cursor` until `nextCursor` is `null`. On `DRAFT_VERSION_CONFLICT`, discard earlier pages and restart without `--cursor`.

`draft put` — Up to 100 files per edit, 1 MiB each and 4 MiB total.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Document requirements {#cli-requirements}

For `edit`, supply the entire `conditions.entries` array and its version (0 if unset). For `check`, supply a runtime request.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Renderer capabilities, packages and fonts {#cli-renderer}

Results marked `not_checked` are unverified. Package searches may also match distribution names and helper files.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Change Project output retention {#project-output-retention}

`cleanup` — Delete unprotected results. Review each page within 15 minutes. Protected results stay. Other results become unavailable immediately. Cleanup frees space later.

`hours` sets the lifetime for new Jobs. `inherit` restores the current default. With `target`, check `plan.job` before changing one Job. A shorter lifetime can expire it immediately.

[Show Project output retention](/en/docs/projects/#project-output-retention). Preview first. Explain the effect and repeat with `--plan-hash` only after confirmation. Release can expire outputs immediately. `release-all` removes all separate holds. The final version stays protected. Apply `individual` before using `pin`. You can `release` a hold in any mode.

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

### Project final version {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Project final version](/en/docs/projects/#project-final-version)

### Check storage and clean up revisions {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

In a terminal, omit `--plan-hash` for `cleanup` or `set-retention`. Review the new plan and type y to apply it. When using `--plan-hash`, specify the project and every target ID. In the menu, select a `cleanup` submitted in this session. Otherwise supply the original `planHash`.

- **`storage`** shows the bytes used by sources, outputs and reservations, the revisions, drafts and jobs that use each source, and your account limit. It does not measure actual disk usage.
- **`plan-cleanup`** only checks the selected revisions and removes nothing. A revision with empty `reasons` can be removed. `estimatedSourceBytes` is the storage that can be reclaimed later. `sharedSourceBytes` stays because other revisions, drafts or jobs use the same sources.
- **Revisions that are kept.** The latest and adopted revisions, revisions protected with `protect`, revisions with a recorded PDF review, the starting revision of a draft, and revisions still linked to job history cannot be removed.
- **`cleanup`** needs the same revisions as the plan and its `planHash`. If references or protection have changed since then, it removes nothing and shows the reasons. Files are reclaimed after their retention period and backup protection end. `cleanup-status` shows the result for 24 hours.
- **Permissions.** Checking and planning need `render:project:read`, `cleanup` needs `render:project:delete`, and changing protection needs `render:create`.

## Work with jobs {#ジョブ操作}

In the Jobs menu, you can view production details. When comparing PDFs, leave a SHA-256 field blank to read it from the manifest. The command requires both hashes.

`jobs list` requires `render:read:own`. Use `--cursor <nextCursor>` for the next page. Set `--page-size` from 1 to 100 (default 50).

After automatic cleanup, Jobs stay in history until the record expires. When `status` and `detailAccess` are `expired`, details are unavailable.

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Read inputs, conditions and stage measurements. Use `--limit` and pass `page.nextOffset` as `--offset` for the next page. With `render:pdf:inspect`, you can also read saved qpdf messages. The PDF may still open even if the structure check fails. After `projects render` or `jobs retry`, use `jobs manifest <jobId>` on the same connection with the returned Job ID. `fontEvidence.pinned` shows the pinned versions and IDs. If the server returns these details on acceptance, the CLI shows them automatically on stderr in a terminal or in the menu result, without another request. A selection does not prove use in the PDF.
  - **PDF structure check**
    - `passed` — Passed
    - `failed` — Failed
    - `requires_review` — Needs review
    - `not_checked` — Could not check the PDF structure. Before version 8, a read error could appear as a failed check. Request a new report.
- `jobs compare` (`render:pdf:inspect`) — Request an inspection for each PDF first and wait for both reports. Compare both inspection reports by Job ID and PDF SHA-256. Check metadata, text and page images separately. A digest alone cannot guarantee reproduction. PDF and SVG may differ.
  Compare PDF font names, embedding and subsets separately from the registered versions pinned to each Job. No new inspection starts. Missing or partial records are skipped.

- **Download and wait.** Job commands use the API key to refresh a short-lived token. `jobs download` waits for completion before replacing the saved artifacts. If it fails or is interrupted while waiting, the existing files remain intact. `delete` applies only to finished jobs.
- **Save the source too.** `jobs download --include-source` saves the original source ZIP as `<sourceId>.zip` next to the output files. If the source is not available, the command states the reason and saves nothing.
- **`--bundle`** — Save the original source and results in one ZIP. `manifest.json` lists the Job, engine, times, production details, file sizes, SHA-256 hashes and reasons for missing files. `source.zip` stays unchanged.
  For saved projects, the ZIP contains `source.zip` from the exact revision used by the job. Downloading that revision also requires `render:project:read`. For drafts, `omitted` records `unsaved_draft` and recovery steps. If that version is still current, save it as a revision and download it.
- **Retry the entire Job.** `jobs retry` queues a new Job with the finished Job’s Source, entrypoint, engine, and outputs. It requires the retained Source and the active render key for the Job (including a rotated successor) with `render:create` permission. Replay the same Job ID and `--idempotency-key` within 24 hours to recover the same new Job. Keys use 16–200 ASCII letters, digits, `.`, `_`, `:`, or `-`, starting with a letter or digit. If you omit the key, the CLI generates one and includes it in the error if it cannot confirm submission. With `--json`, the result contains `jobId`, `retryOfJobId`, and the current `status`. Exit code `0` indicates acceptance or successful replay, `1` indicates a CLI or API error, and `130` indicates Ctrl+C during submission. Use `jobs get` with the new ID to check completion.
- **Operation deadline.** Rendering has a 30-minute deadline covering upload, rendering, and download. The server can keep processing an accepted job after this deadline. Use the same job ID with `jobs get` or `jobs download` to continue.
- **Get additional PNG previews.** Only page 1 is generated initially. A normal download retrieves existing PNGs. A request such as `--preview-page 2 5` generates those pages, verifies their sizes and SHA-256 hashes, and saves them. It does not recompile the PDF or extend retention.
- **Download the PDF early and retry SVG extraction.** For a PDF and SVG job, use `--pdf-only` to obtain the published PDF while SVG extraction continues. If only SVG extraction fails, the result is a partial success with a saved PDF. Use `retry-svg` to retry extraction while keeping the finalized PDF. The limit is 8 attempts including the first, and retries do not extend retention. Create a new job if the runtime has changed. See [Early PDF availability and SVG retries](/en/docs/api/#pdfの先行公開とsvgの再試行).
- **Retry after connection errors.** The CLI retries temporary network failures when checking status. Authentication and permission errors end the wait. The server may keep working after the CLI stops waiting. Check the same `<jobId>` before creating another job. See [CLI waiting and retries](/en/docs/reference/#cliの待機と再試行).

## Output files {#成果物}

See [Get PDF, PNG, and SVG output](/en/docs/outputs/) for early PDF downloads, specific PNG pages, and SVG retries.

| Path | Contents |
| --- | --- |
| `.render/result.pdf` | PDF from a successful compilation |
| `.render/compile.log` | LaTeX compilation log |
| `.render/errors.json` | Errors and warnings from all passes. Earlier warnings are counted separately. |
| `.render/job.json` | Final job status |
| `.render/previews/page-N.png` | Page previews (up to 100 pages) |
| `.render/svg/manifest.json` | Mapping from SVGs to source positions and PDF coordinates |
| `.render/svg/objects/*.svg` | Self-contained SVG for each math expression or TikZ diagram |

## JSON output {#json出力}

Add `--json` to any CLI command to write one JSON object to standard output without progress messages. This uses the same `client-core` result as the standard display and excludes API keys and short-lived tokens.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

See [CLI JSON format](/en/docs/reference/#cliのjson形式) for success and failure schemas and exit codes.

## Additional fonts {#追加フォント}

Uploads are private. Only administrators can share their own fonts. Share only if redistribution is allowed, because other users can read the original through TeX.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Select a font by ID. Repeat for more. Additional fonts require LuaLaTeX or XeLaTeX. Select at most 16 fonts (64 MiB).

One family can use separate Regular and Bold files. Use unique filenames and style names. Weight, slant or width must differ. Choose a variable font alone within its family.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — List and inspect fonts
- `render:fonts:write` — Upload, disable and delete fonts
- `render:fonts:share` — Share with everyone (administrators only)

- Check font dependencies (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Read-only diagnosis for a Source or revision — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — With `--diagnosis`, supply one sample of 1–32 UTF-16 code units. Only isolated characters in a unique Runtime face can be checked. Unchecked characters may still be supported.
  - `tex_environment` — Ask the administrator to check TeX packages and language support, then retry.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Administrators only (`render:fonts:write` + `render:fonts:share`)
  - Export a font pack — `fonts export pack.bin <id> [ids...]`
  - Import a font pack — `fonts import pack.bin`
  - Check font storage — `fonts diagnose` → `plan`
  - Clean expired uploads — `fonts diagnose --repair <plan>`

Check the licence for server use, embedding and sharing. Upload one file at a time without an archive.

Use LuaLaTeX for variable fonts. Colour fonts are unsupported. `fonts show <id>` → `engines`.

## Audit log {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` lists failures, including rejections and timeouts. JSON keeps each event and adds `outcome`.

With an owner key that can read both audit logs and system status, text output can show “The data grew during the backup” beside a failed backup request.
