# 追加フォントの設計（#526）

TeX イメージとは別に、保存領域の `fonts/<SHA-256>` に原本を置く。
SQLite の登録 ID は版ごとに発行する。同じ内容でも登録者、公開範囲、出所、
申告した版、ライセンス名と本文、登録時刻、各 face の情報は別々に保持する。
ライセンスは申告内容であり、利用や再配布を許諾する判定には使わない。

- 個人用は本人だけが利用できる。全体への共有は管理者に限る。
  登録ごとに登録者の容量に算入し、重複排除の有無を応答に含めない。
- 形式、件数、長さ、参照範囲を制限して調べる。未対応形式は拒否する。
  構造検査だけでは描画や字形の正しさを保証できない。
- 容量を予約し、一時ファイルを同期してから同じディレクトリで公開する。
  登録確定前の中断は清掃で回収する。バックアップでは無効な版も含め、
  DB と対応する原本を保護し、復元時にサイズとハッシュを照合する。
- Job と保存版には登録 ID を固定する。参照中の削除を禁止し、無効化は
  新規選択を止める。実行時は選択した原本だけを通信禁止のコンテナに
  読み取り専用で渡す。欠落・競合時は停止し、指定なしの処理は変えない。
- 将来の配布元や Pack は検証後に同じ原本を参照し、由来と署名は別に持つ。
  更新は新しい版の登録とし、キャッシュは版と実行環境から再生成可能にする。

## 今回の実装範囲

サーバー内部で `RendererFontStore.upload` に登録者、ファイル名、版、
ライセンス名・本文、原本を渡す。登録直後は個人用で、登録者自身が
管理者の場合だけ共有を申請できる。新規共有には、登録ごとにサーバー利用、
第三者向け描画、共有、原本提供、バックアップ、復元の許諾記録が必要。
現行の登録と署名なしパックの取り込みではこの記録を作れないため、
新たな共有は拒否する。共有済みの書体は引き続き利用でき、どの管理者も
無効化・削除できる。共有すると、他の利用者も TeX から原本を
読める。原本を提供できない条件の書体は共有しない。
登録時にライセンスの真偽や契約上の利用範囲は確認していない。

- 原本は 32 MiB まで、ライセンス本文は UTF-8 で 64 KiB まで。
  ファイル名は拡張子を含めて 128 バイトまで。半角英数字で始め、半角英数字・ピリオド・ハイフン・下線を使う。
  TTF、OTF、TTC のうち、Unicode 名を持ち、埋め込み制限を示す
  `fsType` が 0 のものが対象。TeX が読めるコレクションの拡張子は `.ttc` だけなので、
  `.otc` のファイルは中身を変えず `.ttc` に名前を変えて登録する。コレクションは 32 face、各 face は
  128 テーブルまで。CFF2、圧縮形式、アーカイブ、TeX 関連資源は対象外。
  原本の変換やフォントプログラムの実行は行わない。
- 原本と申告内容・face 情報を登録者の容量に算入する。中断した登録は
  10 分後に清掃対象となる。削除後、容量に反映されるのは清掃時。
  Job 履歴または保存版の参照が残る間は削除できない。
- 無効にした版は新しい Job では選べない。その版を固定した保存版からの
  新しい描画も止める。受付済みの Job とその再試行は、同じ版で処理する。
  同じ Source でも選んだフォントが違えば別の保存版になる。
- 内部の Job 登録時に `fontIds` で 16 件、合計 64 MiB まで指定できる。
  既存の保存版と再試行は登録済みの選択を使う。同じファミリーの Regular、Bold、
  Italic、Bold Italic は別々のファイルでも選べる。ファイル名と
  PostScript 名は重複不可。ファミリー名はタイポグラフィック名を優先し、
  従来名も照合する。同じファミリーでは正規化したスタイル名と
  OS/2 の太さ・傾き・幅の組がそれぞれ異なることが必要。
  可変フォントは軸の範囲が重なる可能性があるため、同じファミリーでは
  単独で使う。旧登録で幅や傾きなどの情報がない場合、同じファミリーの
  別ファイルと併用するには再登録する。実行前にスタイルごとに
  一致したファイルと face 番号を確認する。コンテナの `/work/fonts` には
  選択したファイルだけを渡す。Job の記録は選択した版を示す。
  出力に埋め込まれた全書体を確認するには PDF の検査も必要になる。
- `server restore` は DB と同じバックアップの登録フォントのハッシュと
  サイズを確認し、元のディレクトリを退避して、所有者・グループと権限を
  設定した `STORAGE_ROOT/fonts/` に置き換える。プレビューで
  `restoreFonts: false` と表示された場合は現在のフォントを残す。

## 操作

App API は `/app/api/v1`、レンダリングキーの API は `/api/v1`（内部は
`/internal/v1`）の下で同じ操作を提供する。ブラウザーの変更には
セッション、Origin と CSRF トークンが必要。管理キーでは操作しない。

| 操作 | パス | キーの権限 |
| --- | --- | --- |
| 一覧・詳細 | `GET /fonts`、`GET /fonts/{id}` | `render:fonts:read` |
| 登録 | `POST /fonts` | `render:fonts:write` |
| 依存検査 | `POST /fonts/check` | `render:fonts:read` と `render:project:read` |
| パック入出力・診断・清掃 | `POST /fonts/import`、`POST /fonts/export`、`POST /fonts/diagnose` | 管理者の `render:fonts:share` と `render:fonts:write` |
| 共有 | `POST /fonts/{id}/share` | `render:fonts:share` |
| 無効化・削除 | `POST /fonts/{id}/disable`、`DELETE /fonts/{id}` | `render:fonts:write` |

上記の操作には、Local MCP 向けの[任意権限](local-font-permissions.md) `render:fonts:prepare` は不要。個人用フォントの取得・登録ツールは未提供。

登録者の権限で処理し、操作したユーザーまたはサービスアカウント、
操作名と登録 ID を監査に残す。1人あたり毎分、登録10回、その他の変更30回、
読み取り120回まで。容量は Source と同じ利用者枠と空き容量の下限で検査する。
一覧は ID 順で既定20件、`pageSize` は1〜50。続きは `nextCursor` を
`cursor` に指定する。詳細には申告と全 face を含む。個別の原本取得 API はない。管理者は自分の有効な原本をパックで書き出せる。

登録は `application/octet-stream` で送信する。先頭は `filename`（128バイト）、
`version` と `licenseName`（各256バイト）、`licenseText`（64 KiB）を含む
UTF-8 JSON 1行（400 KiB まで）。LF の直後から原本を送る。Gateway では
全体の Content-Length が必要。本文の受信前に Source と共通の受付枠と
一時領域を確保する。登録はプロセス全体で3件、利用者ごとに2件まで。
30秒ごとに進捗を検査し、受信は90秒まで。混雑時は 503、回数超過は
429 を返す。再試行は Retry-After に従う。受信完了後に検査用として
一時ファイルの実サイズだけメモリーに読み込む。登録の再送は別の版になる。

`n624-latex fonts upload Example.ttf --font-version 1 --license-name OFL --license-file LICENSE.txt`
で登録する。`fonts list`、`fonts show <id>`、`fonts disable <id>`、
`fonts share <id> --yes`、`fonts delete <id> --yes` で管理できる。
`render` と `projects save` では `--font <id>` を繰り返せる。
MCP の読み取りと選択は[対応表](mcp-operation-compatibility.md)を参照。

## 版の継承と受付

Source 描画と保存の `fontIds` は、操作自体の権限で本人用と共有中の版を
選ぶ。保存版を描画するときは変更できない。ファイル編集と Draft 保存は
元の版の指定を引き継ぐ。無効な版も引き継ぐが、新規指定・新規描画は
できない。引き継ぎ時にもエンジンとの互換性を確認する。Draft 保存では配列で置き換え、空配列で解除できる。
Draft プレビューは基準版の指定を使い、指定が異なる結果を再利用しない。
受付時の検査と固定は同じ書き込みトランザクションで行う。
Job と保存版の詳細の `fontIds` から版を確認できる。

本人用の `GET /app/api/v1/jobs/{id}` は期限切れの履歴も含め、任意の
`fontEvidence.pinned` に固定時の登録ファイル名、版、ID を返す。
`recorded` の空配列は追加フォントなしを表す。記録のない旧 Job は
`not_recorded`。ID が残っていても確認できない場合、応答に項目がない場合、
ID が一致しない場合は版を確認できないと表示する。版を現行版で補わない。
Job 詳細では、本人が通常のフォント詳細を参照でき、固定記録と ID、ファイル名、
版が一致した場合に書体名とスタイルを添える。無効な共有フォントは除く。
通常詳細が 404 でも固定記録は残す。履歴メニューでは書体の追加照会を行わない。
PDF での使用は制作情報で別に確認する。
再変換の可否と元の PDF は変わらない。

保存版の履歴は本人用の
`GET /app/api/v1/projects/{id}/revisions/{revisionId}/jobs?includeFonts=true&pageSize=1`
で先頭ページに限り、`projectId`、`revisionId` と任意の `fontEvidence.pinned` を返す。
プロジェクトと保存版を照合し、保存版の `fontIds` と順序まで一致する記録だけを使う。
記録開始前の空の選択は `not_recorded`、確認できない場合は項目を省く。
操作メニューを開いた保存版だけを読み、変換履歴とフォント確認でも同じ応答を使う。
追加フォントを展開したときだけ、Job 詳細と同じ条件で書体名とスタイルを添える。
通常詳細が 404 でも切替前の固定記録を残す。

Web アプリのアカウントメニューまたはレンダリング環境から「追加フォント」
（`/app/fonts/`）を開く。App API の一覧は `includeFaces=true` で全 face の
ファミリーとスタイル、判定済みの対象エンジンを返す。変換オプションと
エディターの保存版作成時に選択できる。エディターでは Draft の GET に
`includeFonts=true` を付けて基準版の `fontIds` と判定済みの対応エンジン `fontEngines` を取得する。変更は保存後の
プレビューから適用する。Job 詳細と保存版の変換履歴から登録 ID を確認できる。
他の利用者が共有した書体が無効になった場合、詳細を開けなくても ID は残る。

カタログ、外部からの自動取得は対象外。実機での検索と埋め込みは CI で確認する。

## #531 の設計と実装順

1. **依存検査（1、今回）**。既存の TeX 字句解析、検証済み Source、対象イメージと一致する文書要件一覧、登録の可視範囲、失敗時の診断を使う。要求ごとにファイル、行、命令、名前、候補と根拠を返す。検査で取得や再試行はしない。配布元の検索と自動取得は未実装。
2. **同名の選択（5、今回）**。候補は登録 ID と face 番号で参照し、出所、申告版、SHA-256、内部版、スタイル、公開範囲、ライセンス名を比較する。既存の Job と保存版の関連表に登録 ID を固定する。コレクション内の face は保存した TeX の指定で区別する。版の変更は別の登録・保存版にする。実行時のファイル、face と競合の検査を維持する。
3. **オフライン導入（7、今回）**。下記の単一ファイル形式から管理者の個人用として登録する。取り込みと全体共有は別操作。再配布の可否、出所とライセンス本文は管理者が確認する。署名の検証は未実装。
4. **診断（16、今回の一部）**。原本と参照を調べ、期限切れの仮登録だけを確認後に清掃する。自動復元、キャッシュ再生成、複数 Worker の整合検査は未実装。
5. **署名と SBOM（15、未実装）**。イメージ公開時の成果物一覧、ダイジェスト、署名・検証と来歴の記録を共用する。パック版ごとにマニフェストのハッシュ、SBOM、発行者と検証結果を関連付ける。管理者が信頼する鍵、有効期限、対象と失効情報を照合できない配布物は自動導入しない。
6. **分割と差分（6、未実装）**。プロファイルから構成パック版、依存版、互換性、原本ハッシュへの対応を保持する。変更分だけを取得し、全件を照合してから有効版を切り替える。完全版からも復旧可能にする。OCI などの媒体は計測後に決める。
7. **字形検査（10、未実装）**。文書プローブと PDF 検査を拡張し、エンジン、実行環境、face、文字列ごとに異体字・絵文字・結合列の整形結果と未確認理由を区別する。文字集合だけで描画成功とはしない。
8. **通知（17、未実装）**。更新、利用、障害の監査イベントから対象者、言語、重複抑止キー、送達状態を管理する。個人用の名前や原本を他者に送らない。
9. **自動更新（未実装）**。アプリの更新と切替を優先する。更新中、候補の指名中、状態が不明なときはフォントの更新を始めない。中断時は起動後に記録を照合し、完了、やり直し、取り消しを判断する。通常・セキュリティ更新の判断は #528 に従う。対象、許可、候補版、有効版、Worker ごとの準備状況はイメージと分離する。取得前に配布元、利用・再配布条件、権限、形式、容量を確認する。全 Worker の準備が済むまで旧版を維持し、参照中の原本と公開済み固定イメージを変更しない。

## #531 の操作

各 API の接頭辞は上記と同じ。Web 画面は未実装。

- `POST /fonts/check` は `sourceId`、`entrypoint`、`engine` と任意の `fontIds`、または `projectId` と `revisionId` を受ける。キーには `render:fonts:read` と `render:project:read` が必要。`fonts check <sourceId> --engine xelatex --font <id>`、`fonts check <projectId> <revisionId>`、MCP の `search_fonts` の `check` からも利用できる。
- HTTP の入力または MCP の `search_fonts` の `check` に `"diagnosis":{}` を加えると、HTTP の `diagnosis.items` または MCP の `report.diagnosis.items` に同じ順序で診断結果が返る。`characters` に最大32 UTF-16コード単位の文字列を指定すると、Runtime の書体を一つに絞れる場合に限り、不足と未確認の符号位置を分けて返す。取得、選択、保存版の変更は行わない。
- `items[].candidates` は `candidates` の添字（0 始まり）。`available` は一覧に候補があるという意味で、未選択の登録を自動で使うことはない。`missing` は一覧にない、`ambiguous` は競合、`no_permission` は無効などで利用不可、`unsupported_engine` は非対応、`not_checked` は動的指定や証拠不足を示す。第三者の個人用は検索対象外。選択した ID のうち無効、不可視、欠落、破損などは `unavailable` に返し、`selectionIssues` に ID ごとの理由を示す。登録の対応エンジンは詳細と同じくファイル全体で判定する。実行環境と同名の登録は競合時に停止する。
- UTF-8 のメインファイルから `input`、`include`、`subfile` をたどる。上限は32ファイル、計1 MiB、各ファイル10万トークン、64要求、64候補、登録約1000件。読み取れない参照や上限超過は `truncated` を確認する。条件分岐やマクロを実行しないため未使用の候補も含み得る。通常の一覧再生成から TFM と FD を収録する。旧一覧と復旧専用の走査では未確認になる。
- CLI の `fonts check <sourceId> --diagnosis` と `fonts check <projectId> <revisionId> --diagnosis` は同じ診断を要求する。任意の `--characters "A字"` は1～32 UTF-16コード単位で1回だけ指定する。`--json` では `result.diagnosis.items` を参照する。通常表示では `tex_environment` の案内を標準エラーに出し、応答にある場合だけパッケージ名を示す。
- 失敗時は `fonts check <jobId>`、App の `GET /jobs/{id}/diagnostics`、公開 API の `GET /job-tickets/{jobId}/diagnostics`（`Prefer: diagnostics-fonts`）、MCP の `get_render_diagnostics` で `missingFonts` を確認する。保存したエラーとログ末尾から最大16件を抽出する。ログは信頼できない入力として扱う。
- 以下の管理者操作には `render:fonts:share` と `render:fonts:write` が必要。`POST /fonts/export` に `fontIds` を送り、自分の有効な原本だけを書き出す。`POST /fonts/import` に同じバイト列を送る。CLI は `fonts export pack.bin <id> …` と `fonts import pack.bin`。
- 書き出しは API プロセスごとに同時に2件まで。混雑時は `503 FONT_EXPORT_BUSY` を返す。`Retry-After` の秒数だけ待って再試行する。
- 形式は `application/octet-stream`。先頭は UTF-8 の `JSON.stringify` と同じ空白なし・下記キー順の1行（400 KiB まで）、LF、記載順の原本（1〜16件、合計32 MiB まで）。各原本にバイト数と小文字16進 SHA-256 を付ける。下記は値を省略した例。

```json
{"format":"font-pack-v1","files":[{"filename":"A.ttf","version":"1","licenseName":"OFL","licenseText":"…","size":123,"sha256":"…"}]}
```

パス、リンク、圧縮、余分な項目や末尾データは受け付けない。ハッシュは内容の照合に使い、発行者は認証しない。既存の構造・埋め込み制限・申告・容量検査後に全件を予約し、同期・再検査後に単一トランザクションで公開する。出所は `offline-pack`。途中で停止した場合は未公開のまま期限切れになる。再送は新規登録。

`POST /fonts/diagnose` に `{}` を送る（`fonts diagnose`）。結果の `findings` を確認し、同じ操作に `{"repair":"返されたplanの値"}` を渡す（`fonts diagnose --repair <plan>`）。再検査で結果が変わった場合、または500件を超えた場合は清掃しない。書き込みロック内で期限と参照を再確認し、仮ファイルを取り除いて削除待ちにする。原本の回収はバックアップと連携する既存の清掃に任せる。破損・欠落は同じハッシュのバックアップから復元する。孤立ファイルや壊れた参照は自動変更しない。

## エンジン別の指定と確認

`fonts show <id>` または `GET /fonts/{id}` の `engines` はファイルから判定した候補。
空配列は新規選択不可、項目の欠落は未確認を示す。`ready` は登録完了を示す。
描画可能なエンジンは接続先でも確認する。登録 ID はファイル全体を固定し、
文書では face を選ぶ。次の表は追加フォントの新規指定に適用する。

| 対象 | LuaLaTeX | XeLaTeX | pdfLaTeX | upLaTeX | pLaTeX |
| --- | --- | --- | --- | --- | --- |
| 静的 TTF、OTF（CFF1） | ○ | ○ | × | × | × |
| TTC（静的、CFF1 を含む） | ○ | ○ | × | × | × |
| 可変 TrueType | ○ | × | × | × | × |
| カラー（COLR、CBDT、sbix、SVG） | × | × | × | × | × |
| WOFF、WOFF2、CFF 単体、CFF2、PFB、PFA | 登録不可 | 登録不可 | 登録不可 | 登録不可 | 登録不可 |

条件が混在するコレクションには全 face の制約を適用する。非対応の選択は
受付時に `FONT_ENGINE`（422）で止める。色を失う代替描画は行わない。
登録時に ZIP、TAR（圧縮版を含む）、DEB を展開しない。AFM、TFM、VF、MAP、
ENC、FD、PK、GF、MF はフォント登録の対象外。既存の TeX 環境で管理する。

- LuaLaTeX と XeLaTeX では `--engine lualatex` または `--engine xelatex` と
  `--font <id>` を指定する。例えば `\usepackage{fontspec}` の後に
  `\setmainfont[Ligatures=Common,BoldFont=Bold.ttf]{Regular.ttf}` と書く。
  両方の ID を選ぶ。コレクションの2番目は `\newfontface\second[FontIndex=1]{Pair.ttc}`。
  登録情報の `faces[].index` は0始まり。CFF のコレクションでも同じ指定を使う。
- LuaLaTeX の可変書体は `faces[].axes` のタグと範囲を見て
  `\setmainfont[Renderer=HarfBuzz,RawFeature={axis={wght=700}}]{Axis.ttf}`。
  日本語には `luatexja-fontspec` と `\setmainjfont{HaranoAjiMincho-Regular.otf}`、
  縦組には日本語環境の `ltjtarticle` を使う。XeLaTeX の日本語組版には
  対応する環境で `xeCJK` と `\setCJKmainfont{HaranoAjiMincho-Regular.otf}` を使う。
  OpenType 数式は両エンジンで `unicode-math` と `\setmathfont{latinmodern-math.otf}`。
- pdfLaTeX は `article` と標準の Computer Modern など、TFM とマップがある書体を使う。
  pLaTeX は `\documentclass[dvipdfmx]{jsarticle}`、upLaTeX は
  `\documentclass[uplatex,dvipdfmx]{jsarticle}` を使う。縦組はそれぞれ
  `tarticle`、`utarticle`。日本語の TeX 環境と dvipdfmx のマップが必要。
  この3エンジンには `fontIds` を指定しない。

`math` は MATH、`verticalMetrics` は vhea と vmtx の有無を示す。
字形、言語、置換、軸の反映は実際の文章で確認する。
PDF の品質検査で `font-info` を開き、ページごとに `pdffonts -f 1 -l 1 result.pdf`
などで確認する。サブセットの接頭辞を除いた PostScript 名と `emb` 列の
`yes` を確認する。`sub` と `uni` は別の情報。図の書体も載るので、本文と
数式や縦組の見た目も確認する。

## 許諾と復旧

- 申告前に入手元の版、著作権表示、ライセンス全文、追加条件と例外を保存する。
  サーバー利用、第三者への提供、原本の再配布、改変、PDF 埋め込み・サブセット化、
  SVG の配布、バックアップを用途ごとに確認する。OFL の予約名、NOTICE、
  フォント例外の有無などは入手した版の本文で確認する。不明なら共有・利用を止める。
  `fsType=0` だけで許諾とは判定しない。制限ビットを書き換えない。
- 更新前に原本と DB を同じ世代で暗号化バックアップし、復元試験を行う。
  受付を止めて実行中の Job を完了し、全 Worker と API を同じ版に更新する。
  保存済みデータを書き換える移行は不要。旧登録のメタデータは欠ける場合がある。
  旧登録で色の検査記録がない場合は `engines` を省略し、以前の受付条件を維持する。
  詳細が必要なら許諾を再確認して別の ID で登録し、試し刷り後に新しい保存版で選ぶ。
  以前の保存版と参照中の原本を残す。公開 MCP は更新後に一覧を取り直す。
- 通信が途切れたら一覧と詳細で SHA-256、登録時刻、版を照合する。成功後の
  再送も新しい登録になる。未確定の予約は期限後の清掃を待つ。容量不足では
  不要で参照されていない版だけ削除し、清掃後に再試行する。
- 原本がない、またはハッシュが異なる Worker は運用から外し、同じ DB と
  保存領域を参照しているか調べる。必要なら全サービスを止め、同一世代から
  DB と原本を復元する。[復元手順](../BACKUP_RESTORE.md)に従い、所有者、
  読み取り権限、ハッシュを確認してから各 Worker で同じ保存版を試す。
  失敗時はアプリと DB と保存領域を一緒に戻す。別の版を同じキーに置かない。

## CI の確認範囲

`tests/font-render.test.ts` は通常のテストで形式とエンジンごとの受付を検査する。
renderer-image は PR、main への対象 push、手動実行のすべてで、
一時イメージを使って形式とエンジンの組み合わせを実際に描画する。
追加の小さな試験書体は `tests/fixtures/managed-fonts/generate.py` で作成した
独自の図形（リポジトリと同じ Apache-2.0）。再生成時だけ FontTools 4.57.0 を使う。
既存のスタイル試験は同梱の Liberation Sans と LICENSE_LIBERATION を使う。
日本語・数式・従来エンジンの書体はイメージ内のものを使う。
