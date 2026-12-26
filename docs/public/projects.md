---
slug: projects
category: プロジェクト
title: TeX ファイルと ZIP の準備
description: 送信対象、制限、エンジン別のテンプレートと書誌設定を説明します。
navOrder: 50
updated: "2026-12-26"
since: "v1.0.0"
revision: "ae32d11aa34b"
---

## 構成

- **1 ファイルだけの文書**：Web アプリに `.tex` をそのままアップロードできます。CLI では `n624-latex main.tex` で直接変換できます。
- **画像・参考文献・分割ファイルを含む文書**：相対パスを保ちます。Web アプリでは、ファイルをまとめて選ぶか、フォルダーごと選びます。**1 つの ZIP** にまとめて選ぶこともできます。CLI ではフォルダをそのまま指定できます。
- **ZIP を作るときの注意**：親フォルダごと圧縮するのではなく、フォルダの中にある `main.tex` や `images/` などを選んで圧縮してください（親フォルダごと ZIP にした場合は、変換時に `project/main.tex` のような相対パスをエントリポイントに指定します）。

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**エントリポイントと相対パスの基準**：
既定の本文（エントリポイント）はプロジェクト直下の `main.tex` です。サブフォルダ内の `.tex`（例：`docs/main.tex`）をエントリポイントに指定した場合でも、**コンパイル時の作業ディレクトリは常にプロジェクトのルート**になります。たとえば `docs/main.tex` から同じフォルダの `body.tex` を読み込む場合は、ルート基準で `\input{docs/body.tex}` と記述してください（`\input{body.tex}` と書くとルート直下の `body.tex` を探します）。

## 日本語の最小例

既定のエンジンは **LuaLaTeX** です。日本語を含む文書は、次の内容を UTF-8 の `main.tex` として保存して試せます。

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

利用可能なパッケージとフォントは、[レンダリング環境](/app/environment/)の画面から検索できます（デプロイ時に実際の Renderer コンテナから生成される一覧で、Remote MCP の環境検索と共通です）。不足するパッケージ等があった場合は、`compile.log` のメッセージをサーバー管理者へ伝えてください。

## エンジン別のテンプレートと書誌

UTF-8 の `main.tex` で始めます。エディターの空の本文には `article` と
`report` のテンプレートがあり、pLaTeX または upLaTeX を選ぶと
`jsarticle` の日本語テンプレートも使えます。上の LuaLaTeX 用の
`ltjsarticle` は日本語コレクションがある環境で使えます。

| エンジン | 文書クラスの例 | フォント設定の例 | 従来の BibTeX 書誌 | `biblatex` の Biber 書誌 |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec` と `texgyrepagella-regular.otf` | BibTeX、`plain` | Biber |
| pdfLaTeX | `\documentclass{article}` または `\documentclass{report}` | `fontenc` の `T1` と `lmodern` | BibTeX、`plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec` と `texgyrepagella-regular.otf` | BibTeX、`plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | 日本語 Runtime のフォントマップ | upBibTeX、`jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | 日本語 Runtime のフォントマップ | pBibTeX、`jplain` | Biber |

pLaTeX と upLaTeX には日本語コレクションが必要です。`fontspec` は
LuaLaTeX と XeLaTeX で使用できます。表の例は UTF-8 で検証します。
エディターで Shift_JIS や EUC-JP のファイルを編集する場合は、
[UTF-8 のコピーの準備](/docs/web/#ブラウザーで文書を編集する)を参照してください。

書誌の処理方法は文書で指定します。従来の書誌では `\bibliographystyle{plain}`
（日本語の例では `jplain`）と `\bibliography{references}` を使います。
Biber を使う場合は、プリアンブルに `\usepackage[backend=biber]{biblatex}` と
`\addbibresource{references.bib}` を置き、本文に `\printbibliography` を
置きます。どちらも `\cite{sample}` と、対応する項目を含む `.bib` を用意します。
表の組み合わせは、Renderer のイメージ CI で解決済みの引用と書誌を確認する
代表例です。

## 保存Projectと改訂

Web アプリ（`/app/`）で変換した文書はプロジェクトに保存されます。

- **改訂の自動記録**：同じプロジェクトで、内容・メイン文書・エンジン・出力形式の組み合わせが新しい場合は、新しい「改訂（リビジョン）」として保存されます。既存の改訂はプロジェクトの履歴に残ります。
- **過去の改訂を変換する**：**もう一度変換**を押すと、保存した文書とエンジンで再実行します。ここで出力形式を切り替えた場合は、同じ改訂の変換履歴に結果を追加します。
- **ツール間の共有と削除の扱い**：保存プロジェクトと改訂は、同じユーザーの Web・CLI・HTTP API・MCP で共通です。プロジェクトの削除は一覧から記録を消す操作であり、既存の入力データや成果物はそれぞれの保存期限に従って整理されます（即時完全削除が必要な場合は管理者へ相談してください。また、有効な改訂が参照している入力データもユーザーの保存容量に算入されます。詳細：[保存プロジェクトの共有・保持](/docs/reference/#保存プロジェクトの共有-保持)）。

改訂の「…」から変換履歴を開き、最終版を選べます。プロジェクトを削除すると下書きも消えます。最新の改訂のZIPに、履歴に保存していない変更は含まれません。

**[保存容量と改訂の整理](/app/storage/)** · 変換結果を減らしても足りないときに、プロジェクトごとに不要な改訂を削除します。 改訂はすぐに削除され、元に戻せません。容量は、保存期限とバックアップの保護が終わった後に空きます。

### 成果物の保持設定を変更 {#project-output-retention}

`hours` で新規ジョブの保持時間を設定し、`inherit` で現在の既定値に戻します。`target` で1件を変更する前に `plan.job` を確認してください。短縮するとすぐに失効する場合があります。

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

設定は新しいジョブに適用されます。既存の保存指定は解除まで、最終版はどの方式でも保持されます。失敗や一部成功では直前の成功結果を置き換えません。成果物のうち長期保存分だけがバックアップ対象です。ログとプレビューには別の期限があります。

- `timed` — 期間指定
- `final` — 最終版のみ（既定）
- `latest` — 同じ設定で成功したジョブのうち、最後に受け付けたものを保持します。先に受け付けたジョブが後で完了しても、元の期限が適用されます。 `immediate=true` — 後から受け付けたジョブが成功したら、直前の最新結果を削除。
- `all` — すべての成功結果
- `individual` — 個別指定 `pin` / `release`

先に影響を確認し、了承を得てから `planHash` を付けて再送します。解除するとすぐに期限切れになる場合があります。 `release-all` で保存指定を一括解除します。最終版は保護されます。

`{"change":"release-all"}` — プロジェクトの削除前に、全ページを集計した `plan.releaseAll` で件数（`count`）、バイト数（`bytes`）、即時失効件数（`expireNow`）を確認します。保存方式は変わりません。対象が変わったら再確認してください。

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Project の最終版 {#project-final-version}

Project の所有者は、保存済みの特定の改訂から実行した終了済み Job を 1 件、最終版に指定できます。公開済み PDF が期限内であることが条件です。選択中は PDF と公開済み SVG が期限なしで保持されます。Project や選択中の Job を削除する前に最終版を解除してください。解除または差し替え後は、以前の Job に元の期限が適用されます。その時点ですでに期限を過ぎている場合もあります。

Web のプロジェクト画面では、変換履歴の **最終版にする** で指定し、**最終版を解除** で解除します。差し替えと解除では、以前のファイルが元の期限に戻ることを確認してから実行します。MCP では `get_project_final_version` で現在の選択を確認し、`update_project_final_version` で変更します。直接 Remote MCP と公開 MCP での変更には `mcp:delete` が必要です。AI クライアントは、差し替えや解除の前に影響を説明し、利用者の確認を得る必要があります。

[`projects final`](/docs/cli/#project-final-version) で現在の `selectionRevision` を確認します。変更には `projects mark-final`、解除には [`projects unmark-final`](/docs/cli/#project-final-version) にそのトークンを渡します。トークンを省略して指定できるのは、最終版の選択を一度も変更していない場合だけです。

所有者は `GET` と `PATCH` を、API キーで `/api/v1/projects/{projectId}/final-version` に送れます（読み取りは `render:project:state:read`、変更は `render:project:state:write`）。ブラウザーセッションでは `/app/api/v1/projects/{id}/final-version` を使い、変更時には同一オリジンを示す `Origin` ヘッダーと CSRF トークンを指定する `X-CSRF-Token` ヘッダーが必要です。PATCH には取得した値を `expectedSelectionRevision` として指定し、一度も選択を変更していない場合は `null` を指定します。`target` は `{ "revisionId": "...", "jobId": "..." }`、解除は `null` です。`409 FINAL_VERSION_CHANGED` の場合は現在の選択を読み直してから再試行します。

### 共有 Project の Job アクセス

この表の対象は保存版の通常 Job です。Project 所有者の履歴には、4 つの接続方法で作成した Job がすべて表示されます。MCP と HTTP の履歴にある `detailAccess: "different_connection"` は、現在の接続ではその Job の詳細を開けないことを示します。他のユーザーが所有する Job と Project にはアクセスできません。`available` と表示される場合も、操作に必要なスコープと Job の状態が確認されます。

| 接続方法   | 保存版の履歴                | Job の状態                                                      | 成果物                     | 既存 Job の操作                                                                                                                |
| ---------- | --------------------------- | --------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Web        | ログインした Project 所有者 | 同じユーザーが所有する Job                                      | 同じユーザーが所有する Job | 自分の Job をキャンセル・削除できます。再試行には Job の有効な描画資格情報が必要です（該当する場合は Remote MCP の内部主体）。 |
| Remote MCP | `mcp:read`                  | `mcp:read` と、そのユーザー専用の Remote MCP サービスアカウント | 状態と同じ                 | 同じサービスアカウントで、キャンセルは `mcp:cancel`、削除は `mcp:delete`、再試行は `mcp:render`。                              |
| Local MCP  | `render:read:own`           | Job を所有するキーの系譜で更新した Job チケット                 | 状態と同じ                 | 同じキーの系譜で、キャンセル・削除には更新した Job チケット、再試行には `render:create`。                                      |
| HTTP API   | `render:read:own`           | 対象 Job の有効な Job チケット                                  | 状態と同じ                 | キャンセル・削除には有効な Job チケット、再試行には `render:create` と Job を所有するキーの系譜。                              |

HTTP のチケット更新には `render:read:own` と Job を所有するキーの系譜が必要です。Job 作成時には `render:create` でチケットを発行できます。ローテーションの追跡機能を導入した後に通常のキー交換を行うと、有効な後継キーが自身のスコープの範囲でアクセスを引き継ぎます。旧キーと旧チケットは失効します。同じサービスアカウント内で独立発行したキーでも、閲覧スコープがあれば共有履歴を表示でき、作成スコープがあれば共有の保存版から新規 Job を作成できます。既存 Job の操作は作成元のキーの系譜に限られます。失効だけでは引き継ぎは発生しません。追跡機能の導入前に交換したキーにも権限は引き継がれません。

Job の状態と成果物の保存期限も適用されます。下書きプレビューには別の閲覧ルールがあります。

### ブラウザーで編集する

保存済みのプロジェクトを開き、**TeXを編集**を選びます。変更は下書きに自動保存されます。入力を止めるとコンパイルが始まり、成功するとPDFが更新されます。編集中のプレビューが失敗した場合は、最後に表示できたPDFとその下書き版を確認できます。

新規プロジェクトでは空の `main.tex` が開きます。本文が空の間は、テンプレートから書き始めることもできます。過去の保存版から編集するには **この版から編集** を選びます。作業中の下書きがあれば、確認してから置き換えます。

必要なときだけコンパイルするには、**自動コンパイル**を解除して**コンパイル**を押します。コンパイルの隣の **⋯** で**履歴に保存**を開き、**出力設定**を選んで**履歴に保存**を押すと、その時点の下書きと出力設定を保存します。SVG が必要になったら、保存版を開いて**もう一度変換**を押します。
編集中のコンパイル状況とプレビューはエディターで確認できます。

## 送信から除外されるもの

- **自動除外されるもの**：`.git`、`.render`、および LaTeX が生成した補助ファイル（`.aux` 等）は CLI が自動で除外します。シンボリックリンクは受け付けません。
- **未対応ファイルの扱い**：`node_modules` などの不要なフォルダはプロジェクト外へ移してください。フォルダ指定で送信する際、未対応の拡張子を持つファイルが含まれていると CLI はそのパスを表示して停止します（勝手に除外して送信することはありません）。`README.md` などをプロジェクト内に残したまま除外したい場合は、プロジェクト直下の `.latexrenderignore` に `README.md` と記載してください。送信された ZIP はサーバー側でも同じ拡張子ルールで検証されます。
- **対応する拡張子**（大文字・小文字は区別しません）：
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  （`.bst` は BibTeX の参考文献スタイルファイルで、サブフォルダ内にも配置できます。独自のスタイルファイル等がこの一覧にない場合は、無理に拡張子を書き換えず管理者へ相談してください）。

## 制限

- **ファイル数**：最大 500 ファイル
- **サイズ上限（既定値）**：送信 ZIP 20 MiB、展開後合計 100 MiB、1 ファイルあたり 20 MiB
- **エントリポイント**：Source 内の相対 `.tex` パス（省略時はルート直下の `main.tex`）
- **セキュリティ制限**：シェルエスケープ（`\write18` 等）および外部コマンド実行・外部通信はすべて無効
- **リソース上限**：処理時間、ユーザーごとの保存容量、成果物の保持期間には管理者が設定した上限が適用されます
