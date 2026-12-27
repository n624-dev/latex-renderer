# MCP操作対応表

HTTPS リレーの状態確認と有効化・無効化は、サーバーの設定ウィザードか `server ai https` で行います。MCP には公開しません。

チケット署名鍵の交換と削除はサーバーの設定ウィザードか `server ticket-keys` で行います。鍵の失効を含め、MCP には公開しません。

管理画面と `admin audit list --format text` で MCP の操作と結果を確認できます。監査ログの検索は管理 API 専用で、MCP からは利用できません。

バックアップ・検証・システム整理の次回日時と待機状態は管理Web、管理CLI（端末メニューを含む）、管理APIで確認できます。MCPには公開しません。

定期バックアップの復元は確認・承認・登録フォントの復元・中断後の復旧を含め、サーバー端末の root 専用です。MCP・HTTP API・Web には公開しません。

[管理通知](notifications.md)の一覧、詳細、既読操作は管理Web、管理API、管理CLI（端末メニューを含む）で利用できます。外部送信の設定・テストは `server setup` または `server notifications` に限ります。通知と送信状態を含め、どのMCPにも公開しません。

外部ログインの利用申請はWebで行います。承認・却下・既存アカウントへの紐付けは[管理Web・管理CLI・管理API](admin-operation-compatibility.md)で行い、MCPツールには公開しません。

緊急停止（`lockdown`）中は、Local MCP、直接Remote MCP、公開MCP（HTTPS・外向きエージェント）のいずれでも、対象サーバーへのリクエストは閲覧を含めて `503 LOCKDOWN` になります。添付ファイルやソースの転送も中断します。解除後にジョブの状態を確認してください。

公開ゲートウェイは転送中に停止を確認するか、停止の世代が変わると転送を中断します。確認がタイムアウトした場合や旧版が確認に対応していない場合も、転送を続けます。対象サーバーは停止中の操作を拒否します。

TeXイメージの選択、署名済み勧告の確認、自動更新設定、ロールバックは[管理Web・管理CLIと管理API](admin-operation-compatibility.md)で行います。MCPの描画機能に管理権限はありません。

関連Issueは [#387](https://github.com/n624-dev/latex-renderer/issues/387) です。表はコードの対応状況です。各接続先で実際に使えるツールは、サーバーの版・設定、認可、クライアントが取得したツール一覧で確認します。

Webでは `SVG_RUNTIME_CHANGED` のとき、権限と元の入力があれば新しいJobでPDFとSVGを作成できます。MCPで同じ操作をするには `retry_render` を使います。元のPDFの期限は変わりません。

Webアプリの変換履歴では、所有者が保存期限の切れた変換を記録の保存期間中に確認できます。MCP の `get_project_revision_jobs` で `account: true` を指定するか、CLI の `jobs list` で単発 Job を含む履歴を確認できます。下書きのプレビューは除外されます。自動削除後は `status` と `detailAccess` が `expired` になり、詳細は開けません。利用者が削除したジョブは表示されません。

- **○** は対応、**×** はその名前のツールなし。別の操作で代替できる場合は補足に記載します。
- **Local MCP** はstdioとAPIキーを使います。追加操作は対応サーバーと下表の明示権限が必要です。Project履歴の表示と、独立した別キーで受理したJobへの操作権限は別です。
- **直接Remote MCP** はRendererのOAuthを使います。**公開MCP** はゲートウェイと選択したRendererの両方の認可に従います。公開MCPからRendererに接続するHTTPS方式と外向きエージェント方式は同じカタログを使います。
- 公開MCPのカタログには、`create_render` の入力元や `create_source` のファイル内容の指定方法など、実行時に検証する引数の制約が含まれます。`get_profile` は引数を受け取りません。

外向きエージェントの登録・鍵交換・状態確認・停止・鍵廃止と、Web・MCPの内部アカウントの復旧は[サーバーの対話メニュー](admin-operation-compatibility.md#サーバーの設定)で行えます。これらはroot権限が必要なホスト操作で、MCPツールには公開しません。

[追加フォント](font-manager.md)は `search_fonts` で `query` を省き `collection: "registered"` を指定すると一覧できます。Local は `render:fonts:read`、Remote 系は `mcp:read` です。従来の `query` は実行環境の検索です。描画（Local の `create_render_job` と `render_project`、Remote 系の `create_render`）や `attach_project_revision`、`save_project_draft` の `fontIds` に ID を渡します。公開ゲートウェイ経由では、同じ接続で取得した参照を `fontIds` に指定します。MCP から登録・共有・無効化・削除はできません。

`save_project_draft` の再送では `fontIds` の順序は問いません。省略すると引き継ぎ、空の配列で解除します。無効な版も引き継げますが、選んだエンジンに対応しない場合は `FONT_ENGINE` で保存を止めます。

3接続とも登録一覧の `pageSize` は1〜50件です。同じ操作で `collection: "registered"` と `fontId` を指定すると `search.font` に登録内容、ライセンス、face、対象エンジンが返ります。詳細には `cursor` と `pageSize` を付けません。公開接続の ID は接続ごとの参照です。更新後は一覧を取り直し、その接続で得た参照を使います。管理操作には CLI または API の専用権限が必要です。

| 操作 | 公開Web | 利用条件 |
| --- | :---: | --- |
| 制作情報の一覧とJSON保存 | ○ | 変換詳細で所有者が確認。文書由来の値と不明な値を区別。 |
| PDFの比較 | ○ | 同じProjectの変換を選択。メタデータ、抽出テキスト、ページ画像は記録済みの検査結果のみ比較。 |
| Projectの成果物の保存と解除 | ○ | 所有者がプレビューを確認してから `planHash` で確定。 |
| 保存容量の変換結果を並べ替え | ○ | 大きい順、新しい順、古い順を選べます。MCP の `get_project_revision_jobs` の履歴順は変わりません。 |

`render_project_revision` は保存したエンジンと追加フォントを現在の Runtime で使います。`get_render_status` のジョブ情報には `engine` と実行時の `runtimeDigest` が含まれます。ジョブ全体の再試行では元のジョブ、保存版の再実行では同じ版の直前の記録と異なる場合に `previousRuntimeDigest` も返します。以前の記録がなければ比較できません。

## ツール一覧のスキーマ

`tools/list` の入力と出力はそれぞれ独立した JSON Schema です。`$ref` は同じスキーマの `$defs` を参照します。公開ゲートウェイでは、ID を公開用の参照に置き換えてから重複をまとめます。

直接 Remote MCP と Local MCP の共通ツールでは、`outputSchema` で応答の最上位の必須項目と操作名を検証できます。`result` と `error` の中は項目名と説明、オブジェクトや配列の構造を示します。入れ子のオブジェクトは `properties` だけで示すことがあり、各項目や配列要素の型も一部省略します。必須項目、型、列挙値や範囲はサーバーで検証します。入力の制約、権限、実際の応答は変わりません。

直接接続の全表示言語と公開ゲートウェイで、一覧の応答が 256 KiB の 90% に達すると、テストが失敗して容量の大きいツールを表示します。[ツール別の計測結果](mcp-catalog-measurements.md)も参照してください。

`search_fonts` の `check` に Source とメインファイル・エンジン、または Project と保存版の ID を渡すと、`report` に要求、候補と選択状態を返します。Local には `render:fonts:read` と `render:project:read`、Remote 系には `mcp:read` が必要です。失敗時は `get_render_diagnostics` の `missingFonts` を確認します。パックの入出力と修復は MCP の対象外です。

## 保存容量の応答形式

すべての接続方法で、利用者別の保存容量と未完了ジョブ数の実効上限を適用します。`get_project_storage_usage` の `user.quotaBytes` は個別設定を反映します。上限を下げても既存のデータは削除されません。上限の変更は管理画面、管理 CLI、管理 API で行います。CLI の `projects storage` は HTTP の `Prefer: storage-diagnostics-v2, user-limits` でジョブ数と上限も取得します。MCP の応答形式は従来どおりです。

`get_project_storage_usage` と `apply_project_changes` は、ツール一覧に `storageDiagnostics` がある場合、引数に `"storageDiagnostics": "v2"` を指定できます。HTTP APIでは `Prefer: storage-diagnostics-v2` を送ります。指定を省略すると、v1.7.4の応答形式が返ります。更新前のHTTPサーバーからは、指定しても従来の応答形式が返ります。

拡張応答の `user.totalBytes` に `user.quotaOnly` の保持中のジョブ入力メタデータとその他の内部使用量を足すと、判定に使われる `user.quotaUsedBytes` になります。下書き応答の保存上限に達した場合は、`draftReplyQuota.reason` が `account`（アカウントの上限）または `server`（サーバー全体の上限）を示します。バイト数は自分のアカウントの使用量と上限です。

## 保存版の整理計画の容量

`plan_project_revision_cleanup` の `estimatedSourceBytes` は、選択した保存版を外すと参照がなくなるSourceの容量です。他の保存版・Draft・Jobが参照しているために残る容量は、直接Remote MCPと公開MCPではテキスト応答の `Source bytes that other references keep`、CLIの `projects plan-cleanup` とWebの `POST /app/api/v1/projects/:id/revision-cleanup/plan` では `sharedSourceBytes` に示します。構造化応答とHTTP APIでは、`reasons` が空の項目をSourceごとにまとめ、`references` が選択件数より多いSourceの `sourceBytes` を合計すると同じ値になります。

## 接続失敗と状態確認の再試行

App APIと管理APIの条件付き取得（`If-None-Match`、`304`）はWeb画面向けです。MCPのツール、応答形式、再試行の条件は変わりません。

公開MCPで単発Sourceのダウンロードが中断した場合は、ダウンロードを最初からやり直します。直前に終了した転送の初回リクエストが遅れて届いても、その転送は再開しません。

Local MCPとCLIは、Rendererへの接続が失敗した場合（接続拒否、接続のリセット、名前解決の失敗、接続や応答待ちのタイムアウト、ダウンロード中の切断など）に、エラーコード `RENDERER_CONNECTION_FAILED`（HTTP状態503相当）を返します。原因コード（例: `ECONNREFUSED`）は、CLIのJSON出力では `details.cause`、CLIの通常出力では翻訳済みメッセージの後ろの括弧内、Local MCPではメッセージ末尾の `Cause:` に示します。これまでは、Local MCPでは `INTERNAL_ERROR`、CLIでは `INTERNAL_ERROR` と `fetch failed (原因コード)` が返っていました。利用者による中止、時間切れ、その他の想定外の例外は従来どおりです。

Job作成とSVGの再実行で応答が届かなかった場合は、`RENDER_ADMISSION_UNCERTAIN` と `admissionUncertain`、再利用する `idempotencyKey` を返します。接続失敗が原因の場合は、その原因コードも同じ方法で示します（CLIのJSON出力では `details.cause`）。受理済みJobの状態を読めなかった場合は、`RENDER_STATUS_UNAVAILABLE` と再実行用の詳細を返します。描画の途中で中断した場合も、従来の中断コードを返します。

HTTP API の `POST /api/v1/projects`、CLI の `projects create`、MCP の `create_project` は、同じ名前とキーで24時間以内に再送すると同じProject IDを返します。CLIとLocal MCPは一時的な接続失敗時に同じキーで1回再試行します。キーが不明な場合は、再作成の前に `list_projects` で確認してください。

Jobの操作では読み取り専用の状態確認だけを再試行します。対象は、一時的な接続失敗（名前解決の失敗 `ENOTFOUND`・`EAI_FAIL` は除く）、ゲートウェイの502・503・504、CDNの520〜524、Rendererの保守中応答（503 `MAINTENANCE`）、429のリクエスト制限です。待ち時間は1秒から倍々に延び、最長8秒です。再試行は最大5回で、呼び出し側の期限と中止に従います。受理直後の最初の状態確認は、再試行を含めて約20秒で打ち切ります。打ち切った場合は、最後の失敗の内容にかかわらず `RENDER_STATUS_UNAVAILABLE`（503）と再実行用の詳細を返します。`Retry-After`（秒数またはHTTP日付）は最長30秒まで尊重し、残りの期限は超えません。Job作成、アップロード、チケット更新、成果物の検証は再試行しません。

## 接続・ガイド・環境

| ツール                        | 操作                                   | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                              |
| ----------------------------- | -------------------------------------- | :-------: | :------------: | :-----: | ----------------------------------------------------------------------- |
| `get_profile`                 | 接続中の利用者ID                       |     ×     |       ○        |    ○    | 直接Remoteは利用者ID、公開MCPは接続プロファイルID                       |
| `get_authoring_guide`         | 制作ガイド                             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Localは同梱版を読む                                |
| `get_renderer_capabilities`   | エンジン・出力・制限・添付対応         |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`（Localの添付取り込みは無効） |
| `list_authoring_profiles`     | 制作プロファイル一覧                   |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `check_packages`              | 指定パッケージの有無                   |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `search_packages`             | パッケージ検索                         |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `check_fonts`                 | 指定フォントの有無                     |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `search_fonts`                | フォント検索・登録一覧・詳細・依存検査                 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`（検索）、`render:fonts:read`（一覧・詳細）、依存検査にはさらに `render:project:read`                              |
| `check_document_requirements` | クラス・パッケージ・フォントの要件確認 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`。Localの `renderedPdf` には `render:pdf:inspect` も必要。旧サーバーは `renderedPdf` を受け付けず、`externalProcessing` を返さない |
| `probe_document_requirements` | 検証用文書を描画して要件確認           |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`                            |

## 入力ファイル

同じ所有者のZIPを再利用する際、保存済みの原本がない場合やサイズが異なる場合は `SOURCE_NOT_READY` を返します。Remote MCP の分割送信でも、完了後の状態確認や再送で同じ検査を行います。

| ツール                              | 操作                                        | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                                               |
| ----------------------------------- | ------------------------------------------- | :-------: | :------------: | :-----: | ---------------------------------------------------------------------------------------- |
| `upload_source`                     | ローカルのフォルダーまたはZIPをアップロード |     ○     |       ×        |    ×    | —                                                                                        |
| `create_source`                     | テキスト・小さなファイルからSourceを作成    |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `begin_source_upload`               | ZIPの分割アップロード開始                   |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `upload_source_chunk`               | ZIPのチャンクを送信                         |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `get_source_upload_status`          | アップロード進捗と再開位置                  |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `finalize_source_upload`            | ZIPを検証・確定                             |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `create_source_ref`                 | 別の接続へ渡すSource参照を発行              |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `update_source_file`                | ファイルの追加・更新から新しいSourceを作成  |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `delete_source_file`                | ファイルを除いた新しいSourceを作成          |     ×     |       ○        |    ○    | Remote系 `mcp:render`                                                                    |
| `import_source_attachment`          | チャット添付をSourceに取り込み              |     ×     |       ○        |    ○    | Remote系 `mcp:render`。接続先の添付設定が必要。公開MCPのカタログには設定にかかわらず掲載 |
| `get_source_attachment_status`      | 元のキーで添付の取り込み結果を確認          |     ×     |       ○        |    ○    | Remote系 `mcp:render`。ホストの添付URLが失効していても確認可能                             |
| `verify_attachment_delivery_origin` | 添付の配布元を確認                          |     ×     |       ○        |    ×    | 直接Remote `mcp:read`。直接Remoteの指定済み検証アカウントのみ                            |

## Project・保存版・共有下書き

`get_project_draft` は引数が `projectId` だけなら従来通り全件を返します。ファイルが多い場合は `pageSize`（1〜50）で `draft.files` をパス順に取得し、応答の `nextCursor` が `null` になるまで同じ接続とプロジェクトで `cursor` に渡します。長いパスがあると指定件数より少なくなる場合があります。`DRAFT_VERSION_CONFLICT` が返ったら取得済みのページを破棄し、`cursor` なしで最初から読み直します。

CLIの対話メニュー（`n624-latex menu`）とコマンドの `draft`、`requirements`、`renderer` は対応するLocal MCP操作と同じHTTP APIと権限を使います。`draft put` は `apply_project_changes` で指定ファイルを一括反映します。メニューは共有下書き・文書条件の現在の版を読み、表示した版で送ります。版が競合した場合は自動再送せず、新しい版を別ファイルに取得し、手元の変更と統合してから送ります。

| ツール                               | 操作                             | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                                                                 |
| ------------------------------------ | -------------------------------- | :-------: | :------------: | :-----: | ---------------------------------------------------------------------------------------------------------- |
| `list_projects`                      | 保存Project一覧                  |     ○     |       ○        |    ○    | Remote系 `mcp:read`                                                                                        |
| `get_project`                        | Project詳細と保存版一覧          |     ○     |       ○        |    ○    | Remote系 `mcp:read`                                                                                        |
| `create_project`                     | Projectを作成                    |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`。同じ名前と `idempotencyKey` で24時間以内に再送すると同じIDを返します。 |
| `rename_project`                     | Projectを改名                    |     ○     |       ○        |    ○    | Remote系 `mcp:render`                                                                                      |
| `delete_project`                     | Projectを削除                    |     ○     |       ○        |    ○    | Remote系 `mcp:delete`                                                                                      |
| `attach_project_revision`            | 既存Sourceを保存版にする         |     ○     |       ○        |    ○    | Remote系 `mcp:render`                                                                                      |
| `get_project_revision_jobs`          | 保存版またはアカウントのJob履歴 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:read:own`。`account: true` で単発Jobも表示。`status` で絞り込み。 |
| `list_project_revision_files`        | 保存版のファイル一覧             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read`                                                           |
| `get_project_revision_file`          | 保存版のテキスト本文             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read`                                                           |
| `get_project_revision_diff`          | 同じProjectの保存版間のファイル差分 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read`。旧サーバーでは両版を読み取るかSource ZIPを保存して手元で比較 |
| `get_project_revision_downloads`     | 保存版のSource ZIPを取得      |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read` でZIPをローカル保存。Remote系はZIPと任意のPDFのリンクを返す                      |
| `update_project_file`                | ファイルを更新して次の版を作成   |     ×     |       ○        |    ○    | Remote系 `mcp:render`。Localは共有下書きを編集してから保存可                                               |
| `delete_project_file`                | ファイルを除いて次の版を作成     |     ×     |       ○        |    ○    | Remote系 `mcp:render`。Localは共有下書きから削除してから保存可                                             |
| `open_project_draft`                 | 共有下書きを開く・起点を選ぶ     |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:draft:write`                                                          |
| `get_project_draft`                  | 共有下書きの状態                 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:draft:read`                                                             |
| `get_project_draft_file`             | 共有下書きのファイル本文         |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:draft:read`                                                             |
| `apply_project_changes`              | 共有下書きを版確認付きで一括変更 |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:draft:write`                                                          |
| `render_project_draft`               | 共有下書きを試し描画             |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Localは `render:create` と `render:draft:write`。共有プレビューの取得は読み取り専用 |
| `save_project_draft`                 | 共有下書きを履歴へ保存           |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:draft:write`                                                          |
| `get_project_document_state`         | 文書条件と採用版                 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:state:read`                                                      |
| `update_project_document_conditions` | 文書条件を編集                   |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:project:state:write`                                                   |
| `adopt_project_revision`             | 採用する保存版を指定             |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:project:state:write`                                                   |
| `record_project_pdf_review`          | PDFの確認記録を保存              |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:project:state:write`                                                   |
| `list_project_pdf_reviews`           | PDFの確認記録一覧                |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:state:read`                                                      |
| `get_project_storage_usage`          | Projectの保存量                  |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read`                                                            |
| `protect_project_revision`           | 保存版の保護を設定               |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`                                                                |
| `plan_project_revision_cleanup`      | 保存版整理の候補を確認           |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:project:read`                                                            |
| `apply_project_revision_cleanup`     | 確認済みの保存版整理を実行       |     ○     |       ○        |    ○    | Remote系 `mcp:delete`。Local `render:project:delete`                                                        |
| `get_project_revision_cleanup_status` | 整理済みの保存版を確認 | ○ | ○ | ○ | Remote系 `mcp:read`。Local `render:project:read` |
| `get_project_output_retention` | 成果物の保存方式、保持時間・上限、長期保存の可否・容量とジョブを確認 | ○ | ○ | ○ | Remote系 `mcp:read`。Local `render:project:state:read` |
| `update_project_output_retention` | 保存方式・時間の変更、個別保存、一括解除 | ○ | ○ | ○ | Remote系 `mcp:delete`。Local `render:project:state:write`。`hours` で保持時間を設定、`inherit` で継承。新規ジョブが対象。`target` で既存の1件を指定する場合は `plan.job` の期限と即時失効を確認。`release-all` は最終版を保護。件数・バイト数・即時失効件数を確認してから同じ条件で `planHash` を送信 |
| `get_project_final_version` | 期限なしで保存する最終版を確認 | ○ | ○ | ○ | Remote系 `mcp:read`。Local `render:project:state:read` |
| `update_project_final_version` | 最終版を設定、差し替え、解除 | ○ | ○ | ○ | Remote系 `mcp:delete`。Local `render:project:state:write`。差し替えと解除では以前のファイルが元の期限に戻る |

## 描画・成果物・プレビュー

サイズを指定したPNGの実効上限は、各接続の `get_renderer_capabilities` の `capabilities.connection.previewLimits` で確認できます。Local は `Prefer: operation-availability, preview-limits` で取得し、旧サーバーには従来の形式で再要求します。Local の `get_render_status` も `job.previewLimits` を返します。通常の150 DPIと生成済みファイルの取得は上限の引き下げ後も利用できます。

| ツール                      | 操作                                               | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                                                    |
| --------------------------- | -------------------------------------------------- | :-------: | :------------: | :-----: | --------------------------------------------------------------------------------------------- |
| `render_project`            | 手元の入力から描画して成果物を直接保存             |     ○     |       ×        |    ×    | —                                                                                             |
| `create_render_job`         | アップロード済みSourceから描画Jobを作るLocalの操作 |     ○     |       ×        |    ×    | Remoteの対応操作は `create_render`                                                            |
| `create_render`             | テキスト・Source等から描画Jobを作るRemoteの操作    |     ×     |       ○        |    ○    | Remote系 `mcp:render`。Localの対応操作は `create_render_job`。再送キーなど引数に差がある      |
| `render_project_revision`   | 保存版を指定して描画                               |     ○     |       ○        |    ○    | Remote系 `mcp:render`                                                                         |
| `get_render_status`         | Jobの状態                                          |     ○     |       ○        |    ○    | Remote系 `mcp:read`                                                                           |
| `retry_render`              | 描画を再試行。単発の成果物の自動削除後も Source と履歴があれば可能                                       |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`                                                  |
| `retry_svg_render`          | 確定済みPDFを保持してSVGだけ再試行                 |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`                                                  |
| `cancel_render`             | 描画を取り消す                                     |     ○     |       ○        |    ○    | Remote系 `mcp:cancel`。Local のチケット更新には `render:read:own`、操作には `render:create` も必要。 |
| `delete_render`             | 終了済みJobを削除                                  |     ○     |       ○        |    ○    | Remote系 `mcp:delete`。Local のチケット更新には `render:read:own`、操作には `render:create` も必要。 |
| `get_render_diagnostics`    | 診断一覧とページング                               |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:read:own`                                                  |
| `read_render_log`           | ログの範囲読み取り                                 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:read:own`                                                  |
| `get_render_manifest`       | 入力、資源、工程別の計測と再現条件 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:read:own`。`offset`、`limit` で各一覧を取得。成果物は `download_render_artifacts` |
| `get_render_artifacts`      | 成果物情報と取得用参照                             |     ×     |       ○        |    ○    | Remote系 `mcp:read`。`sourceId` と任意の `path` で単発Sourceを取得。公開MCPでは未対応の旧Rendererとエージェントに `renderer_upgrade_required` を返す。Localは `download_render_artifacts` または `download_source` |
| `download_render_artifacts` | ローカルにPDF・SVG・ログ・指定PNGを保存            |     ○     |       ×        |    ×    | PNGは `previewPages` と `dpi`・`longEdgePx`・`widthPx`・`heightPx` のいずれかでサイズを指定可 |
| `download_source`           | 単発Sourceの原本ZIPまたは個別ファイルを保存        |     ○     |       ×        |    ×    | Local `render:read:own`。出力先の既存ファイルは保護される                                      |
| `get_render_preview`        | 個別のページプレビュー                             |     ×     |       ○        |    ○    | Remote系 `mcp:read`。Localは成果物ダウンロードで指定ページのPNGを保存可。`dpi`・`longEdgePx`・`widthPx`・`heightPx` のいずれかでサイズを指定可 |
| `get_render_preview_pages`  | 指定ページ群のプレビュー                           |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect` で所有Jobの各ページの状態を取得。PNGは `download_render_artifacts` で保存可 |
| `get_render_preview_crop`   | ページの指定領域を拡大                             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。`compareTo` に別のJobとPDFのSHA-256を指定すると、両方から同じ物理ページ番号と正規化矩形を切り出す。Local `render:pdf:inspect` |
| `get_render_preview_sheet`  | 複数ページを並べたプレビュー                       |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                               |
| `locate_render_source`      | プレビュー位置に対応するTeXソース候補              |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                               |

Local MCP の `download_render_artifacts` はサイズを指定した PNG の生成待ちや混雑時に、ページごとに最長100秒、サーバーの `Retry-After` に従って再試行します。呼び出しがキャンセルされた場合はその時点で停止します。

## PDF品質検査

| ツール                            | 操作                        | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                                               |
| --------------------------------- | --------------------------- | :-------: | :------------: | :-----: | ---------------------------------------------------------------------------------------- |
| `request_render_quality_report`   | 描画済みPDFの検査を要求     |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `get_render_quality_report`       | 描画済みPDFの検査結果       |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `compare_render_quality`          | 2つのJobの入力、実行条件、PDFの検査結果を比較 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `request_attached_pdf_inspection` | チャット添付PDFの検査を要求 |     ×     |       ○        |    ○    | Remote系 `mcp:render`。接続先の添付設定が必要。公開MCPのカタログには設定にかかわらず掲載 |
| `get_attached_pdf_inspection`     | 添付PDFの検査結果・領域拡大 |     ×     |       ○        |    ○    | Remote系 `mcp:read`。接続先の添付設定が必要。公開MCPのカタログには設定にかかわらず掲載   |

## リソースと成果物の受け取り

| 操作                                                  | Local MCP | 直接Remote MCP | 公開MCP | 補足                                             |
| ----------------------------------------------------- | :-------: | :------------: | :-----: | ------------------------------------------------ |
| `resources/list` で制作ガイドを列挙                   |     ×     |       ○        |    ○    | Localはガイドツールで取得。                      |
| `resources/templates/list` で成果物テンプレートを取得 |     ×     |       ○        |    ×    | 公開MCPのメソッドは空一覧を返す。                |
| `resources/read` でガイド・認可済み参照を読み取る     |     ×     |       ○        |    ○    | 公開MCPは返却された保護済み参照を使う。          |
| 指定先へ成果物を直接保存                              |     ○     |       ×        |    ×    | Remote系はリソースやダウンロードリンクから取得。 |
| 公開ゲートウェイの短期ダウンロードURL                 |     ×     |       ×        |    ○    | 接続先で許可された成果物が対象。                 |

## 更新手順

Local MCPの `get_renderer_capabilities` は、対応サーバーで `operationAvailability` を返します。APIキーのスコープ、サーバー側のストレージ設定、Local MCPでの提供有無に応じて、操作の状態と代替手順を示します。描画環境と実効ZIP上限の表示には `render:create` が必要です。旧サーバーでレポートが省略された場合、操作の対応状況は未確認です。個別のProjectやJobのアクセス権は各操作の実行時に確認します。

フォント検索は `search_fonts`（実行環境の検索）、`search_fonts.registered`（登録一覧・詳細）、`search_fonts.check`（依存検査）で利用可否を確認します。後者2つはサーバーのストレージが必要です。どちらもレポート内のキーで、呼び出すツールは `search_fonts` です。旧サーバーでキーがない場合は、その機能の利用可否は未確認です。

ツールの追加・削除、引数・権限、戻り値、リソース、接続方式ごとの制約が変わる変更では、同じPRで該当行と確認基準を更新します。共通機能を **×** から **○** にする場合は、正規の接続経路で登録と実行を確認します。固有機能や代替手順は該当行に残します。

- [Local MCPの登録](../apps/mcp-server/src/server.ts)
- [直接Remote MCPの登録](../apps/remote-mcp/src/mcp.ts)
- [公開MCPの登録](../apps/public-mcp-gateway/src/public-mcp.ts) · [公開ツールの選定](../apps/public-mcp-gateway/src/renderer-dispatch.ts)
- [共通ツール定義](../packages/contracts/src/renderer-mcp-definitions.ts) · [OAuthスコープ](../packages/contracts/src/renderer-mcp.ts)
