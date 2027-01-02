---
slug: api
category: API
title: 公開API
description: HTTP リクエストで ZIP を送り、変換の状態を確認して PDF を取得します。
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "ce91cc588729"
---

## 利用の流れ

レンダリング用 API キー（`lrk_...`）と、[対応構成の ZIP](/docs/projects/#構成) を用意します。すぐに試したい場合は末尾の[curl の例](#curlの例)を参照してください。

1. **Source の予約**：手元で ZIP のバイトサイズと SHA-256 を計算し、`POST /api/v1/source-tickets` で Source（入力一式）を予約します。
2. **ZIP のアップロード**：応答の `uploadRequired` が `true` の場合のみ、返された URL と短時間の `uploadTicket` を使って ZIP を `PUT` 送信します（同一ユーザー内で同じ ZIP が有効な場合はアップロード不要で再利用されます）。
3. **ジョブの作成**：準備できた `sourceId` と本文の相対パス（`entrypoint`）を指定して `POST /api/v1/render-tickets` でジョブを作ります（単発変換なら 1〜3 をまとめた[従来フロー](#ジョブ作成)も使えます）。
4. **状態確認と成果物取得**：返された短時間の `jobTicket` で `GET /api/v1/jobs/{jobId}` をポーリングし、完了したら PDF 等を取得します。

OpenAPI 定義：[予約とジョブ作成（gateway.openapi.yaml）](/openapi/gateway.openapi.yaml)、[アップロードと結果取得（renderer.openapi.yaml）](/openapi/renderer.openapi.yaml)

## 認証とスコープ

すべての認証は HTTP ヘッダー `Authorization: Bearer <TOKEN>` で送ります。

- **API キー（`lrk_...`）を使う操作**：Source 予約、ジョブ作成、保存 Project 操作、ジョブ用トークンの再発行（`job-tickets`）、SVG 再試行
  - `render:create`：ジョブ作成、Project の作成、改名、削除、改訂の作成、改訂の保護設定
  - `render:read:own`：自分のジョブ用短時間トークンの更新、Project と履歴の閲覧
  - `render:project:read`：改訂のファイル、差分、Source ZIP の取得、保存量の確認、改訂整理の計画。キー発行時に明示的に選択する。
  - `render:project:state:read`：文書条件、採用版、PDF 確認記録の閲覧。
  - `render:project:state:write`：文書条件の変更、改訂の採用、PDF 確認の記録。
  - `render:project:delete`：改訂整理の実行。
  - `render:draft:read`：共有下書きの一覧と本文を読む。
  - `render:draft:write`：共有下書きを開き、編集、保存する。
  - `render:pdf:inspect`：そのキーが所有するジョブのPDF品質検査を要求し、結果を読む。
  - `render:fonts:prepare`：Local MCP で本人の個人用フォントだけを取得して登録します。ほかに `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` が必要です。既存のキーには、交換、更新、再接続でも追加されません。 [v1.12.2 Stable からの権限変更](/docs/updates/#permission-changes)
- **短時間トークン（`uploadTicket` / `jobTicket`）を使う操作**：ZIP アップロード、ジョブの状態取得、キャンセル、成果物取得、削除。更新したチケットでジョブをキャンセルまたは削除するには、キーに `render:create` も必要です。

文書状態の閲覧、変更と改訂整理の実行には、キー発行時に対応するスコープを明示的に選択してください。

> [!WARNING]
> API キー、`uploadTicket`、`jobTicket` をログ、URL クエリ、送信するソース ZIP 内に含めないでください。

> [!NOTE]
> API キーで作成したジョブは、そのキーにひも付きます。管理画面でキーを交換すると、新しいキーで既存ジョブのチケット更新、同じ `Idempotency-Key` での応答再取得、SVG 再試行ができます。交換元のキーと発行済みチケットは失効します。新しいキーに描画権限があれば、受付済みの待機ジョブはそのまま進みます。この引き継ぎは対応版を導入した後のキー交換から適用されます。

独立して発行したキーから既存ジョブを操作すると、同じ Service Account 内でも `404` が返ります。漏えい時はキーを失効させてください。Source と保存 Project は同じユーザー内で共有されるため、別キーでも共有 Source から新しいジョブを作れます。改訂の履歴に `detailAccess: "different_connection"` があるジョブは、その接続からは詳細を開けません。

## APIエンドポイント

| メソッド                   | パス                                                         | 用途                                                                                           |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `GET` | `/api/v1/job-tickets/list` | ジョブ履歴 (`render:read:own`) |
| `GET` / `HEAD`             | `/api/v1/health`                                             | Gateway の応答を確認（認証不要。HEAD は本文なし）                                              |
| `GET`                      | `/api/v1/source-tickets`                                     | 描画用APIキーで現在のZIP上限を取得                                                             |
| `POST`                     | `/api/v1/source-tickets`                                     | Source を予約、または同一ユーザー内で既存 ZIP を再利用                                         |
| `PUT`                      | `/api/v1/sources/{sourceId}/content`                         | Source ZIP を検証してアップロード                                                              |
| `GET` | `/api/v1/sources/downloads/list` | 単発 Source を新しい順に一覧（`cursor`、`pageSize`） |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | 単発 Source の状態、有効期限、ファイル一覧を取得 |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | 単発 Source の原本 ZIP を取得 |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | `path` を指定し、個別ファイルを原本バイトで取得 |
| `POST`                     | `/api/v1/render-tickets`                                     | 既存 Source からジョブ作成、SVG 再試行、または 1 ジョブ従来フローの予約                         |
| `POST`                     | `/api/v1/job-tickets/{jobId}`                                | 所有ジョブの操作用 `jobTicket` を再発行                                                        |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | 終了したジョブの成果物を 1 つの ZIP で取得（`includeSource=true` で Source も追加） |
| `PUT`                      | `/api/v1/jobs/{jobId}/source`                                | 1 ジョブ従来フローで ZIP を直接アップロード                                                    |
| `GET`                      | `/api/v1/jobs/{jobId}`                                       | ジョブの状態とエラー情報を取得                                                                 |
| `POST`                     | `/api/v1/jobs/{jobId}/cancel`                                | 待機中または処理中のジョブを中止                                                               |
| `GET`                      | `/api/v1/jobs/{jobId}/artifacts/{path}`                      | PDF、ログ、構造化エラー、SVG を取得                                                            |
| `GET`                      | `/api/v1/jobs/{jobId}/previews/{page}`                       | `page-N.png` のページプレビューを取得（`page-2.png?dpi=300` など）                                           |
| `DELETE`                   | `/api/v1/jobs/{jobId}`                                       | 終了済みジョブを削除対象へ移行                                                                 |
| `GET` / `POST`             | `/api/v1/projects`                                           | 保存 Project の一覧取得 / 新規作成                                                             |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}`                               | Project の詳細、改訂履歴 / 改名 / 削除（非表示化）                                             |
| `GET`                      | `/api/v1/projects/{projectId}/draft`                         | 共有下書きの版とファイル一覧を取得                                                             |
| `GET`                      | `/api/v1/projects/{projectId}/draft/file`                    | 指定版の本文を分割取得                                                                         |
| `POST`                     | `/api/v1/projects/{projectId}/draft/open`                    | 共有下書きを開く                                                                               |
| `POST`                     | `/api/v1/projects/{projectId}/draft/changes`                 | 指定版に変更をまとめて適用                                                                     |
| `POST`                     | `/api/v1/projects/{projectId}/draft/preview`                 | 指定版のPDFプレビューを試し描画または再利用                                                    |
| `POST`                     | `/api/v1/projects/{projectId}/draft/save`                    | 共有下書きを改訂に保存                                                                       |

### 実行環境、フォント、診断 {#api-environment}

`not_checked` の検索結果は未確認です。 パッケージ検索には配布名や補助ファイルも含まれる場合があります。

| メソッド                   | パス                                                         | 用途                                                                                           |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `GET`                      | `/api/v1/environment`                                        | 描画環境と利用上限を取得                                                                       |
| `GET`                      | `/api/v1/environment/profiles`                               | 制作プロファイルと確認状況を取得                                                               |
| `POST`                     | `/api/v1/environment/packages/check`                         | 指定したパッケージの有無を確認                                                                 |
| `GET`                      | `/api/v1/environment/packages/search`                        | パッケージ名を検索                                                                             |
| `GET` | `/api/v1/fonts` | フォント一覧 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | 必要なフォントを確認 (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | フォントパックを取り込む (管理者のみ、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | フォントパックを書き出す (管理者のみ、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | フォントの保存状態を確認 (管理者のみ、`render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | フォントを登録 (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | フォントの詳細を表示 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | 全員と共有（管理者のみ） (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | フォントを無効化 (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | フォントを削除 (`render:fonts:write`) |
| `POST`                     | `/api/v1/environment/fonts/check`                            | 指定したフォントの有無を確認                                                                   |
| `GET`                      | `/api/v1/environment/fonts/search`                           | フォント名を検索                                                                               |
| `POST`                     | `/api/v1/environment/requirements/check`                     | 文書要件をRuntimeの構成と照合                                                                  |
| `POST`                     | `/api/v1/environment/requirements/probe`                     | 検証用文書の描画を予約、または結果を取得                                                       |
| `POST`                     | `/api/v1/job-tickets/{jobId}/retry`                          | 終了済みジョブのSourceと設定で再試行                                                              |
| `GET`                      | `/api/v1/job-tickets/{jobId}/diagnostics`                    | 診断一覧の指定範囲を取得                                                                       |
| `GET`                      | `/api/v1/job-tickets/{jobId}/log`                            | ログをバイト位置または行番号で取得                                                             |
| `GET`                      | `/api/v1/job-tickets/{jobId}/manifest`                       | ジョブの入力、Runtime、成果物の識別情報を取得                                                     |
| `POST`                     | `/api/v1/pdf-inspections/compare`                            | 指定した2つのPDFの検査結果を比較                                                               |
| `GET` / `POST`             | `/api/v1/job-tickets/{jobId}/pdf-inspection`                 | 指定したPDFの品質検査を取得、または要求。POSTでは領域、複数ページのプレビューやSyncTeXも指定可 |

実行条件を取得するには `Prefer: render-production-v1` を、フォント情報も必要な場合は代わりに `Prefer: render-production-v2` を指定します。古いサーバーは未対応の指定を無視して HTTP 200 を返すことがあります。v2 でマニフェストに `production` がない場合や PDF 比較に `executionComparison` がない場合は、そのリクエストを v1 で再送してください。

`fontEvidence` / `fontDiff` — PDFのフォント名、埋め込み、サブセットと、ジョブで固定した登録フォントの版を別々に比較します。新しい検査は始まりません。記録がない項目や一部しか記録されていない項目は比較しません。

- `GET /api/v1/job-tickets/{jobId}/manifest`：入力、条件、工程の計測値を確認します。`limit` で件数を指定し、次のページでは `page.nextOffset` を `offset` に渡します。 (`Prefer: render-production-v5`) `render:pdf:inspect` があれば、保存済みの qpdf メッセージも確認できます。 構造検査でエラーが出ても、PDFを開ける場合があります。
  - **PDFの構造検査**
    - `passed` — 合格
    - `failed` — 不合格
    - `requires_review` — 要確認
    - `not_checked` — PDFの構造を検査できませんでした。 検査の第7版までは、読み取りエラーでも不合格と表示される場合がありました。検査を再度依頼してください。
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — qpdf のメッセージは最大6行です。省略があればその旨を表示します。 `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare`：先に両方の PDF の検査を依頼し、両方のレポートができるまで待ちます。ジョブIDとPDFのSHA-256で両方の検査結果を指定し、メタデータ、本文、ページ画像を別々に比較します。 ダイジェストだけでは再現を保証できません。PDFとSVGは異なる場合があります。

### 改訂と保存容量 {#api-revisions}

| メソッド                   | パス                                                         | 用途                                                                                           |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `POST`                     | `/api/v1/projects/{projectId}/revisions`                     | ready Source を不変の改訂として保存                                                            |
| `GET`                      | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs`   | 指定した改訂のジョブ履歴を取得                                                                  |
| `GET`                      | `/api/v1/projects/{projectId}/revisions/{revisionId}/files`  | 改訂のファイル一覧を取得。 `path` を指定すると本文を取得                                     |
| `POST`                     | `/api/v1/projects/{projectId}/revision-diff`                | 同じ Project の改訂2つで1つのファイルの差分を取得。続きは `nextOffset` を使用 |
| `POST`                     | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | 指定した改訂を再レンダリング                                                                   |
| `GET`                      | `/api/v1/projects/{projectId}/document-state`                | 文書条件、採用版、指定した改訂の変更履歴を取得 |
| `PATCH`                    | `/api/v1/projects/{projectId}/document-state/conditions`     | 指定版の文書条件を更新 |
| `POST`                     | `/api/v1/projects/{projectId}/document-state/adoption`       | 採用版を設定または解除 |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [プロジェクトの成果物の保持設定を表示](/docs/projects/#project-output-retention)（`render:project:state:read`） |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — 保護されていない結果を削除 (`plan.cleanup`). 先に影響を確認し、了承を得てから `planHash` を付けて再送します。解除するとすぐに期限切れになる場合があります。 `release-all` で保存指定を一括解除します。最終版は保護されます。（`render:project:state:write`） |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Project の最終版](/docs/projects/#project-final-version)（`render:project:state:read`） |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Project の最終版](/docs/projects/#project-final-version)（`render:project:state:write`） |
| `GET` / `POST`             | `/api/v1/projects/{projectId}/pdf-reviews`                   | Project の PDF 確認記録を一覧表示または追加 |
| `GET`                      | `/api/v1/projects/{projectId}/storage-usage`                 | Project の保存量、所有者が参照できる Source の保持元、アカウント上限を取得 |
| `POST`                     | `/api/v1/projects/{projectId}/revision-protection`           | 改訂の明示的な保護を設定または解除 |
| `POST`                     | `/api/v1/projects/{projectId}/revision-cleanup/plan`         | 指定した改訂の整理を計画 |
| `POST`                     | `/api/v1/projects/{projectId}/revision-cleanup/apply`        | 現在の計画ハッシュで改訂を整理。同じ選択とハッシュを24時間以内に再送すると元の結果を取得 |
| `GET`                      | `/api/v1/projects/{projectId}/revision-cleanup/status`       | クエリの `planHash` を使って整理後24時間、削除した改訂を確認。結果がない場合や期限切れの場合は `{"cleanup":null}` |
| `GET`                      | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | 指定した改訂の Source ZIP を取得 |

> [!DETAILS] 保存 Project API と保守モード時の挙動を表示
>
> - **共有下書きの試し描画**：`render:create` と `render:draft:write` を付けたAPIキーで `version` を送ります。返された `jobId` のチケットを取得すると、同じ利用者のプレビューの状態と成果物を読めます。共有プレビュー用のチケットに取消、削除権限はありません。
> - 一覧は `cursor` と `pageSize` で取得します。改訂の作成（`POST .../revisions`）には `sourceId`、`entrypoint`、`displayName`、`originalFilename` が必要です。この操作では、同じプロジェクト内で `sourceId`、`entrypoint`、`engine`、`outputs`、`fontIds` が一致し、作成プロファイルのない改訂を再利用します。改訂のレンダリング（`POST .../render`）には `Idempotency-Key`（16〜200 文字）が必須で、`outputs` 省略時はその改訂の初回設定を使います。
> - **保守モード時の制限**：
>   - `reject-new-jobs`：Project の閲覧、改名、削除、改訂の作成と Source 準備は可能ですが、新規ジョブ作成は拒否されます。
>   - `read-only`：閲覧は可能です。プロジェクトの変更やソースの書き込みは、予約済みのアップロードも含めて拒否されます。
>   - `lockdown` (`503 LOCKDOWN`)：新しいリクエスト、閲覧、ダウンロードを拒否し、転送を中断します。実行中の変換は待ち行列に戻り、管理者が解除するまで待機します。短時間の停止でも、プレビュー生成、PDF 検査、文書の動作確認は待ち行列に戻ります。

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — 下書きのファイル一覧を分けて読むには `pageSize`（1〜50）を指定します。`nextCursor` が `null` になるまで、`nextCursor` を `cursor` に渡します。`DRAFT_VERSION_CONFLICT` の場合は取得済みの一覧を破棄し、`cursor` を外して最初から読み直します。

`GET /api/v1/job-tickets/list?status=failed&pageSize=20`：単発を含むアカウントのジョブを状態で絞り込めます。下書きのプレビューは除きます。 次のページ：`status=failed&cursor=<nextCursor>`.

成果物の自動削除後も履歴は保存期間中残ります。`status` と `detailAccess` が `expired` の場合、詳細は開けません。

**`POST /api/v1/projects`** `Idempotency-Key` ヘッダーは任意です。24時間以内に同じ名前とキーで再送すると、作成済みのプロジェクト ID が返ります。 `displayName`を変えると`409 IDEMPOTENCY_CONFLICT`が返ります。プロジェクトが削除済みの場合は`410 IDEMPOTENT_RESOURCE_GONE`が返ります。

## 単発 Source のダウンロード {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — ファイルパスの一部、プロジェクト名またはID、作成日（UTC）を組み合わせて検索できます。 空のページでも `nextCursor` があれば同じ条件で続きを取得します。 `nextCursor` → `cursor`.

`date` の代わりに、UTC の開始日時 `createdFrom` と終了日時 `createdBefore` を指定できます。終了時刻は含みません。

`skippedFileNameCount` — ファイル名で検索すると、ファイル一覧がなく検索できなかった件数をページごとに表示します。

`retentionReason=project` — プロジェクトで使用中のため保存しています。 `retentionReason=job` — ジョブで使用中のため保存しています。

`retention.state=none`、`retention.reasons=["revision"]` — プロジェクトで使用中のため保存しています。 `retention.reasons=["job"]` — ジョブで使用中のため保存しています。

`render:read:own` スコープのレンダリング API キーと、Source 予約、ジョブ状態、または Remote MCP に直接接続して実行した `create_source` の結果（`source.id`）から取得した Source ID を使用します。所有者は、単発ダウンロードの対象となる保持中の ready Source をジョブの作成前や失敗後にも取得できます。対象かどうかは Source の作成時に記録されます。Project の編集や保存で作成された Source は Project API を使用してください。

`create_source` は、一致するダウンロード可能な Source を優先して再利用します。一致するのが作成経路不明の旧 Source のみの場合、保存容量に空きがあればダウンロード可能なコピーを新規保存します。コピーが所有者の保存容量上限を超える場合は、旧 Source と任意のフィールド `source.downloadUnavailableReason: "legacy_origin"` を返します。この ID は引き続きレンダリングに使用できますが、どちらの単発ダウンロード API も `404 SOURCE_NOT_FOUND` を返します。

個別ファイルは ZIP 内の相対パスを、大文字小文字や Unicode 表記を維持したまま `path` クエリ値として URL エンコードします。両方のレスポンスは添付ファイルとして返り、`Content-Digest` に SHA-256、`ETag` に引用符付きの SHA-256 の16進表記、`X-Source-Download-Size` にバイト数を含みます。ZIP はそのまま再アップロードできます。

存在しない Source、権限外の Source、存在しないファイルは `404` です。アップロード未完了は `409 SOURCE_NOT_READY`、期限切れ、削除、原本の欠落または整合性エラーは、それぞれ `410 SOURCE_EXPIRED`、`SOURCE_DELETED`、`SOURCE_ARCHIVE_UNAVAILABLE` です。所有者またはサービスの同時ダウンロード上限に達すると `429 SOURCE_DOWNLOAD_LIMIT` が返ります。転送の終了後に再試行してください。

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` は、終了したジョブの成果物と元の Source（`source.zip`）を 1 つの ZIP で返します。ジョブを所有する描画用 API キーと `render:read:own` が必要で、`jobTicket` は不要です。`includeSource` を省くと成果物だけになります。保存期限内の成果物が対象で、プレビューとログは PDF より先に期限が切れることがあります。すべてのファイルを確認してから送信を始め、1 つでも取得できない場合は全体がエラーになります。実行中のジョブは `409 JOB_NOT_FINISHED`、成果物を取得できない場合は `410 ARTIFACT_NOT_AVAILABLE` です。接続が途中で切れた ZIP は不完全なので、破棄してやり直してください。

`manifest.json` にジョブ、エンジン、時刻、制作情報、各ファイルのサイズとSHA-256、含まれない理由を記録します。`source.zip` は原本のままです。

プロジェクトのジョブでは、そのジョブに使った改訂の `source.zip` が入ります。改訂の原本を含めるには `render:project:read` も必要です。下書きでは `omitted` に `unsaved_draft` と取得方法を記録します。同じ版が残っていれば、改訂として保存してダウンロードできます。

## ジョブ作成

### 方法 1：Source を準備してからジョブを作る（推奨、再利用対応）

1. Source を予約します。

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16〜200文字>

{"size":12345,"sha256":"64文字の小文字16進値"}
```

**同じ操作で元の `Idempotency-Key` が有効な間に `POST` を再送する場合**

サイズまたは SHA-256 を変更 → `409 IDEMPOTENCY_CONFLICT`。同じ内容なら Source の状態で応答が決まります。

- 予約が有効で nonce が使用可能 → `200` (`uploadRequired: true`, `uploadTicket`)
- アップロード中 → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — 保存済み ZIP があり、記録したサイズと一致 → `200` (`uploadRequired: false`)
- `ready` — 保存済み ZIP がないか、サイズが記録と異なる → `409 SOURCE_NOT_READY`。新しいキーで予約し直してください。

2. `uploadRequired: true` の場合のみ、予約時のサイズと SHA-256 に一致する ZIP をアップロードします。`PUT` が成功すると HTTP `204` が返ります。

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIPサイズ>
```

3. ready になった `sourceId` からジョブを作成します（`entrypoint` 省略時は `main.tex`、`outputs` 省略時は `["pdf"]` のみ。`["svg"]` 単独指定は不可）。保存先の空き容量が設定された下限を下回ると、新しいジョブの要求は `503 STORAGE_PRESSURE` を返します。改訂の変換、新しい下書きプレビュー、SVG だけの再試行も同様です。1 ジョブ従来フローの予約では、アップロード時に空き容量を確認します。管理者が自動受付制限を有効にしている場合、資源不足が長く続く間、新しいジョブの要求は `503 RESOURCE_SHORTAGE` を返します。受付済みのジョブと、同じ `Idempotency-Key` での再送には影響しません。

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16〜200文字>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

応答（ZIP アップロード済みのため `uploadTicket` / `uploadUrl` は含まれません）：

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### 方法 2：1 ジョブ用の従来フロー（予約とアップロードを直結）

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16〜200文字>

{"size":12345,"sha256":"64文字の小文字16進値","outputs":["pdf","svg"]}
```

応答に含まれる `uploadUrl`（`/api/v1/jobs/{jobId}/source`）へ、`uploadTicket` を使って ZIP を `PUT` 送信します（成功時は HTTP `204`）。

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Source の保持期限と Idempotency-Key の詳細仕様を表示
>
> - **Source の保持**。元の有効期限（既定 1 時間。管理画面の `source_orphan_retention_minutes` で 5 分〜24 時間に変更可）とレンダリングによる保持期限のうち、遅い方が適用されます。単発ジョブの受付時に記録される Source 保持期間（既定 7 日）が、レンダリングによる保持期限の基準になります。後続の単発ジョブが同じ Source を使うと、期限が延びることがあります。保存済みの Project 改訂、下書きの入力、Source 保持ポリシーが記録されていない旧ジョブの参照があれば、期限後も再利用できます。処理中のジョブも削除を防ぎます。Source 保持ポリシーが記録された単発ジョブは、完了後に入力より長く残る場合があります。
> - **`expiresAt` の意味**。Source チケットの `expiresAt` は、`uploadRequired` が true ならアップロード予約の期限（10 分）、Source が ready なら上記の有効期限です。[Web の Source ページ](/docs/web/#source-downloads)のダウンロード情報でもこの有効期限を使います。参照によって再利用できる場合やダウンロードできない場合、ダウンロード情報の `expiresAt` は `null` です。MCP の `sourceRef` は最大 15 分で、Source の保持期間は延長しません。
> - 単発ダウンロードの可否は Source の作成経路で決まります。単発で作成されたと判定できる旧 Source も対象です。作成経路不明の旧 Source はレンダリングに使える場合があります。Project 改訂の入力は Project のダウンロード API から取得します。
> - **`Idempotency-Key` の扱い**：同一 ZIP 再利用時のキーは受付から 24 時間記録されます（再送で延長なし）。有効期間中に同じキーを別内容へ使うと `409`、元 Source が期限切れなら `410`、削除済みなら `404`、アップロード進行中なら `409` になります。24 時間を過ぎたキーは定期 cleanup を待たず再利用できますが、元 Source を復活させることはありません。

### PDFの先行公開とSVGの再試行

Web、CLI での操作手順は[PDF、PNG、SVG を取得する](/docs/outputs/)を参照してください。

- **PDF の先行取得と `stages`**：PDF＋SVG ジョブでは、SVG 完了前でも検証済み PDF とプレビューを取得できます。ジョブ全体の `status` は全要求の成否を表し、`stages.pdf`（`sha256` 含む）と `stages.svg`（`attempt` 含む）に個別の状態、完了時刻、エラーが返ります（旧版のジョブに推測で追加されることはありません）。
- **SVG だけの再試行**：`POST /api/v1/render-tickets` に API キー認証（`jobTicket` 不可）で `{"retrySvgJobId":"job_..."}` と `Idempotency-Key` を送ります。元の `jobTicket` が返り、PDF の再コンパイルや保持期限の延長をせずに SVG 抽出だけを再実行します（元 Source、PDF、Runtime が一致する場合に初回含め最大 8 回。SVG 専用診断は `svg/compile.log`、`svg/errors.json`、`svg/dependencies.json`）。

> [!DETAILS] svg/manifest.json（schemaVersion: 2）の座標、スキーマ仕様を表示
>
> 抽出された SVG は `svg/objects/math-NNNNNN.svg` または `tikz-NNNNNN.svg`（`Content-Type: image/svg+xml`、`Content-Disposition: attachment`。個数不一致や外部参照、script、イベント属性等の能動コンテンツがあればジョブ全体を失敗させます）として保存され、`svg/manifest.json`（新規出力は常に `schemaVersion: 2`、旧 `1` の読み取りも互換維持）で対応付けます。抽出対象がない場合、`objects` は空の配列です。
>
> - **座標系（`coordinateSystem`）**：`id` と `page` は 1 始まり。単位は PDF point（$1/72\text{ inch}$）、原点はページ左上、x 軸は右向き、y 軸は下向きです。
> - **位置が特定できた場合（`placementStatus: "known"`）**：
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
> - **位置を確定できない場合（`placementStatus: "unknown"`）**：同一行に複数の数式があり SyncTeX から個別座標を確定できない場合などは推測座標を返さず、`page`、`x`、`y` を省略します（このときの `width`、`height` は抽出 SVG 自体の寸法であり、PDF 上の配置サイズではありません）。クライアントは必ず `schemaVersion` と `placementStatus` を確認してから PDF 上へ重ねてください。
>   ```json
>   {
>     "id": 2,
>     "kind": "math",
>     "artifact": "svg/objects/math-000002.svg",
>     "sourceFile": "main.tex",
>     "sourceLine": 20,
>     "placementStatus": "unknown",
>     "width": 10,
>     "height": 5
>   }
>   ```

## ZIPアップロード

1 ジョブ従来フローで予約したジョブに ZIP を送るエンドポイントです（Source 分離フローでは `PUT /api/v1/sources/{sourceId}/content` を使用します）。

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIPサイズ>
```

## ジョブ状態

| 状態                                | 意味                       | クライアントの対応         |
| ----------------------------------- | -------------------------- | -------------------------- |
| `reserved` / `uploading`            | 予約済み、アップロード中   | 期限内に ZIP を送信        |
| `queued` / `validating` / `running` | 待機、検証、変換中         | 間隔を空けて状態を再確認   |
| `succeeded`                         | 成功                       | PDF と必要な成果物を取得   |
| `failed` / `timeout` / `rejected`   | 失敗、時間超過、受付拒否   | エラー情報を確認           |
| `canceled`                          | キャンセル済み             | 必要なら新しいジョブを作成 |
| `deleting` / `deleted` / `expired`  | 削除中、削除済み、期限切れ | 必要なら再作成             |

### 成果物の保持期限とダウンロード中の保護 {#render-retention}

`retention.deadline`, `retention.reasons` — Source と成果物の保存期限と保持理由です。リンクの期限は別です。`none` は期限なし、`unknown` は不明を示します。

単発ジョブの成果物が自動削除された後も、Source とジョブ履歴が残っていれば再実行できます。

新規ジョブの成果物は、PDF の公開時刻（未記録の場合は完了時刻、旧ジョブの完了時刻も未記録なら更新時刻）から単発は既定 7 日、Project 改訂は既定 30 日で失効します。期限を過ぎると、cleanup 待ちで実ファイルが残っていても新規取得はできません（Web、API、Renderer、Remote MCP 共通）。期限内に開始されたダウンロード、ZIP 取得、MCP 読み取りは転送中のみ削除防止の予約を自動更新し、終了、切断時に解放します（異常終了時は最終更新から 5 分で失効。予約更新に失敗した転送は中止され、期限切れ成果物を復活させることはありません）。

新しいジョブには受付時の保持設定が記録されます。レンダリング保持設定の変更は新規ジョブに適用されます。[Project の最終版](/docs/projects/#project-final-version)に選んだジョブの PDF と公開済み SVG は期限なしで保持されます。[管理画面の保持設定](/docs/server-setup/#render-retention-controls)を参照してください。最終版を変更しても別の保存指定は残ります。ジョブやプロジェクトの削除、SVG の再試行には両方の解除が必要です。

## 共通エラー

HTTP API は成功時も失敗時も `X-Request-Id` を返します。標準の JSON エラーでは `error.requestId` にも同じ値が入ります。障害の報告にはこの ID を添えてください。上流から受け付ける ID は半角英数字と `_`、`-`、`=` の 1～128 文字で、未指定の場合、形式が不正な場合、または既知の認証情報の形式に一致する場合は UUID を生成します。ログに記録されるため、認証情報や文書の内容を含めないでください。公開 MCP ゲートウェイは毎回新しい UUID を発行し、認証付き HTTPS 通信で Renderer に渡します。MCP と OAuth では応答ヘッダーを確認してください。

```json
{ "error": { "code": "ERROR_CODE", "message": "説明", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP ステータス | 意味                                                           | 再試行の目安                 |
| --------------- | -------------------------------------------------------------- | ---------------------------- |
| `400`           | 入力値、ヘッダー、または ZIP 内容が不正                        | 入力内容を修正してから実行   |
| `401` / `403`   | トークン不正、期限切れ、またはスコープ不足                     | 資格情報、権限を確認後に実行 |
| `404` / `410`   | ジョブ、成果物なし（別キー所有を含む）、または元データ期限切れ | 必要なら新規ジョブを作成     |
| `408` | `UPLOAD_TIMEOUT` | アップロードを再試行 |
| `409`           | ジョブ状態の不整合、または `Idempotency-Key` の競合            | 現在の状態を確認後に判断     |
| `429` / `503`   | レート制限、容量不足、キュー上限、メンテナンス中               | 時間を置いて再試行可         |

## curlの例

Linux の Bash で、`source.zip` があるフォルダーから予約、送信、2 秒間隔（最大 60 回）の待機、PDF 保存までを行う完全な例です（要 `curl`、`jq`、`sha256sum`、`uuidgen`。セルフホストの場合は `base` を変更してください）。

> [!DETAILS] ZIP を送信して PDF を取得する例を表示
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

60 回確認しても待機中の場合は、表示された `jobId` で後から同じジョブを確認してください（`jobTicket` が期限切れになった場合は、作成時と同じ API キーで `POST /api/v1/job-tickets/{jobId}` を呼んで再取得します）。以下の各言語サンプルはジョブ予約と ZIP 送信までを示します。

## PowerShell

> [!DETAILS] PowerShell の例を表示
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

## JavaScript / TypeScript

> [!DETAILS] JavaScript / TypeScript の例を表示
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

## Python

> [!DETAILS] Python の例を表示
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

## 追加フォント

登録直後は本人用です。管理者だけが自分のフォントを共有できます。他の利用者が TeX から原本を読めるため、再配布できるものだけを共有してください。

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

32 MiB以下のTTF、OTF、TTC、OTCファイルを`application/octet-stream`形式で`POST /api/v1/fonts`に送信します。`licenseText`の上限は64 KiBです。

`.otc` は元の名前を記録し、`.ttc` の名前で保存します。名前が重なると一括登録全体を中止します。全形式で保存名の大文字と小文字を区別しません。

ファイル名は拡張子を含めて ASCII で 128 バイトまでです。
UTF-8 の JSON 1行、LF、フォントの原本の順に送り、Content-Length に全体のバイト数を指定します。

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Source の描画と改訂の作成に `fontIds` を指定します。編集や下書きのプレビューは元の改訂の指定を引き継ぎます。MCP では手元のファイルをアップロードできません。追加フォントには LuaLaTeX または XeLaTeX が必要です。フォントは合計64 MiB、16件まで選べます。 `"fontIds": ["font_…"]`

下書き保存の再送では `fontIds` の順序は問いません。省略すると引き継ぎ、`[]` で解除します。

同じファミリーの Regular と Bold を別ファイルで使えます。ファイル名とスタイル名を分け、太さと傾き、幅のいずれかが異なるものを選んでください。可変フォントは同じファミリーの他の書体と併用できません。

必要なフォントを調べるには、`POST /api/v1/fonts/check`に`{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}`か`{"projectId":"project_…","revisionId":"revision_…"}`を送信します。応答には`items`、`candidates`、`unavailable`、`truncated`が含まれます。

`"diagnosis":{"characters":"A字"}`を加えると、`diagnosis.items`に同じ順序でローカル診断が返ります。例の文字列は最大32 UTF-16コード単位です。`not_checked`は未確認を示します。フォントの取得や選択は行いません。

`GET /api/v1/job-tickets/{jobId}/diagnostics`に`Prefer: diagnostics-fonts`を付けると、`diagnostics.missingFonts`を取得できます。

管理者は`/fonts/export`に`{"fontIds":["font_…"]}`を送信し、受け取った`application/octet-stream`形式のファイルを`/fonts/import`に送信できます。上限は16書体、32 MiBです。期限切れの登録を整理するには、`/fonts/diagnose`に`{}`を送信し、返された`plan`を`{"repair":"…"}`に指定します。

引き継いだフォントも保存時にエンジンとの互換性を確認します。 パックの書き出しはプロセスごとに同時に2件までです。 `503 FONT_EXPORT_BUSY` が返ったら、`Retry-After` で指定された秒数だけ待ってください。

サーバー利用、埋め込み、共有の許諾を確認し、圧縮せずに1ファイルずつ登録します。

可変フォントには LuaLaTeX を使います。カラーフォントは未対応です。 `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

`faces[]` の `version` はファイル内の版で、不明なら空文字です。`licenseName` と `licenseText` は読み取れた場合だけ返します。`fsType` が 0 以外でも登録できます。変換時に埋め込みが拒否されると、診断に `font-embedding-restricted` が出ることがあります。
