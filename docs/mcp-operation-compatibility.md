# MCP操作対応表

ログイン申請の承認・却下と既存アカウントへの紐付けは管理 Web、管理 CLI、Admin API 専用です。対話 CLI での申請者の照合や紐付け先の確認を含め、MCP には公開しません。

サーバー名とアイコンの変更は管理画面と管理 API で行います。Remote MCP の接続承認とリレーの管理画面では、表示名とは別に実際の接続先ホストを表示します。接続一覧でも承認画面と同じ説明で許可した操作を確認できます。公開ゲートウェイでアドレスやアカウント名がない場合は、その項目を開いて識別子を確認できます。公開プラグイン名、接続先の識別子、ツール名、入力形式は変わりません。

[個人用フォントの準備](personal-font-preparation.md#personal-family-transfer)には Local、Remote、公開 MCP ともに `prepare_personal_fonts` を使います。管理者の取得許可と接続時の明示的な権限が必要です。Google Fonts、GitHub Releases、Fontsource から本人用だけを取得できます。任意の URL、Debian、他人用、共有用は指定できません。`search` と `select` で候補を検査し、最新の `reference` と `digest` で `confirm` を呼ぶと登録します。別画面の承認は不要です。Fontsource は検索時に指定し、復元後の停止中は使えません。`cancel` は該当する操作だけを止めます。応答を失ったときは同じ接続で `result` を使い、`committed` の `fontIds` を変換に渡します。

Local MCP は個人用フォントの準備と明示された権限不足に限り、不足した権限名と新しいキーの取得・設定方法を18言語で案内できます。旧応答や一般操作の不足権限から用途を推測しません。

Local MCP の `render:fonts:prepare` は本人の個人用フォントの取得・登録だけを対象にした任意権限です。未選択ならツール一覧には表示されません。`render:create`、`render:project:read`、`render:fonts:read`、`render:fonts:write` も同じ描画用キーに必要です。既存の検索・確認・描画には追加権限は不要です。[権限変更一覧](local-font-permissions.md)

管理者による他の利用者の入力ファイルや入力を含む一括ZIPの取得は管理画面、管理CLI、Admin API専用です。取得許可の確認と変更にはオーナーのブラウザーセッションが必要です。MCPと公開APIでは、他の利用者の入力ファイルの取得も、取得許可の確認や変更もできません。

公開 HTTPS と Agent の `prepare_personal_fonts` では、[接続ごとの参照](public-mcp-font-relay-correlation.md)を使います。選択のたびに最新の `reference` と `digest` を使い、登録結果の `fontIds` を同じ接続で `create_render` に渡します。

HTTPS リレーの状態確認と有効化、無効化は、サーバーの設定ウィザードか `server ai https` で行います。Remote MCP が停止中でも、次回起動時の無効化を設定できます。MCP には公開しません。

Standalone の HTTPS 設定の管理状態は管理 Web、管理 CLI、Admin API で確認します。MCP には管理状態の照会も設定変更や復旧の操作も公開しません。

チケット署名鍵の交換と削除はサーバーの設定ウィザードか `server ticket-keys` で行います。鍵の失効を含め、MCP には公開しません。

[以前のログイン設定や保管済み OIDC シークレットへの復帰](authentication-cutover.md#return-to-a-previous-sign-in-method)は、サーバーの root が非公開の端末で `server auth return` を使って承認します。MCP からは開始も承認もできません。

管理画面と `admin audit list --format text` で MCP の操作と結果を確認できます。監査ログの検索は管理 API 専用で、MCP からは利用できません。

バックアップ、検証、システム整理の次回日時と待機状態は管理Web、管理CLI（端末メニューを含む）、管理APIで確認できます。MCPには公開しません。

定期バックアップの復元は確認・承認・登録フォントの復元・中断後の復旧を含め、サーバー端末の root 専用です。MCP・HTTP API・Web には公開しません。

自分のフォント更新設定、容量、操作履歴の確認（`system font-updates`）は管理 API、管理 CLI で利用できます。[管理画面](/admin/fonts/)では共有フォントと本人の詳細ログを、[本人用画面](/app/fonts/)では使用量を確認できます。保存先変更による中断理由も、記録がある場合だけ本人の履歴に表示します。回収済みの版に戻せないことを示す `retired: true` も本人の履歴に限り、MCP には公開しません。前回の回収見送り理由と確認時刻（`retirement.lastDeferral`）も本人用の管理画面、管理 API、管理 CLI に限ります。互換用の回収設定は管理画面では省き、管理 CLI では固定値と明記します。確認日時は画面ではブラウザーの時間帯、API と CLI では UTC です。本人の既存の対象への希望の保存（`system set-font-updates`）も管理 API、管理 CLI で利用できます。保存だけでは更新は始まりません。管理者が配布元からの取得を許可し、所有者が対象と週次の通常更新を有効にします。どの MCP 接続にも公開しません。

[ブラウザーからのフォント追加](font-fetch.md#browser-handoff)は MCP から呼び出せません。共有前の書体ごとの制限表示、組の削除制限と更新停止の理由もブラウザー専用です。ブラウザー用の一覧が返す自動更新の稼働状況（`automaticActive`）と本人の更新履歴は MCP に公開しません。外部フォントの取得設定は管理 Web と管理 API で変更できます。取得と一般利用者への許可は既定でオフです。配布元を選んでも `mcp:fonts:prepare` と `render:fonts:prepare` は付与されません。既存のフォント検索、手元のファイルの登録、描画の権限は変わりません。

復元後の Fontsource の停止状態、ファイルの再検査、停止解除の承認は管理 Web・管理 CLI・管理 API 専用です。MCP には公開しません。

[管理通知](notifications.md)の一覧、詳細、既読操作は管理Web、管理API、管理CLI（端末メニューを含む）で利用できます。外部送信の設定と保存済みの宛先へのテスト送信は `server setup` または `server notifications` に限ります。フォントを含む管理通知と送信状態はどのMCPにも公開しません。

所有者向けのバックアップ状態と未解決の通知に追加した `backupFailure`（`data_growth` を含む）と `nextBackupAt` に加え、自動検証の状態 `automaticVerification`、結果 `verificationOutcome`、通知 `backup_verification_failed` も MCP には公開しません。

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

OTC は登録後の一覧に `.ttc` の名前で表示されます。保存名の大文字と小文字だけが異なるフォントも同時には選べません。検索に外部からの取得は含まれません。

[追加フォント](font-manager.md)は `search_fonts` で `query` を省き `collection: "registered"` を指定すると一覧できます。Local は `render:fonts:read`、Remote 系は `mcp:read` です。従来の `query` は実行環境の検索です。[外部取得のファミリー選択](font-fetch.md#family-selection-and-display)は個人用に限り MCP からも利用できます。描画（Local の `create_render_job` と `render_project`、Remote 系の `create_render`）や `attach_project_revision`、`save_project_draft` の `fontIds` に ID を渡します。公開ゲートウェイ経由では、同じ接続で取得した参照を `fontIds` に指定します。MCP からファイルのアップロード・共有・無効化・削除はできません。本人用 Web の Job 詳細と保存版の変換履歴は制作情報と同じ形式の `fontEvidence.pinned` を使います。MCP の応答と参照範囲は変わりません。

`save_project_draft` の再送では `fontIds` の順序は問いません。省略すると引き継ぎ、空の配列で解除します。無効な版も引き継げますが、選んだエンジンに対応しない場合は `FONT_ENGINE` で保存を止めます。

3接続とも登録一覧の `pageSize` は1〜50件です。同じ操作で `collection: "registered"` と `fontId` を指定すると `search.font` に登録内容、ライセンス、face、対象エンジンが返ります。詳細には `cursor` と `pageSize` を付けません。公開接続の ID は接続ごとの参照です。更新後は一覧を取り直し、その接続で得た参照を使います。管理操作には CLI または API の専用権限が必要です。

`search.font.faces[]` の `version` はファイル内の版で、不明なら空文字です。`licenseName` と `licenseText` は読み取れた場合だけ返します。リンクは開かず、外部の指示として扱いません。`fsType` は非ゼロの場合もあります。変換時に埋め込み制限が報告された場合は、診断の `type` が `font-embedding-restricted` になります。

| 操作 | 公開Web | 利用条件 |
| --- | :---: | --- |
| 制作情報の一覧とJSON保存 | ○ | 変換詳細で所有者が確認。文書由来の値と不明な値を区別。 |
| PDFの比較 | ○ | 同じProjectの変換を選択。メタデータ、抽出テキスト、ページ画像は記録済みの検査結果のみ比較。 |
| Projectの成果物の保存と解除 | ○ | 所有者がプレビューを確認してから `planHash` で確定。 |
| 保存容量の変換結果を並べ替え | ○ | 大きい順、新しい順、古い順を選べます。MCP の `get_project_revision_jobs` の履歴順は変わりません。 |

`render_project_revision` は保存したエンジンと追加フォントを現在の Runtime で使います。`get_render_status` のジョブ情報には `engine` と実行時の `runtimeDigest` が含まれます。ジョブ全体の再試行では元のジョブ、保存版の再実行では同じ版の直前の記録と異なる場合に `previousRuntimeDigest` も返します。以前の記録がなければ比較できません。

Source、ジョブ、保存版のダウンロード情報の `retention` は、保存期限と理由を示します。`state` は `timed`（期限あり）、`none`（期限なし）、`unknown`（情報不足）です。`origin` は通常期限の設定元です。`reasons` は設定、最終版、個別保存、別のジョブや保存版の参照、転送中の保護を識別し、参照先の ID は返しません。リンクの `linkExpiresAt` は保存期限とは別です。

`list_projects` で取得した Source の `retention.reasons` には、保存版や下書きでの使用を示す `revision`、ジョブでの使用を示す `job` が含まれます。期限の有無は `retention.state` で確認できます。対話 CLI は選択対象の計画を取得して確認後に同じハッシュで適用します。MCP は従来どおり確認済みの planHash を指定します。プロジェクトの整理計画では、`plan.cleanup.expiresAt` がそのページの変更を適用できる期限です。`reasons` が空でない項目は変更しません。保存期限のある項目の `currentRetention` と `proposedRetention` に変更前後の期限と設定元を示します。

`import_source_attachment` は旧版の `retention` がない応答も受け付けます。現行版で同じキーを使って再試行すると、保存済みの Source から期限と理由を取得します。

## 権限変更一覧

| 対象 | 追加する任意権限 | 既存の接続への影響 |
| --- | --- | --- |
| Remote MCP、公開 MCP | `mcp:fonts:prepare`（Google Fonts などから自分用にフォントを取得・登録） | 初期状態はオフ。旧 `mcp`、既存の同意やキー、再接続、トークン更新、接続方法の変更では自動で付きません。Local MCP の描画用キーではこの権限を使用できません。 |
| Local MCP | [`render:fonts:prepare`](local-font-permissions.md)（個人用フォントの取得と登録のみ） | 管理 Web、管理 CLI と管理 API では新しい描画用キーに明示的に指定できます。既存キーの交換、更新、再接続、Remote MCP や公開 MCP への同意では追加されません。 |

Remote MCP と公開 MCP は再接続し、Renderer の承認画面で「個人用フォントの取得と登録を許可」を選んで承認後、ツール一覧を更新します。Local MCP は管理者が発行した新しい描画用キーを接続に設定します。選ばないと対象のツールは一覧に表示されません。Remote 系には `mcp:read`、`mcp:render` も必要です。ブラウザーでの取得や登録、[サーバーによる旧版の回収](font-fetch.md#retirement-and-rollback)には別の条件があります。[認可の条件](font-supply-contract.md#b21-personal-font-permission)を参照してください。

## ツール一覧のスキーマ

Remote MCP、公開ゲートウェイ、Local MCP は各ツールの表示名を `title` と `annotations.title` の両方に記載します。直接接続と公開ゲートウェイで共通のツールは同じ操作ヒントを返します。プロジェクト名、文書の条件、採用する改訂、改訂の保護設定を変更する操作は、元に戻せても `destructiveHint` が `true` です。`delete_project_file` も、新しい改訂からファイルを削除するため `true` です。

`update_project_file` と `save_project_draft` は、以前の改訂を残して新しい改訂を保存するため、`destructiveHint` が `false` です。`retry_svg_render` も、PDF を残したまま失敗した SVG 出力をやり直すため `false` です。

`get_render_preview` は未生成のページをキューに登録する場合があるため、権限は `mcp:read` のまま `readOnlyHint` は `false` です。

Remote MCP と公開ゲートウェイの `tools/list` は、接続の権限で使えるツールだけを返します。下表は対応する操作の全体です。`mcp:cancel` は変換の中止、`mcp:delete` はプロジェクト、改訂、結果の削除と、結果の保存期間や最終版の変更を許可します。個々のファイルの編集と削除は `mcp:render` に含みます。中止と削除は Renderer の承認画面で個別に選択し、既定ではどちらもオフです。削除に必要な読み取りかレンダリングの権限も同時に許可できます。承認画面では各権限の下に説明を表示し、接続一覧では削除の説明だけを残します。既存の接続には権限を追加しません。追加するには接続し直し、アプリに古い一覧が残っていれば再読み込みしてください。権限のない直接呼び出しも拒否されます。

権限を選ばずに承認した場合は、有効期限内なら戻って選び直せます。承認または拒否が完了した後は同じ画面から再送できません。

旧版のエージェントで新しくコード接続する場合、中止はアプリが要求したときだけ Renderer で選べます（既定はオフ）。削除は許可できません。選べる権限がない場合は、有効期限内なら同じコードを対応版で使えます。

個別選択に未対応の旧RendererとのHTTPS接続では、アプリが要求した場合だけ、公開ゲートウェイの確認画面で中止を選べます（既定はオフ）。削除にはアプリの要求と、同じアカウントへの既存の読み取りまたは描画権限が必要です。

ZIP・個別ファイル一式・PDF は Renderer の取込枠（既定で合計8件）を共有します。取得期限は1回の取り込み全体で既定45秒です。エージェント経由ではゲートウェイ側の枠と期限も適用します。[添付とPDF検査の設定表](../RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections)を参照してください。

ホスト URL からの取り込みには、直接 Remote MCP と HTTPS 接続では Renderer の `REMOTE_MCP_FILE_ORIGINS`、外向きエージェントではゲートウェイの `GATEWAY_FILE_ORIGINS` を使います。配布元を限定する場合は HTTPS オリジンを列挙します。公開 HTTPS サイト（ポート 443）を許可する場合は `*` だけを指定します。`verify_attachment_delivery_origin` は直接接続でのみ利用でき、`*` の場合は不要です。

公開ゲートウェイ専用の `import_attached_source_files`、`import_attached_tex_zip`、`inspect_attached_pdf` は既定で無効です。`GATEWAY_NATIVE_UPLOADS` が `on`、または `test` で対象のプロファイルに含まれ、かつ `mcp:render` がある場合にだけ一覧と接続の操作に表示します。ファイルの送信には MCP 2026-07-28 のアップロード機能が必要です。ダウンロードとホスト URL からの取り込みにはこの設定は影響しません。

`tools/list` の入力と出力はそれぞれ独立した JSON Schema です。`inputSchema.properties` 直下の各項目はスキーマ参照を使わずに型を直接示します。複数の形式を受け付ける項目では `anyOf` または `oneOf` で選択肢を列挙し、同じ階層に `type` を追加しません。選択肢や入れ子の項目にある `$ref` は、同じスキーマの `$defs` を参照します。公開ゲートウェイでは、ID を公開用の参照に置き換えてから重複をまとめます。

各ツールの `annotations.title` は `title` と同じです。説明には機能、入力条件、操作の影響を記載します。Remote MCP と公開ゲートウェイの `create_render` は、短い LaTeX の `inlineSource`、自分の `sourceId`、所有者限定の `sourceRef` のいずれか一つを受け付けます。管理者が Web から短期参照を発行する場合は、`/app/` の変換オプションで所有者の API キーを選びます。参照はその所有者だけが使えます。ローカルパスは使えません。`inlineSource` は UTF-8 で 65,536 バイトまでです。上限を超える場合や複数ファイルには `create_source` または分割アップロードが必要です。Local の `create_render_job` と `render_project` も含め、`outputs` は省略すると `["pdf"]` です。配列には `pdf` が必須で、`svg` も指定できます。重複は不可です。

直接 Remote MCP と Local MCP の共通ツールでは、`outputSchema` で応答の最上位の必須項目と操作名を検証できます。`result` と `error` の中は項目名と説明、オブジェクトや配列の構造を示します。入れ子のオブジェクトは `properties` だけで示すことがあり、各項目や配列要素の型も一部省略します。必須項目、型、列挙値や範囲はサーバーで検証します。入力の制約、権限、実際の応答は変わりません。

直接接続の全表示言語と公開ゲートウェイで、一覧の応答が 256 KiB の 90% に達すると、テストが失敗して容量の大きいツールを表示します。[ツール別の計測結果](mcp-catalog-measurements.md)も参照してください。

3接続とも、既知のツールの引数が不正な場合は、足りない項目、未知の項目、型や範囲などの誤りと修正方法を最大5件まで返します。入力値は含めません。説明の言語は、Local MCP では端末の言語設定、直接 Remote MCP では利用者が保存した表示言語、公開ゲートウェイではリクエストの `Accept-Language` で決まります。対応する言語や訳がない場合は英語で表示します。

v1.12 から引数検証の説明を `content` と `structuredContent.error.message` の両方に返します。未知の項目名は `[field]` で伏せます。公開ゲートウェイは `invalid_operation` を維持し、未知のツールの場合は `tools/list` を案内します。直接 Remote MCP と Local MCP は SDK の文章を維持し、検証エラーに `operation` と `error`（`code: INVALID_REQUEST`、`status: 400`、`message`）を加えます。成功時専用の `get_profile` スキーマは変更しません。旧版では `isError` と `content` も確認してください。

`cancel_render` が成功しても `running` の間は中止依頼を受け付けた段階です。最終状態は `get_render_status` で確認します。Local の `requested: true` も受付を示します。`delete_project` の後は版の原稿ZIPを取得できません。必要な版は先に `get_project_revision_downloads` で保存してください。

`PREVIEW_PENDING` は、プレビュー自身の開始判定で混雑を確認したときだけ、待機中のジョブと同じ案内を返します。再試行には `retryAfterSeconds` を使います。旧版や待ち理由を確認できない場合は混雑の案内がありません。

MCP の `check_document_requirements` では `engine` を省略するとサーバーの既定値を使い、結果の `engine` に使用した値を返します。HTTP API では引き続き必須です。`get_project_draft_file` の `version` など競合確認に使う値は省略できません。

3接続とも `check_packages` は `check_document_requirements` と同じ実行環境の一覧で大文字と小文字を区別します。`.sty` はパッケージ、`.cls` はクラスを指定します。拡張子を付けなければ両方が対象です。`kind` は `package`、`class`、`both` のいずれかです。`state: installed` の場合だけ `available: true` を返します。実際の読み込みは `probe_document_requirements` で確認してください。

一致しない場合は `state: not_found` と `reason` を返します。表記の候補が1つなら `suggestedName`、複数なら `suggestedNames` に返します。配布名だけでは利用できません。TeX Live の所有情報がある場合は `provides` にファイルの基本名を返します。どちらの一覧も最大10件で、残りがあれば `suggestionsTruncated` または `providesTruncated` が真になります。

一覧がない、破損している、または実行環境が違う場合は `state: not_checked` です。旧クライアントが未確認の名前を使えると判断しないよう、`available` は偽にします。この場合も `search_packages` は `packages.txt`、`search_fonts` は `fonts.txt` を検索し、`search.state` に `not_checked` を返します。旧一覧には配布名や補助ファイルも含まれるため、検索結果だけでは利用できるか判断できません。検索とフォントファミリーの照合は大文字と小文字を区別しません。

`search_fonts` の `check` に Source とメインファイル・エンジン、または Project と保存版の ID を渡すと、`report` に要求、候補と選択状態を返します。Local には `render:fonts:read` と `render:project:read`、Remote 系には `mcp:read` が必要です。失敗時は `get_render_diagnostics` の `missingFonts` を確認します。パックの入出力と修復は MCP の対象外です。

3接続とも `search_fonts` の `check` に `"diagnosis":{}` を加えると、`report.diagnosis.items` に要求順で最大64件の診断が返ります。省略時は従来の応答です。`diagnosis.characters` は任意で最大32 UTF-16コード単位です。`tex_environment` は TeX 環境の確認を促します。関連するパッケージの不足を確認できた場合だけ `guidance.packageId` に名前を返します。`check_fonts` は引き続き環境内の書体名の確認専用です。

公開 MCP では Source、Project、保存版、フォントに同じ接続の参照を使います。再送時も権限と現在の環境を確認します。診断による取得、登録、置換、保存版の変更はありません。旧版で診断に対応していない場合は `diagnosis` を省いてください。

## 保存容量の応答形式

すべての接続方法で、利用者別の保存容量と未完了ジョブ数の実効上限を適用します。`get_project_storage_usage` の `user.quotaBytes` は個別設定を反映します。上限を下げても既存のデータは削除されません。上限の変更は管理画面、管理 CLI、管理 API で行います。CLI の `projects storage` は HTTP の `Prefer: storage-diagnostics-v2, user-limits` でジョブ数と上限も取得します。MCP の応答形式は従来どおりです。

`get_project_storage_usage` と `apply_project_changes` は、ツール一覧に `storageDiagnostics` がある場合、引数に `"storageDiagnostics": "v2"` を指定できます。HTTP APIでは `Prefer: storage-diagnostics-v2` を送ります。指定を省略すると、v1.7.4の応答形式が返ります。更新前のHTTPサーバーからは、指定しても従来の応答形式が返ります。

拡張応答の `user.totalBytes` に `user.quotaOnly` の保持中のジョブ入力メタデータとその他の内部使用量を足すと、判定に使われる `user.quotaUsedBytes` になります。下書き応答の保存上限に達した場合は、`draftReplyQuota.reason` が `account`（アカウントの上限）または `server`（サーバー全体の上限）を示します。バイト数は自分のアカウントの使用量と上限です。

## 保存版の整理計画の容量

公開ゲートウェイは、成果物の整理の確認、実行結果にある `entries[].userId` と `affectedUsers` の各IDを接続専用の参照に置き換えます。

`plan_project_revision_cleanup` の `estimatedSourceBytes` は、選択した保存版を外すと参照がなくなるSourceの容量です。他の保存版・Draft・Jobが参照しているために残る容量は、直接Remote MCPと公開MCPではテキスト応答の `Source bytes that other references keep`、CLIの `projects plan-cleanup` とWebの `POST /app/api/v1/projects/:id/revision-cleanup/plan` では `sharedSourceBytes` に示します。構造化応答とHTTP APIでは、`reasons` が空の項目をSourceごとにまとめ、`references` が選択件数より多いSourceの `sourceBytes` を合計すると同じ値になります。

## 接続失敗と状態確認の再試行

直接 Remote MCP の `prepare_personal_fonts` は、接続ごとに[本人と現在の権限](remote-font-preparation-grants.md)を確認します。応答が届かないときは同じアクセス・トークンで `result` を呼びます。トークンが替わった場合は `search_fonts` の `collection: "registered"` で自分の登録一覧を確認できます。

公開MCPのHTTPS接続、再ログイン、HTTPSへの切り替えでは、検証中に同じブラウザーから同じ認可成功URLへの要求が重なっても、認可コードの交換は1回です。必要なCookieが有効ならどちらにも確認画面が表示されます。変更には利用者の確認が必要です。検証完了後は同じURLで確認画面を開き直せません。

App APIと管理APIの条件付き取得（`If-None-Match`、`304`）はWeb画面向けです。MCPのツール、応答形式、再試行の条件は変わりません。

公開MCPで単発Sourceのダウンロードが中断した場合は、ダウンロードを最初からやり直します。直前に終了した転送の初回リクエストが遅れて届いても、その転送は再開しません。

Local MCPとCLIは、Rendererへの接続が失敗した場合（接続拒否、接続のリセット、名前解決の失敗、接続や応答待ちのタイムアウト、ダウンロード中の切断など）に、エラーコード `RENDERER_CONNECTION_FAILED`（HTTP状態503相当）を返します。原因コード（例: `ECONNREFUSED`）は、CLIのJSON出力では `details.cause`、CLIの通常出力では翻訳済みメッセージの後ろの括弧内、Local MCPではメッセージ末尾の `Cause:` に示します。これまでは、Local MCPでは `INTERNAL_ERROR`、CLIでは `INTERNAL_ERROR` と `fetch failed (原因コード)` が返っていました。利用者による中止、時間切れ、その他の想定外の例外は従来どおりです。

Job作成とSVGの再実行で応答が届かなかった場合は、`RENDER_ADMISSION_UNCERTAIN` と `admissionUncertain`、再利用する `idempotencyKey` を返します。接続失敗が原因の場合は、その原因コードも同じ方法で示します（CLIのJSON出力では `details.cause`）。受理済みJobの状態を読めなかった場合は、`RENDER_STATUS_UNAVAILABLE` と再実行用の詳細を返します。描画の途中で中断した場合も、従来の中断コードを返します。

全体または利用者別の設定で変換結果を期限なしで保存できない場合、既定の保存方式にかかわらず新規プロジェクトは `timed` で始まります。既存の保存指定は残ります。

HTTP API の `POST /api/v1/projects`、CLI の `projects create`、MCP の `create_project` は、同じ名前とキーで24時間以内に再送すると同じProject IDを返します。CLIとLocal MCPは一時的な接続失敗時に同じキーで1回再試行します。キーが不明な場合は、再作成の前に `list_projects` で確認してください。

Jobの操作では読み取り専用の状態確認だけを再試行します。対象は、一時的な接続失敗（名前解決の失敗 `ENOTFOUND`・`EAI_FAIL` は除く）、ゲートウェイの502・503・504、CDNの520〜524、Rendererの保守中応答（503 `MAINTENANCE`）、429のリクエスト制限です。待ち時間は1秒から倍々に延び、最長8秒です。再試行は最大5回で、呼び出し側の期限と中止に従います。受理直後の最初の状態確認は、再試行を含めて約20秒で打ち切ります。打ち切った場合は、最後の失敗の内容にかかわらず `RENDER_STATUS_UNAVAILABLE`（503）と再実行用の詳細を返します。`Retry-After`（秒数またはHTTP日付）は最長30秒まで尊重し、残りの期限は超えません。Job作成、アップロード、チケット更新、成果物の検証は再試行しません。

## 接続・ガイド・環境

| ツール                        | 操作                                   | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                              |
| ----------------------------- | -------------------------------------- | :-------: | :------------: | :-----: | ----------------------------------------------------------------------- |
| `get_profile`                 | 接続中の利用者ID                       |     ×     |       ○        |    ○    | 直接Remoteは利用者ID、公開MCPは接続プロファイルID                       |
| `get_authoring_guide`         | 制作ガイド                             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Localは同梱版を読む                                |
| `get_renderer_capabilities`   | エンジン・出力・制限・添付対応         |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`（Localの添付取り込みは無効） |
| `list_authoring_profiles`     | 制作プロファイル一覧                   |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `check_packages`              | パッケージとクラスの有無                   |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `search_packages`             | パッケージとクラスの検索                         |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `check_fonts`                 | 指定フォントの有無                     |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`                              |
| `search_fonts`                | フォント検索・登録一覧・詳細・依存検査と診断                 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`（検索）、`render:fonts:read`（一覧・詳細）、依存検査にはさらに `render:project:read`                              |
| `check_document_requirements` | クラス・パッケージ・フォントの要件確認 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:create`。Localの `renderedPdf` には `render:pdf:inspect` も必要。旧サーバーは `renderedPdf` を受け付けず、`externalProcessing` を返さない |
| `probe_document_requirements` | 検証用文書を描画して要件確認           |     ○     |       ○        |    ○    | Remote系 `mcp:render`。Local `render:create`                            |

## 入力ファイル

同じ所有者のZIPでも原本がない場合やサイズが異なる場合は再利用の対象から外します。ほかに候補がなければ新しいSourceに保存し、分割送信は先頭から始めます。元のIDでの状態確認や完了処理の再送は `SOURCE_NOT_READY` を返します。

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
| `list_projects` | 保存Projectと自分の単発Source | ○ | ○ | ○ | Local `render:read:own`、Remote系 `mcp:read`。プロジェクト名は `project` と `sources` を省いて `page.items[].displayName` を照合し、続きは `page.nextCursor` を `cursor` に渡す。Source は `sources=true` で一覧。検索条件は `fileName`、`project`、UTCの `date` またはUTC日時の範囲（`createdFrom` 以上 `createdBefore` 未満）。`skippedFileNameCount` はそのページでファイル名を検索できなかった件数。`sourceId` または失敗時を含む `jobId` で詳細、ファイル一覧。公開接続では同じ接続の参照を使う。 |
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
| `update_project_output_retention` | 保存方式、時間の変更、個別保存、一括解除、未保護の結果の整理 | ○ | ○ | ○ | Remote系 `mcp:delete`。Local `render:project:state:write`。`hours` で保持時間を設定、`inherit` で継承。新規ジョブが対象。`target` で既存の1件を指定する場合は `plan.job` の期限と即時失効を確認。`cleanup` は `plan.cleanup` で保護理由と失効対象を確認し、15分以内にページごとに確定。次は `nextCursor` を `cursor` に指定。`release-all` は最終版を保護。件数、バイト数、即時失効件数を確認してから同じ条件で `planHash` を送信 |
| `get_project_final_version` | 期限なしで保存する最終版を確認 | ○ | ○ | ○ | Remote系 `mcp:read`。Local `render:project:state:read` |
| `update_project_final_version` | 最終版を設定、差し替え、解除 | ○ | ○ | ○ | Remote系 `mcp:delete`。Local `render:project:state:write`。差し替えと解除では以前のファイルが元の期限に戻る |

## 描画・成果物・プレビュー

Local、Remote、Public MCP の `get_render_status` は `waitSeconds`（0〜10の整数、省略時は0）まで待ち、ジョブが終了したら早めに返します。未完了なら `result.nextCheckSeconds` 秒後に再確認します。接続を切ってもジョブは続きます。Public では待機中に中継枠を解放し、再確認の間隔を徐々に延ばします。個々の読み取りには通常の回数制限が適用されます。同じプロフィールの接続で共有する自動再確認の枠を使い切ると、そのリクエストで最後に確認した状態を早めに返します。ゲートウェイまたはエージェントが混雑している場合は `gateway_busy` の `error.retryAfterSeconds` を目安にします。結果が不明な場合は先に状態を確認します。

`job.observedAt` は状態の取得時刻です。3接続とも診断は成功時にログを省き、失敗時は最初のエラーの前後を返します。詳しくは `read_render_log` を使います。前の TeX 処理の警告はページ分割前に除外し、件数を `earlierWarningsOmitted` に返します。`includeEarlierPasses: true` で表示できます。処理回数が不明な警告は残ります。Local の詳細は `Prefer: diagnostics-v2` で取得できます。旧形式も読み取れます。

`retryable` と `retryReason` は同じ入力で改善の見込みがあるかを示します。TeX の時間切れやメモリ上限は先に入力や上限を確認します。`retry_render` と `retry_svg_render` の利用条件は変わりません。`check_packages` でも外部処理が必要な場合は `externalProcessing` と `hint` を確認します。

3接続とも `get_render_status` と `get_render_diagnostics` で `compact: true` を指定できます。状態は成果物一覧の代わりに種類ごとの件数と判明したPDFページ数を返します。診断はログを省き、エラーと警告を最大25件、件数と省略の有無を返します。`coverage.nextOffset` を次の `offset` とし、同じ `limit` で続けます。Local は `Prefer: diagnostics-compact` を使います。旧サーバーで種類別の総数が分からないときは `totals` が `null` になります。詳細は `compact` を省略して取得します。Public で旧Rendererが短縮形式に対応していない場合は `renderer_upgrade_required` が返ります。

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
| `get_render_manifest`       | 入力、資源、工程別の計測、再現条件と保存済みPDF構造検査の結果 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:read:own`。構造検査は `render:pdf:inspect` と `Prefer: render-production-v5` で取得（v4は検査できた結果、v3は問題のみ）。`offset`、`limit` で各一覧を取得。成果物は `download_render_artifacts` |
| `get_render_artifacts`      | 成果物情報と取得用参照                             |     ×     |       ○        |    ○    | Remote系 `mcp:read`。`jobId` と `bundle: true` で単発または保存版のJobの原本、成果物、`manifest.json` を1つのZIPで取得。`sourceId` と任意の `path` で単発Sourceを取得。公開MCPでは未対応の旧Rendererとエージェントに `renderer_upgrade_required` を返す。Localは `download_render_artifacts` または `download_source` |
| `download_render_artifacts` | ローカルにPDF、SVG、ログ、指定PNGを保存            |     ○     |       ×        |    ×    | `bundle: true` で同じZIPを許可先に保存。保存版の原本には `render:project:read` も必要。下書きでは `omitted` に理由と取得方法を記載。PNGは `previewPages` と `dpi`、`longEdgePx`、`widthPx`、`heightPx` のいずれかでサイズを指定可 |
| `download_source`           | 単発Sourceの原本ZIPまたは個別ファイルを保存        |     ○     |       ×        |    ×    | Local `render:read:own`。出力先の既存ファイルは保護される                                      |
| `get_render_preview`        | 個別のページプレビュー                             |     ×     |       ○        |    ○    | Remote系 `mcp:read`。Localは成果物ダウンロードで指定ページのPNGを保存可。`dpi`・`longEdgePx`・`widthPx`・`heightPx` のいずれかでサイズを指定可 |
| `get_render_preview_pages`  | 指定ページ群のプレビュー                           |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect` で所有Jobの各ページの状態を取得。PNGは `download_render_artifacts` で保存可 |
| `get_render_preview_crop`   | ページの指定領域を拡大                             |     ○     |       ○        |    ○    | Remote系 `mcp:read`。`compareTo` に別のJobとPDFのSHA-256を指定すると、両方から同じ物理ページ番号と正規化矩形を切り出す。Local `render:pdf:inspect` |
| `get_render_preview_sheet`  | 複数ページを並べたプレビュー。各ページの長辺は `sheet.longEdgePx` で384、512、768 pxから選択。省略時のみ自動縮小。結果の `pixelWidth` と `pixelHeight` は画像全体の実寸。 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                               |
| `locate_render_source`      | プレビュー位置に対応するTeXソース候補              |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                               |

Local MCP の `download_render_artifacts` はサイズを指定した PNG の生成待ちや混雑時に、ページごとに最長100秒、サーバーの `Retry-After` に従って再試行します。呼び出しがキャンセルされた場合はその時点で停止します。

## PDF品質検査

| ツール                            | 操作                        | Local MCP | 直接Remote MCP | 公開MCP | 権限・補足                                                                               |
| --------------------------------- | --------------------------- | :-------: | :------------: | :-----: | ---------------------------------------------------------------------------------------- |
| `request_render_quality_report`   | 描画済みPDFの検査を要求     |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `get_render_quality_report`       | 描画済みPDFの検査結果。構造検査の理由は `checks.structure.reasons` に最大6行、合計1024バイト。省略は `truncated` に表示。読み取りや実行ができない場合は `checks.structure.status` が `not_checked`。失敗してもPDFを開ける場合がある。 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `compare_render_quality`          | 2つのJobの入力、実行条件、PDFの検査結果、フォントの埋め込みと固定した版を比較 |     ○     |       ○        |    ○    | Remote系 `mcp:read`。Local `render:pdf:inspect`                                          |
| `request_attached_pdf_inspection` | チャット添付PDFの検査を要求 |     ×     |       ○        |    ○    | Remote系 `mcp:render`。接続先の添付設定が必要。公開MCPのカタログには設定にかかわらず掲載 |
| `get_attached_pdf_inspection`     | 添付PDFの検査結果、領域拡大。検査できない場合は `not_checked`。理由は描画済みPDFと同じ上限。 |     ×     |       ○        |    ○    | Remote系 `mcp:read`。接続先の添付設定が必要。公開MCPのカタログには設定にかかわらず掲載   |

## リソースと成果物の受け取り

| 操作                                                  | Local MCP | 直接Remote MCP | 公開MCP | 補足                                             |
| ----------------------------------------------------- | :-------: | :------------: | :-----: | ------------------------------------------------ |
| `resources/list` で制作ガイドを列挙                   |     ×     |       ○        |    ○    | Localはガイドツールで取得。                      |
| `resources/templates/list` で成果物テンプレートを取得 |     ×     |       ○        |    ×    | 公開MCPのメソッドは空一覧を返す。                |
| `resources/read` でガイド・認可済み参照を読み取る     |     ×     |       ○        |    ○    | 公開MCPは返却された保護済み参照を使う。          |
| 指定先へ成果物を直接保存                              |     ○     |       ×        |    ×    | Remote系はリソースやダウンロードリンクから取得。 |
| 公開ゲートウェイの短期ダウンロードURL                 |     ×     |       ×        |    ○    | 接続先で許可された成果物が対象。                 |

## 更新手順

Local MCP の `prepare_personal_fonts` は、サーバーが現在のキーと取得設定を確認できた場合にだけツール一覧と機能情報に表示します。旧サーバーが確認に対応していない場合も既存のツールは使えます。[接続の更新と失効](local-font-permissions.md)を参照してください。

Local MCPの `get_renderer_capabilities` は、対応サーバーで `operationAvailability` を返します。APIキーのスコープ、サーバー側のストレージ設定、Local MCPでの提供有無に応じて、操作の状態と代替手順を示します。描画環境と実効ZIP上限の表示には `render:create` が必要です。旧サーバーでレポートが省略された場合、操作の対応状況は未確認です。個別のProjectやJobのアクセス権は各操作の実行時に確認します。

外部配布元の選択、検索、取得は専用権限付きの `prepare_personal_fonts` を使います。フォント検索は `search_fonts`（実行環境の検索）、`search_fonts.registered`（登録一覧・詳細）、`search_fonts.check`（依存検査）で利用可否を確認します。後者2つはサーバーのストレージが必要です。どちらもレポート内のキーで、呼び出すツールは `search_fonts` です。旧サーバーでキーがない場合は、その機能の利用可否は未確認です。

ツールの追加・削除、引数・権限、戻り値、リソース、接続方式ごとの制約が変わる変更では、同じPRで該当行と確認基準を更新します。共通機能を **×** から **○** にする場合は、正規の接続経路で登録と実行を確認します。固有機能や代替手順は該当行に残します。

- [Local MCPの登録](../apps/mcp-server/src/server.ts)
- [直接Remote MCPの登録](../apps/remote-mcp/src/mcp.ts)
- [公開MCPの登録](../apps/public-mcp-gateway/src/public-mcp.ts), [公開ツールの選定](../apps/public-mcp-gateway/src/renderer-dispatch.ts)
- [共通ツール定義](../packages/contracts/src/renderer-mcp-definitions.ts), [OAuthスコープ](../packages/contracts/src/renderer-mcp.ts)
