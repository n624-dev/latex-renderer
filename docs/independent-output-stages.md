# PDFの先行公開とSVGのみの再試行

PDF-onlyのJobは従来どおり処理します。新しいPDF+SVGのJobでは、PDFと必要な
プレビューを検証してから不変の世代として確定し、その後に別コンテナでSVGを処理します。
SVG側からは確定PDFとSyncTeXを読み取り専用で参照します。

## 状態と互換性

既存のJob `status` は要求した出力全体の成否を表します。新しいJob状態は追加しません。
独立処理対象のJobには任意項目 `stages` が加わります。

- `stages.pdf`: 個別の `status`、`completedAt`、`errorCode`、`errorMessage`、確定PDFの `sha256`。
- `stages.svg`: 個別の `status`、`completedAt`、`errorCode`、`errorMessage`、`attempt`。

PDF成功・SVG失敗ではJob全体は失敗ですが、PDFとプレビューは取得できます。
新しいWeb・CLI・Remote MCPはこの部分成功を区別します。古いクライアントは
個別状態を認識せず、従来どおりJob失敗と表示する場合があります。
旧版で完了したJobには過去の処理を推測したcheckpointを追加しません。

SVG処理中でも、通常の所有者認証とダウンロードleaseを通じて確定PDFを取得できます。
PDFのログは従来の `compile.log` / `errors.json`、SVGのログは
`svg/compile.log` / `svg/errors.json` です。再試行中は前の試行のSVG成果物を隠します。

## SVGのみを再試行する

SVGが失敗・タイムアウト・キャンセルとなり、元Sourceと確定PDFが利用できる間だけ
再試行できます。同じJob IDを使い、PDFの内容・SHA-256・最初の公開時刻を保持します。
初回を含め最大8回です。SVG抽出用のLuaLaTeXは実行しますが、PDF本体の `latexmk` は
実行しません。従来の「Job全体を再実行」は別の新しいJobを作ります。

確定PDFと同じ不変Runtimeで処理します。Runtimeが更新されている場合は
`SVG_RUNTIME_CHANGED` として停止し、Job全体の再実行を案内します。サーバーの更新を
固定したり、削除済みの旧Runtimeを自動取得したりはしません。

- Web: 結果画面の「SVGだけ再試行」。
- CLI: `latex-render jobs retry-svg JOB_ID --output .render`。
- Remote MCP: `retry_svg_render`（`jobId` と16〜200文字の `idempotencyKey`）。
- 公開API: 既存の `POST /api/v1/render-tickets` へ
  `{"retrySvgJobId":"job_..."}` と `Idempotency-Key` を送信。同じJob用ticketを返します。
- Web/Admin API: Job経路配下の `POST .../jobs/JOB_ID/retry-svg`。

応答を取り逃した再送には同じキーを使い、別の試行を開始する場合だけ新しいキーを
使います。読取専用のJob ticketだけで再試行はできません。認可・保守モード・キュー・
容量制限は新規レンダリングと共通です。

`latex-render jobs download JOB_ID --pdf-only` はPDF確定まで待ってから取得します。
通常の `jobs download` は従来どおりJob全体の終了を待ちます。SVG失敗の場合でも
PDFを保存し、SVGの診断は別ファイルに保存します。ローカル成果物は従来の
一式の原子的な切替・復旧方式を維持します。

## 公開・保持・障害時

Source ZIP、確定PDF、SyncTeXのハッシュを照合します。SVGマニフェストの `document` に
Job ID、Source/PDFのSHA-256、entrypoint、SVG試行番号を付記します。
SVG本体とmanifestの検証や外部参照の禁止は緩めません。

`get_render_manifest` の `canonicalPdf` は記録済みのSHA-256と世代、保持条件上の取得可否を
返します。旧Jobなどで記録が残っていない場合はnullです。`svgAssociation` は確定済みSVGの
世代・試行と基準PDFを示します。一致の検査状態は `pdfSvgMatch` で確認できます。
`runtimeInventory` は記録済みRuntimeと一致する既存のインストール一覧への参照です。
現在の一覧が別のRuntimeに属する場合と、記録がない場合はnullです。

LuaLaTeXの任意の日時profileでは、`fixed` は指定日時を使います。新規JobとJob全体の
再実行で選んだ `latest` は、PDFやSVGの起動直前にUTCのUnix秒で日時を決めます。
移行前に受理されたJobでは `latest` に受理時の日時を使い、そのJobのSVG再試行にも適用します。
`reproducibilityPolicy.latestDatePolicy` は、受理時 `job_admission` と実行開始時
`execution_start` を区別します。確定済みPDFの日時は元のPDF世代に紐づきます。
各工程に渡した値は `workerObservations[].appliedReproducibility` で確認できます。
旧Jobなどで実行時の記録が無い場合はnullです。従来のJob単位の `reproducibility` は、
`latest` の場合に互換性のため受理時の日時を返します。
どの拡張形式でも `settingsFingerprint` は同じJob設定を表します。確定PDFの実行日時が
記録されていれば、版付きの `appliedPdfSettingsFingerprint` でそのPDFの実行設定を確認できます。
Local MCPのHTTP経路では `Prefer: render-manifest-stage-dates` で、資源の観測と工程の日時を取得できます。

`workerObservations[].recorderResources` は、各工程の最終TeXパスでrecorderに記録された
入力パスです。Runtime内のパスは、イメージ構築時にTeX Liveのインストール済み
データベースから作った索引と完全一致した場合に、パッケージIDとTeX Liveのrevisionを返します。
Runtimeの観測対象はTeX Live、Renderer、システムのTeX・フォント・Poppler用のディレクトリです。
対応が不明なパスの `inventory.state` は `unknown` です。recorderの最大256 KiBから、
1工程あたり96件、1パスあたり240バイトまでを記録し、上限で欠けた場合は `truncated` を返します。
記録が無ければnullです。Luaによるファイル操作や、recorderに載らない読み込みは観測範囲外です。
`dependencies.json` は引き続きProject相対パスを返します。`inputs` と `outputs` は
重複を除いて昇順に並べ、それぞれ先頭5,000件までを記録します。上限で省いた件数は
`inputsOmitted` と `outputsOmitted` に返します（欠けが無ければ0）。以前のJobの成果物には
この2項目がありません。項目が無い場合は、欠けの有無が不明として扱ってください。
Local MCPのHTTP経路では `Prefer: render-manifest-resources` で資源の観測を取得できます。

`pdfFontResources` は確定PDFの保存済み品質検査から最大96件のフォント名を
`used_in_pdf` として返します。検査が得られない場合と、フォント名から元ファイルを
特定できない場合は `unknown` を返します。これはPDFのページから参照されるフォントの
一覧であり、個々の字形の描画を確認する検査は含みません。
フォント名とrecorderのパスは独立した観測です。

`compare_render_quality` の `pdfMetadata` は、PDF Info辞書とXMPについて、
それぞれ最大16 KiBのPoppler出力から得たSHA-256を比較します。
`pageInfo` は物理ページ数・サイズ・回転・ボックスを比較します。
旧版の検査にPDFメタデータの記録が無い場合は `not_checked` を返します。
Local MCPのHTTP経路では `Prefer: split-pdf-comparison` でこの2項目を取得できます。
`renderSettingsDiff.dateProfile` は受理時の設定差を示します。実行日時の比較は
`appliedDateComparison` に表示され、記録のない側の日時はnull、比較状態は
`not_checked` になります。Local MCPのHTTP経路では
`Prefer: compare-pdf-execution-dates` で実行日時の比較も取得できます。

完成した世代を移動し、同じDBトランザクションで所有leaseと世代を再確認して成果物を
登録します。未確定世代は公開しません。SVGの失敗、OOM、時間超過、キャンセル、
lease喪失は確定PDFを上書きしません。停止を確認できないコンテナの作業領域は
消さず復旧処理へ引き継ぎます。

保持期限はPDFの最初の確定時刻から数え、再試行で延ばしません。期限切れ・削除処理と
ダウンロードleaseの保護を維持します。旧試行の世代も使用量へ含め、Jobの出力上限と
試行数上限を回避できないようにします。

この機能はフォントの変更やメモリ上限の引上げを必要としません。PDF本体とSVG抽出用の
複数TeXパス間の参照一致を新たに保証する機能ではありません。

Runtime CIの `pdf-svg-comparison` は、同じSourceから先にPDFを確定し、そのPDFとSyncTeXを
読み取り専用で渡して別のLuaLaTeX実行でSVGを抽出します。fixtureの表示テキストで
ページ番号・`\pageref`・`\jobname` の差を確認し、日時とLua乱数seedを個別に変えて
該当する値の差を確認します。SVGを出力したcaptureページからテキストを抽出し、
同じページをCairoで再変換して出力SVGと照合します。この検査はfixture内の値が対象です。
通常のJobの `pdfSvgMatch` は引き続き `not_checked` です。
