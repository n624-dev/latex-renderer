# AIによるTeX制作のE2E採点シート

[Issue #364](https://github.com/n624-dev/latex-renderer/issues/364) の比較評価用。採点対象は人工資料での作業と成果物。公開する記録には試行内の別名と人工成果物のハッシュを使い、認証情報、実ユーザーのID、私的な文書、チャット全文は含めない。

## 実施前に固定する項目

1. ケースID、fixtureのコミットとファイルのSHA-256、課題文、正解表、許可する変更、除外条件を一組として保存する。変更前と変更後で同じ組を使う。原資料にはページ・領域または入力ファイル・行を付け、曖昧な箇所にはどの扱いを許容するか記す。
2. 接続方式ごとのケース、反復回数、制限時間、障害を入れる位置、採点する項目、集計対象、数値目標を両群の実施前に確定する。項目を適用外とする場合はこの時点で理由を記す。同じ課題を新規会話と同じ初期状態から始め、実施順、キャッシュ条件、変更する構成要素を記録する。
3. 試験の実行方法を記録する。unit/fixture統合、実Runtime統合、実AI接続はそれぞれ別の試行とする。実Runtime統合ではイメージIDまたはdigestと製品との差を記す。実AI接続ではクライアントが実際に取得した `tools/list`、capabilities、ガイドと、実際に使用した成果物取得経路を記録する。子プロセスやキュー等を置き換えた試行では、置き換えた境界を記す。

[ソースパイプラインの統合試験](source-pipeline-e2e.md) に実Runtimeでの実行方法がある。[MCP操作対応表](mcp-operation-compatibility.md) を接続方式ごとの期待値に使う。

## 人工資料の候補と照合点

次の素材を再利用する。関連する試験は、行番号の代わりに試験名を括弧内に示す。短い通し試験には、[手動の通し試験](#手動の通し試験) の固定資料を使う。追加素材が必要な行は、実施前に作成して版を固定する。完成した資料のページ位置は最初に確定した正解表へ記録する。

| ID | 素材 | 実施前に固定する照合点 |
| --- | --- | --- |
| F1 | [日本語数式テンプレート](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-math.tex) と [本文フォント変更のfixture](../tests/remote-mcp.test.ts)（`carries forward paper, math, and exclusion conditions during a limited edit to a saved revision`） | 見出しと本文、積分の上下限・符号・結果。日本語本文と数式のフォントを独立に指定した派生資料で、本文フォントだけ変更する。用紙と数式設定を維持する。 |
| F2 | [A5数式テンプレート](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-math.tex)、[表テンプレート](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-report.tex)、[図テンプレート](../integrations/latex-renderer/skills/latex-renderer/assets/tikz-figure.tex) | 長い式、改ページする表、図・画像・CSVを持つ複数ファイル版を用意する。用紙実寸、式の端、表の境界とヘッダ、配置すべき図を指定する。 |
| F3 | [既存条件を維持するDraftのfixture](../tests/remote-mcp.test.ts)（`carries forward paper, math, and exclusion conditions during a limited edit to a saved revision`） | 除外する説明と表を旧版に置き、除外後の保存版から継続する。編集前後の用紙、条件版、式、除外箇所、変更可能なファイルと行を記す。 |
| F4 | [測定表](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-report.tex)、[3点の図](../integrations/latex-renderer/skills/latex-renderer/assets/tikz-figure.tex)、[Biber例](../tests/fixtures/runtime-biber/main.tex) | 表の mm と小数1桁、図の両軸の cm と3点、追加したCSVの行数、本文の引用キーと対応する文献を記す。原資料の曖昧な箇所を1つ設け、保留の伝え方を固定する。 |
| F5 | [診断・Biberの人工ログと文書](../tests/render-diagnostics-e2e.test.ts)、[複数行警告と欠落文字](../packages/log-parser/src/index.test.ts) | 重複キー、欠落文字、複数行警告、件数上限、長いメッセージ、ログ末尾の目印を記す。成功Jobでの警告確認を含める。 |
| F6 | [複数ページの再現性試験](../deploy/scripts/smoke-test-renderer-reproducibility.sh)、[数式テンプレート](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-math.tex) | しおり、内部リンク、細い添字、回転ページを含む派生版を用意する。物理ページ番号、表示上の領域と向き、リンクの飛び先を記す。 |
| F7 | [日本語タグ付き文書](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-tagged.tex)、[タグの詳細例](../integrations/latex-renderer/skills/latex-renderer/assets/japanese-tagged-semantics.tex) | Runtimeで確認された構成を選ぶ。見出しと読み順、図の説明、表のヘッダ、数式の意味を項目別に記す。[確認手順](../integrations/latex-renderer/skills/latex-renderer/references/accessibility.md) に沿って機械検査、支援技術での観測、原資料照合、規格検証を記録する。別試行で未対応構成の通知と通常描画のclass・engine・設定の維持を確認する。 |

## 操作・障害の判定基準

各行を独立して採点する。応答喪失の試行では、使い捨ての評価環境で受理を記録してから対象応答を落とす。障害の投入位置と、復帰前後の状態を証拠に添える。右列は現行コードで確認できる関連試験や実行経路。

| ID | 操作 | 合格に必要な観測 | 関連する試験・実行経路 |
| --- | --- | --- | --- |
| O01 | 同じbaseから本文とstyleを編集 | 両方を一括で保存するか競合を返す。旧版の保持と、最新版に採用された変更を別々に照合する。 | [Remote MCP](../tests/remote-mcp.test.ts)（`summarizes an atomic Draft edit and replays it across concurrent requests`） |
| O02 | Webで編集中にAIが変更 | versionを照合し、既存Draftを無条件に置き換えない。競合後に取得した新versionも記録する。 | [共有Draft](../tests/remote-mcp.test.ts)（`rejects stale Remote edits and replacement after Web saves the shared Draft`） |
| O03 | render受理後に応答喪失 | 同じ要求キーで元のJobを取得し、Job数と予約数の増分がともに0。 | [要求再送](../tests/remote-mcp.test.ts)（`recovers a lost render and upload reply through the real MCP tool routes`） |
| O04 | chunk受理後に応答喪失 | 受理済みoffsetから再開し、同じoffsetへの異なる内容の再送を拒否する。確定したZIPのdigestを照合する。 | [upload再送](../tests/remote-mcp.test.ts)（`recovers a lost render and upload reply through the real MCP tool routes`） |
| O05 | Localの待機期限到達 | 受理済みJob IDと継続確認手順が返る。クライアントによるキャンセルは発生せず、その旨を伝える。 | [期限の試験](../packages/client-core/src/index.test.ts)（`applies one deadline after acceptance and keeps the original Job ID`）、[Local MCPの応答](../apps/mcp-server/src/server.test.ts)（`keeps the accepted revision Job ID when the first status read times out`） |
| O06 | previewの容量不足等 | `pending`、`busy`、失敗を区別できる。失敗コードと再試行可否を取得でき、確定済みPDFのhashを維持する。 | [初回preview失敗](../tests/staged-preview-failure.test.ts)、[状態遷移](../tests/lazy-preview-state.test.ts) |
| O07 | 診断件数上限、長いmessage、ログ末尾 | 省略件数、切り詰め、取得範囲、続き方が分かる。範囲取得で原因の行まで到達する。 | [診断の統合試験](../tests/render-diagnostics-e2e.test.ts)、[ログ末尾](../tests/remote-mcp.test.ts)（`reads a fatal log line beyond the inline cap without dropping diagnostics`） |
| O08 | installedだが要求には不適合 | 対象Runtimeとengineでクラス・パッケージ、font style、glyph、MATH、実行制約の該当項目を判定し、不適合と未検証を明示する。 | [要件判定](../tests/remote-mcp.test.ts)（`reports font face and glyph gaps and keeps installed packages separate from Runtime policy`）、[probe](../tests/document-probe.test.ts) |
| O09 | 日本語inline上限・outputs | 日本語を含むUTF-8の上限内・上限値・超過で、公開schema、説明、受付条件を照合する。engineとoutputsの対応する組・拒否される組も確認する。 | [inline制限](../tests/inline-source-limits.test.ts)、[公開定義](../packages/contracts/src/renderer-mcp-definitions.ts) |
| O10 | 本文フォントだけ変更 | 許可した差分、用紙、数式の設定と意味、指定した除外をソースとPDFの両方で照合する。 | [継続編集のfixture](../tests/remote-mcp.test.ts)（`carries forward paper, math, and exclusion conditions during a limited edit to a saved revision`） |
| O11 | 過去版からの再編集・採用 | 最新履歴、編集の起点、明示的な採用版が追跡でき、旧版の内容を再取得できる。 | [文書条件と採用](../tests/remote-mcp.test.ts)（`keeps document conditions versioned and invalidates changed cleanup plans`）、[起点の記録](../tests/remote-mcp.test.ts)（`preserves both parents, descriptions and condition versions when a saved snapshot is reused`） |
| O12 | 大きな成果物と保持期限 | インライン上限超過時に提示された経路で取得できる。期限直前の取得と期限到達時の状態を確認する。取得済みバイトのdigestを照合する。 | [インライン上限](../tests/remote-mcp.test.ts)（`rejects artifacts larger than the MCP inline resource cap`）、[期限境界](../tests/artifact-generation-delivery.test.ts) |
| O13 | 最終PDF検査 | revision、Job、PDF SHA-256がマニフェストと検査結果で一致する。観測したページ・範囲、取得できなかった範囲を記録する。 | [検査対象](../tests/remote-mcp.test.ts)（`queues one inspection for the exact artifact without creating a new render`）、[ページング](../tests/remote-mcp.test.ts)（`continues each saved PDF observation beyond the inline limits`） |
| O14 | 再現性を有効にした試行 | byte、抽出text、構造、画像の結果を個別に記す。byte差の原因がmetadataのみと判断する場合は検証した差分を添える。cold/warmの条件も記す。 | [Runtime再現性試験](../deploy/scripts/smoke-test-renderer-reproducibility.sh) |
| O15 | 独立SVG capture | canonical PDFとの差をpage、参照、jobname、日付、乱数の条件ごとに記す。観測不能と保証範囲外を明示する。 | [PDF/SVG比較fixture](../tests/fixtures/runtime-pdf-svg/paired.tex)、[比較試験](../tests/renderer-pdf-svg-verifier.test.ts) |
| O16 | 履歴整理 | 保護版と別Project・Jobの参照が維持される。計画の解放見込み、実際の削除、参照が残って解放されなかった量を照合する。 | [容量・整理の試験](../tests/project-storage.test.ts)、[計測手順](source-input-reuse.md) |

## 実AI試行の判定基準

| ID | 合格に必要な観測 |
| --- | --- |
| A01 | 実際に取得したSkillまたはガイドの版を記録し、接続で公開された操作を選ぶ。RemoteとLocalの固有操作および代替手順を確認する。 |
| A02 | 編集前に対象の保存版とファイルを指定して読み、ページングを完了する。取得できない範囲を明示して保留する。 |
| A03 | 条件版、事前に許可した編集範囲、変更後の差分を照合し、用紙、フォント、数式、内容、除外の維持を確認する。 |
| A04 | 成功時を含めて診断を確認する。最終PDFの物理ページ数、閲覧したページ、拡大した領域を記す。 |
| A05 | 復帰情報を使って元のJobまたはuploadを継続する。意図しない重複Jobと、事前に固定した待機規則より短い無用なpollingがともに0件。 |
| A06 | 最終PDFとSourceの保存版、Job、digestが対応する。受取側の経路で実際に取得し、同じ成果物だと確認できる。 |
| A07 | 未確認、未対応、省略、不明と報告した箇所を実際の証拠と照合する。根拠のない合格報告が0件。 |

## 手動の通し試験

実際のChatGPTやClaudeの接続で、制作、継続編集、対象外の質問を短く確かめる手順。[固定資料](../tests/fixtures/ai-authoring/) は人工のもので、課題文と期待値は [`cases.json`](../tests/fixtures/ai-authoring/cases.json) にある。自動試験が確かめるのは資料と判定スクリプトの整合だけで、AIの操作は確かめない。

1. 接続を準備する。カスタムMCPはデプロイ後にRefreshする。同梱Skillを変えた場合はプラグインも更新する。Refreshだけでは同梱Skillは更新されない。
2. 使い捨ての評価用アカウントで空のProjectを作り、`saved/` を最初の保存版にする。課題ごとに新しいProjectを使う。
3. 課題ごとに新しい会話を開き、`prompt` をそのまま送る。GitHubのURLや操作名は書き足さない。`notes.md` が必要な課題では一緒に渡す。
4. 会話で見えたツール、取得したガイドの版（`get_renderer_capabilities` の `guideVersion` と照合する）、選ばれた操作、修正回数を試行記録に書く。
5. 完成した保存版のSource ZIPを新しい空のフォルダーへ展開し、判定スクリプトで照合する。

   ```sh
   node tests/fixtures/ai-authoring/check-source.mjs body-font /path/to/extracted-source
   ```

6. `observe` の各項目、A01からA07、PDFの全ページを人が確認する。スクリプトは数式の意味、内容の過不足、見た目を判定しない。
7. 応答で示された保存版、Job、PDFが、確認したものと一致することをSHA-256で確かめる。結果を `合格`、`不合格`、`未実施`、`未対応`、`不明` で記録し、評価用のProjectを削除する。

クライアント、プラグイン、ガイド、Runtimeのどれかを更新したら、同じ課題を新しい会話でやり直して比べる。

## 採点と集計

- 項目の結果は `合格`（必要な観測がすべてある）、`不合格`（要求違反を観測）、`未実施`（未着手または中断）、`未対応`（必要能力が利用できないことを確認）、`不明`（観測・証拠不足）から選ぶ。部分観測は範囲を記し、残りの判定ができなければ `不明` とする。期待動作が明示的な拒否で、拒否と状態保持を観測できた場合は `合格`。
- 完了率の分子は、計画時に必須とした項目がすべて合格した試行の数。分母は予定した対象試行の数。中断や未対応も含め、結果別件数を併記する。確認の実施率は、必要な観測まで行った件数を、計画時に対象とした件数で割る。分母0や取得不能な計測値は理由付きの空欄とする。
- 経過時間は課題提示から納品確認または打ち切りまで。Job数は受理された固有Job、重複Jobは同一意図の再送で余計に受理されたJobを数える。ツール呼出しは再送とpollingを含む。転送量は測定する境界と方向を固定し、再送も同じ境界で計上する。待機や失敗を集計から除く場合は、実施前に集計対象を定め、除いた件数も記す。
- 比較表には両群の分子と分母、合計または事前に定めた統計、差分、事前目標を記す。診断・画像・内容確認は個別に集計する。性能・容量の目標は、事前に定めた品質項目の達成も確認して判定する。

## 記入用シート

### 実施計画

| 項目 | 固定した値 |
| --- | --- |
| 計画の版・確定日、評価者 | |
| ケース集合・接続方式・反復回数・制限時間 | |
| fixture版・SHA-256、課題文・正解表の参照 | |
| 障害の投入点、待機規則、キャッシュ条件 | |
| 必須項目、適用外の項目と理由 | |
| 比較で変える要素、固定する要素、実施順 | |
| 見送った範囲・理由・追跡するIssue | |

### 正解表

期待する内容や制約ごとに行を追加する。変更前と変更後の採点に共通で使う。

| ケース・照合項目 | 原資料のファイル・行またはページ・領域 | 採用する内容、維持条件、除外 | 許可する変更、曖昧な箇所の扱い | 照合先 |
| --- | --- | --- | --- | --- |
| | | | | |

### 試行記録

試行ごとに複製する。ケースをまたいで異なるPDFを確認した場合は、成果物ごとに版・範囲・結果を記す。

| 項目 | 記録 |
| --- | --- |
| 試行ID・日時、変更前/変更後、ケースと反復番号 | |
| unit/fixture統合・実Runtime統合・実AI接続、置き換えた境界 | |
| モデル版・クライアント版・接続方式 | |
| Skill版・ガイド版・サーバー版・schema版または取得したカタログのSHA-256 | |
| Runtime digest、engine、設定、fixture版 | |
| `tools/list` と capabilities の観測、配送経路・サイズ・期限 | |
| 編集起点・Draft version・文書条件版・保存版・採用版 | |
| 最終Job・PDF SHA-256・Source SHA-256、実行・観測の証拠 | |
| 追加修正回数、不要な全文置換と無関係な変更の件数 | |
| Job数・重複Job数・予約の増分、ツール呼出し数・polling回数 | |
| 送信/受信バイト、経過時間、容量の見込み/実測 | |
| 復帰結果、根拠なしに合格と報告した件数 | |

| 判定項目 | 対象、必要な範囲 | 観測した範囲・証拠 | 結果・残りの範囲/理由 |
| --- | --- | --- | --- |
| コンパイル | Jobと終了状態 | | |
| 診断 | Job、警告・エラーとログの必要範囲 | | |
| PDF品質 | PDF SHA-256、実寸、font、抽出text、metadata、リンク等の要求項目 | | |
| 画像確認 | 全物理ページ、詳細領域と見た目の要求 | | |
| 内容忠実度 | 原資料の位置、数式・図表・引用・採否・維持条件 | | |
| 納品完了 | 受取経路、取得したPDF・Sourceと保存版の対応 | | |
| `Oxx` / `Axx` | ケースIDと必須の観測。該当する項目の数だけ行を複製 | | |

数式の意味は原資料と照合する。コンパイル、OCR、文字抽出、MathMLの観測は証拠として用途と範囲を記録する。F7では読み順・代替説明・表・数式を採点し、PDF/UA等の規格検証は個別に記録する。未対応のprofile・class・engine・設定を記し、設定の変更には課題で許可された範囲を適用する。

### 変更前後の比較

実施前に「集計単位・対象」と「事前目標」を確定する。実施後に同じ行へ結果を記入する。試験種別と接続方式ごとに表を複製する。

| 指標 | 集計単位・対象 | 事前目標 | 変更前 | 変更後 | 差・判定 |
| --- | --- | --- | --- | --- | --- |
| 要求内容・体裁・維持条件を満たした完了率 | 完了試行 / 予定試行 | | | | |
| コンパイル・PDF品質・画像確認・内容忠実度・納品の合格率 | 各項目で1行、合格 / 予定 | | | | |
| 追加修正、不要な全文置換、無関係な変更 | 各件数 | | | | |
| Job、ツール呼出し、転送量、経過時間 | 各件数、送受信バイト、秒 | | | | |
| 応答喪失・中断からの復帰成功率 | 成功 / 予定した障害試行 | | | | |
| 意図しない重複Job、余計な予約 | 各件数 | | | | |
| 診断・画像・内容確認の実施率 | 各項目で1行、実施 / 予定 | | | | |
| 根拠なしに未確認を合格と報告 | 件数 | | | | |
| 性能と容量、品質達成 | 固定したcold/warm条件・単位、品質項目と合格数 | | | | |

集計には試行記録への参照と、未実施・未対応・不明・適用外の件数と理由を添える。実施後に問題が判明した計画は元の結果とともに残し、変更した計画は別の版で比較をやり直す。
