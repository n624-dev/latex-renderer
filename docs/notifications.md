# 管理者への通知

管理 Web の「通知」(`/admin/notifications/`) で、未解決と解決済みの通知を確認できます。メニューの数字は、閲覧できる未解決の通知のうち未読の件数です。通知はサーバー内に保存します。外部送信は既定で無効です。

重要度、発生・解決時刻、原因を確認し、各通知のリンクからソフトウェア更新、TeX 環境、バックアップ、システムを開けます。空き容量はシステムのリソース欄に表示します。「詳細」を開いても未読のままです。書き込みが有効なら「全員の既読にする」を選べます。解決済みの通知も既読にできます。メニューは未解決の一覧、通知画面は履歴を含む一覧を条件付きで再取得します。

CLI では `n624-latex admin notifications list`、サーバー上では `n624-latex admin` の端末メニューの `notifications` でも確認できます。

## 情報源と責任範囲

- [Update Manager](../deploy/scripts/update-manager.mjs) のローカルソケットの状態には配布候補、適用可否、直近の処理結果、Updater の稼働状態、自動更新を止めた理由があります。管理 API がポリシー変更の監査に使っている読み取りを共用します。新しいリリースの取得や適用は始めません。
- [Image Manager](../deploy/scripts/image-manager.mjs) のループバック接続から、構築・切替結果と署名済み勧告の判定を読みます。以前からの `lastApplyError` は保留理由を含むので、失敗と保留を区別する真偽値も返します。影響を受ける稼働イメージに修正が入っていなければ、提供待ちでも自動適用が無効でも対応が必要です。個々の勧告は `tex status` で確認します。
- [バックアップ制御](../deploy/scripts/backup-control.mjs) の status と retention を、既存の接続数制限と読み取りキューを通して参照します。作成、復元検証、保存世代の整理は別の処理です。最新の完成済みローカルアーカイブで経過時間を測ります。検証日時や作成要求の受付時刻からは推定しません。保持上限、削除候補、前回の整理結果は `backup retention` に残ります。Job や Source の通常の保存期限、正常な削除、利用者別の容量は通知対象外です。
- [Worker の稼働判定](../deploy/scripts/worker-health.mjs) と [Job 受付時の空き容量判定](../packages/database/src/render-admission.ts) を共用します。[公開ステータス](../apps/admin-web/src/status-probe.ts) は従来どおりサービス全体の可用性を示します。通知を含めません。
- 監査ログは権限を持つ管理者が操作の経緯を調べるための記録です。例えば `application_update.policy_switched` と `backup.create_requested` は方針変更と要求を記録します。要求だけで成功や障害を判断せず、監査本文や利用者の情報も取り込みません。
- GitHub の [セキュリティ検査](../.github/workflows/security.yml)、[日次公開](../.github/workflows/renderer-image-daily.yml)、[公開済みイメージの検査](../.github/workflows/renderer-image-scan.yml) はリポジトリ側で結果や成果物を管理します。検査失敗や修正版のない検出を含むレポートは、個別のサーバーへの影響を確定しません。[署名済み勧告の公開](../.github/workflows/renderer-security-advisories.yml) と Image Manager の照合を経た状態を利用します。通知機能は GitHub の操作、スキャン、再試行、更新の判断を行いません。

## 発生と解決

`critical` は優先して調査し、`warning` は余裕があるうちに対処します。原因ごとにサーバー全体で未解決の通知は1件です。複数の勧告は稼働イメージへの影響としてまとめます。失敗と安全上の保留が同時に起きた場合は、それぞれの解決を追跡できます。

| 原因 | 重要度 | 開く条件 | 閉じる条件 |
| --- | --- | --- | --- |
| `update_failed` | critical | アプリ更新処理の失敗・中断、管理状態の保存エラー | 処理終了後にエラーや失敗・中断結果が解消 |
| `update_withheld` | warning | より新しい候補が適用不可、または事前確認・ロールバックで通知のみに変更 | 適用不可の候補と自動停止の理由がともに解消。手動で選んだ通知のみは対象外 |
| `image_failed` | critical | TeX イメージの構築・切替などの失敗、復旧や再調整が必要 | 処理が終了し、失敗・復旧待ちが解消 |
| `image_withheld` | warning | 安全性の確認で差し替えを保留、旧版への変更で一時停止、または古いスナップショットを除外 | 次の判定や適用で保留が解消 |
| `security_fix_missing` | critical | 署名済み勧告が稼働中のイメージに該当 | 影響の警告がなく、修正適用済みか該当なしと確認 |
| `security_check_failed` | warning | 勧告確認に失敗、対象の特定や影響判定が不能 | 影響の有無または適用結果が判明 |
| `backup_failed` | critical | 作成サービスが失敗、または停止後の結果が失敗 | 作成サービスが成功して終了 |
| `backup_stale` | warning | 完成済みバックアップがない、または設定間隔の2倍以上経過 | 新しいバックアップがあり期限内。12時間ごとなら24時間、毎日なら48時間、毎週なら14日。独自スケジュールでは経過時間を推測しない |
| `storage_low` | warning | `STORAGE_ROOT` の空きが `MIN_FREE_STORAGE_BYTES` の120%未満 | 同じ基準以上に回復。受付制限値自体は変更しない |
| `worker_unavailable` | critical | Worker が利用不能。ハートビート切れ、起動待ち、サービス障害、出力障害を含む。空き容量の警告中は出力障害の通知を新たに開かない | 出力障害中は既存の通知を維持。復旧、正常な待機、計画的な一時停止や排出を確認すると解決 |
| `updater_unavailable` | critical | 設定済みの Update Manager が応答しない、有効な状態を返せない、または Updater が利用不能 | 応答が戻り、Updater が稼働または切替中 |

管理 API の起動時、稼働中は1時間ごと、通知一覧を取得したときに確認します。プロセス内の同時確認はまとめ、開始間隔は最短1分です。一覧は最長2秒待ち、その時点の保存結果を返します。遅い情報源も応答後に反映します。省メモリ構成で管理 API が休止中は、次の起動時に再確認します。外部送信時の起動間隔は下記を参照してください。発生時刻は最初に観測した時刻です。観測の間に発生して解決した障害は残らないことがあります。未設定の機能、未取得、再試行中、判定不能を成功とみなしません。平常の負荷待ちは除外します。

## 保存と権限

[共通の記録処理](../apps/admin-api/src/services/notifications.ts) は SQLite の既存の `system_settings` に `admin_notifications` と `admin_notification_sequence` を保存します。管理者が書き換えられる設定項目には含めません。観測前に連番を取り、各原因で処理済みの連番以下の応答を破棄します。読み取り、変更、履歴整理を短い `BEGIN IMMEDIATE` トランザクションで直列化します。外部の状態取得中は DB をロックしません。

保存する項目は固定の原因コード、ランダムな UUID、発生・既読・解決の UTC 時刻、処理順の数値です。重要度は原因から求め、文言は表示側で翻訳します。ログ、例外、URL、パス、秘密情報、Source、利用者や端末の識別子、自由記述は保存しません。既読は全員で共有し、誰が読んだかは記録しません。同じ状態が続く間は ID、発生時刻、最初の既読時刻を維持します。既読にしても解決しません。再発時は別の ID で未読に戻ります。未解決はすべて、解決済みは直近64件を保持します。

[Admin API](../openapi/admin.openapi.yaml) の接頭辞は `/admin/api/v1` です。

| 操作 | HTTP | `n624-latex admin` の後に指定するコマンド |
| --- | --- | --- |
| 未解決一覧。既読を含む | `GET /notifications` | `notifications list` |
| 解決済みも含む一覧 | `GET /notifications?all=true` | `notifications list --all` |
| 既読にせず詳細を表示 | `GET /notifications/{id}` | `notifications get ID` |
| 最初の既読時刻を記録 | `POST /notifications/{id}/seen` | `notifications seen ID --yes` |

有効な管理者、所有者のセッション、またはその管理 API キーで利用できます。キーには `admin:system:read` が必要です。アプリと Updater はさらに `admin:update:read`、イメージとセキュリティは `admin:tex-environment:read` が必要です。バックアップ、フォント障害、送信状態は所有者専用です。既読操作には読み取り条件に加え、書き込みが有効であること、キーなら `admin:system:write`、ブラウザーなら CSRF 検証が必要です。既存の `admin:*` でも所有者条件は残ります。権限外の項目は一覧から除外し、ID 指定時は存在しない項目と同じ 404 を返します。一般利用者、公開 API、MCP には公開しません。

## 拡張の境界

新しい情報源は [監視処理](../apps/admin-api/src/services/notification-monitor.ts) で既存の判定を発生・解決・不明に変換し、固定の原因、重要度、閲覧権限、翻訳、回帰テストを追加します。#531 のフォント関連では、新版や Pack 更新は任意の案内、権利・互換性の変更は警告、セキュリティ・破損・利用不能・自動更新や修復の失敗は優先調査の候補です。容量は共通の判定を使います。対象の権限、種類別の設定や確実な状態取得が整うまでは非公開のフォント名や Project 情報を通知に載せません。

## 外部送信

サーバー所有者が導入後に `sudo n624-latex server setup --web`（ループバック、または SSH 転送）か `--cui` の「通知の送信」で設定します。宛先は HTTPS の Webhook と SMTP の各1件です。種類だけを更新するには、Web では宛先欄をすべて空にし、端末では「通知の種類を選択」を選びます。宛先を変更するときは秘密情報も再入力します。送信文の言語は宛先設定時の表示言語です。

テストは保存済みの宛先に送ります。Web では送信方法ごとに、未保存の変更がある間はテストできません。「この内容で適用する」を選び、通知する条件、宛先の変更の有無、入力した SMTP の接続方式とポート、送信待ちへの影響を確認して保存します。「保存済みの宛先にテスト送信」を選び、送信方法と ID を確認します。端末ではテストも `APPLY` で確定します。テストも通常のキューを通ります。

Web では、画面上部と操作した送信方法のボタンの下に結果を表示します。送信待ちはテストの受け付けを示します。到着は宛先で確認してください。受け付けたか不明な場合は、再試行の前に管理 Web の通知画面で送信状況を確認してください。

設定画面の ID は宛先とは無関係に生成したランダムな設定 ID の先頭部分です。宛先を入れ替えると変わります。通知の種類だけを変更しても ID は変わりません。Web と端末の対話では、確認中にその送信方法の宛先や通知の種類が変わると、保存、停止、テストを中止します。「通知の送信」を開き直して最新の設定を確認してください。もう一方の送信方法の変更は影響しません。

管理 Web の通知画面と `GET /notifications?all=true` の `delivery` に、所有者だけが確認できる有効、失敗の状態と送信待ち件数があります。管理 API での設定やテストはできません。設定はホストの `/etc/latex-renderer/secrets/notifications.json`（root:latex-renderer、0440）に保存し、URL を含めて宛先情報を API、ログ、監査、SQLite に出しません。

### 端末からの自動設定

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications set webhook --stdin < webhook.json
sudo n624-latex server notifications set smtp --stdin < smtp.json
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications disable webhook --yes
sudo n624-latex server notifications disable smtp --yes
```

入力は読み取りを所有者に限ったファイルか秘密管理ツールの出力を使います。JSON の例の値は置き換えます。`destination` を省くと既存の宛先を維持します。`locale` は省略可能です。

```json
{"kinds":["storage_low","worker_unavailable"],"locale":"ja","destination":{"url":"https://hooks.example.org/renderer","key":"<32文字以上のランダムな共有鍵>"}}
```

```json
{"kinds":["backup_failed","font_unavailable"],"locale":"ja","destination":{"host":"smtp.example.org","connection":"starttls","port":587,"from":"alerts@example.org","to":"ops@example.org"}}
```

- Webhook は DNS 名が必要です。送信のたびに1回だけ名前解決し、公開 IP に接続します。公開 IPv4 と IPv6 が両方ある場合、最初の接続がタイムアウトするなど、送信前に通信経路の問題が起きると、同じ15秒の期限内でもう一方を試します。内部宛てが必要な場合だけ `destination.privateHost` に URL のホスト名と完全に一致する名前を指定します。この名前ではループバックやリンクローカルも許可し、最初に選んだ IP だけを使います。
- SMTP は `destination.connection` で方式を選びます。`tls`（省略時、通常465番）は接続時から暗号化します。`starttls`（通常587番）は最初の EHLO で STARTTLS の案内を確認し、暗号化後に再度 EHLO を送ります。いずれも TLS 1.2 以上で証明書を検証し、失敗時は平文で再試行しません。認証には `login` と `password` を両方設定します。AUTH PLAIN を優先し、提供されない場合は LOGIN を使います。認証なしで `127.0.0.1` または `::1` に接続するときだけ `plainLoopback`（従来の `plainLoopback: true` も可）を明示できます。
- 上表の原因と `font_unavailable` が選択できます。後者は過去24時間に Worker が `FONT_UNAVAILABLE` で拒否した処理が記録にある間の警告です。閉じても修復完了を意味しません。容量は `storage_low` を共用します。利用申請と送信失敗は外部送信しません。

### Webhook の検証

証明書とホスト名を検証し、実際の接続先 IP がその接続に選んだ IP と一致したら、署名付きの HTTPS POST を1回送ります。検証の失敗時や送信開始後に別の IP へ切り替えることはありません。リダイレクトは失敗です。`Content-Type: application/json` で、本文は UTF-8 です。

```json
{"id":"9f04a19d-69d8-4ef6-a812-3ce520c3ad09","kind":"storage_low","state":"opened","severity":"warning","time":"2026-12-27T01:02:03.000Z","text":"Open: Storage nearly full","link":"https://renderer.example.org/admin/notifications/"}
```

`state` は `opened` または `resolved`。同じ障害の `id` は共通で、`severity` は元の `warning` または `critical`、`time` は遷移を観測した UTC 時刻です。テストでは `kind` と `state` が `test`、`severity` は `info` です。本文に個別の文書、利用者、ファイル、鍵、ログは含めません。

1. `X-Notification-Timestamp` は送信時の Unix 秒（10進）。古すぎる値と未来の値を拒否します（例として前後5分以内を許容）。
2. 共有鍵の UTF-8 バイト列で、時刻ヘッダーの文字列、ピリオド1個、受信したままの本文の順に HMAC-SHA256 を計算します。JSON の再整形はしません。
3. `X-Notification-Signature` は `sha256=` に小文字16進の結果を連結した値です。一定時間の比較で検証し、`id` と `state` の組で重複を除き、受領後に 2xx を返します。

### 送信の再試行

発生、解決と同じトランザクションで各宛先のキューを保存します。既存の履歴を一括送信しません。宛先を無効化、交換すると旧宛先の待ち行列を破棄し、対象から外した種類も送信前に除外します。すでに通信中の送信は取り消せません。

省メモリ構成では、確認中、送信中、再試行を含む送信待ちの間だけ通知処理が管理 API の休止を止めます。宛先があれば、毎時の `latex-renderer-cleanup.timer` で管理 API を起動します。管理 API のソケットを停止している場合は起動しません。稼働中は毎正時に同じ情報源を確認します。

通常のスケジュールで、継続する障害や解決から次の確認開始までは最長約67分です（1時間、タイマーの分散最大5分、精度1分、直前の確認とまとめる最大1分）。管理 API は起動時と10秒ごとにキューを処理するため、ほかの送信がなければ記録から初回送信までさらに最長10秒かかります。停止中は次回起動時に再開します。サービスの起動時間、情報源の応答待ち、混雑、保守や停止の時間は別です。

1回15秒まで、失敗後は1分、5分、30分、2時間の順に待ち、合計5回で打ち切ります。宛先ごとに最大256件で、満杯なら新しい送信を破棄します。失敗はローカルの `delivery_failed`（critical）にまとめます。打ち切りか満杯で届かなかった通知があれば、後の送信が成功しても、所有者がこの通知を既読にするか、テスト送信が成功するまで残します。接続先を確認し、テスト送信で復旧を確認します。

設定ファイルを読めない間は、発生と解決を合わせて新しい順に256件まで保存し、種類ごとに最後に破棄した時刻を記録します。設定が読めるようになったら、保存した通知を古い順に各宛先のキューに入れます。破棄した種類を選んでいる有効な宛先では、送信待ちが0件でも送信失敗として扱います。

応答の消失や再起動、バックアップ復元で再送されることがあります。メールは同じ遷移に同じ Message-ID を使います。
