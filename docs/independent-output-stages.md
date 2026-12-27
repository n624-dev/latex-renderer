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

### 開始時刻と待ち時間

`startedAt` はその試行が検証を終えて実行に移った時刻です。確定PDFからSVGを復旧した場合も保持します。
PDFから作り直す場合と、利用者がSVGだけを再試行する場合は開始前に空にします。
復旧までの時間はJobの経過時間に含まれます。公開済みPDFから再開を待つJobは
`startedAt` があっても `queued` です。制作情報の `queuedAt` は最初の受付時刻のままです。
再びキューに入った時刻を `requeued_at` に記録し、順番、最長待ち時間、資源待ちの表示、
再開した工程の `queueWaitMs` に使います。先に待っていたJobが実行可能なら先に進みます。
保存済みのPDF工程の計測値は変えません。

Docker が終了コード 125、126、127 を返した場合は、Worker のログで
`renderer_worker.container_start_failed` の `jobId`、`stage`、`exitCode`、`reason` を確認します。
`reason` には既知の原因か、原因を特定できなかった場合は終了コードの意味を記録します。
標準エラー出力の原文はログにも利用者向けのメッセージにも残しません。

### 片付けと復旧

片付けの確認中に別のJobを開始できる条件は「復旧と次のJobの受付」を参照してください。

#### PDF公開後にSVGが再実行された事例

v1.10.1の小規模構成で確認したサーバーの現地時刻です。

| 時刻 | 記録と判断 |
| --- | --- |
| 14:23:52.8 ～ 14:23:53.553 | PDFコンテナが終了し、PDFの保存世代2が確定しました。 |
| 14:23:54.26 ～ 14:24:03.53 | 初回のSVGコンテナ（g1）が動作しました。PDF確定から起動までは約0.7秒です。 |
| 14:24:04.55 ごろ | 同名の短いコンテナと `renderer_worker.cleanup_deferred` が記録されました。ディスク出力の片付け用コンテナと整合します。 |
| 14:24:05.8 ～ 14:24:10.2 | 出力領域を検証するコンテナが3回動作しました。 |
| 14:24:42.553 ～ 14:24:43 ごろ | Jobが再び実行に移り、SVGコンテナ（g3）が起動しました。SVGの保存世代は7、試行番号は1です。 |

**確定したこと**　保存世代はPDFがlease世代の2倍、SVGはその値に1を足したものです。
世代1でPDFを確定し、世代2で復旧処理が所有権を取得し、世代3で同じ試行のSVGを再実行しました。
当時の `started_at` は再取得後に上書きされました。コンテナエンジンの再起動は記録されていません。

通常、PDFの初回プレビュー処理と保存後、同じWorkerが確定PDFとSyncTeXを再検証してから
SVGを開始します。この間に別のJob、検査、プレビューのキューを処理したり、別の実行枠を待ったりしません。

ディスク出力では `runRendererStage` が終了コードと出力の転送結果を受け取り、
`dockerStopVerified` でコンテナの消滅を確認します。`releaseOutput` が作業領域を空にできない場合は
`clearRendererOutputAttempt` が同じ名前で片付け専用のコンテナを実行し、完了マーカー、
コンテナの消滅、ディレクトリの削除を確認します。この処理が終わるまでSVGを検証、公開しません。
復旧は公開済みPDFを保持し、未確定の出力を再利用しません。

**特定できなかったこと**　当時は片付け中の例外の原因をログに残さず、出力検証の失敗も同じ
`container_state_unavailable` として記録していました。片付け後の `docker ps` の一時的な失敗、
片付けコマンドや完了マーカー、出力領域の検証失敗を区別できません。
14:23:37のクォータ照会サービスの終了値120だけでは、SVGとの因果関係は分かりません。

v1.10.1では `awaitingRecovery` にJobがある間、同じWorkerは他のJobの取得と新しい受付検査を止めます。
通常の片付け失敗では最長30秒のleaseが失効し、約10秒間隔の回収が実行されるまで待ちます。
ただし出力検証失敗ではすぐ失効させます。出力領域の再試行は5秒または30秒から最長120秒まで延びます。
約38秒の間隔はleaseの回収待ちで説明できますが、途中の検証コンテナが同じWorkerの受付検査なら、
その開始前に回収待ちは解消済みです。最後の約33秒を回収待ち、出力の再試行、資源待ちのいずれかに
断定するには、`render.lease_recovered` の時刻、Workerの識別子、出力検証と資源判定の記録が必要です。

### 復旧と次のJobの受付

- コンテナの照会に失敗したときは元の片付け期限内で最大3回照会します。確認できれば既存の
  終了コードと転送結果を使います。クォータ用ソケットの一時的な切断や応答遅延は1回だけ再照会し、
  制限の変更や拒否はそのまま失敗として扱います。
- 片付けを確認できなければ所有中のleaseを失効させ、直ちに復旧処理に渡します。古い所有者を
  排除し、Jobのコンテナとディスク片付け用の同名コンテナを確認するまで同じJobを再実行しません。
  再起動したWorkerは、前の所有者の有効なleaseを強制失効させません。
- 自分が処理した1件の復旧中に限り、出力が個別のtmpfsで、メモリ、追加スワップ分、cgroup、
  ストレージ容量とinodeに2件分の余裕を確認できたときは別のJobを処理できます。
  共用の出力領域や上限が不明な場合、プレビューや検査は復旧を待ちます。
- `renderer_worker.cleanup_deferred` の `stage`、`leaseGeneration`、`operation`、`helper`、
  `attempts`、`exitCode`、`transfer`、`causeCode` を確認します。値のある項目だけを記録します。
  `render.lease_recovery_deferred` と `render.lease_recovered` の監査記録、
  `renderer_worker.output_wait` と `renderer_worker.admission` の記録を時刻で照合します。

## SVGのみを再試行する

SVGが失敗・タイムアウト・キャンセルとなり、元Sourceと確定PDFが利用できる間だけ
再試行できます。同じJob IDを使い、PDFの内容・SHA-256・最初の公開時刻を保持します。
初回を含め最大8回です。SVG抽出用のLuaLaTeXは実行しますが、PDF本体の `latexmk` は
実行しません。従来の「Job全体を再実行」は別の新しいJobを作ります。

確定PDFと同じ不変Runtimeで処理します。Runtimeが更新されている場合は
`SVG_RUNTIME_CHANGED` として停止し、Job全体の再実行を案内します。サーバーの更新を
固定したり、削除済みの旧Runtimeを自動取得したりはしません。

- Web: 結果画面の「SVGだけ再試行」。
- CLI: `n624-latex jobs retry-svg JOB_ID --output .render`。
- Remote MCP: `retry_svg_render`（`jobId` と16〜200文字の `idempotencyKey`）。
- 公開API: 既存の `POST /api/v1/render-tickets` へ
  `{"retrySvgJobId":"job_..."}` と `Idempotency-Key` を送信。同じJob用ticketを返します。
- Web/Admin API: Job経路配下の `POST .../jobs/JOB_ID/retry-svg`。

応答を取り逃した再送には同じキーを使い、別の試行を開始する場合だけ新しいキーを
使います。読取専用のJob ticketだけで再試行はできません。認可・保守モード・キュー・
容量制限は新規レンダリングと共通です。

`n624-latex jobs download JOB_ID --pdf-only` はPDF確定まで待ってから取得します。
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

### 構造検査と一覧画像

品質検査の第8版では、入力を読み取れない場合やqpdfの起動失敗、時間切れなどで
検査できない場合、`checks.structure.status` は `not_checked`、`text` はnullになります。
Ubuntu 26.04では、ホストのAppArmorがコンテナ内のqpdfによる `/work/pdf` の読み取りを
拒否し、PDFに問題がなくても終了コード2が返る場合がありました。第7版の保存済みの理由から
読み取り拒否が分かる場合は、保存内容とハッシュを変えずに検査不能として表示します。
理由が残っていない古い結果からは判別できません。再度依頼すると第8版で検査します。

Workerは検査、目次、リンク、タグの抽出、切り抜き、一覧画像、SyncTeXで
`/mnt/pdf` を読み取り専用で使います。既存イメージのSVG工程とプレビューは
`/work/pdf` のままです。TeXに添付したPDFの事前検査には、同じ入力を読み取り専用で
`/mnt/input` にもマウントします。この事前検査の修正には更新したRuntimeが必要です。
管理対象のRuntimeの有効化前に、生成した検証用PDFをqpdfで読み取れるか確認します。

第7版以降の構造検査では `failed`、`requires_review`、第8版の `not_checked` の場合に
`report.checks.structure.reasons` へqpdfのメッセージを最大6行、合計1024バイトまで記録します。
制御文字と内部パスを除き、省略したときは `truncated` がtrueになります。
検査に失敗してもPDFを開ける場合があります。旧版を読むと理由がない場合があります。
Local MCPは検査のGETのクエリまたはPOSTの本文に `details` を `v2` として指定します。
制作情報は `Prefer: render-production-v5` と `render:pdf:inspect` 権限で
`production.qualityReport.structure` を取得できます。`render-production-v4` では検査できた結果、`render-production-v3` では問題がある場合だけ返します。WebとCLIでは合格、不合格、要確認、検査できずの4通りを各言語で表示します。

`get_render_preview_sheet` の `sheet.longEdgePx` は1ページごとに384、512、768から選べます。
省略時は252で、容量に合わせて縮小します。サイズ指定時に画素数、40,000バイト、時間の
上限に収まらなければ失敗します。同じページ順とサイズで結果を取得します。
`pixelWidth` と `pixelHeight` は画像全体の実寸です。

### 制作情報と比較の読み方

`get_render_manifest` と `compare_render_quality` は、HTTPでは `Prefer: render-production-v2` で
制作情報とフォントの記録を取得できます。`render-production-v1` など旧形式の指定も引き続き使えます。マニフェストに `offset`（0から）または
`limit`（1〜50、既定25）を指定すると、入力ファイル、成果物、PDFフォント、各工程のrecorderを
同じ範囲で返します。全リストを読み終えると `page.nextOffset` はnullです。両方省略した場合と
保存版のZIPでは保持分を一括で返します。収集時の省略は `truncated` に残ります。
取得中に世代や試行が変わった場合は先頭から読み直してください。

`production` の版は1です。`resourceLimits` はこの版の収集上限です。旧Jobの実行条件は補いません。
`qualityReport` は同じPDFの保持中の検査結果を指します。検査の完了や期限切れでマニフェストの
ハッシュも変わるため、ZIPの取得前にダウンロード情報を更新してください。
成功したSVG工程の `svgManifest` は保存中の一覧ファイルのハッシュと世代を示します。
`downloadable` は現在の取得可否です。ページや位置の一致を確認したものではありません。
`runtimeSelection` が `different_runtime` なら、現在の設定では記録されたRuntimeを使えません。
旧イメージが別に保存されているかは確認していません。`configured` でも再生成は未検証です。

`production.measurements` は計測項目ごとの単位、範囲、取得元です。工程時間は秒、
キュー待ちとWorkerの所要時間はミリ秒です。同じ処理でPDFとSVGを実行した場合、待ち時間は共通です。
`runtimeBoundarySamples` は工程境界、`containerSample` は最後の取得時点の値です。
CPU・I/O・OOMはコンテナ起動からの累計、メモリ高水位もコンテナ全体の値です。
一時容量はその時点の /tmp と出力の割当量です。fileにはshmemが含まれます。
`workerObservations[].evidence.missing` は未記録、サンプルなし、読めなかったカウンター、
途中で切れた通信を区別します。未記録の工程は `missingStages` に残ります。中止や失敗の原因は
Jobと工程の状態・エラーコードで確認してください。recorderの入力名とPDF内のフォント名は文書由来です。

`evidence.conditions` は実行時のRuntime、入力ツリーの再利用、メディア検査の再利用（warm）、
日時用の環境変数、profile版と日時方針の版を示します。日時方針の版1は受理時、版2は
実行開始時に `latest` を決めます。明示日時は両方で同じです。任意のLuaLaTeX用profileは
テンプレートの乱数を固定しません。必要な場合はテンプレートでPGFとLuaなどのseedを別々に指定します。

比較には両方の `jobId` と `pdfSha256` を `before` と `after` に指定します。
先に各PDFで `request_render_quality_report` を実行し、`get_render_quality_report` で完了を確認します。
入力ファイル、設定、Runtime、`executionComparison` の実行条件、PDFのバイト列、メタデータ、
抽出本文、ページの寸法、画像を個別に見ます。画像は変換ツールの版と設定の記録が一致する場合だけ、
物理ページ順に最大12ページ、長辺512ピクセルで比較します。画像CIは同じRuntimeの
pdftoppmで150 dpiに固定し、同じテンプレートのcold 2回とwarm 1回の本文・構造・画像を照合します。
一般文書の同一性、SVGの位置対応、意味の一致は保証しません。

完成した世代を移動し、同じDBトランザクションで所有leaseと世代を再確認して成果物を
登録します。未確定世代は公開しません。SVGの失敗、OOM、時間超過、キャンセル、
lease喪失は確定PDFを上書きしません。停止を確認できないコンテナの作業領域は
消さず復旧処理へ引き継ぎます。

最終版または別の保存指定で保護された Job は SVG の再試行や削除ができません。両方の指定がある場合、片方を解除しても保護は続きます。

通常の保持期限はPDFの最初の確定時刻から数え、再試行で延ばしません。期限切れ・削除処理と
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
