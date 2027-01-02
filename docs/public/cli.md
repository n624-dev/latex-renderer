---
slug: cli
category: CLI
title: CLI で変換と結果取得
description: ターミナルでTeXを変換し、PDF、ログ、プレビューを取得する方法です。
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "97c9b3fde5e1"
---

`main.tex` のあるフォルダーで `n624-latex main.tex` を実行すると、同じフォルダーに PDF を保存できます。初めて使う場合は[CLI のインストール](/docs/client/)で接続を設定します。

端末の言語でヘルプを読むには `n624-latex render --help` または `n624-latex admin --help` を実行します。サーバーでは `sudo n624-latex server config --help --format text` を使います。サーバー設定の既定の出力は JSON です。スクリプトでは文書コマンドや管理コマンドに `--json` を付けます。

端末で `n624-latex` を引数なしで実行するか、`n624-latex menu` (`latex-render menu`) を実行するとメニューが開きます。番号で選びます。Esc で一つ前のメニューに戻ります。Ctrl+C または入力の終了でメニューを閉じます。接続先の変更は今回だけ有効です。削除や置き換えの確認では、Enter で中止します。標準入力か標準出力が端末でない場合や `--json` を付けた場合は開きません。

端末では `n624-latex jobs download` や `n624-latex admin api-keys rotate` で ID を省けます。上下キーで `>` を動かして Enter を押すか、番号を入力します。削除や交換の前に対象名を確認してください。

管理 CLI の `api-keys get` は全キー、`revoke` は期限切れを含む未失効のキー、`rotate` は有効なキーを表示します。一覧も詳細も 403 なら、入力した ID を確認してから変更してください。

ログイン申請の承認では名前、メール、ログイン元を確認します。申請者を識別できない場合は承認できません。既存アカウントに紐付ける場合は、その名前とメールも確認してください。

申請を承認する前や断る前に、選んだ申請の詳細と一覧が一致することを CLI が確認します。ログイン元とログイン元のIDを照合してください。承認する場合は、新規作成か既存アカウントへの紐付けかを確認し、権限を確かめてから小文字の y を入力します。

Project、改訂、ジョブ、Source は一覧から選べます。「続きを見る」で次のページに進みます。単発を含むアカウントのジョブを状態で絞り込めます。下書きのプレビューは除きます。Source を選ぶとファイルを確認できます。最後に選んだものや新しく作ったものが先頭に出ます。接続先を切り替えると選択は消えます。

メニューでは変換前に不足ファイルを追加するか、そのまま続けられます。`--check-files` は不足を検出すると送信前に停止します。`--add-file` は表示されたパスごとに指定できます。変更するのは送信用のコピーだけです。

インストールのメニューでは、削除や連携設定の前に対象を確認します。接続先、キー、スキルは既定で残ります。

下書きや文書条件を変更するときは、メニューに表示された現在の版を使います。競合時は両方を比較して統合してから再実行してください。描画や試し描画の後は状態を確認し、結果を取得するかエラーを表示できます。整理では改訂を選び、何を削除し何を残すかを確認します。

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## 認証

通常はブラウザーの設定画面を開いて API キーを保存します。

```sh
n624-latex setup --gui
```

SSH 接続先などブラウザーを開けない環境では、コマンドライン引数に残さないよう**標準入力**から登録します（Bash / Zsh の例。1 行実行後にキーを貼り付けて Enter を押します）。

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Windows では[インストーラーの非表示入力](/docs/windows/#インストール)からも登録できます。

保存状態の確認とキーの削除は次のコマンドで行います。

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` は、実際に使う接続先のオリジンと認証情報の取得元（保存済みプロファイル名、環境変数 `LATEX_RENDER_API_KEY`、または「なし」）を表示します。`--json` でも `origin` と `credentialSource` を確認できます。

- 接続先を明示的に選ばない場合、環境変数 `LATEX_RENDER_API_KEY` が保存されたキーよりも優先されます。
- `logout` は選択中のプロファイルを削除し、旧形式の認証情報ファイルが残っていればそのパスを表示します（JSON：`legacyCredentialPath`）。成功時は常に `removed` が true になります。実際に削除されたものは `profileRemoved` と `legacyRemoved` で確認できます。
- `n624-latex auth logout --remove-legacy` はプロファイルがなくてもこのファイルを削除します。他のプロファイルのキーは残ります。ローカル MCP は呼び出しごとに認証情報を確認します。実行中の処理は完了することがあります。環境変数の解除や、サーバー側での API キー失効はそれぞれ別の操作です。

### 接続先サーバー

**`n624-latex connection`** を実行すると、端末内のメニューで接続先を管理できます。

1. 接続先を追加し、名前、サーバーの HTTPS URL、そのサーバーが発行した API キーを入力します。入力したキーは画面に表示されません。
2. 複数の接続先がある場合は、普段使う接続先を既定に設定します。

普段は `n624-latex main.tex` で既定の接続先を使います。別の接続先で一度だけ実行するときは `n624-latex --profile work main.tex` のように指定します。Local MCP で接続先を指定するときは、その起動環境に `LATEX_RENDER_PROFILE=work` を設定します。

以前保存したキーは、メニューの「旧キーを引き継ぐ」で接続先を確認して登録できます。自動化では `n624-latex connection migrate work https://latex.example.com --confirm-origin` を使います。登録済みのキーは確認した接続先でのみ使われます。

非対話で接続先を追加する場合は、キーを標準入力から渡します。

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

CIなどで環境変数を使う場合は、`LATEX_RENDER_BASE_URL` と `LATEX_RENDER_API_KEY` を一緒に設定します。接続先を明示的に選んだ場合は、その接続先の保存済みキーを使います。

## セットアップと診断

接続や連携の設定は `n624-latex setup` で開きます。サーバーに接続できない場合は、まず以下で状態を確認します。`n624-latex` が見つからない場合は、[インストールと PATH の確認](/docs/troubleshooting/#インストール-ログイン)を参照してください。

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` はインストール状態や資格情報を読み取り専用で確認し、API キーの値を出力しません。問題が見つかった場合は終了コード `2` を返します。

| インストール方法 | 更新、修復、削除 |
| --- | --- |
| APT 版 | [APT で更新](/docs/client/#apt-版の更新)し、破損したパッケージは[再インストール](/docs/client/#状態確認と修復)します。Local MCP は[手動で登録](/docs/mcp/#local-mcpの登録)します。 |
| Homebrew 版 | [Homebrew で更新](/docs/client/#homebrew-版の更新)し、破損したパッケージは[再インストール](/docs/client/#状態確認と修復)します。AI 連携は `n624-latex setup` で設定できます。 |
| 配布インストーラー版 | [設定画面で更新](/docs/client/#配布インストーラー版の更新)します。管理対象の連携設定やランチャーは `n624-latex setup repair` で修復できます。 |

削除するときは[インストール方法別の手順](/docs/client/#アンインストール)を参照してください。設定画面は端末上だけで開き、CLI を終了すると画面も閉じます。

## レンダリング

### TeX ファイルを直接変換する

プロジェクトフォルダー内で `.tex` ファイルを直接指定して PDF を作れます。画像、参考文献、ローカルの `.sty` などもフォルダー内の相対パスで参照できます。

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- `-o` を省略すると、実行したフォルダーに入力ファイルと同名の PDF（例：`main.pdf`）が出力されます。
- LaTeX エラーが発生した場合は、特定できたファイル名、行番号、ジョブ ID が表示されます。変換や取得に失敗した場合でも、前回正常に保存された PDF は消えずに保持されます。

#### LaTeX のエンジンを選ぶ

XeLaTeX を使うときは、ファイル名の前にエンジン名を書きます。

```sh
n624-latex xelatex main.tex
```

エンジンを省略した場合は、文書冒頭の `% !TeX program = xelatex` または
`% !TEX TS-program = xelatex` を参照します。文書に指定がなければ、実行する
プロジェクトの直下にある `.n624-latex.json` を参照します。このファイルを
Git で共有すると、別の端末でも同じエンジンを選べます。

```json
{"engine":"xelatex"}
```

指定がなければ LuaLaTeX を使います。pLaTeX と upLaTeX は、接続先の
Runtime に日本語コレクションがある場合に使えます。

| エンジン | 文書を移すときの確認 |
| --- | --- |
| LuaLaTeX | `fontspec` や LuaTeX-ja を使う文書の設定を確認します。 |
| pdfLaTeX | `fontspec` は使えません。pdfLaTeX 用のフォント設定を使います。 |
| XeLaTeX | `fontspec` を使えます。LuaTeX 専用のパッケージがないか確認します。 |
| pLaTeX / upLaTeX | エンジンに対応した日本語クラスを使います。`jsarticle` を upLaTeX で使う場合はクラスに `uplatex` を指定します。 |

書誌処理は文書のパッケージと設定に従います。`.bib` や独自の `.bst` は文書と一緒に送ります。pLaTeX と upLaTeX の BibTeX 文書では、対応する pBibTeX と upBibTeX が使われます。PDF と SVG は、接続先の[レンダリング環境](/app/environment/)でそれぞれ確認できます。

### ZIP、複数の出力を指定する

ログ、プレビュー、SVG を含む成果物一式を取得する場合や、ZIP ファイルを指定する場合は `render` サブコマンドを使います。

`render`と`projects save`では`--engine xelatex`のように指定します。省略時は LuaLaTeX です。`projects render`は保存したエンジンを現在の Runtime で使います。`jobs get`で`runtimeDigest`を確認できます。前の実行と異なる場合は`previousRuntimeDigest`も表示されます。

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**実行例**：

```sh
# 現在のフォルダーの main.tex を変換し、完了後に PDF を開く
n624-latex render . --open

# ZIP 内の特定の本文を指定し、PDF と SVG の両方を出力する
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- パスを省略すると現在のフォルダー、`--entrypoint` を省略すると `main.tex` が選ばれ、最大 500 ファイルを含む Source を準備して完了まで待機します（任意の相対 `.tex` パスを指定でき、サーバー側でも存在と安全性を検証します）。
- `--svg` を付けると、PDF に加えて外側の数式と最上位の TikZ 図を自己完結 SVG として抽出します。対象の数式や図がなくても変換は成功し、SVG 出力には `manifest.json` だけが作成されます。

### 同じ入力から複数の文書を作る（Source の再利用）

1 つのフォルダーや ZIP から複数の本文を変換する場合は、先に `source upload` で 1 回だけアップロードして Source ID を使い回すと高速です。出力先（`--output`）はジョブごとに重ならないよう分けてください。

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

アップロード済みの Source は、保存期限とファイル一覧を確認し、元の ZIP または 1 ファイルを保存できます。同名のファイルがある場合は上書きせずに終了します。保存プロジェクトの改訂の Source は `projects source` で保存します。

ファイルパスの一部、プロジェクト名またはID、作成日（UTC）を組み合わせて検索できます。 空のページでも `nextCursor` があれば同じ条件で続きを取得します。

`--date` の代わりに、UTC の開始日時 `--created-from` と終了日時 `--created-before` を指定できます。終了時刻は含みません。

`skippedFileNameCount` — ファイル名で検索すると、ファイル一覧がなく検索できなかった件数をページごとに表示します。

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] 保存先の整理、除外、重複アップロード省略の仕様を表示
>
> - 出力専用のディレクトリを使ってください。クライアントはアップロードまたはジョブ送信の前と保存時に出力先を確認します。他のファイルの内容をコピーしてディレクトリ全体を置き換えます。inode が変わるため、ファイル監視は再開してください。複数のハードリンクを持つファイルは扱えません。POSIX では、置き換え後のディレクトリの権限は 0700 です。ファイルシステムによっては、ファイルの時刻を復元できない場合や、精度が下がる場合があります。
> - **前回の生成物の整理**：同じジョブの結果を再取得しても、サーバーの一覧から消えたファイルは手元に残ります。成功したジョブの結果がすべて保存期限切れの場合は、ファイルを変更せずに終了コード `1` を返します。別のジョブでは、前回の `job.json` に記録された生成物のうち、新しい結果に含まれないものだけを削除します。
> - **保存先の安全性検査**：シンボリックリンクを含む保存先は拒否します。POSIX 環境では所有者と group / other の書き込み権限も検査します（Windows には POSIX mode ビット判定を適用しません）。
> - **出力先の自動除外**：`--output` にプロジェクト内のサブフォルダーを指定した場合、そのフォルダーだけを次回の入力 ZIP から除外します（似た名前の別フォルダーは除外しません。また、プロジェクトルートそのものは出力先に指定できません）。
> - **重複送信の省略**：同じ所有者、同じ SHA-256 の有効な ZIP がサーバーにある場合、`uploadRequired: false` となり再送信は行われません。返された Source ID は同じ所有者内でのみ後続ジョブに利用できます。

## プロジェクトと改訂 {#保存projectと改訂}

サーバー上の保存プロジェクトと改訂を CLI から管理、再変換できます。同じユーザーの Web、API、MCP、別の API キーと共有されます（一時的な `render` や `source upload` では保存プロジェクトの作成は不要です）。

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

- **`create`** 応答が届かない場合は、24時間以内に同じ名前と `--idempotency-key` で `projects create` を再送します。キーを省略すると CLI が生成し、通信エラー時に表示します。
- **`save`**：ローカルのフォルダーまたは ZIP を Source として準備し、指定プロジェクトに不変の改訂として保存します。`--svg` を付けると、その改訂の初回出力設定が PDF＋SVG になります。
- **`render`**：改訂からジョブを作成します（`--svg` を付けた場合のみ出力設定を上書きします）。受付応答が届かなかった場合は、送信から24時間以内に、エラーに表示された `--idempotency-key` と同じオプションで再送します。新しいジョブを作るときは新しいキーを使います。
- **`list` / `get` / `jobs`**：`--cursor` で続きのページを取得できます。
- **`delete`**：プロジェクト一覧の記録を非表示にする操作であり、既存のジョブを直ちに完全削除するものではありません。削除後は版の原稿ZIPを取得できません。必要な版は先に保存してください。

### 共有下書き {#cli-draft}

`show` の版を使います。UTF-8の本文を新しいファイルに取得し、手元で編集して下書きのパスとローカルファイルの組で送ります。返された版を試し描画または保存します。競合時は別のファイルに取得して統合してください。

`draft show` — 下書きのファイル一覧を分けて読むには `--page-size`（1〜50）を指定します。`nextCursor` が `null` になるまで、`nextCursor` を `--cursor` に渡します。`DRAFT_VERSION_CONFLICT` の場合は取得済みの一覧を破棄し、`--cursor` を外して最初から読み直します。

`draft put`：1 回に 100 ファイルまで、各 1 MiB、合計 4 MiB が上限です。

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### 文書条件 {#cli-requirements}

`edit` には `conditions.entries` 配列全体と版（未設定なら0）、`check` には実行環境への確認内容を渡します。

- `entries.json`：`[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json`：`{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### 描画環境の能力、パッケージ、フォント {#cli-renderer}

`not_checked` の検索結果は未確認です。 パッケージ検索には配布名や補助ファイルも含まれる場合があります。

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### 成果物の保持設定を変更 {#project-output-retention}

`cleanup` — 保護されていない結果を削除. ページごとに15分以内に確認してください。保護された結果は残り、ほかの結果はすぐに利用できなくなります。容量は後の整理で解放されます。

`hours` で新規ジョブの保持時間を設定し、`inherit` で現在の既定値に戻します。`target` で1件を変更する前に `plan.job` を確認してください。短縮するとすぐに失効する場合があります。

[プロジェクトの成果物の保持設定を表示](/docs/projects/#project-output-retention)。先に影響を確認し、了承を得てから `--plan-hash` を付けて再送します。解除するとすぐに期限切れになる場合があります。`release-all` で保存指定を一括解除します。最終版は保護されます。`pin` の前に `individual` を確定します。`release` はどの方式でも使えます。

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

### Project の最終版 {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Project の最終版](/docs/projects/#project-final-version)

### 保存量の確認と改訂の整理 {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

端末では `cleanup` と `set-retention` の `--plan-hash` を省略できます。新しい計画を確認し、y で適用します。`--plan-hash` を使う場合は、プロジェクトとすべての対象の ID を指定してください。メニューでは今回の接続で実行を依頼した整理を選びます。それ以外では元の `planHash` が必要です。

- **`storage`**：Source、成果物、予約の容量、各 Source を使っている改訂、下書き、ジョブ、アカウントの上限を表示します。ディスク上の実容量は計測しません。
- **`plan-cleanup`**：選択した改訂を確認するだけで、何も削除しません。`reasons` が空の改訂を整理できます。`estimatedSourceBytes` は後で解放できる見込みの容量、`sharedSourceBytes` は他の改訂、下書き、ジョブも使っているため残る容量です。
- **整理できない改訂**：最新、採用版、`protect` で保護した版、PDF 確認記録のある版、下書きの起点、ジョブ履歴が残っている版です。
- **`cleanup`**：計画したときと同じ改訂を `planHash` とともに指定します。計画後に参照や保護が変わった場合は、1件も削除せずに理由を表示します。ファイルの容量は、保存期限とバックアップの保護が終わった後に解放されます。結果は24時間以内なら `cleanup-status` で確認できます。
- **権限**：確認と計画には `render:project:read`、`cleanup` には `render:project:delete`、保護の変更には `render:create` が必要です。

## ジョブ操作

Jobs メニューでは制作情報を表示できます。PDF の比較で SHA-256 を空欄にすると、制作情報から取得します。コマンドでは両方の値が必要です。

`jobs list`には`render:read:own`が必要です。次のページは`--cursor <nextCursor>`で取得します。`--page-size`は1～100で、既定値は50です。

成果物の自動削除後も履歴は保存期間中残ります。`status` と `detailAccess` が `expired` の場合、詳細は開けません。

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000)：入力、条件、工程の計測値を確認します。`--limit` で件数を指定し、次のページでは `page.nextOffset` を `--offset` に渡します。 `render:pdf:inspect` があれば、保存済みの qpdf メッセージも確認できます。 構造検査でエラーが出ても、PDFを開ける場合があります。 `projects render` または `jobs retry` の後、同じ接続で、返されたジョブ ID を指定して `jobs manifest <jobId>` を実行すると、`fontEvidence.pinned` で固定した版と ID を確認できます。受付時にサーバーが固定版と ID を返すと、端末の標準エラー出力と対話メニューの結果に自動で表示します。追加の問い合わせはしません。 固定したフォントが PDF 内で使われたとは限りません。
  - **PDFの構造検査**
    - `passed` — 合格
    - `failed` — 不合格
    - `requires_review` — 要確認
    - `not_checked` — PDFの構造を検査できませんでした。 検査の第7版までは、読み取りエラーでも不合格と表示される場合がありました。検査を再度依頼してください。
- `jobs compare` (`render:pdf:inspect`)：先に両方の PDF の検査を依頼し、両方のレポートができるまで待ちます。ジョブIDとPDFのSHA-256で両方の検査結果を指定し、メタデータ、本文、ページ画像を別々に比較します。 ダイジェストだけでは再現を保証できません。PDFとSVGは異なる場合があります。
  PDFのフォント名、埋め込み、サブセットと、ジョブで固定した登録フォントの版を別々に比較します。新しい検査は始まりません。記録がない項目や一部しか記録されていない項目は比較しません。

- **ダウンロードと待機**：ジョブ操作時は API キーで短時間トークンを更新します。`jobs download` は完了まで待ってから成果物を切り替えます（待機中に中断、失敗した場合、既存の保存済み一式は変更されません）。`delete` は終了済みジョブのみ対象です。
- **Source も一緒に保存**：`jobs download --include-source` は、成果物に加えて元の Source ZIP を `<sourceId>.zip` として保存します。Source を取得できない場合は、何も保存せずに理由を表示します。
- **`--bundle`** — 元の入力と結果を1つのZIPに保存。`manifest.json` にジョブ、エンジン、時刻、制作情報、各ファイルのサイズとSHA-256、含まれない理由を記録します。`source.zip` は原本のままです。
  プロジェクトのジョブでは、そのジョブに使った改訂の `source.zip` が入ります。改訂の原本を含めるには `render:project:read` も必要です。下書きでは `omitted` に `unsaved_draft` と取得方法を記録します。同じ版が残っていれば、改訂として保存してダウンロードできます。
- **ジョブ全体の再実行**：`jobs retry` は、終了済みジョブの Source、エントリーポイント、エンジン、出力設定を使って新しいジョブを作成します。利用可能な元の Source と、ジョブを所有する `render:create` 権限付きの有効な API キー（交換後のキーを含む）が必要です。同じジョブ ID と `--idempotency-key` を 24 時間以内に再送すると、作成済みの再実行ジョブが返ります。キーは英数字で始まる 16〜200 文字で、英数字と `.`、`_`、`:`、`-` が使用できます。キーを省略すると自動生成され、受付応答を受け取れなかった場合はエラーに表示されます。`--json` の結果は `jobId`、`retryOfJobId`、`status` を含みます。終了コードは受付または再送成功で `0`、CLI、API エラーで `1`、送信中の Ctrl+C で `130` です。完了状態は新しい ID を `jobs get` に渡して確認できます。
- **操作期限**：変換はアップロードから成果物取得まで全体で30分です。時間を超えても受付済みジョブはサーバーに残ります。同じジョブIDを使って `jobs get` や `jobs download` で確認を続けてください。
- **PNG プレビューの追加取得**：PNG は初期状態で 1 ページ目のみ生成されます。通常のダウンロードは生成済み PNG のみを取得し、`--preview-page 2 5` のように指定すると追加ページを生成、検証（サイズと SHA-256 を確認）して保存します。PDF の再コンパイルや保持期限の延長は行いません。
- **PDF の先行取得と SVG 再試行**：PDF＋SVG ジョブでは PDF が先に公開されるため、`--pdf-only` で SVG 完了を待たずに PDF を取得できます。SVG のみ失敗した場合は PDF を保存した上で部分成功となり、`retry-svg` で確定済み PDF を保ったまま SVG だけを再試行できます（初回を含め最大 8 回、保持期限の延長なし。Runtime が更新された場合は新規ジョブを作成してください。詳細：[PDFの先行公開とSVGの再試行](/docs/api/#pdfの先行公開とsvgの再試行)）。
- **通信エラー時の自動再試行**：状態確認中の一時的な通信障害は自動で再試行しますが、認証、権限エラーは再試行しません。CLI 側の待機が止まってもサーバー側で処理が続いている場合があるため、作り直さず同じ `<jobId>` を確認してください（詳細：[CLIの待機と再試行](/docs/reference/#cliの待機と再試行)）。

## 成果物

PDF の先行取得、PNG ページの指定、SVG の再試行手順は[PDF、PNG、SVG を取得する](/docs/outputs/)も参照してください。

| パス | 内容 |
| --- | --- |
| `.render/result.pdf` | 成功時の PDF |
| `.render/compile.log` | LaTeX コンパイルログ |
| `.render/errors.json` | 全処理のエラーと警告（前の処理の警告は別集計） |
| `.render/job.json` | 最終ジョブ状態 |
| `.render/previews/page-N.png` | ページプレビュー画像（最大 100 ページ） |
| `.render/svg/manifest.json` | SVG とソース位置、PDF 座標の対応表 |
| `.render/svg/objects/*.svg` | 数式、TikZ ごとの自己完結 SVG |

## JSON出力

すべての CLI コマンドに `--json` を付けると、進捗表示を混ぜずに標準出力へ 1 個の JSON オブジェクトだけを出力します（通常表示と同じ `client-core` の処理結果を使用し、API キーや短時間トークンは一切含めません）。

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

成功、失敗時のスキーマと終了コードは[CLIのJSON形式](/docs/reference/#cliのjson形式)を参照してください。

## 追加フォント

登録直後は本人用です。管理者だけが自分のフォントを共有できます。他の利用者が TeX から原本を読めるため、再配布できるものだけを共有してください。

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>`：ID でフォントを指定します。複数指定できます。 追加フォントにはLuaLaTeXまたはXeLaTeXが必要です。フォントは合計64 MiB、16件まで選べます。

同じファミリーの Regular と Bold を別ファイルで使えます。ファイル名とスタイル名を分け、太さと傾き、幅のいずれかが異なるものを選んでください。可変フォントは同じファミリーの他の書体と併用できません。
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read`：フォントの一覧と詳細を見る
- `render:fonts:write`：フォントを登録、無効化、削除する
- `render:fonts:share`：全員と共有（管理者のみ）

- 必要なフォントを確認 (`render:fonts:read` + `render:project:read`)：`fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Source または保存済みリビジョンを読み取り専用で診断 — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — `--diagnosis` と一緒に、UTF-16 で1～32コード単位の文字列を1つ指定します。 Runtime の書体を1つに絞れる場合に単独の文字だけを調べます。未確認の文字も使える場合があります。
  - `tex_environment` — 管理者に TeX パッケージと言語対応の確認を依頼し、再試行してください。
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- 管理者のみ (`render:fonts:write` + `render:fonts:share`)
  - フォントパックを書き出す：`fonts export pack.bin <id> [ids...]`
  - フォントパックを取り込む：`fonts import pack.bin`
  - フォントの保存状態を確認：`fonts diagnose` → `plan`
  - 期限切れの登録を整理：`fonts diagnose --repair <plan>`

サーバー利用、埋め込み、共有の許諾を確認し、圧縮せずに1ファイルずつ登録します。

可変フォントには LuaLaTeX を使います。カラーフォントは未対応です。 `fonts show <id>` → `engines`.

## 監査ログ

`n624-latex admin audit list --format text --outcome failed` で受付拒否や時間切れを含む失敗を検索できます。JSON では各記録の `outcome` に操作の結果が入ります。

所有者のキーで監査ログとシステム状態の両方を読める場合、テキスト出力ではバックアップ作成の失敗に「実行中にデータが増えた」と付くことがあります。
