# 必要時のPDFプレビュー生成

新しいRuntimeはPDF完成時に150 DPIの1ページ目だけをPNG化します。
残りは既存の `GET .../jobs/:id/previews/page-n.png` で取得できます。
ページ数上限は100で、PDF・SVGの内容、SHA-256、Job状態や保存期限は変えません。
旧Runtimeと既存Jobの一括生成済みPNGもそのまま利用できます。

## 取得と互換性

- Renderer APIの `previewPageCount`、管理APIの `preview_page_count` は、
  検証済みPDFに固定した総ページ数です。`previews` は**生成済み実体だけ**を返し、
  未生成ページのサイズやchecksumは捏造しません。
- Web/Appと管理画面ではページを選択できます。未生成ページの変換はWorkerが行い、
  HTTPプロセスは短時間待つだけです。12秒以内に完成しなければ
  `503 PREVIEW_PENDING` と `Retry-After: 2` を返します。
  Webは回数を制限して再取得し、完了しなければ再試行を案内します。
- Remote MCPは有効な全ページ番号とPDFの総ページ数を返し、
  `get_render_preview`／preview resourceの明示的取得時だけ生成します。
  PDFと照合できるページ数の記録がない場合は、PDFの `pageCount` を `null` とします。
  生成済みPNGは `artifacts` で確認できます。
- CLIの通常ダウンロードとLocal MCPは生成済みPNGだけを保存します。
  Local MCPの `get_render_status` も、判明している場合は `previewPageCount`
  に総ページ数を返します。未確定の場合は省略し、生成済み件数から推測しません。
  `n624-latex jobs download JOB --output <job-output-directory> --preview-page 2 5`、または
  `download_render_artifacts` の `outputDirectory: "<job-output-directory>", previewPages: [2, 5]` で追加要求できます。
  同じJobの保存先を指定し、保存先が不明ならJob専用のディレクトリを使います。
  取得後に実際の成果物メタデータを再読込し、従来のサイズ・SHA-256照合を行います。
- ZIP取得はその時点の生成済み成果物一式です。全ページを暗黙に生成しません。
  旧クライアントでも既存PDFと生成済みPNGは取得できます。

## サイズを指定したPNG

Web・管理画面と API クライアントは、サイズ指定時の生成待ちや混雑時に最長100秒再試行します。待ち時間は2秒、4秒、以降は8秒です。`Retry-After` がこれより長い場合は、全体の制限時間内でその指定に従います。

ページのPNGは `dpi`・`longEdgePx`・`widthPx`・`heightPx` のうち1つを指定して取得できます。
指定なしと `dpi=150` は従来のプレビューと同じ要求で、ファイル・URL・応答も変わりません。
px は表示される向きの辺の長さで、縦横比は保ちます。

| 経路 | 指定方法 |
| --- | --- |
| Renderer・App・管理API | `GET .../jobs/:id/previews/page-n.png?dpi=300` |
| CLI | `jobs download JOB --preview-page 2 --dpi 300`（`--long-edge-px`・`--width-px`・`--height-px`） |
| Local MCP | `download_render_artifacts` の `previewPages` と `dpi` など |
| 直接Remote・公開ゲートウェイ | `get_render_preview` の `page` と `dpi` など |
| Web・管理画面 | 結果画面の「サイズを指定してPNGを保存」 |

- 整数以外、範囲外、複数指定、同じ項目の重複は `PREVIEW_RESOLUTION_INVALID` です。値を丸めたり、
  小さい画像で代用したりしません。
- 生成済みのPNGは `previews/dpi-300/page-2.png` のような名前で、Job情報の `previewVariants`
  （管理APIは `preview_variants`）に実際の画素数と一緒に入ります。従来の `previews` には含めません。
- 新しいTeXコンパイル・Job・Source・Revisionは作りません。PDFから要求されたページだけを変換し、
  PDFのartifact ID・SHA-256・固定Runtimeを要求時、変換時、公開時に照合します。
- 旧サーバーは指定を無視して150 DPIを返します。新しいCLIとLocal MCPはこれを検出し、
  指定サイズとして保存せずに `PREVIEW_UNSUPPORTED` を返します。
- サイズ指定による変換だけならイメージの再ビルドは不要です。ページ寸法の記録には更新版のイメージを使います。必要なツールのない旧Runtimeは
  `PREVIEW_RESOLUTION_UNSUPPORTED` になります。

### 上限

以下は既定値です。管理者は[設定](/admin/settings/)の「PNG の上限」か管理 CLI の `system config` で、解像度（下限150 DPI）、1辺、画素数、ページとJobの保存数（下限各1）を引き下げられます。引き上げと既定値への復帰には緩和時にOwner権限が必要です。メモリとファイルの制限は固定です。保存数は新規受付時、寸法は変換時と公開時にも確認します。通常の150 DPIと保存済みファイルは変更しません。

Jobの `previewLimits`（管理APIは `preview_limits`）が現在の値です。新しいRuntimeは、PDF検査時にページごとのMediaBoxを回転後の向きでポイント単位で記録します。`previewPageSizes`（管理APIは `preview_page_sizes`）の先頭が1ページ目です。指定した辺は整数のまま、計算する辺は整数境界の誤差を除き切り上げます。150 DPIの画像を拡大して推定しません。

Webアプリと管理画面では、予定寸法と警告を別の行に表示します。指定したサイズが上限を超えると分かる場合は「PNGを保存」を無効にし、計算できる場合は選んだ指定方法での最大値を示します。ページ寸法の記録がなく予定寸法を計算できない場合も、範囲内の値で保存を試せます。

| 項目 | 値 |
| --- | ---: |
| 解像度 | 1～1,200 DPI |
| 1辺 | 1～8,192 px |
| 画素数 | 16,000,000 |
| 1ファイル | 10 MiB |
| 変換コンテナ | 256 MiB・swapなし・`pdftoppm` 60秒 |
| 1ページあたりの保存サイズ数 | 8 |
| 1Jobあたりの保存数 | 200 |
| 待機要求（全体／ユーザー） | 24／6（全プレビューの32／8に含む） |

画素数は `pdftoppm` を始める前にページ寸法から計算し、超える場合は `PREVIEW_PIXEL_LIMIT` にします。
メモリ不足は `PREVIEW_MEMORY_LIMIT`、時間切れは `PREVIEW_CONVERSION_TIMEOUT`、ファイルサイズは
`OUTPUT_LIMIT`、保存数は `PREVIEW_VARIANT_LIMIT`、容量不足は従来のユーザー容量のエラーです。

上限を引き下げた後も、同じJobの同じページで指定したサイズのPNGが待機中または変換中なら、サーバーは再登録せずに `pending`（PNG取得の待機時間を超えた場合は `PREVIEW_PENDING`）を返します。新規受付と失敗後の再試行には、その時点の寸法と解像度の上限が適用されます。

保存数には、直近1時間に失敗した要求も含みます。
Jobの出力予算のうち10 MiB（予算が100 MiB未満なら1/10）は、150 DPIのページのために残します。
保存したPNGは通常のプレビューと同じ容量・保存期限・GCの対象です。

上限はPoppler 22.12とA4ページで測ったプロセスの最大メモリ（MiB）から決めました。

| ページ | 300 DPI（870万画素） | 400 DPI（1,550万） | 450 DPI（1,960万） | 600 DPI（3,480万） |
| --- | ---: | ---: | ---: | ---: |
| 文章のみ | 49 | 75 | 91 | 149 |
| 全面画像 | 68 | 113 | 140 | 242 |
| 透明グループ1段 | 77 | 129 | 160 | 277 |
| 透明グループ2段 | 110 | 188 | 235 | 410 |
| 透明グループ3段 | 144 | 248 | 310 | 543 |

コンテナの256 MiBには出力ファイルも含まれるため、複雑なページは画素数の上限内でも
`PREVIEW_MEMORY_LIMIT` になることがあります。

## Editorを開いたままサーバーを更新する場合

バージョン付きのEditorアセットを配信するのは稼働中の1リリースです。
現行ハッシュで取得できるアセットはブラウザーで1年間 `immutable` としてキャッシュできます。
旧ハッシュでサーバーに届いた要求には `404` と `no-store` を返します。
ディスク上の旧リリースはアップデーターの既存の保持・回収規則に従います。

EditorでPDFを読み込めない場合やページの描画に失敗した場合は、同じ結果の該当ページだけをPNGで取得します。
表示に成功すると前のPDF用のWorkerを終了します。原稿と保存済みの表示設定は変わりません。
アセットの `404` を確認した場合は、編集を保存してからページを再読み込みするとPDF表示に戻れることを案内します。

## 排他・容量・復旧

同じページの要求は永続キューで重複を排除します。待機要求は全体32件・ユーザー8件、
HTTP待機はプロセスごと32件に制限します。失敗は60秒以上空けて最大3回まで再試行可能です。
通常JobとPNG変換は同じDB内で排他し、待機している両者を交互に扱います。
PNG変換は256MiB・swapなし・networkなし・read-only PDFの独立コンテナで実行し、
通常の1GiBレンダリング開始条件を下げることはありません。
小変換でも空きメモリ384MiBと既存のmemory/IO pressure検査が必要です。

1ページにつき最大10MiBかつJobの残り出力予算までをユーザー容量へ予約します。
単一ファイルにはカーネルのfile-size上限も適用します。
作業前にはOSの最低空きに加え、PNG・変換ログ・コピーの3倍とmetadata余裕も確認します。
公開は停止確認・PNG形式/SHA検証後の独立した不変世代をDBへ原子的に登録します。
予約は実際のPNGサイズへ置き換え、PDFと他ページを上書きしません。

タイムアウト／Worker停止時は、lease切れだけで次の変換を開始しません。
旧publisherをfenceし、正確な名前のコンテナ停止を確認してから未公開データを回収します。
Dockerの状態が不明なら、実行中状態と容量予約を残して新規I/Oを止めます。
期限切れ・削除要求のPDFは新規変換できず、処理中も再確認します。
GCは実行中の変換と転送leaseを保護し、Job保存期限後に関連キューも回収します。
既定では、PDFが実際に回収されるまで、そのPDFに記録されたRuntimeを保護します。
`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false` にすると、自動整理と手動整理で保存済みのPDFだけが参照する旧Runtimeを削除できます。
実行中の変換に使うRuntimeは引き続き保護します。元のRuntimeが削除されたことを確認できた場合だけ、未作成のページを現在のRuntimeで作成します。
整理側は削除前の最終確認から削除完了までDBのあるディレクトリを排他ロックします。
この間に旧Runtimeを使う要求を受け取ったWorkerは、試行回数を消費せずに要求をキューへ戻します。
Dockerの接続障害では切り替えません。保存したPDFと作成済みのページは変わりません。
更新時も旧Runtimeを即時削除せず、参照を再確認するImage Managerの整理へ委譲します。
参照DBを読み取れない場合は、保護なしとは扱わずイメージ削除を中止します。

## 検証と計測

通常の自動テストは小さなPNG/PDF fixtureで認可、競合、checksum、容量予約、
ENOSPC注入、停止不明、fencing、再起動後回収、PDF・期限不変を検証します。
fixtureの変換成功は実TeXや本番での性能合格とは区別します。

`renderer-image` の `io_benchmark: true` では使い捨てRunner上の
1/10/50/100ページ・PDF/PDF+SVGを比較します。同一PDFで従来の全ページ変換も実行し、
初回と任意ページのPNGをバイト比較します。CPU・時間・メモリ高水位・出力量を記録します。
比較結果が確認されるまでは、一定の高速化率や本番検証完了を主張しません。
詳細は [I/O計測](renderer-io-performance.md) を参照してください。
