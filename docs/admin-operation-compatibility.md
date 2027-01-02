# 管理操作の対応表

管理画面の「設定」でサーバー名とアイコンを変更または標準に戻せます。管理 API は `POST /system/branding` です。設定変更と同じ `admin:system:write` と理由が必要です。ブラウザーでは CSRF を確認します。変更と解除を設定の監査履歴に記録します。プレビューは Web 専用で、管理 CLI にコマンドの追加はありません。

管理画面は PNG、JPEG、WebP の縦横比を保ち、透明な余白を付けて正方形の PNG に変換します。管理 API に直接送る場合は従来どおり 44 KiB 以下の正方形の PNG が必要です。

画像検査中に設定が変わった場合は HTTP 409（`BRANDING_CONFLICT`）を返し、先に保存された設定を維持します。「読み込み直す」で最新の設定と入力した名前を確認できます。必要なら画像を選び直し、操作理由を入力して保存してください。

`n624-latex admin --help` と `sudo n624-latex server config --help --format text` は端末の言語で説明を表示します。対応する18言語以外では英語を使います。管理 CLI の `--json` とサーバー設定の既定の JSON 出力では、コマンド名、項目名、エラーコード、復旧用の ID は従来どおりです。

管理画面の概要とシステム、`n624-latex admin system status --format text` では、Worker と変換開始がともに休止中で待ちがないとき、測定結果の古さだけでは警告しません。開始に必要な空きメモリが変換の上限より小さい場合の注意は、サーバー設定の Web と CUI で確認できます。管理 API と `--json` はすべての `findings` を返します。

管理画面の「設定」と所有者用の「バックアップ」は共通メニューから開きます。システムの資源表では非対応の項目を省き、読み取り失敗は測定値なしと表示します。使用中の署名鍵は独立した項目です。フォントの対象番号とリビジョンはバージョンの詳細で確認できます。空き容量の通知からシステムを開くと、Docker の空き容量が表示されていても、データ保存先の空き容量の測定値がない場合はサーバーでの確認を案内します。通知の基準と変換の開始条件は異なります。

関連Issueは [#381](https://github.com/n624-dev/latex-renderer/issues/381) と [#399](https://github.com/n624-dev/latex-renderer/issues/399) です。

利用者 CLI の `jobs`、`projects`、`source` では、端末で対象 ID を省くと上下キーと Enter で選べます。保存版はプロジェクトを選んでから指定します。数字も使えます。Esc は一つ前のメニューに戻り、Ctrl+C と入力終了は対話を終了します。一覧の権限がない場合は ID を入力します。上下キーで一覧の `>` が移動し、長い一覧はスクロールします。文書名と端末の地域設定に合わせた日時を表示します。今年以外は年を付け、状態が混ざるときだけ状態を表示します。同じページで名前と日時が重なった場合だけ ID の末尾も表示します。削除は対象名と取り消せないことを確認してから実行します。

サーバーの対話確認では見出しと計画を表示し、承認 ID は内部で照合します。復元はバックアップ名の完全一致が必要です。変更後は再確認が必要です。OIDC と公開アドレスの変更・復帰には従来の確認が必要です。標準入力か標準出力が端末以外の場合と JSON を明示した場合は、対象選択も承認の質問も行いません。

管理 CLI の端末と数字メニューでは、ユーザー、利用申請、外部 ID、サービスアカウント、API キー、ジョブ、ソース、通知、TeX 操作履歴、フォント設定、チケット鍵の対象を選べます。`update operation` は履歴一覧がないため引き続き ID が必要です。API キーの作成では用途や個別権限を選べます。状態が混在する場合に状態を表示し、詳細では全件、失効では期限切れを含む未失効のキー、交換では有効なキーを選べます。対話形式でログイン申請を承認する場合も断る場合も一覧と詳細の両方が必要です。ほかの操作で一覧が 403 の場合は ID を入力します。詳細も 403 なら入力した ID を確認して続行し、変更の権限と対象の状態はサーバーが検査します。その他の詳細取得エラーでは中止します。交換すると旧キーは直ちに失効し、新しい値は従来どおり一度だけ表示します。

`system apply-retention` と `backup retention set` は、端末で確認値を省くと計画を表示します。半角小文字の `y` だけで表示した `planHash` または `previewToken` を渡し、変更時は再確認します。サーバーの初回保存上限も同様です。復元は日時とサイズから選び、適用時にファイル名を完全一致で入力します。復元が中断した場合、一覧を取得できなくても設定メニューで `RECOVER` を選び、`RECOVER` と入力して復旧できます。チケット署名鍵の削除では使用中や待機中の鍵を選べません。

所有者は Web アプリ、公開 API、利用者 CLI で、成果物の自動削除後も保存期間内の履歴を確認できます。`jobs list --status expired` で絞り込めます。管理画面、管理 API、管理 CLI のジョブ一覧の表示範囲と権限は従来どおりです。対話選択用に GET /jobs で includeAvailability=true を指定すると、取得できる成果物と PDF の有無をページ単位で返します。

ジョブ詳細の `observedAt` は状態を読み取った時刻です。失敗時の `error_message` は最初のエラーか終了コードを示します。管理画面では、前の TeX 処理の警告を件数付きで別に表示します。`errors.json` には従来どおり全処理の記録が残ります。

同じ操作は、同じ表のどの列からでもできる状態を目指します。どの入口からしかできないかを覚えなくて済むようにするためです。まだ **×** の項目は、各表のあとの「まだ×の項目」に、対応する予定か、対応しない理由を書きます。

| 印  | 意味                                                                                               |
| :-: | -------------------------------------------------------------------------------------------------- |
|  ○  | その入口で操作できます。ロール、権限、サーバーの構成による条件が付くことがあります。               |
|  △  | 設定ファイルに保存されますが、ファイルの編集だけでは反映が揃いません。画面かコマンドで変更します。 |
|  ×  | その入口では操作できません。                                                                       |
|  —  | 設定値ではないため、対象外です。                                                                   |

OTC は元の名前を記録し、TeX で使える `.ttc` の名前で保存します。全形式で保存名の大文字と小文字を区別せず、重複すると一括登録全体を中止します。[取得時の待機とエラー](font-fetch.md#screen-integration)は本人用と全員用で共通です。

[追加フォント](font-manager.md)は利用者の Web 画面（`/app/fonts/`）、API、CLI で管理します。管理画面ではキーの権限を設定できます。Remote MCP と公開 MCP の任意権限 `mcp:fonts:prepare` は本人が接続時に選びます。この同意で管理者や API キーの権限は変わりません。本人用 Web の変換結果、履歴メニュー、保存版の操作メニューと詳細では再変換に固定した版を確認できます。管理者の Job 閲覧権限には追加されません。

| 追加フォント | CLI | App API | 公開 API | Web 画面 | レンダリングキーの権限 |
| --- | --- | --- | --- | --- | --- |
| 一覧・詳細 | ○ | ○ | ○ | ○ | `render:fonts:read`。一覧の件数は `pageSize`（CLI は `--page-size`）。詳細の `engines` と face 情報で形式を確認。Web アプリの一覧は `includeFaces=true` のとき、既知の配布元を `source` に含める |
| 登録・無効化・削除 | ○ | ○ | ○ | ○ | `render:fonts:write`。共有済みの変更は管理者のみ |
| 自分の登録を全員と共有 | ○ | ○ | ○ | ○ | 管理者の `render:fonts:share`。自分の有効な登録を共有すると全員が利用でき、TeX から原本を読める。利用者用 Web の確認画面で全ファイルの利用条件を表示。禁止の記録だけで操作を止めず、管理者が判断 |
| 変換・保存版の書体選択 | ○ | ○ | ○ | ○ | 変換・保存の権限。Web は変換オプションとエディターで指定。Job 詳細と保存版の履歴で確認 |
| 依存関係と候補を確認 | ○ | ○ | ○ | × | `render:fonts:read` と `render:project:read` |
| パック入出力・診断・期限切れ登録の清掃 | ○ | ○ | ○ | × | 管理者の `render:fonts:share` と `render:fonts:write` |

登録詳細の `faces[]` に、ファイル内の版 `version`（不明なら空文字）、読めた `licenseName` と `licenseText`、埋め込み設定の原値 `fsType` を返します。申告内容と区別します。既存の権限と固定済みの選択は変わりません。

Local MCP の任意権限 `render:fonts:prepare` は、新しい描画用キーの発行時に管理 Web、管理 CLI の `api-keys create --scope`、管理 API の `scopes` で明示的に指定できます。既定ではオフです。キー交換は元の権限を維持します。本人用の取得・登録には、配布元の許可と一般利用者の場合は追加の許可も必要です。[必要な権限と変更点](local-font-permissions.md)を参照してください。

管理APIの `GET /jobs/{id}` と利用者Webのジョブ詳細には `engine` と実行時の `runtimeDigest` が含まれます。ジョブ全体の再試行では元のジョブ、保存版の再実行では同じ版の直前の記録と異なる場合に `previousRuntimeDigest` も返します。以前の記録がなければ比較できません。

## 入口の違いと開き方

### 3つのWeb画面

| 画面          | できること                                              | 使う人                       | 開き方                                                                                                                                             |
| ------------- | ------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公開Web       | 文書の変換、Projectと成果物の管理                       | ログインできる利用者         | ブラウザで公開URLを開く。例: `https://latex.example.com/`                                                                                          |
| 管理Web       | ユーザー、APIキー、ジョブ、稼働中の設定、更新の管理     | 管理者とOwner                | ブラウザで公開URLの `/admin/` を開く。例: `https://latex.example.com/admin/`                                                                       |
| Webウィザード | サーバーの初回構築、ログイン方法、HTTPS、ホストの制限値 | サーバーで `sudo` を使える人 | サーバーで `sudo n624-latex server setup --web` を実行し、表示された一回限りのURLを開く。手元のPCから開くときはSSHポート転送を使う。終了時に閉じる |

緊急停止中は公開Webでの変換や閲覧が止まります。管理Webでは停止の解除や監査ログの確認ができます。Webウィザードは、コマンドを実行している間だけサーバー内部で動き、インターネットには公開されません。手順は[サーバー設定ウィザード](public/server-setup.md)にあります。

公開Webと管理Webの一覧・状態の取得では、前回の `ETag` を `If-None-Match` で送ると、変更がないときは本文のない `304` が返ります。自動取得（`X-Background-Refresh: 1`）は、管理Webでのジョブチケット更新時もログインの無操作期限を延ばしません。権限の確認は毎回行います。

手元のPCの接続やAI連携を設定する画面は別にあり、そのPCで `n624-latex setup --gui` を実行して開きます。

### 対話とコマンド

どの表でも、**対話**は端末のメニューや質問に答えて操作する方法、**コマンド**は操作と値を1行で指定する方法です。スクリプトや自動化にはコマンドを使います。操作のしかたは共通で、対象ごとに起動するコマンドと必要な権限が異なります。

| 対象                 | 対話の開き方                                | コマンドの形                           | 必要な権限                              |
| -------------------- | ------------------------------------------- | -------------------------------------- | --------------------------------------- |
| サービスの管理       | `n624-latex admin`                          | `n624-latex admin <操作>`              | 管理APIキー。サーバー以外のPCでも使える |
| サーバーの設定       | `sudo n624-latex server setup --cui`        | `sudo n624-latex server config <操作>` | サーバーの `sudo`                       |
| 障害時のローカル管理 | `sudo n624-latex server setup --cui`         | サーバー上の専用コマンド               | サーバーの `sudo`                       |
| 手元のPCと文書       | `n624-latex menu`、`connection`、`setup` | `n624-latex <操作>`                    | PCの利用者。サーバーの操作にはAPIキー   |

### 設定ファイルと優先順

サーバーの設定ファイルは `/etc/latex-renderer/` にあります。**設定ファイル**の列は、特に書かない限り `renderer.env` のキーです。

| ファイル             | 内容                                    | 直接編集                                                         |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------- |
| `renderer.env`       | 公開URL、ログイン方法、制限値、保持期間 | 表で○のキーだけ編集できる                                        |
| `backup.env`         | バックアップの保存先、外部への送信      | 編集できる。バックアップの空き容量と頻度は `renderer.env` にある |
| `update-manager.env` | Updaterの設定                           | 通常は編集しない                                                 |
| `deployment.env`     | CloudflareのアカウントやTunnelの識別子  | 手動配置で使う。Cloudflare側の準備も必要                         |
| `secrets/`           | パスワード、OIDC、HTTPSの秘密情報       | 編集しない。画面かコマンドで渡す                                 |

稼働中のサーバーでは、次の順に最初に見つかった値を使います。

1. 管理Webまたは `n624-latex admin system config set` による上書き（データベースに保存）。対象は[稼働中に変更できる設定](#稼働中に変更できる設定)だけです。
2. `renderer.env` の値。対話、`server config`、Webウィザードによる変更もここに保存します。
3. 保持期間の設定だけは、専用のキーがなければ `ARTIFACT_RETENTION_HOURS`。
4. 組み込みの既定値。

- 上書きがある間は、`renderer.env` を変えても実効値は変わりません。`n624-latex admin system config reset <key> --reason <理由> --yes` か管理Webの「ホスト既定値に戻す」で解除します。
- Draftプレビューの保持期間は、どの方法で設定しても `ARTIFACT_RETENTION_HOURS`（未設定なら24時間）が上限です。
- systemdの `Environment=` と設定ファイルに同じキーがあれば、設定ファイルが優先です。Updaterは `update-manager.env` より `renderer.env` を優先します。ただし `UPDATE_DEPLOY_USER` は `update-manager.env` に書きます。
- 現在の値と、どこで決まったかは `sudo n624-latex server config list` で確認できます。
- `server config` で `--format text` を指定すると、長期保存の可否と新規プロジェクトの出力モードを設定画面と同じ言語で表示します。`--set` には英語の選択肢を使えます。JSON の値は数値のままです。

直接編集するときは、1行に1つ `KEY=value` の形で書き、同じキーを重複させないでください。保存しただけでは反映されません。その値を使うサービスの再起動が必要です。`server config` は、入力の検査、差分の確認、再起動、失敗時の復旧まで行うため、通常はこちらを使います。

手元のPCの優先順は次のとおりです。

1. `--profile` で選んだ接続先。
2. 環境変数 `LATEX_RENDER_PROFILE` で選んだ接続先。
3. 環境変数 `LATEX_RENDER_API_KEY`。接続先のURLは `LATEX_RENDER_BASE_URL`、`LATEX_RENDER_RENDERER_URL`、`LATEX_RENDER_GATEWAY_URL` の順に使う。
4. `n624-latex connection` で既定にした接続先。

管理コマンドのキーは、環境変数 `LATEX_RENDER_ADMIN_API_KEY` が、`admin auth login` で保存したキーより優先です。

## 管理画面と管理コマンド

外部フォントの取得設定は[管理画面のフォント](/admin/fonts/)と管理 API の `/admin/api/v1/system/font-fetch-policy` で扱います。管理者とオーナーが対象です。管理キーでは読取に `admin:system:read`、保存に `admin:system:write` が必要です。`GET` の `revision` を `expectedRevision` に入れ、取得可否、配布元、一般利用者への許可を一度の `PATCH` で保存します。変更前後を監査ログに残します。競合時は再読込してください。[設定例](../ADMIN_GUIDE.md#external-font-permissions)を参照してください。管理 CLI からの配布元の設定は未提供です。外部取得がオフでも手元のファイルを追加できます。

[フォントの追加](font-fetch.md#browser-handoff)ではブラウザーのログインが必要です。本人用は `private`、全員用は管理者とオーナーだけが `shared` を指定できます。全員用では検査後に `sharing.shareTerms` で各ファイルの利用条件と書体ごとの埋め込み制限を確認し、共有する場合にだけ `confirm: true` を送ります。利用条件だけで共有を止めることはありません。管理キーでは追加できません。

[ブラウザー用の取得API](font-fetch.md#browser-handoff) は Google Fonts、GitHub Releases、Fontsource で `query` とページ内の `index` を受け付けます。ブラウザーの Fontsource は管理者とオーナー専用で、候補の `subset` も指定します。GitHub Releases と Fontsource は従来の識別子指定も使えます。

Debian は信頼情報があっても検索、直接指定、取得設定への指定を 400 で拒否します。保存済みの選択は保持し、読み出しと取得の対象から外します。利用可能な選択が残らなければ取得はオフです。CLI は既存の更新対象を扱い、配布元を選べません。一般利用者が所有するフォントは週次更新の対象外です。

組の一覧では削除を妨げる参照がある場合に `deleteBlocked`、自動更新が稼働していない場合や不明な場合に `automaticReason` を返します。他の利用者の更新設定は開示しません。

ブラウザー用の `GET /app/api/v1/fonts/families` は各組の `automaticActive` を返します。自動更新の稼働対象は `true`、実行されない場合は `false`、他の人の外部フォントなど確認できない場合は `null` です。週次更新は[管理者が許可した配布元と対象ごとの通常更新設定](font-fetch.md#update-authorization)に従います。履歴の `last` は更新対象の所有者だけに返します。管理 CLI と管理 API の設定項目は変わりません。

対話は `n624-latex admin` で開きます。補足のコマンドには `n624-latex admin` を前置します。利用者が自分のデータを扱う操作は、[手元のPCと公開Web](#手元のpcと公開web)の表にあります。

Standalone の管理 Web の「システム」は `GET /admin/api/v1/system/status`（`admin:system:read`）で HTTPS の経路と管理状態を別々に表示します。`system status --json` の `httpsManagement` で方針、更新できない理由、復旧記録の有無を示します。既存の認証済み更新ソケットを通じて更新ヘルパーに読み取り専用の照会を行います。更新中、旧版のヘルパー、設定の不一致などで確認できない場合は `unavailable` です。Cloudflare ではこの項目を返しません。`--format text` でも[サーバー上での確認方法](public/server-setup.md)を案内します。管理 API から HTTPS 設定の変更や復旧はできません。

以前のログイン設定や保管済みの OIDC シークレットへの復帰は、サーバーの root 専用です。記録されない非公開の端末で `sudo n624-latex server auth return` を実行します。OIDC ではエッジのログ設定と公開先の HTTPS ホスト、ポートを確認してから `/login/recovery/` でペアリングし、認証先のアドレスを確認して本人確認に進みます。ペアリングではログインも復帰の承認もできません。[復帰手順](authentication-cutover.md#return-to-a-previous-sign-in-method)を参照してください。

| 操作                                                | 対話 | コマンド | 管理Web | 補足                                                                                                                                                                |
| --------------------------------------------------- | :--: | :------: | :-----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 管理者のログイン・資格情報登録                      |  ○   |    ○     |    ○    | `auth login --api-key-stdin`。Webは設定済みのログイン方式。                                                                                                         |
| 管理者のログアウト・保存した資格情報の削除          |  ○   |    ○     |    ○    | `auth logout`。端末に保存した管理APIキーを削除。Webは操作中のセッションを終了。                                                                                     |
| 自分のフォント更新設定、容量、履歴を確認 | ○ | ○ | △ | [管理画面](/admin/fonts/)では本人が所有する共有フォントの自動更新行に履歴を表示します。対応する行がない本人の履歴は一覧の下に残します。管理者セッションで X-Font-Family-Links: 1 を指定した場合だけ、使用中の共有フォントの代表 ID を sharedFontId で返します。使用量は[本人用フォント](/app/fonts/)で確認します。全項目は `system font-updates`（`GET /system/font-updates`）。予約分を含む使用量と保存済み設定を表示。CLI は対象と対象別の履歴が省略されたとき、それぞれの表示上限を示します。履歴に保存先変更の記録がある場合だけ、取消に中断理由を併記します。回収済みの版は成功履歴の retired が true になり、管理 Web と CLI ではその版に戻せない理由を表示します。旧応答では省略されます。対象ごとの任意項目 retirement の回収設定は互換用の固定値です。管理画面では省き、CLI では固定値と明記します。履歴の省略にかかわらず記録があれば[バックアップの確認](font-retirement-deferral.md)で前回回収を見送った理由と確認日時も表示します。管理画面はブラウザーの時間帯、CLI と API は UTC です。管理 Web は詳細ログの取得時に X-Expected-Admin-Actor で利用者と権限の一致を確認します。サーバー設定の概要画面ではこの API を呼び出しません。 |
| 自分の既存の対象ごとにフォント更新の希望を保存 | ○ | ○ | × | CLI と API で理由を指定して保存。固定バージョンは変更不可。競合時は[再読込後に確認](font-supply-contract.md#b15b22-target-preferences)。 `system set-font-updates <id>`（`PATCH /system/font-updates`）。対象の有効化、通常の週次更新、セキュリティ更新を別々に保存。外部取得分は[ファミリー単位](font-fetch.md#family-selection-and-display)で管理します。保存だけでは更新は始まりません。取得を許可した配布元で対象と通常更新を有効にすると、固定版を除いて週次更新の対象になります。セキュリティ更新の設定だけでは動きません。 |
| 復元後の Fontsource 停止を確認・解除 | ○ | ○ | ○ | 停止中はシステムに理由と[フォント](/admin/fonts/)へのリンクを表示。確認と解除はフォント画面で行います。`system preview-fontsource`（`POST /system/fontsource/preview`）で再検査し、同じ管理者が `system confirm-fontsource --preview-token TOKEN --yes`（`POST /system/fontsource/confirm`）で一度だけ承認。対話 CLI はトークン省略時に再検査し、警告を確認後に適用。 |
| ダッシュボード・稼働状態                            |  ○   |    ○     |    ○    | `system status`。CLIは基礎データを表示。                                                                                                                            |
| ユーザー一覧・検索・ページ送り                      |  ○   |    ○     |    ○    | `users list`。                                                                                                                                                      |
| ユーザーの詳細・登録情報                            |  ○   |    ○     |    ○    | `users get`。Webは一覧に登録情報と操作を表示。                                                                                                                      |
| 利用者別の使用量、上限を確認、変更、解除 | ○ | ○ | ○ | ユーザーの「使用量と上限」、`users get <id>`、`system config set` または `system config reset` に `--user <id>`。 |
| 利用申請を確認・承認・却下 | ○ | ○ | ○ | `users requests list`、`users requests approve`、`users requests decline`。既存ユーザーへの紐付けはOwnerのみ。管理 Web と対話 CLI では名前・メールを確認。対話 CLI で承認する前や断る前に必ず選択した申請の詳細を一覧と照合し、ログイン元のアドレス、ログイン元のID、申請日時を表示。照合できない場合は中止。承認時には新規作成と紐付けを区別し、権限を表示。紐付け先の名前とメールが両方重なる場合だけユーザーIDを併記。非対話 CLI と API は ID を指定。紐付け先の全権限が付与されます。 |
| 利用申請の技術情報 | × | × | ○ | 管理APIの `GET /users/requests/{id}` で個別に確認。端末の一覧には識別子を表示しません。 |
| ユーザーを作成                                      |  ○   |    ○     |    ○    | `users create`。パスワードまたは外部認証。                                                                                                                          |
| ユーザーの表示名・メールアドレスを編集              |  ○   |    ○     |    ○    | `users update`。メールを削除する場合は `--clear-email`。                                                                                                            |
| ユーザーのロールを変更                              |  ○   |    ○     |    ○    | `users update --role`。Owner権限が必要。                                                                                                                            |
| ユーザーのログイン名・パスワードを更新              |  ○   |    ○     |    ○    | `users set-password`。パスワードは標準入力で渡す。                                                                                                                  |
| ユーザーの外部認証の紐付けを解除                    |  ○   |    ○     |    ○    | `users unlink-identity`。                                                                                                                                           |
| ユーザーを無効化・再有効化                          |  ○   |    ○     |    ○    | `users disable`、`users enable`。Ownerの無効化・再有効化にはOwner権限が必要。                                                                                       |
| サービスアカウント一覧・ページ送り                  |  ○   |    ○     |    ○    | `service-accounts list`。                                                                                                                                           |
| サービスアカウントの登録情報                        |  ○   |    ○     |    ○    | `service-accounts get`。Webは一覧に表示。                                                                                                                           |
| サービスアカウントを作成                            |  ○   |    ○     |    ○    | `service-accounts create`。                                                                                                                                         |
| サービスアカウント名・種類を編集                    |  ○   |    ○     |    ○    | `service-accounts update`。                                                                                                                                         |
| サービスアカウントを無効化・再有効化                |  ○   |    ○     |    ○    | `service-accounts disable`、`service-accounts enable`。                                                                                                             |
| サービスアカウントの無効化と全キーの失効を一括実行  |  ○   |    ○     |    ○    | `service-accounts delete`。                                                                                                                                         |
| APIキー一覧・ページ送り                             |  ○   |    ○     |    ○    | `api-keys list`。`--service-account-id` でサービスアカウントのキーに絞り込む。Webはサービスアカウントの詳細と削除確認で全キーを表示・集計。                         |
| APIキーの登録情報・スコープを確認                   |  ○   |    ○     |    ○    | `api-keys get`。                                                                                                                                                    |
| APIキーの発行、スコープ選択                         |  ○   |    ○     |    ○    | `api-keys create`。OwnerのアカウントではOwnerのみ発行可能。APIキーで認証した場合、発行できる管理スコープは呼び出し元キーが持つ管理スコープの範囲内。                                                        |
| APIキーを交換                                     |  ○   |    ○     |    ○    | `api-keys rotate`。OwnerのアカウントではOwnerのみ交換可能。APIキーで認証した場合、管理スコープのキーは呼び出し元キーが持つ管理スコープの範囲内のものに限る。                                                |
| APIキーを失効                                       |  ○   |    ○     |    ○    | `api-keys revoke`。                                                                                                                                                 |
| Job一覧・検索・状態フィルター                       |  ○   |    ○     |    ○    | `jobs list`。                                                                                                                                                       |
| Job詳細と成果物メタデータ                           |  ○   |    ○     |    ○    | `jobs get`。ファイル本体の取得は別の行。                                                                                                                            |
| 実行中Jobの取消                                     |  ○   |    ○     |    ○    | `jobs cancel`。                                                                                                                                                     |
| Job全体の再試行                                     |  ○   |    ○     |    ○    | `jobs retry`。                                                                                                                                                      |
| 管理者としてSVGだけ再試行                           |  ○   |    ○     |    ○    | `jobs retry-svg`。                                                                                                                                                  |
| Jobの個別削除                                       |  ○   |    ○     |    ○    | `jobs delete`。                                                                                                                                                     |
| Jobの一括削除                                       |  ○   |    ○     |    ○    | `jobs bulk-delete` に対象IDを列挙。最終版と別途保存した成果物は削除できません。 |
| 管理者として使える描画先と入力上限を確認            |  ○   |    ○     |    ○    | `jobs render-targets`。緊急停止中は「PDFに変換」の表示と描画先や機能の取得も停止。管理通知、バックアップ、復旧、更新は利用可能。                                                                                                                                             |
| Runtimeで利用できるTeXエンジンと出力形式を確認      |  ○   |    ○     |    ○    | `jobs render-capabilities`。Webの描画画面と同じRuntime検証結果を参照。                                                                                              |
| TeXエンジンを選んで登録済みまたは新規のSourceを描画 |  ○   |    ○     |    ○    | `sources render <id> --engine xelatex`、または `sources create <path> --render --engine xelatex`。省略時はLuaLaTeX。                                                |
| 「PDFに変換」で入力の所有者を選び登録または変換        |  ○   |    ○     |    ○    | `sources create <path> --key <apiKeyId> --yes` で所有者を選んで登録し、`--render` で描画。Webでは「PDFに変換」の「保存先と出力オプション」で指定。                                 |
| 他の利用者の入力ファイルの取得を許可、取り消し | ○ | × | ○ | オーナーのブラウザーセッションとCSRFトークンが必要。利用者と管理用APIキーを別々に指定。初期状態は許可なし。許可できるのは有効な管理者とオーナー。管理用キーの場合は、有効期限内で失効しておらず、その管理者またはオーナーのサービスアカウントが有効であることも必要。オーナーのセッションではキー一覧の `canReviewContentAccess` で操作の有無を、確認時の `canEnable` で許可の可否を判定。「入力ファイルの取得権限」で表示名またはキー名、ID、現在の許可状態を確認。取り消しの確認画面には、選んだ利用者の管理画面または指定したキーで取得できなくなる対象を表示。「許可の条件と制限」で詳細を確認。許可済みならキーの失効後も取り消し可能。取得許可を取り消してもキー自体は失効しない。`POST /content-access` で確認した `version` を変更時に `expectedVersion` として送信。許可後に取り消された場合も古い確認には409を返すため、画面を開き直して再確認。 |
| 理由を記録して入力ZIP、個別ファイルを取得 | ○ | ○ | ○ | `sources download <id> --reason Support --output source.zip`。個別取得は `--file` にZIP内の相対パスを大文字・小文字も含めて正確に指定します。512文字を超えるパスも使えます。 |
| 理由を記録して結果と入力のZIPを取得 | ○ | ○ | ○ | `jobs download <id> --include-source --reason Support --output job.zip`。入力のZIP、成果物、内容の一覧を同梱。成果物だけの取得やチケット発行に入力の取得許可と理由は不要。 |
| 管理者としてPDF・SVG等の個別ファイルを取得          |  ○   |    ○     |    ○    | `jobs download <id> --artifact result.pdf --output result.pdf`。                                                                                                    |
| 管理者として成果物の一括ZIPを取得                   |  ○   |    ○     |    ○    | `jobs download <id> --output artifacts.zip`。                                                                                                                       |
| 管理者としてエラー詳細・描画ログ・PNGを確認         |  ○   |    ○     |    ○    | CLIは `jobs download` でファイルに保存。                                                                                                                            |
| Source一覧・検索・ページ送り                        |  ○   |    ○     |    ○    | `sources list`。                                                                                                                                                    |
| Source詳細・ファイル一覧・関連Job                   |  ○   |    ○     |    ○    | `sources get`。                                                                                                                                                     |
| 既存Sourceから管理者として描画                      |  ○   |    ○     |    ○    | `sources render`。操作を再送する場合は同じ `--idempotency-key` を指定する。                                                                                         |
| 既存Sourceの引き渡し用参照の発行                    |  ○   |    ○     |    ○    | `sources reference`。                                                                                                                                               |
| Sourceを削除                                        |  ○   |    ○     |    ○    | `sources delete`。削除可能なSourceが対象。                                                                                                                          |
| 実効値・設定元・ホスト既定値を表示                  |  ○   |    ○     |    ○    | `system config`。設定キーは下表。                                                                                                                                   |
| 既存の単発成果物、使用済みソースの期限を短縮 | ○ | ○ | ○ | 設定画面、`system plan-retention` と `system apply-retention`（`POST /system/retention`）。全体または `--user` で指定。所有者のデータは所有者のみ変更可能。管理Webでは変更せずに次のページへ進むか、今のページの対象分だけ確定します。 |
| 保持設定の変更・解除の影響を確認                    |  ○   |    ○     |    ○    | `system config preview <key> [value]` (`GET /system/config/preview`)。値を省略すると解除を確認。                                                                    |
| 実効設定を上書き                                    |  ○   |    ○     |    ○    | `system config set`、または管理Webの「編集」。                                                                                                                      |
| 上書きを解除してホスト既定値に戻す                  |  ○   |    ○     |    ○    | `system config reset <key> --reason <reason> --yes`、または管理Webの「ホスト既定値に戻す」。                                                                        |
| 保守モードの確認・開始・終了                        |  ○   |    ○     |    ○    | `maintenance status`、`maintenance enable`、`maintenance disable`。緊急停止（`--mode lockdown`）中も管理者はログイン、監査ログの閲覧、停止の解除が可能。一般の閲覧・転送は停止し、短時間の停止でも実行中のジョブ、プレビュー生成、PDF 検査、文書の動作確認は後処理を確認してから再試行回数を消費せず待ち行列に戻る。                                                                                                 |
| Workerの状態、一時停止、再開 | ○ | ○ | ○ | `worker status`、`worker pause`、`worker resume`。実行中の変換は続き、新しいジョブは再開するまで始まりません。 |
| Workerのジョブ取得を停止 | ○ | ○ | × | `worker drain`、`POST /worker/{action}`（action は drain）。管理画面で停止中の状態を確認し、再開できます。 |
| チケット署名鍵の一覧・失効                          |  ○   |    ○     |    ○    | `ticket-keys list`、`ticket-keys revoke`。管理画面の「システム」では、対象の旧鍵または失効記録がある場合のみ所有者に表示。                                                                                                                          |
| 監査ログの表示・検索                                |  ○   |    ○     |    ○    | `audit list --format text` は管理画面と同じ操作単位で表示。`--outcome` で結果を絞り込む。JSON と API は全記録を保持し、`--result` は保存値に完全一致。`--view operations` で JSON も操作単位になる。所有者向けに返されたバックアップ作成失敗の理由は管理画面と CLI テキストで結果に併記。 |
| 管理通知の一覧、詳細、既読                          |  ○   |    ○     |    ○    | `notifications list`、`notifications list --all`、`notifications get <id>`、`notifications seen <id> --yes`。管理Webの[通知](notifications.md)に未読数と履歴を表示。出力障害中はWorkerの通知を維持。空き容量の警告中は同じ障害の通知を追加しない。バックアップ、フォント通知（一時障害と対象別の7種類）、外部送信の状態はOwnerのみ。管理Webでは送信方法ごとに有効状態と失敗を表示し、送信待ちがあれば無効でも件数を表示。既読は全員で共有し、解決とは別に記録。外部送信の設定とテストは「サーバーの設定」の表を参照。 |
| 定期バックアップの状態、最終検証の表示              |  ○   |    ○     |    ○    | `backup status` と端末メニュー、`GET /backups/status` の省略可能な次回日時（nextRuns）でバックアップ、検証、システム整理の次回日時、予定なし、待機中を確認。                                                                                                                                                   |
| バックアップ作成・検証を要求                        |  ○   |    ○     |    ○    | `backup create`、`backup verify`。                                                                                                                                  |
| バックアップの保持日数・世代数・容量上限の確定      |  ○   |    ○     |    ○    | `backup retention set`、Admin API `POST /backups/retention`、または管理Webの「バックアップを残す期間と量」。確定時と以後のバックアップ成功時に整理。 |
| バックアップの削除候補・容量予算・保持超過の確認    |  ○   |    ○     |    ○    | `backup retention`、Admin API `GET /backups/retention`、または管理Webの「バックアップを残す期間と量」。管理Webでは削除予定を日時で表示し、一覧には作成日時、サイズ、検証済みや次の整理で削除などの状態を表示。 |
| バックアップから本番DBとストレージを復元 | × | × | × | サーバーの root 専用。[サーバーの設定](#サーバーの設定)を参照。 |
| TeX環境の状態・イメージ・言語一覧                   |  ○   |    ○     |    ○    | `tex status`、`tex images`、`tex languages`。署名済み勧告の重要度と修正候補、Debian の固定値を確認できます。                                                                                                                       |
| TeX環境の国設定・解除                               |  ○   |    ○     |    ○    | `tex country set`、`tex country clear`。管理Webでは国名を一覧から選択します。言語の表示順だけが変わり、選択済みの言語は変わりません。 |
| TeX環境のパッケージ、フォント検索                   |  ○   |    ○     |    ○    | `tex packages`、`tex fonts`。                                                                                                                                       |
| TeX環境の適用・ロールバック                         |  ○   |    ○     |    ○    | `tex apply`、`tex rollback`。`tex apply` のイメージには 2026-12-03-r2 のようなリビジョンも指定できます。                                                            |
| TeXイメージの通常・セキュリティ自動更新設定         |  ○   |    ○     |    ○    | `tex policy --normal weekly --security on --reason Maintenance --yes`、`POST /tex-environment/update-policy`。所有者のみ変更できます。                              |
| TeX環境の再検証・整理・一覧更新                     |  ○   |    ○     |    ○    | `tex revalidate`、`tex cleanup`、`tex refresh`。                                                                                                                    |
| TeX環境の操作結果を確認                             |  ○   |    ○     |    ○    | `tex operation`。                                                                                                                                                   |
| TeX環境の操作履歴（理由・結果）を確認               |  ○   |    ○     |    ○    | `tex history`、`GET /tex-environment/operations`。直近50件まで表示します。管理Webの「操作履歴」でも確認できます。                                                   |
| アプリとUpdaterの稼働版・更新候補を確認             |  ○   |    ○     |    ○    | `update status`、`update check`。更新画面と `update status` には、通知のみになった理由と自動適用に戻る条件も表示されます。                                          |
| 更新候補の一覧を更新                                |  ○   |    ○     |    ○    | `update refresh`。所有者は管理Webの「候補の一覧を取り直す」も利用できます。自動更新のときは適用も始まることがあります。「更新を確認」では適用しません。 |
| アプリの更新ポリシーを設定                          |  ○   |    ○     |    ○    | `update policy`。保存すると事前確認後の自動適用への復帰を取り消します。                                                                                             |
| アプリを更新・ロールバック                          |  ○   |    ○     |    ○    | `update apply`、`update rollback`。                                                                                                                                 |
| アプリ更新の操作結果・ログを確認                    |  ○   |    ○     |    ○    | `update operation`。                                                                                                                                                |
| 管理対象Node.jsとCorepackの版・候補・切替結果       |  ○   |    ○     |    ○    | `update status` のツールチェーン情報。適用は対応するAPT更新で自動実行。                                                                                             |

管理画面の概要、ジョブ一覧と詳細では、Web と Remote MCP は利用者の表示名、外部からの変換は使用したキー名、キー名がなければ所有者が一致するサービスアカウント名を表示します。`GET /jobs` と `GET /jobs/{id}` の管理セッションに限り、`job_user_name` と、参照先の利用者が存在しない場合の `job_user_deleted` を返します。通常は外部キー制約で利用者が残ります。ジョブの削除、利用者の無効化、キーの失効では利用者を削除済みとしません。旧応答で利用者を特定できない場合は「不明」と表示します。

所有者のバックアップ状態で `automaticVerification` は作成後に自動検証（`after_backup`）、待機（`waiting`）、サーバーに復号鍵がない（`no_key`）、自動起動が無効（`disabled`）、判定できない（`unknown`）を示します。不明の間は自動で再試行しません。検証の通知はそのままにします。`verificationOutcome` は最新の完成ファイルについて確認できた検証結果（`succeeded`、`failed`）です。どちらも省略できます。鍵を戻した後は次回作成を待たずに未検証分を再判定します。見送りや以前のユニットの失敗を現在の検証失敗とみなしません。検証済みのファイルは `latestVerification.archive` で確認します。検証失敗の通知 `backup_verification_failed` は作成の成否と独立です。手動の再検証コマンドと権限は変わりません。

所有者向けの `GET /backups/status` と未解決の `backup_failed` の一覧・詳細・既読応答に、任意の `backupFailure`（`insufficient_space`、`timeout`、`mismatch`、`key`、`conflict`、`data_growth`（実行中にデータが増えた）、`other`）と `nextBackupAt`（UTC、ミリ秒3桁、末尾 `Z`）を追加。管理Webは待機・実行中も前回の確定失敗を示し、成功後は理由を消します。時刻不明時は省略します。旧応答、`nextRuns`、CLIの操作、利用者に必要な権限は変わりません。ホスト側では `backup request` に限り、[次回日時、作成後の起動設定、検証の終了時刻を読み取れます](independent-updater.md)。

管理Webで保存期限の変更時に `RETENTION_CHANGED` が返ったら、「最新の内容を確認」を押してください。同じ条件とカーソルでそのページを開き直し、入力した理由を引き継ぎます。新しい期限と対象件数を確認してから再度確定します。

パッケージ検索（`tex packages`）では、通常は `.sty` と `.cls` を探します。実行環境の一覧を確認できない場合は、パッケージとフォントの検索に旧一覧を使い、`state: not_checked` を返します。旧一覧のパッケージ検索には、配布名や補助ファイルも含まれる場合があります。

`GET /audit-logs` と `audit list` の JSON では、バックアップ作成の失敗と実行 ID の一致を確認できた場合に限り、完了記録に `backupFailure` が付くことがあります。`data_growth` は「実行中にデータが増えた」を表します。`view=operations` では `completion.backupFailure` に入ります。閲覧できるのは所有者だけです。API キーには `admin:audit:read` と `admin:system:read` の両方が必要です。監査ログの書き出しと従来の記録形式は変わりません。

管理 CLI の各 HTTP 操作は [Admin OpenAPI](../openapi/admin.openapi.yaml) と
[Renderer OpenAPI](../openapi/renderer.openapi.yaml) の `x-admin-cli` に対応します。CLI から使わない Admin API 操作には、その理由を記載しています。
管理画面の「API資料」（`/admin/docs/`）は、ビルド時に管理 API の `x-admin-cli` と `x-admin-docs` からメニュー別の操作表を作ります。ブラウザー用の操作は除き、必要な権限と所有者に限る条件を示します。
`auth login` と `auth logout` はローカルの資格情報だけを保存・削除するコマンドです。

一括削除で保護されたJobを指定すると、最終版には `FINAL_VERSION_PROTECTED`、別途保存した成果物には `OUTPUTS_PROTECTED` が返ります。

### まだ×の項目：管理

| 操作                                  | 対応する予定の列 | 理由・条件                                                                                                 |
| ------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| バックアップから本番DBとストレージを復元 | — | 復元中は管理Webが停止し、ログイン情報も入れ替わるため、管理Webには追加しません。 |

### 管理 Web でのジョブと API キーの操作

- 理由を入力して取得する個別ファイル、入力ZIP、入力を含むジョブZIPは、対応ブラウザーでは保存先を選んで直接書き込みます。非対応の場合は1件32 MiBまでです。大きい場合は対応ブラウザーか、個別に取得を許可された管理キーで上記の `sources download` または `jobs download --include-source` を使ってください。
- 管理 Web と `sources create` は、同じ所有者のZIPを再利用するときに保存先を確認します。原本がない場合やサイズが異なる場合は再利用の対象から外し、ほかに候補がなければ新しいSourceへのアップロードを求めます。
- Source の予約（`POST /api/v1/source-tickets`）を同じ有効な `Idempotency-Key` で再送するとき、サイズまたは SHA-256 を変更すると `409 IDEMPOTENCY_CONFLICT` が返ります。両方が一致する場合の応答は Source の状態によって異なります。
  - 予約が有効で nonce が使用可能なら `200`（`uploadRequired: true`、`uploadTicket` 付き）。その後のアップロード（`PUT`）が成功すると `204` が返ります。
  - アップロード中は `409 IDEMPOTENCY_IN_PROGRESS` が返ります。
  - `ready` で保存済み ZIP のサイズが記録と一致すれば `200`（`uploadRequired: false`）が返ります。
  - `ready` でも保存済み ZIP がないかサイズが記録と異なる場合は `409 SOURCE_NOT_READY` が返ります。新しい `Idempotency-Key` で予約し直してください。
- **ジョブ**では、一覧が自動で更新されても選択が残ります。一括削除では、確認画面に表示されたジョブだけが対象です。
- **PDFに変換**（`/app/`）の既定は「自分」です。管理者は「保存先と出力オプション」でキーを選べます。キーがないときは別タブで発行し、元のタブに戻ると、選んだ文書を残したまま一覧を再取得します。
- キーの発行や交換の結果を確認できない場合、同じ画面からは再送できません。API キーの一覧と監査ログを確認し、発行済みで受け取れなかったキーを失効させてから発行し直します。

### 変換機能の対応表

管理のジョブと入力ファイルからも `/app/` を開きます。`/admin/render` と `/admin/render/` はクエリーを保って 308 で移動します。

| 操作 | 自分 | API キーを指定した管理者 |
| --- | --- | --- |
| ファイルの検査 | 複数の TeX、フォルダー、単一 ZIP に対応。除外ファイルを表示し、不足分を追加可能 | 同じ選択と検査を利用。入力上限はログイン時に取得 |
| 文書の選択 | 候補が複数なら個別選択、全選択、全解除。単一文書は従来の手順 | 同じ。共通の ZIP は一度だけ送信 |
| 出力の設定 | エンジン、SVG、追加フォント、保存先を選択 | 別の所有者には共有フォントだけを選択可能。本人のプロジェクトは送信しない |
| 登録 | 単一アーカイブを変換せずにアップロード可能 | API キーを選んで「入力ファイルを登録」を押すと、その所有者に登録。短期参照も発行可能 |
| 所有者と権限 | 本人のセッションで操作し、結果は本人の履歴と詳細へ | `admin:jobs:write` の検査後にキーを表示。キーの所有者に保存し、管理のジョブ詳細と入力詳細へ |
| 進行と中止 | 同時に最大3件。複数文書は選択した行で進捗と結果を表示。文書名から詳細を開き、未完了分は確認後に中止 | 共通入力の転送中や予約応答の到着後も中止を反映。完了分は保持 |
| 通信が切れた場合 | タブを閉じずに再送。受付済みのジョブは監視だけを再開 | ID があれば監視を再開。応答不明なら同じ本文と冪等性キーで再送。再認証時は本人と役割を確認 |
| 再試行と保存 | 失敗分だけを再試行。成功した PDF をまとめて ZIP に保存（最大 512 MiB） | 同じ。SVG だけが失敗した場合も PDF を保存。個別のプレビュー、ログ、SVG も取得可能 |
| 制限と監査 | 利用者ごとの容量と待ち行列の制限を適用 | 既存の管理 API で所有者の上限を適用し、実行者を監査ログに記録。保守、緊急停止、資源待ちの判定は共通 |

### ブラウザーのセッションと表示設定

- 管理 Web のログアウトは、操作中のブラウザーのセッションを失効させて Cookie を消去します。CLI の `auth logout` は、この端末に保存した管理 API キーを削除します。キー自体は有効なままなので、失効させるには表の `api-keys revoke` を使います。
- 管理 Web の言語選択は、ブラウザーでログイン中のユーザーの Web 表示設定を保存します。管理 CLI の表示言語は端末のロケール設定に従います。
- 再ログイン後は、画面の最新情報をすべて取得するまで確認操作を保留します。対象が変わっていたら、変更内容を確認し直してください。

### 稼働中に変更できる設定

各キーの実効値、設定元（管理者による上書き、ホスト設定、組み込みの既定値）、ホスト既定値は `n624-latex admin system config` と管理Webの[設定](/admin/settings/)に表示されます。稼働状況は[システム](/admin/system/)で、Owner専用のバックアップ操作は[バックアップ](/admin/backups/)で確認できます。設定ファイルの列は、上書きがないときに使うホストの値です。優先順は[設定ファイルと優先順](#設定ファイルと優先順)にあります。ホストに対応する設定がないキーは、組み込みの既定値をホスト既定値として表示します。上書きと解除には管理APIの書き込み権限と理由が必要です。リソース上限の緩和にはOwner権限が必要です。下記の新規Job向け保持設定は管理者が許容範囲内で変更できます。

| 設定キー                                       | 対話 | コマンド | 管理Web | 設定ファイル                                     |
| ---------------------------------------------- | :--: | :------: | :-----: | ------------------------------------------------ |
| `max_queue_length`                             |  ○   |    ○     |    ○    | ○ `MAX_QUEUE_LENGTH`                             |
| `max_user_storage_bytes`                       |  ○   |    ○     |    ○    | ○ `MAX_USER_STORAGE_BYTES`                       |
| `max_user_active_jobs`                         |  ○   |    ○     |    ○    | ×                                                |
| `max_service_account_active_jobs`              |  ○   |    ○     |    ○    | ×                                                |
| `source_orphan_retention_minutes`              |  ○   |    ○     |    ○    | ○ `SOURCE_ORPHAN_RETENTION_MINUTES`              |
| `renderer_memory_psi_limit_percent`            |  ○   |    ○     |    ○    | ○ `RENDERER_MEMORY_PSI_LIMIT_PERCENT`            |
| `renderer_io_psi_limit_percent`                |  ○   |    ○     |    ○    | ○ `RENDERER_IO_PSI_LIMIT_PERCENT`                |
| `resource_shortage_limit_minutes`              |  ○   |    ○     |    ○    | ○ `RESOURCE_SHORTAGE_LIMIT_MINUTES`              |
| `preview_max_dpi`                              |  ○   |    ○     |    ○    | ×                                                |
| `preview_max_edge_pixels`                      |  ○   |    ○     |    ○    | ×                                                |
| `preview_max_pixels`                           |  ○   |    ○     |    ○    | ×                                                |
| `preview_max_variants_per_page`                |  ○   |    ○     |    ○    | ×                                                |
| `preview_max_variants_per_job`                 |  ○   |    ○     |    ○    | ×                                                |
| `artifact_retention_hours`                     |  ○   |    ○     |    ○    | ○ `RENDER_ARTIFACT_RETENTION_HOURS`              |
| `source_retention_hours`                       |  ○   |    ○     |    ○    | ○ `SOURCE_RETENTION_HOURS`                       |
| `project_artifact_retention_hours`             |  ○   |    ○     |    ○    | ○ `PROJECT_ARTIFACT_RETENTION_HOURS`             |
| `preview_retention_hours`                      |  ○   |    ○     |    ○    | ○ `PREVIEW_RETENTION_HOURS`                      |
| `log_retention_hours`                          |  ○   |    ○     |    ○    | ○ `LOG_RETENTION_HOURS`                          |
| `draft_preview_retention_hours`                |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_RETENTION_HOURS`                |
| `draft_preview_keep_generations`               |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_KEEP_GENERATIONS`               |
| `draft_preview_max_retained_bytes_per_project` |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT` |
| `source_history_retention_days` | ○ | ○ | ○ | ○ `SOURCE_HISTORY_RETENTION_DAYS` |
| `audit_log_retention_days` | ○ | ○ | ○ | ○ `AUDIT_LOG_RETENTION_DAYS` |
| `allow_project_artifact_pinning` | ○ | ○ | ○ | ○ `ALLOW_PROJECT_ARTIFACT_PINNING` |
| `project_output_mode` | ○ | ○ | ○ | ○ `PROJECT_OUTPUT_MODE` |
| `job_history_retention_days`                   |  ○   |    ○     |    ○    | ○ `JOB_HISTORY_RETENTION_DAYS`                   |

「PNG の上限」はサイズ指定時の解像度（150～1,200 DPI）、長辺（1～8,192 px）、画素数（1～16,000,000）、1ページのサイズ数（1～8）、1ジョブのサイズ数（1～200）です。各範囲の最大値が既定値です。たとえば `n624-latex admin system config set preview_max_dpi 300 --reason Capacity --yes` で変更できます。生成済みの画像と通常の150 DPIはそのままです。[測定と固定の制限](lazy-previews.md)も参照してください。

管理画面のジョブ詳細では、PNGの予定寸法を表示します。上限を超えると分かった場合は保存を無効にし、計算できればそのページの最大値を示します。ページ寸法の記録がない場合も保存を試せます。

`GET /users/{id}` の `limits` で、保存容量（`max_user_storage_bytes`）と未完了ジョブ数（`max_user_active_jobs`）の使用量、実効値、設定元、サーバーの値を確認できます。`PATCH /system/config` と `POST /system/config/reset` に `userId` と理由を指定します。引き上げ（解除で上がる場合を含む）と Owner の変更は Owner のみ可能です。管理者が指定した上限はサーバーの値を超えません。既存の保存物や受付済みのジョブには影響しません。

管理 CLI の `system config preview`、`set`、`reset` では `--user <id>`、同じ管理 API では `userId` で利用者を指定できます。対象は単発成果物、Source、Project 成果物、通常プレビュー、ログの時間です。利用者別の値にはサーバーの実効値が上限として適用されます。指定を解除するとサーバーの値を継承します。管理 Web の利用者別の上限画面でも変更、解除できます。

`allow_project_artifact_pinning` は管理 Web、管理 CLI、管理 API で全体または利用者に設定できます。CLI では `allow`（既定）または `deny` を指定します。`deny` にすると新しい最終版、個別保存、自動保存を禁止します。受付時または公開時に禁止されているジョブの自動保存は行いません。禁止の解除には Owner 権限が必要です。既存の保存指定は解除されません。`system config preview allow_project_artifact_pinning --json` で現在値と解除後の値を確認できます。

管理画面、管理 CLI、管理 API で `source_history_retention_days` と `audit_log_retention_days` に指定できる値は 1～36500 日です。次の整理から既存の履歴にも適用します。ホストの環境変数（`SOURCE_HISTORY_RETENTION_DAYS`、`AUDIT_LOG_RETENTION_DAYS`）に 36500 日を超える値が設定されている場合、管理設定の上書きを解除すると、その値に戻ります。解除を含む延長は Owner のみ可能です。

新規プロジェクトの `project_output_mode` は `timed`（期限付き）、`final`（最終版のみ、既定）、`individual`（選んだ変換）、`latest`（成功した最新の変換）、`all`（成功した変換すべて）です。管理 API、JSON、環境変数では `deny=0`、`allow=1`、保存方式は順に 1～5 です。全体または利用者別のどちらかで期限なしの保存を禁止すると、既定の方式にかかわらず、その利用者の新規プロジェクトは `timed` で始まります。利用者別の許可で全体の禁止は解除できません。

管理画面で既存データの期限を変更するときは、「変更するデータ」で変換結果か入力ファイルを選び、「適用範囲」で1人の利用者か全員を選びます。確定前に、データの種類と利用者の識別子または「全員」の表示を確認します。利用者別の上限画面では、保存容量と同時変換数だけに使用量を表示します。

管理 API の Source とジョブの `retention` は、期限、設定元、保持理由を示します。参照先の名前と ID は含みません。既存データの整理では、ページごとに確認した変更を適用できる期限を `expiresAt` に示します。保存期限がある項目の `currentRetention` と `proposedRetention` に変更前後の期限と設定元を示します。項目の `reasons` は整理を見送る理由です。

`project_artifact_retention_hours` は新規ジョブの通常期限です。保存方式の変更と一括解除（`release-all`）はプロジェクト所有者が行います。管理設定の対象外です。一括解除でも最終版は保護されます。ほかの保存理由がない成果物はジョブに記録された期限に戻ります。すでに期限が過ぎていれば取得できません。

#### まだ×の項目：稼働中に変更できる設定

設定ファイルが×の2項目は組み込みの既定値だけがあり、変更は上書きで行います。`artifact_retention_hours` に対応するのは、共通の `ARTIFACT_RETENTION_HOURS` ではなく `RENDER_ARTIFACT_RETENTION_HOURS` です。

PSI上限は0より大きく100以下の割合（小数第2位まで）または `off` です。Workerは再起動なしで次の測定から適用します。`off` はどの割合よりも緩い設定として扱うため、設定にはOwner権限が必要です。意味と注意点は [レンダリング資源保護](runtime-resource-and-oauth-recovery.md) を参照してください。

`resource_shortage_limit_minutes` は5〜1440分、または無効を表す0です。既定値は0です。次の受付から再起動なしで適用します。0は最も緩い設定として扱うため、無効化と時間の延長にはOwner権限が必要です。保守モードとは独立しています。

保持設定は再起動なしで新たに受け付けるJobに適用されます。プレビューとログの取得期限はJobの成果物期限が上限です。Draftプレビューの世代数と容量はProject単位で、0は該当する条件の無効化です。

## サーバーの設定

`sudo n624-latex server --help` でセットアップのヘルプを表示します。対話は `sudo n624-latex server setup --cui`、Webウィザードは `sudo n624-latex server setup --web` で開きます。導入済みならトップから設定を1組ずつ変更します。`--ingress` を加えると「ネットワークとHTTPS」を直接開けます。コマンドは、特に書かない限り `sudo n624-latex server config` を使います。専用の選択肢や入力欄がある操作を○とします。

| 操作・設定                                             | 対話 | コマンド | Webウィザード | 設定ファイル                                                                                | 補足                                                                                                                                                  |
| ------------------------------------------------------ | :--: | :------: | :-----------: | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 添付の同時取込数・取得時間とPDFの保管数・検査待ち数・時間を変更 | × | × | × | ○ `renderer.env`、中継は `gateway.env` | [設定名・既定値・範囲](../RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections)。Renderer の設定一覧では参照のみ。変更後に対象サービスを再起動。 |
| 初回の前提条件と空き容量を確認                         |  ○   |    ○     |       ○       | —                                                                                           | `server setup --plan`。対話は初回の準備前に空き容量と必要量を表示。Webウィザードは起動時に再確認。                                                                                                   |
| 初期Ownerの表示名・任意メール・ログイン情報を入力      |  ○   |    ○     |       ○       | ×                                                                                           | コマンドではパスワードとsubjectを標準入力または専用ファイルで渡す。                                                                                   |
| 初回のデプロイ用OSユーザーを指定                       |  ○   |    ○     |       ○       | △ `update-manager.env` の `UPDATE_DEPLOY_USER`                                              | 準備済みの非rootユーザーを選ぶ。                                                                                                                      |
| 初回のNative Password／OIDC／併用を選ぶ                |  ○   |    ○     |       ○       | △ `AUTH_BACKEND`、`AUTH_PASSWORD_ENABLED`、`AUTH_OIDC_ENABLED`                              | 公開方式に応じて認証を選択。                                                                                                                          |
| 初回のOIDC issuer・client IDを指定                     |  ○   |    ○     |       ○       | △ `OIDC_ISSUER`、`OIDC_CLIENT_ID`                                                           | OIDCを有効にした場合に入力。                                                                                                                          |
| 初回のOIDCクライアントシークレットを入力               |  ○   |    ○     |       ○       | △ `secrets/oidc-client-secret`                                                              | 認証がOIDCを使う場合。                                                                                                                                |
| 初回の公開方式と認証をCloudflare Accessに切り替える    |  ○   |    ○     |       ○       | △ `DEPLOYMENT_MODE`、`AUTH_BACKEND`                                                         | Cloudflare側のDNS、Tunnel、Accessの準備は別途必要。                                                                                                   |
| 初回の既存Access設定のissuer・audienceを入力           |  ○   |    ○     |       ○       | △ `CLOUDFLARE_ACCESS_ISSUER`、`CLOUDFLARE_ADMIN_AUDIENCE`、`CLOUDFLARE_REMOTE_MCP_AUDIENCE` | Accessを選択した場合に入力。                                                                                                                          |
| 初回・Ingressの公開範囲を選ぶ                          |  ○   |    ○     |       ○       | △ `INGRESS_ACCESS_SCOPE`                                                                    | Standaloneでマシン内、LAN、インターネットを選択。                                                                                                     |
| 公開URL・待受・許可ネットワークを指定                  |  ○   |    ○     |       ○       | △ `PUBLIC_ORIGIN`、`INGRESS_LISTEN_ADDRESS`、`INGRESS_LAN_NETWORKS`                         | LANインターフェースを選ぶと待受IPと許可ネットワークを入力できる。                                                                                     |
| AkebiのLANインターフェース・ポートを選ぶ               |  ○   |    ○     |       ○       | △ `INGRESS_LISTEN_ADDRESS`、`PUBLIC_ORIGIN`                                                 |                                                                                                                                                       |
| Akebiの共通／カスタム認証局を選ぶ                      |  ○   |    ○     |       ○       | △ `INGRESS_LAN_SERVER_ORIGIN`、`INGRESS_LAN_DOMAIN`、`INGRESS_LAN_ISSUER`                   | 共通の既定値を使用するか、URL・DNSドメイン・発行元IDを指定。                                                                                          |
| AkebiのローカルACME／Keyless・一時フォールバックを選ぶ |  ○   |    ○     |       ○       | △ `INGRESS_LAN_PROVIDER`、`INGRESS_LAN_KEYLESS_FALLBACK`                                    | 必要に応じてCA規約に同意。                                                                                                                            |
| Akebi招待コードを入力                                  |  ○   |    ○     |       ○       | —                                                                                           | 条件に応じて非表示入力。                                                                                                                              |
| 独自HTTPSの証明書・秘密鍵を渡す                        |  ○   |    ○     |       ○       | △ `secrets/https-cert.pem`、`secrets/https-key.pem`                                         | 対話ではPEMファイルを指定。WebはPEM内容を入力。                                                                                                       |
| 初回の準備済みRuntimeイメージを指定                    |  ○   |    ○     |       ○       | △ `RENDERER_IMAGE`                                                                          | 準備済みのローカルイメージを指定。                                                                                                                    |
| 既存Native認証のPassword／OIDC／併用を選ぶ             |  ○   |    ○     |       ○       | △ `AUTH_PASSWORD_ENABLED`、`AUTH_OIDC_ENABLED`                                              | 認証カテゴリで選択。                                                                                                                                  |
| 利用申請を許可 | ○ | ○ | ○ | △ `CLOUDFLARE_ACCESS_REQUESTS_ENABLED`、`OIDC_REQUESTS_ENABLED` | Accessは既定で有効、OIDCは無効。 |
| 既存Native OIDCのissuer・client ID・表示名を変更       |  ○   |    ○     |       ○       | △ `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_DISPLAY_NAME`                                      | OIDCを有効にした場合に入力。                                                                                                                          |
| 既存認証をAccessとNativeの間で切り替える               |  ○   |    ○     |       ○       | △ `AUTH_BACKEND`                                                                            | Cloudflare 上で選択可能。必要に応じて既存Ownerを同じ流れで準備。                                                                                      |
| 初回のOIDC署名アルゴリズムを指定                       |  ○   |    ○     |       ○       | △ `OIDC_ALLOWED_ALGORITHMS`                                                                 | OIDCを有効にした場合にアルゴリズムを選択。                                                                                                            |
| 既存Ownerの認証方法を準備・OIDC秘密を登録              |  ○   |    ○     |       ○       | ×                                                                                           | ウィザードで必要な場合に入力。コマンドは `server auth prepare-owner`。                                                                                |
| 既存OIDCの署名アルゴリズムを変更                       |  ○   |    ○     |       ○       | △ `OIDC_ALLOWED_ALGORITHMS`                                                                 | OIDCを有効にした場合にアルゴリズムを選択。                                                                                                            |
| 保存済みPDFのプレビュー用に以前の描画イメージを残す | ○ | ○ | ○ | ○ `IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES` | `operator.keepPreviewRuntimes` は既定でオン。オフにすると容量を節約できます。元のイメージがなければ未作成のページは現在のイメージで作るため、見た目が変わることがあります。 |
| 既存サーバーのRuntimeビルダーを選択・確認 | ○ | ○ | ○ | ○ `RENDERER_MANAGER_BUILDER` | [事前準備](runtime-builder.md)後に `operator.managerBuilder` を変更。使用中のビルダーは `get activeRuntimeBuilder` で確認。既定はオフ。 |
| 既存サーバーのRuntime制限20項目を変更                  |  ○   |    ○     |       ○       | ○ [次の表](#ホストの制限値)                                                                 | 対話ではカテゴリから変更する項目を選択。                                                                                                              |
| Runtime制限の実効値・設定元を確認                      |  ○   |    ○     |       ○       | —                                                                                           | 上書き解除は管理CLIの `system config reset` または管理Web。                                                                                           |
| 初回・IngressでRuntime制限を個別入力                   |  ○   |    ○     |       ○       | ○ [次の表](#ホストの制限値)                                                                 | 変更する制限を個別に選択。                                                                                                                            |
| バックアップ作業領域と保存先に残す空き容量を変更       |  ○   |    ○     |       ○       | ○ `BACKUP_TEMPORARY_RESERVE_BYTES`、`BACKUP_DESTINATION_RESERVE_BYTES`                      | 3スコープで対応。次回のバックアップから適用。                                                                                                         |
| 対象項目を選んで部分変更                               |  ○   |    ○     |       ○       | —                                                                                           | コマンドは `config schema` と `--set`。                                                                                                               |
| HTTP・Worker・Managerのアイドル設定、稼働モードを変更  |  ○   |    ○     |       ○       | △ `RENDERER_RUNTIME_MODE`、`HTTP_IDLE_*`、`WORKER_IDLE_*`、`MANAGER_IDLE_TIMEOUT_SECONDS`   | 3スコープで対応。Managerの有効化はCompactに連動。                                                                                                     |
| バックアップの実行頻度を設定                           |  ○   |    ○     |       ○       | △ `BACKUP_SCHEDULE`                                                                         | 初回・既存のRuntime設定。毎日、12時間ごと、毎週。コマンドは `--set backupSchedule=PRESET`。                                                           |
| 初回のバックアップ保持期間・世代・容量を確認して有効化 |  ○   |    ○     |       ○       | ×                                                                                           | 最初のバックアップ作成後、候補値と削除予定を確認して確定。コマンドは `server config backup-retention`。既存ポリシーは管理 Web または管理 CLI で変更。 |
| 初回構築後のChatGPT連携をスキップ                      |  ○   |    ×     |       ○       | —                                                                                           | 対話では登録またはスキップを選択。コマンドに案内はない。                                                                                                      |
| ChatGPT連携を登録・エージェント鍵を交換                |  ○   |    ○     |       ○       | —                                                                                           | `server chatgpt --connect`。鍵を交換する場合は `--rotate-agent-key`。Webウィザードは登録後に起動、交換後に再起動。                                                                                 |
| ChatGPT連携の状態を確認・停止・鍵を廃止                |  ○   |    ○     |       ○       | —                                                                                           | `server chatgpt --status`、`--stop`、`--retire-key`。                                                                                                 |
| 適用前に確認・明示的に適用・取消                       |  ○   |    ○     |       ○       | —                                                                                           | 対話の確認は `APPLY`。                                                                                                                                |
| セットアップの状態を確認・中断を復旧                   |  ○   |    ○     |       ○       | —                                                                                           | コマンドは `config status` と `config recover`。対話の復旧は初回・Ingressの `RECOVER`。                                                               |
| サービス・資格情報・Ownerの準備状態をまとめて確認      |  ○   |    ○     |       ○       | —                                                                                           | `config status` の `diagnostics`。サービスは起動しない。                                                                                              |
| 設定の適用・復旧を監査ログに記録                       |  ○   |    ○     |       ○       | —                                                                                           | 既存・Ingressが対象。コマンドは `config apply --reason` で理由を追加。端末で承認 ID を省くと、同じ変更内容を表示し、半角小文字の `y` だけで確定。                                                                                |
| HTTPS リレーの確認、有効化、無効化 | ○ | ○ | ○ | — | `server ai https status`、`enable`、`disable`。JSON 出力は `--json`。変更はプレビュー後に `--approval ID` または端末で `y` を入力して確定。エージェントと同じ鍵を使用。Remote MCP の停止・失敗を確認できた場合は、起動せずに次回起動時の無効化を保存。 |
| 通知の外部送信（Webhook、SMTP）の設定、停止、テスト | ○ | ○ | ○ | — | 導入後に「通知の送信」で設定。Webと対話では送信方法とIDを確認して保存済みの宛先にテスト送信。Webではその送信方法の変更を先に適用。Webと対話では確認中に同じ送信方法の宛先や通知の種類が変わると、設定・停止・テストには再確認が必要。コマンドは `server notifications status`、`set`、`test`、`disable`。[設定手順](notifications.md#外部送信)。 |
| チケット署名鍵の確認・交換・削除 | ○ | ○ | ○ | △ `TICKET_SIGNING_KID` | 既存ホストの `server ticket-keys status`、`rotate`、`remove`。理由は必須。承認 ID または端末で `y` を入力して確定。中断後は `server config recover`。 |
| 定期バックアップの復元内容を確認・承認・中断後に復旧 | ○ | ○ | × | — | 既存ホストのみ。設定の対話メニューまたは `server restore preview` で登録フォントの置換有無と件数も確認。`restoreFonts: false` なら現在のフォントを残します。`apply --approval` で確定。端末で承認 ID を省いた場合はバックアップ名の完全一致が必要。中断後は `recover`。復元後は緊急停止。[復旧手順](public/backups.md)を参照。 |
| アプリ更新による復旧状態を確認                         |  ○   |    ○     |       ○       | —                                                                                           | 別コマンドの `server recovery status`。                                                                                                               |

Webウィザードと端末の対話では、設定変更の成否にかかわらず、監査ログへの記録に失敗すると警告を表示します。適用済みの変更は取り消されません。

### まだ×の項目：サーバーの設定

定期バックアップの復元はサーバーの root 専用です。復元中はサービスが停止するため、Webウィザードには追加しません。
入力がバックアップに含まれない処理中のジョブは、復元用のコピー内でキャンセルされます。下書きプレビューは受付時の入力があれば残ります。

初回構築後の連携案内は対話とWebウィザードでスキップできます。コマンドは案内を出さないため、スキップの操作は不要です。

Ownerのログイン情報とバックアップの保持設定はデータベースに保存します。変更時の検査と監査記録が必要なため、設定ファイルには対応しません。

### ホストの制限値

どの列で変更しても `renderer.env` に保存されます。`maxQueueLength` と `maxUserStorageBytes` だけは、管理者による上書きがあればそちらが優先です。`server config list` と `server config get` は、既定値、ホストの値、上書き、実効値を表示します。

| 設定                                                    | 対話 | コマンド | Webウィザード | 設定ファイル                            |
| ------------------------------------------------------- | :--: | :------: | :-----------: | --------------------------------------- |
| `maxUploadBytes` アップロード容量                       |  ○   |    ○     |       ○       | ○ `MAX_UPLOAD_BYTES`                    |
| `maxExtractedBytes` 展開後の容量                        |  ○   |    ○     |       ○       | ○ `MAX_EXTRACTED_BYTES`                 |
| `maxFileCount` 入力ファイル数                           |  ○   |    ○     |       ○       | ○ `MAX_FILE_COUNT`                      |
| `maxZipEntries` ZIPエントリー数                         |  ○   |    ○     |       ○       | ○ `MAX_ZIP_ENTRIES`                     |
| `maxOutputBytes` 出力容量                               |  ○   |    ○     |       ○       | ○ `MAX_OUTPUT_BYTES`                    |
| `maxOutputFileCount` 出力ファイル数                     |  ○   |    ○     |       ○       | ○ `MAX_OUTPUT_FILE_COUNT`               |
| `maxOutputDirectoryCount` 出力ディレクトリー数          |  ○   |    ○     |       ○       | ○ `MAX_OUTPUT_DIRECTORY_COUNT`          |
| `maxLogBytes` ログ容量                                  |  ○   |    ○     |       ○       | ○ `MAX_LOG_BYTES`                       |
| `maxSvgObjects` SVG個数                                 |  ○   |    ○     |       ○       | ○ `MAX_SVG_OBJECTS`                     |
| `maxSvgBytes` SVG単体容量                               |  ○   |    ○     |       ○       | ○ `MAX_SVG_BYTES`                       |
| `maxSvgTotalBytes` SVG合計容量                          |  ○   |    ○     |       ○       | ○ `MAX_SVG_TOTAL_BYTES`                 |
| `svgConversionTimeoutSeconds` SVG変換時間               |  ○   |    ○     |       ○       | ○ `SVG_CONVERSION_TIMEOUT_SECONDS`      |
| `maxQueueLength` 全体キュー数                           |  ○   |    ○     |       ○       | ○ `MAX_QUEUE_LENGTH`                    |
| `maxUserStorageBytes` ユーザー保存容量                  |  ○   |    ○     |       ○       | ○ `MAX_USER_STORAGE_BYTES`              |
| `minFreeStorageBytes` 最低空きディスク                  |  ○   |    ○     |       ○       | ○ `MIN_FREE_STORAGE_BYTES`              |
| `jobTimeoutSeconds` Jobの制限時間                       |  ○   |    ○     |       ○       | ○ `RENDERER_JOB_TIMEOUT_SECONDS`        |
| `minimumAvailableMemoryBytes` 描画開始時に必要な空きRAM |  ○   |    ○     |       ○       | ○ `RENDERER_MIN_AVAILABLE_MEMORY_BYTES` |
| `maximumMemoryBytes` 描画中のRAM上限                    |  ○   |    ○     |       ○       | ○ `RENDERER_MEMORY_MAX_BYTES`           |
| `maximumSwapBytes` 追加Swap上限                         |  ○   |    ○     |       ○       | ○ `RENDERER_SWAP_MAX_BYTES`             |
| `admissionWaitSeconds` 描画開始条件の待機時間           |  ○   |    ○     |       ○       | ○ `RENDERER_ADMISSION_WAIT_SECONDS`     |

### 障害時のローカル管理

サーバーで `sudo n624-latex server setup --cui` を開き「障害時のローカル管理」を選びます。変更は対象を確認して `APPLY` を入力します。緊急キーの表示は一度だけです。一括失効は変換用を含むすべての外部APIキーが対象です。通常の `n624-latex admin` の権限とは異なります。[復旧手順](public/backups.md)と[ローカル管理の実装](../apps/admin-local/src/recovery.ts)を参照してください。

| 操作                                                 | 対話 | コマンド | 管理Web |
| ---------------------------------------------------- | :--: | :------: | :-----: |
| ローカルの初期登録・Ownerの認証情報を準備            |  ○   |    ○     |    ×    |
| 認証が使えない場合にユーザーを確認・有効化           |  ○   |    ○     |    ×    |
| 緊急用の管理キーを発行・一括失効                     |  ○   |    ○     |    ×    |
| Web・MCPの内部アカウントを診断・復旧し、旧キーを廃止 |  ○   |    ○     |    ×    |
| チケット鍵をローカルで失効                           |  ○   |    ○     |    ×    |

#### まだ×の項目：障害時のローカル管理

5項目とも管理Webには追加しません。ログインできないときや管理Web自体が使えないときの手段で、サーバーのroot権限が必要だからです。

## 手元のPCと公開Web

補足のコマンドには `n624-latex` を前置します。入出力が端末のときは引数なしでも `menu` が開きます。接続先の切り替えはメニューを閉じるまで有効です。Project、保存版、Job、Source はページごとに選ぶか、ID を入力します。最後に選択または作成したものが先頭に出ます。接続先を変えると選択は消えます。

| 操作                                                  | 対話 | コマンド | 公開Web | 補足                                                                                                                                                                   |
| ----------------------------------------------------- | :--: | :------: | :-----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接続先を一覧表示・既定を確認                          |  ○   |    ○     |    ×    | `connection` のメニュー、または `connection list`。                                                                                                                    |
| URLとキーを登録・旧キーを引き継ぐ                     |  ○   |    ○     |    ×    | `connection add`、`connection migrate`。                                                                                                                               |
| 登録済みの接続先のキーを交換                          |  ○   |    ○     |    ×    | 同じ接続名とURLで `connection add`。                                                                                                                                   |
| 既定の接続を変更                                      |  ○   |    ○     |    ×    | `connection use`。                                                                                                                                                     |
| 一度だけ別の接続を指定                                |  ○   |    ○     |    ×    | `--profile`。                                                                                                                                                          |
| 保存した接続をこの端末から削除                        |  ○   |    ○     |    ×    | `connection remove`。                                                                                                                                                  |
| CLIの認証確認・キー登録・解除                         |  ○   |    ○     |    ×    | 対話は接続メニューの一覧・登録・削除。 `auth status`、`login`、`logout`。                                                                                              |
| インストールの状態確認・診断                          |  ○   |    ○     |    ×    | `setup status`、`doctor`。                                                                                                                                             |
| クライアント修復                                      |  ○   |    ○     |    ×    | `setup repair`。パッケージ版の修復にはパッケージマネージャーを使う。 |
| クライアント削除とMCP／Skillの統合 | ○ | ○ | × | インストール画面で対象を確認して確定。管理インストール版は `setup remove` と `setup repair`、WinGet・Homebrew版の連携は `setup integrations`。パッケージの削除はパッケージマネージャーで行う。 |
| ファイルを指定して描画・エンジン・出力を選ぶ          |  ○   |    ○     |    ○    | `main.tex`、エンジン名、`render`。                                                                                                                                     |
| 変換前に不足ファイルを確認・追加 | ○ | ○ | ○ | 端末の対話と公開Webは追加または続行を選択。ローカルの TeX ファイルや `render` では `--check-files` で不足時に停止し、`--add-file 参照先=手元のファイル` で送信用のコピーに追加。 |
| フォルダーまたはZIPを独立したSourceとしてアップロード | ○ | ○ | ○ | `source upload`。公開Webでは「変換せずにアップロード」で登録し、Source ID とファイルを確認。 |
| Projectの一覧・詳細・作成・改名・削除                 |  ○   |    ○     |    ○    | `projects list`、`get`、`create`、`rename`、`delete`。`create` は同じ名前と `--idempotency-key` で24時間以内に再送可。                                                                                                                 |
| 保存版を作成・再描画・関連Jobを確認                   |  ○   |    ○     |    ○    | `projects save`、`render`、`jobs`。                                                                                                                                    |
| 保存版のSource ZIPを取得                              |  ○   |    ○     |    ○    | `projects source`。                                                                                                                                                    |
| Projectの最終版を確認・指定・解除                     |  ○   |    ○     |    ○    | `projects final`、`mark-final`、`unmark-final`。変更前に現在の指定と有効期限への影響を確認。 |
| Projectの保存量とSourceの保持元を確認                 |  ○   |    ○     |    ○    | `projects storage`。公開Webは「保存容量と改訂の整理」で内訳と削除できない理由を表示。参照IDの一覧はCLIまたはApp APIで確認。 |
| 保存容量の変換結果を並べ替え | × | × | ○ | 大きい順（既定）、新しい順、古い順。App API の `GET /app/api/v1/jobs` に `sort=size`、`sort=newest`、`sort=oldest` を指定。省略時は変換履歴。 |
| 保存版の明示的な保護と、選択した保存版の計画・整理    |  ○   |    ○     |    ○    | `projects protect`、`unprotect`、`plan-cleanup`、`cleanup`、`cleanup-status`。対話 CLI は対象を選んで計画を取得し、削除と残存を確認して適用。明示実行には対象 ID、--plan-hash と --yes が必要。整理結果は同じ接続のメニューから選択可能。Webでは選択後に削除内容を確認。 |
| 一時的なSourceの一覧、詳細、期限、ファイル一覧        |  ○   |    ○     |    ○    | `source list`、`source get`。本人の検索は `source list --file-name … --project … --date YYYY-MM-DD`。APIの `date` とCLIの `--date` はUTC。代わりに `createdFrom` 以上 `createdBefore` 未満のUTC日時（CLIは `--created-from` と `--created-before`）を指定可能。公開Webの日付は端末のタイムゾーン。「保存容量」の入力ファイル一覧で作成日時と保存状況を確認。ファイル名で検索すると、一致したパスと、そのページでファイル一覧がなく検索できなかった件数を表示。Sourceの詳細で本人の変換履歴を新しい順に確認。App API は `GET /app/api/v1/jobs?sourceId=…`。 |
| 一時的なSourceの元のZIP・単独ファイルを取得           |  ○   |    ○     |    ○    | `source download`、`--file`。                                                                                                                                          |
| JobのSourceと成果物をまとめて取得                     |  ○   |    ○     |    ○    | `jobs download --include-source` は個別保存。`jobs download --bundle` は `manifest.json` 付きのZIP。Webでも単発Jobと保存版の結果から取得。保存版の原本には `render:project:read` も必要。下書きでは `omitted` に理由と取得方法を記載。HTTP APIは `GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`。              |
| 共有下書きの編集、保存、試し描画                      |  ○   |    ○     |    ○    | `draft show/open/get/put/save/render`。コマンドの `draft show` は `--page-size` と `--cursor` で一覧を分割取得できます。本文はUTF-8テキスト。対話では現在の版を表示して一括反映。試し描画後に状態、結果、エラーを確認。 |
| 共有下書きの自動保存                                  |  ×   |    ×     |    ○    | Webでは設定でエンジンを選び、保存した下書きを自動コンパイルできます。端末では `draft put` で明示的に送信。 |
| 文書条件の確認・編集                                  |  ○   |    ○     |    ○    | `requirements show/edit`。対話では現在の版を表示して使用。環境要件は `requirements check`。 |
| 制作情報の確認と2つのPDFの比較 | ○ | ○ | ○ | 公開Webの制作情報と `jobs manifest` で、保存済みのPDF構造検査の結果（合格、不合格、要確認、検査できず）と理由、省略の有無を表示。キーで理由を読むには `render:pdf:inspect` も必要。検査に失敗してもPDFを開ける場合がある。公開Webは変換詳細で制作情報をJSON保存し、同じProjectのPDFを比較。比較先から現在のPDFへの変更を表示。 App API は `GET /jobs/{id}/manifest` と `POST /pdf-inspections/compare`。`jobs manifest` は `render:read:own`、`jobs compare` は `render:pdf:inspect`。両方のJobの所有権を確認。PDFの埋め込み、サブセットと固定した登録フォントの版を別々に比較。記録がない場合や一部のみの場合は差を判定しない。対話でハッシュを省略すると制作情報から取得。コマンドは各Job IDの直後にPDFのSHA-256が必要。 |
| Projectの成果物の保存方式・個別保存・一括解除 | × | ○ | ○ | `projects retention`、`projects set-retention`。対話時は新しい計画の影響を確認して適用。明示実行では同じ対象と操作に `--plan-hash` を付けて確定。公開Webは所有者が変更内容と即時失効件数を確認して確定。長期保存が禁止されても現在の方式を表示し、期限付き・最終版のみへの変更と保存の解除が可能。保存容量の画面では最終版と別途保存した結果を削除対象から除外。 |
| Projectの新規ジョブまたは既存の1件の保持時間を変更 | × | ○ | ○ | `projects set-retention` の `hours` と `inherit`。公開Webはプロジェクト詳細で新規分、変換詳細で保護されていない1件を対象に、保持時間と即時失効件数を確認して確定。既存の1件は `plan.job` で期限も確認。 |
| Job詳細・取消・個別削除                               |  ○   |    ○     |    ○    | `jobs get`、`cancel`、`delete`。                                                                                                                                       |
| PDF・プレビュー・成果物の取得                         |  ○   |    ○     |    ○    | `jobs download`。                                                                                                                                                      |
| Job履歴の一覧と状態フィルター                         |  ○   |    ○     |    ○    | `jobs list --status failed`。対話は Jobs の一覧から選択。`GET /api/v1/job-tickets/list` は `render:read:own` が必要。単発と期限切れを含み、下書きのプレビューは除外。別の接続の詳細を開く権限は付与されない。保存版ごとは `projects jobs`。 |
| 自分のJobのSVGだけ再試行                              |  ○   |    ○     |    ○    | `jobs retry-svg`。                                                                                                                                                     |
| 実行環境の変更後にPDFとSVGを新規作成                  |  ○   |    ○     |    ○    | Webは `SVG_RUNTIME_CHANGED` のときに、元のPDFを残して再実行できる場合に操作を表示。端末は `jobs retry`。 |
| Job全体を再試行                                       |  ○   |    ○     |    ○    | `jobs retry`。元のSourceが利用可能な終了済みJobが対象。単発変換の成果物が自動削除された後も履歴が残っていれば再試行できます。Webでは所有するJobで描画権限が必要。CLIはJobを所有する有効なレンダーキーと `render:create` 権限が必要。 |
| 実行環境の能力、パッケージ、フォントを確認            |  ○   |    ○     |    ○    | `renderer capabilities`、`renderer packages search/check`、`renderer fonts search/check`。パッケージとクラスの確認は大文字と小文字を区別します。`.sty` と `.cls` で種類を指定できます。候補は `suggestedName` または `suggestedNames`、配布名から判明したファイルは `provides` に返します。確認できない場合は `available: false`、`state: not_checked` です。旧一覧による検索結果にも `state: not_checked` が付きます。検索とフォント名の照合は大文字と小文字を区別しません。 |

### まだ×の項目：手元のPCと公開Web

| 操作                                                                          | 対応する予定の列             | 理由・条件                                                                                  |
| ----------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------- |
| 接続先・キーの登録、変更、削除、一時的な切り替え                              | 対応予定なし                 | 公開Webはそのサイトのセッションを使い、PC側の接続先やCLIの認証情報にアクセスできません。 |
| クライアント削除、MCP／Skillの統合 | 対応予定なし | 公開Webのセッションには手元のランチャー、資格情報や連携設定を変更する権限がありません。 |
| インストールの確認・診断と修復 | 対応予定なし | 公開WebからはPC内の操作ができない。 |
| 共有下書きの自動保存 | 対話、コマンド | 端末では監視するファイルの範囲、競合時の停止と再開、送信の同意を決める必要があります。現在は版を指定して `draft put` で確認後に送信します。 |
| Projectの成果物の保存方式・個別保存・一括解除 | 対話 | コマンドと公開Webで提供。 |
| Projectの新規ジョブまたは既存の1件の保持時間を変更 | 対話 | コマンドと公開Webで提供。 |

## 更新手順

操作、選択肢、利用条件、設定キー、権限が変わる変更では、同じPRで該当行と確認基準を更新します。新設・削除されたコマンドや画面、設定は行も追加・削除します。列の名前は「対話」「コマンド」「設定ファイル」と各Webの名前にそろえます。**×** を **○** に変える場合は、「まだ×の項目」からも外し、対象経路で操作を確認します。

- [管理CLI](../apps/admin-cli/src/index.ts), [管理Webの操作](../apps/admin-web/src/browser/admin/), [Admin API](../apps/admin-api/src/routes/)
- [既存設定CUI](../deploy/scripts/server-setup-cui.mjs), [初回、Ingress CUI](../deploy/scripts/server-setup-initial-cui.mjs), [Webウィザード](../deploy/scripts/server-setup-browser.ts)
- [管理APIの設定キー](../packages/database/src/runtime-settings.ts), [サーバー構成の制限](../packages/server-setup-core/src/runtime-review.mjs)
- [利用者CLI](../apps/cli/src/index.ts), [接続メニュー](../apps/cli/src/connection-menu.ts), [公開Web](../apps/admin-web/src/browser/app.ts)
