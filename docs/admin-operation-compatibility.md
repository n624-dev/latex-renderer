# 管理操作の対応表

関連Issueは [#381](https://github.com/n624-dev/latex-renderer/issues/381) と [#399](https://github.com/n624-dev/latex-renderer/issues/399) です。

Webアプリの変換履歴では、所有者が保存期限の切れた変換を記録の保存期間中に確認できます。管理画面、管理API、管理CLIのジョブ一覧の表示範囲と権限は従来どおりです。

同じ操作は、同じ表のどの列からでもできる状態を目指します。どの入口からしかできないかを覚えなくて済むようにするためです。まだ **×** の項目は、各表のあとの「まだ×の項目」に、対応する予定か、対応しない理由を書きます。

| 印  | 意味                                                                                               |
| :-: | -------------------------------------------------------------------------------------------------- |
|  ○  | その入口で操作できます。ロール、権限、サーバーの構成による条件が付くことがあります。               |
|  △  | 設定ファイルに保存されますが、ファイルの編集だけでは反映が揃いません。画面かコマンドで変更します。 |
|  ×  | その入口では操作できません。                                                                       |
|  —  | 設定値ではないため、対象外です。                                                                   |

[追加フォント](font-manager.md)は利用者の API と CLI で管理します。管理画面ではキーの権限を設定できます。フォントの画面は #616 で対応します。

| 追加フォント | CLI | App API | 公開 API | Web 画面 | レンダリングキーの権限 |
| --- | --- | --- | --- | --- | --- |
| 一覧・詳細 | ○ | ○ | ○ | × | `render:fonts:read`。一覧の件数は `pageSize`（CLI は `--page-size`）。詳細の `engines` と face 情報で形式を確認 |
| 登録・無効化・削除 | ○ | ○ | ○ | × | `render:fonts:write`。共有済みの変更は管理者のみ |
| 自分の登録を全員と共有 | ○ | ○ | ○ | × | 管理者の `render:fonts:share` |
| 依存関係と候補を確認 | ○ | ○ | ○ | × | `render:fonts:read` と `render:project:read` |
| パック入出力・診断・期限切れ登録の清掃 | ○ | ○ | ○ | × | 管理者の `render:fonts:share` と `render:fonts:write` |

管理APIの `GET /jobs/{id}` と利用者Webのジョブ詳細には `engine` と実行時の `runtimeDigest` が含まれます。ジョブ全体の再試行では元のジョブ、保存版の再実行では同じ版の直前の記録と異なる場合に `previousRuntimeDigest` も返します。以前の記録がなければ比較できません。

## 入口の違いと開き方

### 3つのWeb画面

| 画面          | できること                                              | 使う人                       | 開き方                                                                                                                                             |
| ------------- | ------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公開Web       | 文書の変換、Projectと成果物の管理                       | ログインできる利用者         | ブラウザで公開URLを開く。例: `https://latex.example.com/`                                                                                          |
| 管理Web       | ユーザー、APIキー、ジョブ、稼働中の設定、更新の管理     | 管理者とOwner                | ブラウザで公開URLの `/admin/` を開く。例: `https://latex.example.com/admin/`                                                                       |
| Webウィザード | サーバーの初回構築、ログイン方法、HTTPS、ホストの制限値 | サーバーで `sudo` を使える人 | サーバーで `sudo n624-latex server setup --web` を実行し、表示された一回限りのURLを開く。手元のPCから開くときはSSHポート転送を使う。終了時に閉じる |

公開Webと管理Webは常に開けます。Webウィザードは、コマンドを実行している間だけサーバー内部で動き、インターネットには公開されません。手順は[サーバー設定ウィザード](public/server-setup.md)にあります。

公開Webと管理Webの一覧・状態の取得では、前回の `ETag` を `If-None-Match` で送ると、変更がないときは本文のない `304` が返ります。自動取得（`X-Background-Refresh: 1`）はログインの無操作期限を延ばしません。権限の確認は毎回行います。

手元のPCの接続やAI連携を設定する画面は別にあり、そのPCで `n624-latex setup --gui` を実行して開きます。

### 対話とコマンド

どの表でも、**対話**は端末のメニューや質問に答えて操作する方法、**コマンド**は操作と値を1行で指定する方法です。スクリプトや自動化にはコマンドを使います。操作のしかたは共通で、対象ごとに起動するコマンドと必要な権限が異なります。

| 対象                 | 対話の開き方                                | コマンドの形                           | 必要な権限                              |
| -------------------- | ------------------------------------------- | -------------------------------------- | --------------------------------------- |
| サービスの管理       | `n624-latex admin`                          | `n624-latex admin <操作>`              | 管理APIキー。サーバー以外のPCでも使える |
| サーバーの設定       | `sudo n624-latex server setup --cui`        | `sudo n624-latex server config <操作>` | サーバーの `sudo`                       |
| 障害時のローカル管理 | なし                                        | サーバー上の専用コマンド               | サーバーの `sudo`                       |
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

直接編集するときは、1行に1つ `KEY=value` の形で書き、同じキーを重複させないでください。保存しただけでは反映されません。その値を使うサービスの再起動が必要です。`server config` は、入力の検査、差分の確認、再起動、失敗時の復旧まで行うため、通常はこちらを使います。

手元のPCの優先順は次のとおりです。

1. `--profile` で選んだ接続先。
2. 環境変数 `LATEX_RENDER_PROFILE` で選んだ接続先。
3. 環境変数 `LATEX_RENDER_API_KEY`。接続先のURLは `LATEX_RENDER_BASE_URL`、`LATEX_RENDER_RENDERER_URL`、`LATEX_RENDER_GATEWAY_URL` の順に使う。
4. `n624-latex connection` で既定にした接続先。

管理コマンドのキーは、環境変数 `LATEX_RENDER_ADMIN_API_KEY` が、`admin auth login` で保存したキーより優先です。

## 管理画面と管理コマンド

対話は `n624-latex admin` で開きます。補足のコマンドには `n624-latex admin` を前置します。利用者が自分のデータを扱う操作は、[手元のPCと公開Web](#手元のpcと公開web)の表にあります。

| 操作                                                | 対話 | コマンド | 管理Web | 補足                                                                                                                                                                |
| --------------------------------------------------- | :--: | :------: | :-----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 管理者のログイン・資格情報登録                      |  ○   |    ○     |    ○    | `auth login --api-key-stdin`。Webは設定済みのログイン方式。                                                                                                         |
| 管理者のログアウト・保存した資格情報の削除          |  ○   |    ○     |    ○    | `auth logout`。端末に保存した管理APIキーを削除。Webは操作中のセッションを終了。                                                                                     |
| ダッシュボード・稼働状態                            |  ○   |    ○     |    ○    | `system status`。CLIは基礎データを表示。                                                                                                                            |
| ユーザー一覧・検索・ページ送り                      |  ○   |    ○     |    ○    | `users list`。                                                                                                                                                      |
| ユーザーの詳細・登録情報                            |  ○   |    ○     |    ○    | `users get`。Webは一覧に登録情報と操作を表示。                                                                                                                      |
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
| APIキーの発行・スコープ選択                         |  ○   |    ○     |    ○    | `api-keys create`。APIキーで認証した場合、発行できる管理スコープは呼び出し元キーが持つ管理スコープの範囲内。                                                        |
| APIキーをローテーション                             |  ○   |    ○     |    ○    | `api-keys rotate`。APIキーで認証した場合、管理スコープのキーは呼び出し元キーが持つ管理スコープの範囲内のものに限る。                                                |
| APIキーを失効                                       |  ○   |    ○     |    ○    | `api-keys revoke`。                                                                                                                                                 |
| Job一覧・検索・状態フィルター                       |  ○   |    ○     |    ○    | `jobs list`。                                                                                                                                                       |
| Job詳細と成果物メタデータ                           |  ○   |    ○     |    ○    | `jobs get`。ファイル本体の取得は別の行。                                                                                                                            |
| 実行中Jobの取消                                     |  ○   |    ○     |    ○    | `jobs cancel`。                                                                                                                                                     |
| Job全体の再試行                                     |  ○   |    ○     |    ○    | `jobs retry`。                                                                                                                                                      |
| SVGだけ再試行                                       |  ○   |    ○     |    ○    | `jobs retry-svg`。                                                                                                                                                  |
| Jobの個別削除                                       |  ○   |    ○     |    ○    | `jobs delete`。                                                                                                                                                     |
| Jobの一括削除                                       |  ○   |    ○     |    ○    | `jobs bulk-delete` に対象IDを列挙。                                                                                                                                 |
| 管理者として使える描画先と入力上限を確認            |  ○   |    ○     |    ○    | `jobs render-targets`。                                                                                                                                             |
| Runtimeで利用できるTeXエンジンと出力形式を確認      |  ○   |    ○     |    ○    | `jobs render-capabilities`。Webの描画画面と同じRuntime検証結果を参照。                                                                                              |
| TeXエンジンを選んで登録済みまたは新規のSourceを描画 |  ○   |    ○     |    ○    | `sources render <id> --engine xelatex`、または `sources create <path> --render --engine xelatex`。省略時はLuaLaTeX。                                                |
| 管理画面から入力を登録して描画・描画先を選ぶ        |  ○   |    ○     |    ○    | `sources create <path> --key <apiKeyId> --yes` で所有者を選んで登録し、`--render` で描画。Webではジョブまたは入力ファイルから操作。                                 |
| 管理者としてPDF・SVG等の個別ファイルを取得          |  ○   |    ○     |    ○    | `jobs download <id> --artifact result.pdf --output result.pdf`。                                                                                                    |
| 管理者として成果物の一括ZIPを取得                   |  ○   |    ○     |    ○    | `jobs download <id> --output artifacts.zip`。                                                                                                                       |
| 管理者としてエラー詳細・描画ログ・PNGを確認         |  ○   |    ○     |    ○    | CLIは `jobs download` でファイルに保存。                                                                                                                            |
| Source一覧・検索・ページ送り                        |  ○   |    ○     |    ○    | `sources list`。                                                                                                                                                    |
| Source詳細・ファイル一覧・関連Job                   |  ○   |    ○     |    ○    | `sources get`。                                                                                                                                                     |
| 既存Sourceから管理者として描画                      |  ○   |    ○     |    ○    | `sources render`。操作を再送する場合は同じ `--idempotency-key` を指定する。                                                                                         |
| 既存Sourceの引き渡し用参照の発行                    |  ○   |    ○     |    ○    | `sources reference`。                                                                                                                                               |
| Sourceを削除                                        |  ○   |    ○     |    ○    | `sources delete`。削除可能なSourceが対象。                                                                                                                          |
| 実効値・設定元・ホスト既定値を表示                  |  ○   |    ○     |    ○    | `system config`。設定キーは下表。                                                                                                                                   |
| 保持設定の変更・解除の影響を確認                    |  ○   |    ○     |    ○    | `system config preview <key> [value]` (`GET /system/config/preview`)。値を省略すると解除を確認。                                                                    |
| 実効設定を上書き                                    |  ○   |    ○     |    ○    | `system config set`、または管理Webの「編集」。                                                                                                                      |
| 上書きを解除してホスト既定値に戻す                  |  ○   |    ○     |    ○    | `system config reset <key> --reason <reason> --yes`、または管理Webの「ホスト既定値に戻す」。                                                                        |
| 保守モードの確認・開始・終了                        |  ○   |    ○     |    ○    | `maintenance status`、`maintenance enable`、`maintenance disable`。緊急停止（`--mode lockdown`）中も管理者はログイン、監査ログの閲覧、停止の解除が可能。一般の閲覧・転送は停止し、短時間の停止でも実行中のジョブ、プレビュー生成、PDF 検査、文書の動作確認は後処理を確認してから再試行回数を消費せず待ち行列に戻る。                                                                                                 |
| Workerの状態・pause・resume・drain                  |  ○   |    ○     |    ○    | `worker status`、`worker pause`、`worker resume`、`worker drain`。                                                                                                  |
| チケット署名鍵の一覧・失効                          |  ○   |    ○     |    ○    | `ticket-keys list`、`ticket-keys revoke`。                                                                                                                          |
| 監査ログの表示・検索                                |  ○   |    ○     |    ○    | `audit list`。両方で絞り込み・ページ送りが可能。                                                                                                                    |
| 管理通知の一覧・詳細・既読                          |  ○   |    ○     |    ×    | `notifications list`、`notifications list --all`、`notifications get <id>`、`notifications seen <id> --yes`。バックアップはOwnerのみ。既読は全員で共有。 |
| 定期バックアップの状態・最終検証の表示              |  ○   |    ○     |    ○    | `backup status`。                                                                                                                                                   |
| バックアップ作成・検証を要求                        |  ○   |    ○     |    ○    | `backup create`、`backup verify`。                                                                                                                                  |
| バックアップの保持日数・世代数・容量上限の確定      |  ○   |    ○     |    ○    | `backup retention set`、Admin API `POST /backups/retention`、または管理Webの「バックアップ保持」。確定時にローカルのバックアップを整理。                            |
| バックアップの削除候補・容量予算・保持超過の確認    |  ○   |    ○     |    ○    | `backup retention`、Admin API `GET /backups/retention`、または管理Webの「バックアップ保持」。実行頻度、空き容量、最新のローカルバックアップ、前回の整理結果も表示。 |
| バックアップから本番DBを復元                        |  ×   |    ×     |    ×    | 権限を持つ運用者向けの[復旧手順](public/backups.md)を使用。                                                                                                         |
| TeX環境の状態・イメージ・言語一覧                   |  ○   |    ○     |    ○    | `tex status`、`tex images`、`tex languages`。                                                                                                                       |
| TeX環境の国設定・解除                               |  ○   |    ○     |    ○    | `tex country set`、`tex country clear`。                                                                                                                            |
| TeX環境のパッケージ・フォント検索                   |  ○   |    ○     |    ○    | `tex packages`、`tex fonts`。                                                                                                                                       |
| TeX環境の適用・ロールバック                         |  ○   |    ○     |    ○    | `tex apply`、`tex rollback`。`tex apply` のイメージには 2026-12-03-r2 のようなリビジョンも指定できます。                                                            |
| TeXイメージの通常・セキュリティ自動更新設定         |  ○   |    ○     |    ○    | `tex policy --normal weekly --security on --reason Maintenance --yes`、`POST /tex-environment/update-policy`。所有者のみ変更できます。                              |
| TeX環境の再検証・整理・一覧更新                     |  ○   |    ○     |    ○    | `tex revalidate`、`tex cleanup`、`tex refresh`。                                                                                                                    |
| TeX環境の操作結果を確認                             |  ○   |    ○     |    ○    | `tex operation`。                                                                                                                                                   |
| TeX環境の操作履歴（理由・結果）を確認               |  ×   |    ○     |    ○    | `tex history`、`GET /tex-environment/operations`。直近50件まで表示します。管理Webには直近の操作だけを表示します。                                                   |
| アプリとUpdaterの稼働版・更新候補を確認             |  ○   |    ○     |    ○    | `update status`、`update check`。更新画面と `update status` には、通知のみになった理由と自動適用に戻る条件も表示されます。                                          |
| 更新候補の一覧を更新                                |  ○   |    ○     |    ○    | `update refresh`。所有者は管理Webの「候補の一覧を取り直す…」も利用できます。自動更新のときは適用も始まることがあります。「更新を確認」では適用しません。 |
| アプリの更新ポリシーを設定                          |  ○   |    ○     |    ○    | `update policy`。保存すると事前確認後の自動適用への復帰を取り消します。                                                                                             |
| アプリを更新・ロールバック                          |  ○   |    ○     |    ○    | `update apply`、`update rollback`。                                                                                                                                 |
| アプリ更新の操作結果・ログを確認                    |  ○   |    ○     |    ○    | `update operation`。                                                                                                                                                |
| 管理対象Node.jsとCorepackの版・候補・切替結果       |  ○   |    ○     |    ○    | `update status` のツールチェーン情報。適用は対応するAPT更新で自動実行。                                                                                             |

管理 CLI の各 HTTP 操作は [Admin OpenAPI](../openapi/admin.openapi.yaml) と
[Renderer OpenAPI](../openapi/renderer.openapi.yaml) の `x-admin-cli` に対応します。CLI から使わない Admin API 操作には、その理由を記載しています。
`auth login` と `auth logout` はローカルの資格情報だけを保存・削除するコマンドです。

### まだ×の項目：管理

管理通知は管理Webの改修（#616）に向けて[一覧・詳細・既読のAPI](notifications.md)を用意しています。

| 操作                                  | 対応する予定の列 | 理由・条件                                                                                                 |
| ------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| TeX環境の操作履歴（理由・結果）を確認 | 対話             | —                                                                                                          |
| バックアップから本番DBを復元          | 対話、コマンド   | 今は手順書に沿って行う。復元中は管理Web自体が止まり、ログイン情報も入れ替わるため、管理Webには追加しない。 |

### 管理 Web でのジョブと API キーの操作

- **ジョブ**では、一覧が自動で更新されても選択が残ります。一括削除では、確認画面に表示されたジョブだけが対象です。
- **一括変換**で使えるキーがない場合は、別のタブで **APIキー** を開いて発行できます。元のタブに戻ると、選んだ文書を残したまま、使えるキーの一覧だけを取り直します。
- キーの発行やローテーションの結果を確認できない場合、同じ画面からは再送できません。API キーの一覧と監査ログを確認し、発行済みで受け取れなかったキーを失効させてから発行し直します。

### ブラウザーのセッションと表示設定

- 管理 Web のログアウトは、操作中のブラウザーのセッションを失効させて Cookie を消去します。CLI の `auth logout` は、この端末に保存した管理 API キーを削除します。キー自体は有効なままなので、失効させるには表の `api-keys revoke` を使います。
- 管理 Web の言語選択は、ブラウザーでログイン中のユーザーの Web 表示設定を保存します。管理 CLI の表示言語は端末のロケール設定に従います。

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
| `artifact_retention_hours`                     |  ○   |    ○     |    ○    | ○ `RENDER_ARTIFACT_RETENTION_HOURS`              |
| `source_retention_hours`                       |  ○   |    ○     |    ○    | ○ `SOURCE_RETENTION_HOURS`                       |
| `project_artifact_retention_hours`             |  ○   |    ○     |    ○    | ○ `PROJECT_ARTIFACT_RETENTION_HOURS`             |
| `preview_retention_hours`                      |  ○   |    ○     |    ○    | ○ `PREVIEW_RETENTION_HOURS`                      |
| `log_retention_hours`                          |  ○   |    ○     |    ○    | ○ `LOG_RETENTION_HOURS`                          |
| `draft_preview_retention_hours`                |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_RETENTION_HOURS`                |
| `draft_preview_keep_generations`               |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_KEEP_GENERATIONS`               |
| `draft_preview_max_retained_bytes_per_project` |  ○   |    ○     |    ○    | ○ `DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT` |
| `job_history_retention_days`                   |  ○   |    ○     |    ○    | ○ `JOB_HISTORY_RETENTION_DAYS`                   |

管理 CLI の `system config preview`、`set`、`reset` では `--user <id>`、同じ管理 API では `userId` で利用者を指定できます。対象は単発成果物・Source・Project 成果物・通常プレビュー・ログの時間です。利用者別の値にはサーバーの実効値が上限として適用されます。指定を解除するとサーバーの値を継承します。利用者別設定は管理 Web では未対応です。

`allow_project_artifact_pinning` は管理 CLI と管理 API で全体または利用者に設定できます。既定は 1 です。0 にすると新しい最終版・個別保存・自動保存を禁止します。受付時または公開時に禁止されているジョブの自動保存は行いません。禁止の解除には Owner 権限が必要です。既存の保存指定は解除されません。`system config preview allow_project_artifact_pinning --json` で現在値と解除後の値を確認できます。

`project_artifact_retention_hours` は新規ジョブの通常期限です。保存方式の変更と一括解除（`release-all`）はプロジェクト所有者が行います。管理設定の対象外です。一括解除でも最終版は保護されます。ほかの保存理由がない成果物はジョブに記録された期限に戻ります。すでに期限が過ぎていれば取得できません。

設定ファイルが×の2項目は組み込みの既定値だけがあり、変更は上書きで行います。`artifact_retention_hours` に対応するのは、共通の `ARTIFACT_RETENTION_HOURS` ではなく `RENDER_ARTIFACT_RETENTION_HOURS` です。

PSI上限は0より大きく100以下の割合（小数第2位まで）または `off` です。Workerは再起動なしで次の測定から適用します。`off` はどの割合よりも緩い設定として扱うため、設定にはOwner権限が必要です。意味と注意点は [レンダリング資源保護](runtime-resource-and-oauth-recovery.md) を参照してください。

`resource_shortage_limit_minutes` は5〜1440分、または無効を表す0です。既定値は0です。次の受付から再起動なしで適用します。0は最も緩い設定として扱うため、無効化と時間の延長にはOwner権限が必要です。保守モードとは独立しています。

保持設定は再起動なしで新たに受け付けるJobに適用されます。プレビューとログの取得期限はJobの成果物期限が上限です。Draftプレビューの世代数と容量はProject単位で、0は該当する条件の無効化です。

## サーバーの設定

対話は `sudo n624-latex server setup --cui`、Webウィザードは `sudo n624-latex server setup --web` で開きます。導入済みならトップから設定を1組ずつ変更します。`--ingress` を加えると「ネットワークとHTTPS」を直接開けます。コマンドは、特に書かない限り `sudo n624-latex server config` を使います。専用の選択肢や入力欄がある操作を○とします。

| 操作・設定                                             | 対話 | コマンド | Webウィザード | 設定ファイル                                                                                | 補足                                                                                                                                                  |
| ------------------------------------------------------ | :--: | :------: | :-----------: | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 初回の前提条件と空き容量を確認                         |  ×   |    ○     |       ○       | —                                                                                           | `server setup --plan`。ウィザード起動前の事前検査。                                                                                                   |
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
| 既存Native OIDCのissuer・client ID・表示名を変更       |  ○   |    ○     |       ○       | △ `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_DISPLAY_NAME`                                      | OIDCを有効にした場合に入力。                                                                                                                          |
| 既存認証をAccessとNativeの間で切り替える               |  ○   |    ○     |       ○       | △ `AUTH_BACKEND`                                                                            | Cloudflare 上で選択可能。必要に応じて既存Ownerを同じ流れで準備。                                                                                      |
| 初回のOIDC署名アルゴリズムを指定                       |  ○   |    ○     |       ○       | △ `OIDC_ALLOWED_ALGORITHMS`                                                                 | OIDCを有効にした場合にアルゴリズムを選択。                                                                                                            |
| 既存Ownerの認証方法を準備・OIDC秘密を登録              |  ○   |    ○     |       ○       | ×                                                                                           | ウィザードで必要な場合に入力。コマンドは `server auth prepare-owner`。                                                                                |
| 既存OIDCの署名アルゴリズムを変更                       |  ○   |    ○     |       ○       | △ `OIDC_ALLOWED_ALGORITHMS`                                                                 | OIDCを有効にした場合にアルゴリズムを選択。                                                                                                            |
| 既存サーバーのRuntimeビルダーを選択・確認 | ○ | ○ | ○ | ○ `RENDERER_MANAGER_BUILDER` | [事前準備](runtime-builder.md)後に `operator.managerBuilder` を変更。使用中のビルダーは `get activeRuntimeBuilder` で確認。既定はオフ。 |
| 既存サーバーのRuntime制限20項目を変更                  |  ○   |    ○     |       ○       | ○ [次の表](#ホストの制限値)                                                                 | 対話ではカテゴリから変更する項目を選択。                                                                                                              |
| Runtime制限の実効値・設定元を確認                      |  ○   |    ○     |       ○       | —                                                                                           | 上書き解除は管理CLIの `system config reset` または管理Web。                                                                                           |
| 初回・IngressでRuntime制限を個別入力                   |  ○   |    ○     |       ○       | ○ [次の表](#ホストの制限値)                                                                 | 変更する制限を個別に選択。                                                                                                                            |
| バックアップ作業領域と保存先に残す空き容量を変更       |  ○   |    ○     |       ○       | ○ `BACKUP_TEMPORARY_RESERVE_BYTES`、`BACKUP_DESTINATION_RESERVE_BYTES`                      | 3スコープで対応。次回のバックアップから適用。                                                                                                         |
| 対象項目を選んで部分変更                               |  ○   |    ○     |       ○       | —                                                                                           | コマンドは `config schema` と `--set`。                                                                                                               |
| HTTP・Worker・Managerのアイドル設定、稼働モードを変更  |  ○   |    ○     |       ○       | △ `RENDERER_RUNTIME_MODE`、`HTTP_IDLE_*`、`WORKER_IDLE_*`、`MANAGER_IDLE_TIMEOUT_SECONDS`   | 3スコープで対応。Managerの有効化はCompactに連動。                                                                                                     |
| バックアップの実行頻度を設定                           |  ○   |    ○     |       ○       | △ `BACKUP_SCHEDULE`                                                                         | 初回・既存のRuntime設定。毎日、12時間ごと、毎週。コマンドは `--set backupSchedule=PRESET`。                                                           |
| 初回のバックアップ保持期間・世代・容量を確認して有効化 |  ○   |    ○     |       ○       | ×                                                                                           | 最初のバックアップ作成後、候補値と削除予定を確認して確定。コマンドは `server config backup-retention`。既存ポリシーは管理 Web または管理 CLI で変更。 |
| 初回構築後のChatGPT連携をスキップ                      |  ×   |    ×     |       ○       | —                                                                                           | 対話では連携案内を表示せずにセットアップを終了。                                                                                                      |
| ChatGPT連携を登録・エージェント鍵を交換                |  ×   |    ○     |       ○       | —                                                                                           | `server chatgpt --connect`。鍵を交換する場合は `--rotate-agent-key`。                                                                                 |
| ChatGPT連携の状態を確認・停止・鍵を廃止                |  ×   |    ○     |       ○       | —                                                                                           | `server chatgpt --status`、`--stop`、`--retire-key`。                                                                                                 |
| 適用前に確認・明示的に適用・取消                       |  ○   |    ○     |       ○       | —                                                                                           | 対話の確認は `APPLY`。                                                                                                                                |
| セットアップの状態を確認・中断を復旧                   |  ○   |    ○     |       ○       | —                                                                                           | コマンドは `config status` と `config recover`。対話の復旧は初回・Ingressの `RECOVER`。                                                               |
| サービス・資格情報・Ownerの準備状態をまとめて確認      |  ×   |    ○     |       ○       | —                                                                                           | `config status` の `diagnostics`。サービスは起動しない。                                                                                              |
| 設定の適用・復旧を監査ログに記録                       |  ○   |    ○     |       ○       | —                                                                                           | 既存・Ingressが対象。コマンドは `config apply --reason` で理由を追加。                                                                                |
| アプリ更新による復旧状態を確認                         |  ×   |    ○     |       ○       | —                                                                                           | 別コマンドの `server recovery status`。                                                                                                               |

### まだ×の項目：サーバーの設定

| 操作                                              | 対応する予定の列    | 理由・条件                                                                                     |
| ------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------- |
| 初回の前提条件と空き容量を確認                    | 対話 | 対話は準備前には動かないため、起動直後の端末での確認として表示する。                   |
| 初回構築後のChatGPT連携をスキップ                 | 対話                | 対話に連携の案内を加えたときに、スキップも選べるようにする。コマンドは案内を出さないため不要。 |
| ChatGPT連携を登録・エージェント鍵を交換           | 対話 | —                                                                                              |
| ChatGPT連携の状態を確認・停止・鍵を廃止           | 対話 | —                                                                                              |
| アプリ更新による復旧状態を確認                    | 対話 | —                                                                                              |
| サービス・資格情報・Ownerの準備状態をまとめて確認 | 対話 | —                                                                                              |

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

次のコマンドはサーバー上の専用ローカル管理経路で実行します。通常の `n624-latex admin` の権限とは異なります。[復旧手順](public/backups.md)と[ローカル管理の実装](../apps/admin-local/src/index.ts)を参照してください。

| 操作                                                 | 対話 | コマンド | 管理Web |
| ---------------------------------------------------- | :--: | :------: | :-----: |
| ローカルの初期登録・Ownerの認証情報を準備            |  ×   |    ○     |    ×    |
| 認証が使えない場合にユーザーを確認・有効化           |  ×   |    ○     |    ×    |
| 緊急用の管理キーを発行・一括失効                     |  ×   |    ○     |    ×    |
| Web・MCPの内部アカウントを診断・復旧し、旧キーを廃止 |  ×   |    ○     |    ×    |
| チケット鍵をローカルで失効                           |  ×   |    ○     |    ×    |

#### まだ×の項目：障害時のローカル管理

5項目とも、対話のメニューに対応する予定です。管理Webには追加しません。ログインできないときや管理Web自体が使えないときの手段で、サーバーのroot権限が必要だからです。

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
| クライアント削除とMCP／Skillの統合                    |  ×   |    ○     |    ×    | `setup remove`、`setup integrations`。一部は端末内のセットアップ画面またはパッケージマネージャーから実行できる。                                       |
| ファイルを指定して描画・エンジン・出力を選ぶ          |  ○   |    ○     |    ○    | `main.tex`、エンジン名、`render`。                                                                                                                                     |
| 変換前に不足ファイルを確認・追加                      |  ×   |    ×     |    ○    | 公開Webの変換画面で送信前にブラウザ内で確認。参照先のパスに追加するか、そのまま変換できる。                                                                           |
| フォルダーまたはZIPを独立したSourceとしてアップロード |  ○   |    ○     |    ×    | `source upload`。Webの通常描画は入力アップロードを内包する。                                                                                                           |
| Projectの一覧・詳細・作成・改名・削除                 |  ○   |    ○     |    ○    | `projects list`、`get`、`create`、`rename`、`delete`。                                                                                                                 |
| 保存版を作成・再描画・関連Jobを確認                   |  ○   |    ○     |    ○    | `projects save`、`render`、`jobs`。                                                                                                                                    |
| 保存版のSource ZIPを取得                              |  ○   |    ○     |    ○    | `projects source`。                                                                                                                                                    |
| Projectの最終版を確認・指定・解除                     |  ○   |    ○     |    ○    | `projects final`、`mark-final`、`unmark-final`。変更前に現在の指定と有効期限への影響を確認。 |
| Projectの保存量とSourceの保持元を確認                 |  ○   |    ○     |    ○    | `projects storage`。公開Webは「保存容量と改訂の整理」で内訳と削除できない理由を表示。参照IDの一覧はCLIまたはApp APIで確認。 |
| 保存版の明示的な保護と、選択した保存版の計画・整理    |  ○   |    ○     |    ○    | `projects protect`、`unprotect`、`plan-cleanup`、`cleanup`、`cleanup-status`。CLIでは `planHash` と `--yes` が必要。Webでは選択後に削除内容を確認。 |
| 一時的なSourceの一覧・詳細・期限・ファイル一覧        |  ○   |    ○     |    ○    | `source list`、`source get`。公開Webは「保存容量」の入力ファイル一覧から各Sourceの詳細を開く。 |
| 一時的なSourceの元のZIP・単独ファイルを取得           |  ○   |    ○     |    ○    | `source download`、`--file`。                                                                                                                                          |
| JobのSourceと成果物をまとめて取得                     |  ○   |    ○     |    ○    | `jobs download --include-source`。Webでは単発Jobの結果ページから1つのZIPで取得。HTTP APIは `GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`。              |
| 共有下書きの編集・保存・試し描画                      |  ○   |    ○     |    ○    | `draft show/open/get/put/save/render`。取得はUTF-8テキスト。対話では現在の版を表示して一括反映。試し描画後に状態・結果・エラーを確認。 |
| 共有下書きの自動保存                                  |  ×   |    ×     |    ○    | 端末では `draft put` で明示的に送信。 |
| 文書条件の確認・編集                                  |  ○   |    ○     |    ○    | `requirements show/edit`。対話では現在の版を表示して使用。環境要件は `requirements check`。 |
| 制作情報の確認と2つのPDFの比較 | × | ○ | ○ | 公開Webは変換詳細で制作情報をJSON保存し、同じProjectのPDFを比較。 App API は `GET /jobs/{id}/manifest` と `POST /pdf-inspections/compare`。`jobs manifest` は `render:read:own`、`jobs compare` は `render:pdf:inspect`。両方のJobの所有権を確認。 |
| Projectの成果物の保存方式・個別保存・一括解除 | × | ○ | ○ | `projects retention`、`projects set-retention`。公開Webは所有者が変更内容と即時失効件数を確認して確定。最終版は保護。 |
| Job詳細・取消・個別削除                               |  ○   |    ○     |    ○    | `jobs get`、`cancel`、`delete`。                                                                                                                                       |
| PDF・プレビュー・成果物の取得                         |  ○   |    ○     |    ○    | `jobs download`。                                                                                                                                                      |
| Job履歴の一覧と状態フィルター                         |  ○   |    ○     |    ○    | `jobs list --status failed`。対話は Jobs の一覧から選択。単発Jobを含み、Draftプレビューは除外。保存版ごとは `projects jobs`。 |
| SVGだけ再試行                                         |  ○   |    ○     |    ○    | `jobs retry-svg`。                                                                                                                                                     |
| Job全体を再試行                                       |  ○   |    ○     |    ○    | `jobs retry`。元のSourceが利用可能な終了済みJobが対象。Webでは所有する完了済みJobで描画権限が必要。CLIはJobを所有する有効なレンダーキーと `render:create` 権限が必要。 |
| 実行環境の能力・パッケージ・フォントを確認            |  ○   |    ○     |    ○    | `renderer capabilities`、`renderer packages search/check`、`renderer fonts search/check`。 |

### まだ×の項目：手元のPCと公開Web

| 操作                                                                          | 対応する予定の列             | 理由・条件                                                                                  |
| ----------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------- |
| 接続先・キーの登録、変更、削除、一時的な切り替え                              | 対応予定なし                 | 公開Webはそのサイトにログインして使うため、PC側の接続先は選ばない。 |
| クライアント削除、MCP／Skillの統合                                            | 対話                         | PC内のファイルを扱うため、公開Webからはできない。                                           |
| インストールの確認・診断と修復 | 対応予定なし | 公開WebからはPC内の操作ができない。 |
| 独立したSourceのアップロード                                                  | 公開Web                      | 今は描画と一緒にだけアップロードできる。                                                    |
| 共有下書きの自動保存                                                          | 対話、コマンド               | ローカルファイルの監視は未対応。 |
| 制作情報・PDF比較・成果物の保存方式 | 対話 | コマンドと公開Webで提供。 |

## 更新手順

操作、選択肢、利用条件、設定キー、権限が変わる変更では、同じPRで該当行と確認基準を更新します。新設・削除されたコマンドや画面、設定は行も追加・削除します。列の名前は「対話」「コマンド」「設定ファイル」と各Webの名前にそろえます。**×** を **○** に変える場合は、「まだ×の項目」からも外し、対象経路で操作を確認します。

- [管理CLI](../apps/admin-cli/src/index.ts) · [管理Webの操作](../apps/admin-web/src/browser/admin/) · [Admin API](../apps/admin-api/src/routes/)
- [既存設定CUI](../deploy/scripts/server-setup-cui.mjs) · [初回・Ingress CUI](../deploy/scripts/server-setup-initial-cui.mjs) · [Webウィザード](../deploy/scripts/server-setup-browser.ts)
- [管理APIの設定キー](../packages/database/src/runtime-settings.ts) · [サーバー構成の制限](../packages/server-setup-core/src/runtime-review.mjs)
- [利用者CLI](../apps/cli/src/index.ts) · [接続メニュー](../apps/cli/src/connection-menu.ts) · [公開Web](../apps/admin-web/src/browser/app.ts)
