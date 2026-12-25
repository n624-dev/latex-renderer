# 管理操作の対応表

関連Issueは [#381](https://github.com/n624-dev/latex-renderer/issues/381) と [#399](https://github.com/n624-dev/latex-renderer/issues/399) です。**○** はその経路で操作できる項目、**×** は専用の経路がない項目です。○の操作にもロール、認可、構成による条件があります。

## 管理画面と管理コマンド

**管理Web** はサイトの認証付き `/admin/` です。**対話** は `n624-latex admin` から端末で対象や操作を選べるかを示します。端末で実行すると、カテゴリと操作を選ぶメニューが開きます。入力を確認し、操作を1件実行します。**サブコマンド**欄の例には `n624-latex admin` を前置します。利用者が公開Webで自分のデータを扱う操作は、末尾の表に記載します。

| 操作                                               | 対話 | サブコマンド | 管理Web | 補足                                                                                                                                                                                        |
| -------------------------------------------------- | :--: | :----------: | :-----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 管理者のログイン・資格情報登録                     |  ○   |      ○       |    ○    | `auth login --api-key-stdin`。Webは設定済みのログイン方式。                                                                                                                                 |
| 管理者のログアウト・保存した資格情報の削除         |  ○   |      ○       |    ○    | `auth logout`。端末に保存した管理APIキーを削除。Webは操作中のセッションを終了。                                                                                                             |
| ダッシュボード・稼働状態                           |  ○   |      ○       |    ○    | `system status`。CLIは基礎データを表示。                                                                                                                                                    |
| ユーザー一覧・検索・ページ送り                     |  ○   |      ○       |    ○    | `users list`。                                                                                                                                                                              |
| ユーザーの詳細・登録情報                           |  ○   |      ○       |    ○    | `users get`。Webは一覧に登録情報と操作を表示。                                                                                                                                              |
| ユーザーを作成                                     |  ○   |      ○       |    ○    | `users create`。パスワードまたは外部認証。                                                                                                                                                  |
| ユーザーの表示名・メールアドレスを編集             |  ○   |      ○       |    ○    | `users update`。メールを削除する場合は `--clear-email`。                                                                                                                                    |
| ユーザーのロールを変更                             |  ○   |      ○       |    ○    | `users update --role`。Owner権限が必要。                                                                                                                                                    |
| ユーザーのログイン名・パスワードを更新             |  ○   |      ○       |    ○    | `users set-password`。パスワードは標準入力で渡す。                                                                                                                                          |
| ユーザーの外部認証の紐付けを解除                   |  ○   |      ○       |    ○    | `users unlink-identity`。                                                                                                                                                                   |
| ユーザーを無効化・再有効化                         |  ○   |      ○       |    ○    | `users disable`、`users enable`。Ownerの無効化・再有効化にはOwner権限が必要。                                                                                                               |
| サービスアカウント一覧・ページ送り                 |  ○   |      ○       |    ○    | `service-accounts list`。                                                                                                                                                                   |
| サービスアカウントの登録情報                       |  ○   |      ○       |    ○    | `service-accounts get`。Webは一覧に表示。                                                                                                                                                   |
| サービスアカウントを作成                           |  ○   |      ○       |    ○    | `service-accounts create`。                                                                                                                                                                 |
| サービスアカウント名・種類を編集                   |  ○   |      ○       |    ○    | `service-accounts update`。                                                                                                                                                                 |
| サービスアカウントを無効化・再有効化               |  ○   |      ○       |    ○    | `service-accounts disable`、`service-accounts enable`。                                                                                                                                     |
| サービスアカウントの無効化と全キーの失効を一括実行 |  ○   |      ○       |    ○    | `service-accounts delete`。                                                                                                                                                                 |
| APIキー一覧・ページ送り                            |  ○   |      ○       |    ○    | `api-keys list`。`--service-account-id` でサービスアカウントのキーに絞り込む。Webはサービスアカウントの詳細と削除確認で全キーを表示・集計。 |
| APIキーの登録情報・スコープを確認                  |  ○   |      ○       |    ○    | `api-keys get`。                                                                                                                                                                            |
| APIキーの発行・スコープ選択                        |  ○   |      ○       |    ○    | `api-keys create`。APIキーで認証した場合、発行できる管理スコープは呼び出し元キーが持つ管理スコープの範囲内。 |
| APIキーをローテーション                            |  ○   |      ○       |    ○    | `api-keys rotate`。APIキーで認証した場合、管理スコープのキーは呼び出し元キーが持つ管理スコープの範囲内のものに限る。 |
| APIキーを失効                                      |  ○   |      ○       |    ○    | `api-keys revoke`。                                                                                                                                                                         |
| Job一覧・検索・状態フィルター                      |  ○   |      ○       |    ○    | `jobs list`。                                                                                                                                                                               |
| Job詳細と成果物メタデータ                          |  ○   |      ○       |    ○    | `jobs get`。ファイル本体の取得は別の行。                                                                                                                                                    |
| 実行中Jobの取消                                    |  ○   |      ○       |    ○    | `jobs cancel`。                                                                                                                                                                             |
| Job全体の再試行                                    |  ○   |      ○       |    ○    | `jobs retry`。                                                                                                                                                                              |
| SVGだけ再試行                                      |  ○   |      ○       |    ○    | `jobs retry-svg`。                                                                                                                                                                          |
| Jobの個別削除                                      |  ○   |      ○       |    ○    | `jobs delete`。                                                                                                                                                                             |
| Jobの一括削除                                      |  ○   |      ○       |    ○    | `jobs bulk-delete` に対象IDを列挙。                                                                                                                                                         |
| 管理者として使える描画先と入力上限を確認           |  ○   |      ○       |    ○    | `jobs render-targets`。                                                                                                                                                                     |
| Runtimeで利用できるTeXエンジンと出力形式を確認      |  ○   |      ○       |    ○    | `jobs render-capabilities`。Webの描画画面と同じRuntime検証結果を参照。                                                                                                                        |
| TeXエンジンを選んで登録済みまたは新規のSourceを描画 |  ○   |      ○       |    ○    | `sources render <id> --engine xelatex`、または `sources create <path> --render --engine xelatex`。省略時はLuaLaTeX。                                                                         |
| 管理画面から入力を登録して描画・描画先を選ぶ       |  ○   |      ○       |    ○    | `sources create <path> --key <apiKeyId> --yes` で所有者を選んで登録し、`--render` で描画。Webではジョブまたは入力ファイルから操作。                                                         |
| 管理者としてPDF・SVG等の個別ファイルを取得         |  ○   |      ○       |    ○    | `jobs download <id> --artifact result.pdf --output result.pdf`。                                                                                                                            |
| 管理者として成果物の一括ZIPを取得                  |  ○   |      ○       |    ○    | `jobs download <id> --output artifacts.zip`。                                                                                                                                               |
| 管理者としてエラー詳細・描画ログ・PNGを確認        |  ○   |      ○       |    ○    | CLIは `jobs download` でファイルに保存。                                                                                                                                                    |
| Source一覧・検索・ページ送り                       |  ○   |      ○       |    ○    | `sources list`。                                                                                                                                                                            |
| Source詳細・ファイル一覧・関連Job                  |  ○   |      ○       |    ○    | `sources get`。                                                                                                                                                                             |
| 既存Sourceから管理者として描画                     |  ○   |      ○       |    ○    | `sources render`。操作を再送する場合は同じ `--idempotency-key` を指定する。                                                                                                                 |
| 既存Sourceの引き渡し用参照の発行                   |  ○   |      ○       |    ○    | `sources reference`。                                                                                                                                                                       |
| Sourceを削除                                       |  ○   |      ○       |    ○    | `sources delete`。削除可能なSourceが対象。                                                                                                                                                  |
| 実効値・設定元・ホスト既定値を表示                 |  ○   |      ○       |    ○    | `system config`。設定キーは下表。                                                                                                                                                           |
| 保持設定の変更・解除の影響を確認                   |  ○   |      ○       |    ○    | `system config preview <key> [value]` (`GET /system/config/preview`)。値を省略すると解除を確認。 |
| 実効設定を上書き                                   |  ○   |      ○       |    ○    | `system config set`、または管理Webの「編集」。                                                                                                                                              |
| 上書きを解除してホスト既定値に戻す                 |  ○   |      ○       |    ○    | `system config reset <key> --reason <reason> --yes`、または管理Webの「ホスト既定値に戻す」。                                                                                                |
| 保守モードの確認・開始・終了                       |  ○   |      ○       |    ○    | `maintenance status`、`maintenance enable`、`maintenance disable`。                                                                                                                                                 |
| Workerの状態・pause・resume・drain                 |  ○   |      ○       |    ○    | `worker status`、`worker pause`、`worker resume`、`worker drain`。                                                                                                                                               |
| チケット署名鍵の一覧・失効                         |  ○   |      ○       |    ○    | `ticket-keys list`、`ticket-keys revoke`。                                                                                                                                                              |
| 監査ログの表示・検索                               |  ○   |      ○       |    ○    | `audit list`。両方で絞り込み・ページ送りが可能。                                                                                                                                            |
| 定期バックアップの状態・最終検証の表示             |  ○   |      ○       |    ○    | `backup status`。                                                                                                                                                                           |
| バックアップ作成・検証を要求                       |  ○   |      ○       |    ○    | `backup create`、`backup verify`。                                                                                                                                                          |
| バックアップの保持日数・世代数・容量上限の確定     |  ○   |      ○       |    ○    | `backup retention set`、Admin API `POST /backups/retention`、または管理Webの「バックアップ保持」。確定時にローカルのバックアップを整理。                                                    |
| バックアップの削除候補・容量予算・保持超過の確認   |  ○   |      ○       |    ○    | `backup retention`、Admin API `GET /backups/retention`、または管理Webの「バックアップ保持」。実行頻度、空き容量、最新のローカルバックアップ、前回の整理結果も表示。 |
| バックアップから本番DBを復元                       |  ×   |      ×       |    ×    | 権限を持つ運用者向けの[復旧手順](public/backups.md)を使用。                                                                                                                                 |
| TeX環境の状態・イメージ・言語一覧                  |  ○   |      ○       |    ○    | `tex status`、`tex images`、`tex languages`。                                                                                                                                                       |
| TeX環境の国設定・解除                              |  ○   |      ○       |    ○    | `tex country set`、`tex country clear`。                                                                                                                                                    |
| TeX環境のパッケージ・フォント検索                  |  ○   |      ○       |    ○    | `tex packages`、`tex fonts`。                                                                                                                                                               |
| TeX環境の適用・ロールバック                        |  ○   |      ○       |    ○    | `tex apply`、`tex rollback`。                                                                                                                                                               |
| TeXイメージの通常・セキュリティ自動更新設定          |  ○   |      ○       |    ○    | `tex policy --normal weekly --security on --reason Maintenance --yes`、`POST /tex-environment/update-policy`。所有者のみ変更できます。 |
| TeX環境の再検証・整理・一覧更新                    |  ○   |      ○       |    ○    | `tex revalidate`、`tex cleanup`、`tex refresh`。                                                                                                                                            |
| TeX環境の操作結果を確認                            |  ○   |      ○       |    ○    | `tex operation`。                                                                                                                                                                           |
| アプリとUpdaterの稼働版・更新候補を確認            |  ○   |      ○       |    ○    | `update status`、`update check`。                                                                                                                                                           |
| 更新候補の一覧を更新                               |  ○   |      ○       |    ×    | `update refresh`。Webに個別の候補確認はある。                                                                                                                                               |
| アプリの更新ポリシーを設定                         |  ○   |      ○       |    ○    | `update policy`。                                                                                                                                                                           |
| アプリを更新・ロールバック                         |  ○   |      ○       |    ○    | `update apply`、`update rollback`。                                                                                                                                                         |
| アプリ更新の操作結果・ログを確認                   |  ○   |      ○       |    ○    | `update operation`。                                                                                                                                                                        |
| 管理対象Node.jsとCorepackの版・候補・切替結果      |  ○   |      ○       |    ○    | `update status` のツールチェーン情報。適用は対応するAPT更新で自動実行。                                                                                                                     |

管理 CLI の各 HTTP 操作は [Admin OpenAPI](../openapi/admin.openapi.yaml) と
[Renderer OpenAPI](../openapi/renderer.openapi.yaml) の `x-admin-cli` に対応します。CLI から使わない Admin API 操作には、その理由を記載しています。
`auth login` と `auth logout` はローカルの資格情報だけを保存・削除するコマンドです。

### ブラウザーのセッションと表示設定

- 管理 Web のログアウトは、操作中のブラウザーのセッションを失効させて Cookie を消去します。CLI の `auth logout` は、この端末に保存した管理 API キーを削除します。キー自体は有効なままなので、失効させるには表の `api-keys revoke` を使います。
- 管理 Web の言語選択は、ブラウザーでログイン中のユーザーの Web 表示設定を保存します。管理 CLI の表示言語は端末のロケール設定に従います。

### 管理Webと管理CLIで変更できる実効設定

各キーの実効値、設定元（管理者による上書き、ホスト設定、組み込みの既定値）、ホスト既定値は `n624-latex admin system config` と管理Webのシステム設定に表示されます。ホストに対応する設定がないキーは、組み込みの既定値をホスト既定値として表示します。上書きと解除には管理APIの書き込み権限と理由が必要です。リソース上限の緩和にはOwner権限が必要です。下記の新規Job向け保持設定は管理者が許容範囲内で変更できます。

| 設定キー                          | 対話 | サブコマンド | 管理Web |
| --------------------------------- | :--: | :----------: | :-----: |
| `max_queue_length`                |  ○   |      ○       |    ○    |
| `max_user_storage_bytes`          |  ○   |      ○       |    ○    |
| `max_user_active_jobs`            |  ○   |      ○       |    ○    |
| `max_service_account_active_jobs` |  ○   |      ○       |    ○    |
| `source_orphan_retention_minutes` |  ○   |      ○       |    ○    |
| `renderer_memory_psi_limit_percent` | ○ | ○ | ○ |
| `renderer_io_psi_limit_percent` | ○ | ○ | ○ |
| `resource_shortage_limit_minutes` | ○ | ○ | ○ |
| `artifact_retention_hours` | ○ | ○ | ○ |
| `source_retention_hours` | ○ | ○ | ○ |
| `project_artifact_retention_hours` | ○ | ○ | ○ |
| `preview_retention_hours` | ○ | ○ | ○ |
| `log_retention_hours` | ○ | ○ | ○ |
| `draft_preview_retention_hours` | ○ | ○ | ○ |
| `draft_preview_keep_generations` | ○ | ○ | ○ |
| `draft_preview_max_retained_bytes_per_project` | ○ | ○ | ○ |
| `job_history_retention_days` | ○ | ○ | ○ |

PSI上限は0より大きく100以下の割合（小数第2位まで）または `off` です。Workerは再起動なしで次の測定から適用します。`off` はどの割合よりも緩い設定として扱うため、設定にはOwner権限が必要です。意味と注意点は [レンダリング資源保護](runtime-resource-and-oauth-recovery.md) を参照してください。

`resource_shortage_limit_minutes` は5〜1440分、または無効を表す0です。既定値は0です。次の受付から再起動なしで適用します。0は最も緩い設定として扱うため、無効化と時間の延長にはOwner権限が必要です。保守モードとは独立しています。

保持設定は再起動なしで新たに受け付けるJobに適用されます。プレビューとログの取得期限はJobの成果物期限が上限です。Draftプレビューの世代数と容量はProject単位で、0は該当する条件の無効化です。

## サーバー設定ウィザード

CUIは `sudo n624-latex server setup --cui`、Webウィザードは `sudo n624-latex server setup --web` で起動します。Webウィザードの列は一時セットアップ画面を指します。利用者向けの公開サイトや `/admin/` とは別です。**専用の選択肢や入力欄がある操作**を○とします。**非対話**欄の設定操作には `sudo n624-latex server config` を使います。

| 操作・設定                                             | CUIの選択・入力 | 非対話 | Webウィザード | 補足                                                                                 |
| ------------------------------------------------------ | :-------------: | :----: | :-----------: | ------------------------------------------------------------------------------------ |
| 初回の前提条件と空き容量を確認                         |        ×        |   ○    |       ×       | `server setup --plan`。ウィザード起動前の事前検査。                                  |
| 初期Ownerの表示名・任意メール・ログイン情報を入力      |        ○        |   ○    |       ○       | 非対話ではパスワードとsubjectを標準入力または専用ファイルで渡す。                    |
| 初回のデプロイ用OSユーザーを指定                       |        ○        |   ○    |       ○       | 準備済みの非rootユーザーを選ぶ。                                                     |
| 初回のNative Password／OIDC／併用を選ぶ                |        ○        |   ○    |       ○       | 公開方式に応じて認証を選択。                                                         |
| 初回のOIDC issuer・client IDを指定                     |        ○        |   ○    |       ○       | OIDCを有効にした場合に入力。                                                         |
| 初回のOIDCクライアントシークレットを入力               |        ○        |   ○    |       ○       | 認証がOIDCを使う場合。                                                               |
| 初回の公開方式と認証をCloudflare Accessに切り替える    |        ○        |   ○    |       ○       | Cloudflare側のDNS、Tunnel、Accessの準備は別途必要。                                  |
| 初回の既存Access設定のissuer・audienceを入力           |        ○        |   ○    |       ○       | Accessを選択した場合に入力。                                                         |
| 初回・Ingressの公開範囲を選ぶ                          |        ○        |   ○    |       ○       | Standaloneでマシン内、LAN、インターネットを選択。                                    |
| 公開URL・待受・許可ネットワークを指定                  |        ○        |   ○    |       ○       | LANインターフェースを選ぶと待受IPと許可ネットワークを入力できる。                    |
| AkebiのLANインターフェース・ポートを選ぶ               |        ○        |   ○    |       ○       |                                                                                      |
| Akebiの共通／カスタム認証局を選ぶ                      |        ○        |   ○    |       ○       | 共通の既定値を使用するか、URL・DNSドメイン・発行元IDを指定。                         |
| AkebiのローカルACME／Keyless・一時フォールバックを選ぶ |        ○        |   ○    |       ○       | 必要に応じてCA規約に同意。                                                           |
| Akebi招待コードを入力                                  |        ○        |   ○    |       ○       | 条件に応じて非表示入力。                                                             |
| 独自HTTPSの証明書・秘密鍵を渡す                        |        ○        |   ○    |       ○       | CUIはPEMファイルを指定。WebはPEM内容を入力。                                         |
| 初回の準備済みRuntimeイメージを指定                    |        ○        |   ○    |       ○       | 準備済みのローカルイメージを指定。                                                   |
| 既存Native認証のPassword／OIDC／併用を選ぶ             |        ○        |   ○    |       ○       | 認証カテゴリで選択。                                                                 |
| 既存Native OIDCのissuer・client ID・表示名を変更       |        ○        |   ○    |       ○       | OIDCを有効にした場合に入力。                                                         |
| 既存認証をAccessとNativeの間で切り替える               |        ○        |   ○    |       ○       | Cloudflare 上で選択可能。必要に応じて既存Ownerを同じ流れで準備。                     |
| 初回のOIDC署名アルゴリズムを指定                       |        ○        |   ○    |       ○       | OIDCを有効にした場合にアルゴリズムを選択。                                           |
| 既存Ownerの認証方法を準備・OIDC秘密を登録              |        ○        |   ○    |       ○       | ウィザードで必要な場合に入力。非対話は `server auth prepare-owner`。                 |
| 既存OIDCの署名アルゴリズムを変更                       |        ○        |   ○    |       ○       | OIDCを有効にした場合にアルゴリズムを選択。                                           |
| 既存サーバーのRuntime制限20項目を変更                  |        ○        |   ○    |       ○       | CUIはカテゴリから変更する項目を選択。                                                |
| Runtime制限の実効値・設定元を確認                      |        ○        |   ○    |       ○       | 上書き解除は管理CLIの `system config reset` または管理Web。                          |
| 初回・IngressでRuntime制限を個別入力                   |        ○        |   ○    |       ○       | 変更する制限を個別に選択。                                                           |
| バックアップ作業領域と保存先に残す空き容量を変更       |        ○        |   ○    |       ○       | 3スコープで対応。次回のバックアップから適用。                                        |
| 対象項目を選んで部分変更                               |        ○        |   ○    |       ○       | 非対話は `config schema` と `--set`。                                                |
| HTTP・Worker・Managerのアイドル設定、稼働モードを変更  |        ○        |   ○    |       ○       | 3スコープで対応。Managerの有効化はCompactに連動。                                    |
| バックアップの実行頻度を設定 | ○ | ○ | ○ | 初回・既存のRuntime設定。毎日、12時間ごと、毎週。非対話は `--set backupSchedule=PRESET`。 |
| 初回のバックアップ保持期間・世代・容量を確認して有効化 | ○ | ○ | ○ | 最初のバックアップ作成後、候補値と削除予定を確認して確定。非対話は `server config backup-retention`。既存ポリシーは管理 Web または管理 CLI で変更。 |
| 初回構築後のChatGPT連携をスキップ                      |        ×        |   ×    |       ○       | CUIでは連携案内を表示せずにセットアップを終了。                                      |
| ChatGPT連携を登録・エージェント鍵を交換                |        ×        |   ○    |       ×       | `server chatgpt --connect`。鍵を交換する場合は `--rotate-agent-key`。                |
| ChatGPT連携の状態を確認・停止・鍵を廃止                |        ×        |   ○    |       ×       | `server chatgpt --status`、`--stop`、`--retire-key`。                                |
| 適用前に確認・明示的に適用・取消                       |        ○        |   ○    |       ○       | CUIの確認は `APPLY`。                                                                |
| セットアップの状態を確認・中断を復旧                   |        ○        |   ○    |       ○       | 非対話は `config status` と `config recover`。CUIの復旧は初回・Ingressの `RECOVER`。 |
| サービス・資格情報・Ownerの準備状態をまとめて確認      |        ×        |   ○    |       ×       | `config status` の `diagnostics`。サービスは起動しない。                             |
| 設定の適用・復旧を監査ログに記録                       |        ○        |   ○    |       ○       | 既存・Ingressが対象。非対話は `config apply --reason` で理由を追加。                 |
| アプリ更新による復旧状態を確認                         |        ×        |   ○    |       ×       | 別コマンドの `server recovery status`。                                              |

### 既存サーバーのRuntime制限

下表のキュー数とユーザー保存容量は、サーバー設定のCUI、非対話CLI、Webウィザードで変更するホスト既定値です。管理者が上書きすると、その値が実効値になります。非対話の `config list` と `config get` は既定値・ホスト値・DB上書き・実効値を表示します。端末では `n624-latex admin system config`、ブラウザでは管理Webのシステム設定で、実効値・設定元・ホスト既定値を確認できます。上書きを解除するには、端末で `n624-latex admin system config reset <key> --reason <reason> --yes` を実行するか、管理Webで「ホスト既定値に戻す」を選び、理由を入力して確定します。

| 設定                                                    | CUI | 非対話 | Webウィザード |
| ------------------------------------------------------- | :-: | :----: | :-----------: |
| `maxUploadBytes` アップロード容量                       |  ○  |   ○    |       ○       |
| `maxExtractedBytes` 展開後の容量                        |  ○  |   ○    |       ○       |
| `maxFileCount` 入力ファイル数                           |  ○  |   ○    |       ○       |
| `maxZipEntries` ZIPエントリー数                         |  ○  |   ○    |       ○       |
| `maxOutputBytes` 出力容量                               |  ○  |   ○    |       ○       |
| `maxOutputFileCount` 出力ファイル数                     |  ○  |   ○    |       ○       |
| `maxOutputDirectoryCount` 出力ディレクトリー数          |  ○  |   ○    |       ○       |
| `maxLogBytes` ログ容量                                  |  ○  |   ○    |       ○       |
| `maxSvgObjects` SVG個数                                 |  ○  |   ○    |       ○       |
| `maxSvgBytes` SVG単体容量                               |  ○  |   ○    |       ○       |
| `maxSvgTotalBytes` SVG合計容量                          |  ○  |   ○    |       ○       |
| `svgConversionTimeoutSeconds` SVG変換時間               |  ○  |   ○    |       ○       |
| `maxQueueLength` 全体キュー数                           |  ○  |   ○    |       ○       |
| `maxUserStorageBytes` ユーザー保存容量                  |  ○  |   ○    |       ○       |
| `minFreeStorageBytes` 最低空きディスク                  |  ○  |   ○    |       ○       |
| `jobTimeoutSeconds` Jobの制限時間                       |  ○  |   ○    |       ○       |
| `minimumAvailableMemoryBytes` 描画開始時に必要な空きRAM |  ○  |   ○    |       ○       |
| `maximumMemoryBytes` 描画中のRAM上限                    |  ○  |   ○    |       ○       |
| `maximumSwapBytes` 追加Swap上限                         |  ○  |   ○    |       ○       |
| `admissionWaitSeconds` 描画開始条件の待機時間           |  ○  |   ○    |       ○       |

### 障害時のローカル管理

次のサブコマンドはサーバー上の専用ローカル管理経路で実行します。通常の `n624-latex admin` の権限とは異なります。[復旧手順](public/backups.md)と[ローカル管理の実装](../apps/admin-local/src/index.ts)を参照してください。

| 操作                                                 | 端末の対話 | ローカル管理サブコマンド | 管理Web |
| ---------------------------------------------------- | :--------: | :----------------------: | :-----: |
| ローカルの初期登録・Ownerの認証情報を準備            |     ×      |            ○             |    ×    |
| 認証が使えない場合にユーザーを確認・有効化           |     ×      |            ○             |    ×    |
| 緊急用の管理キーを発行・一括失効                     |     ×      |            ○             |    ×    |
| Web・MCPの内部アカウントを診断・復旧し、旧キーを廃止 |     ×      |            ○             |    ×    |
| チケット鍵をローカルで失効                           |     ×      |            ○             |    ×    |

## クライアントの設定と公開Web

**公開Web** は利用者がログインして文書を変換し、Projectや成果物を管理する画面です。CLI列のコマンドには `n624-latex` を前置します。クライアントのセットアップ画面は `setup`／`setup --gui` で開けます。

| 操作                                                  | 端末の対話 | サブコマンド・引数 | 公開Web | 補足                                                                                                                             |
| ----------------------------------------------------- | :--------: | :----------------: | :-----: | -------------------------------------------------------------------------------------------------------------------------------- |
| 接続先を一覧表示・既定を確認                          |     ○      |         ○          |    ×    | `connection` のメニュー、または `connection list`。                                                                              |
| URLとキーを登録・旧キーを引き継ぐ                     |     ○      |         ○          |    ×    | `connection add`、`connection migrate`。                                                                                         |
| 登録済みの接続先のキーを交換                          |     ○      |         ○          |    ×    | 同じ接続名とURLで `connection add`。                                                                                             |
| 既定の接続を変更                                      |     ○      |         ○          |    ×    | `connection use`。                                                                                                               |
| 一度だけ別の接続を指定                                |     ×      |         ○          |    ×    | `--profile`。                                                                                                                    |
| 保存した接続をこの端末から削除                        |     ○      |         ○          |    ×    | `connection remove`。                                                                                                            |
| CLIの認証確認・キー登録・解除                         |     ○      |         ○          |    ×    | 対話は接続メニューの一覧・登録・削除。 `auth status`、`login`、`logout`。                                                        |
| インストールの状態確認・診断                          |     ×      |         ○          |    ×    | `setup status`、`doctor`。                                                                                                       |
| クライアント修復・削除とMCP／Skillの統合              |     ×      |         ○          |    ×    | `setup repair`、`setup remove`、`setup integrations`。一部は端末内のセットアップ画面またはパッケージマネージャーから実行できる。 |
| ファイルを指定して描画・エンジン・出力を選ぶ          |     ×      |         ○          |    ○    | `main.tex`、エンジン名、`render`。                                                                                               |
| フォルダーまたはZIPを独立したSourceとしてアップロード |     ×      |         ○          |    ×    | `source upload`。Webの通常描画は入力アップロードを内包する。                                                                     |
| Projectの一覧・詳細・作成・改名・削除                 |     ×      |         ○          |    ○    | `projects list`、`get`、`create`、`rename`、`delete`。                                                                           |
| 保存版を作成・再描画・関連Jobを確認                   |     ×      |         ○          |    ○    | `projects save`、`render`、`jobs`。                                                                                              |
| 保存版のSource ZIPを取得                              |     ×      |         ○          |    ○    | `projects source`。                                                                                                              |
| Projectの保存量とSourceの保持元を確認                 |     ×      |         ○          |    ×    | `projects storage`。App APIは `GET /app/api/v1/projects/:id/storage-usage` に対応するが、Web画面には表示しない。                 |
| 保存版の明示的な保護と、選択した保存版の計画・整理    |     ×      |         ○          |    ×    | `projects protect`、`unprotect`、`plan-cleanup`、`cleanup`、`cleanup-status`。整理には計画の `planHash` と `--yes` が必要。      |
| 一時的なSourceの一覧・詳細・期限・ファイル一覧        |     ×      |         ○          |    ×    | `source list`、`source get`。Webでは所有するJobの詳細から該当Sourceだけを確認できる。                                            |
| 一時的なSourceの元のZIP・単独ファイルを取得           |     ×      |         ○          |    ○    | `source download`、`--file`。                                                                                                    |
| JobのSourceと成果物をまとめて取得                     |     ×      |         ○          |    ○    | `jobs download --include-source`。Webでは単発Jobの結果ページから1つのZIPで取得。HTTP APIは `GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`。 |
| 共有下書きの編集・自動保存・試し描画                  |     ×      |         ×          |    ○    |                                                                                                                                  |
| 文書条件の確認・編集                                  |     ×      |         ×          |    ○    |                                                                                                                                  |
| Job詳細・取消・個別削除                               |     ×      |         ○          |    ○    | `jobs get`、`cancel`、`delete`。                                                                                                 |
| PDF・プレビュー・成果物の取得                         |     ×      |         ○          |    ○    | `jobs download`。                                                                                                                |
| Job履歴の一覧と状態フィルター                         |     ×      |         ×          |    ○    | CLIではProject保存版単位の `projects jobs` が利用可。                                                                            |
| SVGだけ再試行                                         |     ×      |         ○          |    ○    | `jobs retry-svg`。                                                                                                               |
| Job全体を再試行                                       |     ×      |         ○          |    ○    | `jobs retry`。元のSourceが利用可能な終了済みJobが対象。Webでは所有する完了済みJobで描画権限が必要。CLIはJobを所有する有効なレンダーキーと `render:create` 権限が必要。 |
| 実行環境の能力・パッケージ・フォントを確認            |     ×      |         ×          |    ○    |                                                                                                                                  |

## 更新手順

操作、選択肢、利用条件、設定キー、権限が変わる変更では、同じPRで該当行と確認基準を更新します。新設・削除されたコマンドや画面、設定は行も追加・削除します。**×** を **○** に変える場合は、対象経路で操作を確認します。

- [管理CLI](../apps/admin-cli/src/index.ts) · [管理Webの操作](../apps/admin-web/src/browser/admin/) · [Admin API](../apps/admin-api/src/routes/)
- [既存設定CUI](../deploy/scripts/server-setup-cui.mjs) · [初回・Ingress CUI](../deploy/scripts/server-setup-initial-cui.mjs) · [Webウィザード](../deploy/scripts/server-setup-browser.ts)
- [管理APIの設定キー](../packages/database/src/runtime-settings.ts) · [サーバー構成の制限](../packages/server-setup-core/src/runtime-review.mjs)
- [利用者CLI](../apps/cli/src/index.ts) · [接続メニュー](../apps/cli/src/connection-menu.ts) · [公開Web](../apps/admin-web/src/browser/app.ts)
