---
slug: server-setup
category: セルフホスト
title: サーバー設定ウィザード
description: 準備済みサーバーで端末またはブラウザーから認証、HTTPS、実行制限を設定します。
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "8d2377fb6e50"
---

## どの手順を使うか

初めて構築する場合は [サーバーの準備](/docs/self-hosting/#準備するもの)を済ませ、**ブラウザー**でウィザードを開きます。既存サーバーでも同じウィザードでログイン方法や実行制限を変更できます。

- 構築前に必要なパッケージと空き容量を確認するには、サーバーで `sudo /usr/bin/n624-latex server setup --plan` を実行します。不足項目が表示されたら準備してから再実行してください。
- 最初の導入は5段階です。導入済みなら、トップで状態を確認し、設定を1組ずつ適用します。「ネットワークとHTTPS」は `--ingress` で直接開けます。状態の自動更新で期限は延びません。10分間操作しないか、起動から30分たつと閉じます。
- 最小構成のホストで Docker がカーネルモジュール不足を報告したら、表示された手順で準備してから再実行します。たとえば `nf_tables` が必要と表示されたら、管理者が `sudo modprobe nf_tables` を実行します。

## ブラウザーで開く {#ブラウザで開く}

非 root のデプロイ用アカウントでサーバーに SSH 接続し、次を実行します。**設定が終わるまで端末を開いておきます。**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. 新規構築では、表示された準備内容を確認し、進める場合は `PREPARE` と入力します。署名付きリリースの取得、サービスの準備、最初の TeX 実行環境の構築して検証が完了するまで待ちます。
2. 端末に表示された一回限りの専用 URL（有効期限 **5 分**）を確認します。
3. サーバー上のブラウザーで開くか、手元の PC に同じポートを **SSH ポート転送**して開きます。表示されたポートが `41234` の場合は、手元の PC の別ターミナルで次を実行します。その後、ウィザードが表示した URL をブラウザーで開きます。

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> 表示されたセットアップ URL を他人に共有したり、セットアップ用ポートをインターネットやリバースプロキシへ公開したりしないでください。

## プレビューから適用まで

1. **公開方法とログイン方法を選ぶ。** 新規構築では HTTPS と最初の管理者（Owner）を設定します。パスワードや OIDC の Client Secret は専用の非表示入力欄に入力します。
2. **プレビューを見る。** 公開 URL とログイン方法を見直します。変更する場合は、現在ログインできるうちに切り替え後の所有者情報を用意します。
3. **設定を適用する。** サービスの起動または再起動が完了するまで待ちます。
4. **ログインして PDF を作る。** 別のブラウザーのウィンドウで [導入完了の確認](/docs/self-hosting/#導入完了の確認)を行います。

パスワードと OIDC を併用して新規構築するときは、まずパスワードで所有者を登録し、続いてその所有者に OIDC の `issuer` と `subject` を登録します。実行制限も設定する場合、「メモリの開始条件」はジョブ開始前の空き RAM、「実行中のメモリ上限」はコンテナが使える RAM です。

既定ではAccessで有効、OIDCで無効です。 `authentication.accessRequestsEnabled` (Cloudflare Access)、`authentication.oidc.requestsEnabled` (OIDC). 承認で紐付くのは検証済みの本人識別情報だけです。申請の送信には同一オリジンが必要で、セッションは発行されません。

監査ログに記録できなかったという警告が出たら、操作の結果を確認してください。記録に失敗しても、適用済みの変更は取り消されません。

既存の Standalone サーバーでは、ブラウザーの設定一覧か端末のメニューで **セットアップ管理の HTTPS 設定を更新する** を開きます。専用の Nginx 設定の管理元を確認できれば、自動更新を無効にしたり再び有効にしたりできます。管理記録のない旧設定は、完全一致を確認できた場合だけ管理者が一度承認します。独自に管理している場合は承認しないでください。今後の更新方針だけを保存します。稼働中の Nginx 設定は変わりません。

[Admin Web](/admin/system/) — **HTTPS 設定の管理**

`n624-latex admin system status --json` は HTTPS の管理状態を表示します。更新ヘルパーが最新の状態を確認できない場合は `unavailable` です。`managed` でも自動更新できるとは限りません。独自のプロキシは引き続き運用者が管理してください。

- サーバーで方針を確認 — `sudo n624-latex server config ingress-policy status --format text`
- セットアップ中断後の確認 — `sudo n624-latex server config status`
- セットアップの復旧が必要な場合のみ — `sudo n624-latex server config recover`

再読み込みが未完了の場合や競合がある場合は、記録を削除せず、作業を止めてサーバーで確認してください。

## 中断した変更を確認する

- 適用開始後にブラウザー等の接続が切れた場合は、まず同じ操作の結果を確認してください。
- ウィザードのプロセス自体が終了した場合は、同じ対象でウィザードを再起動し、Web の **Recover** または端末の **`RECOVER`** を選びます（所有者が登録済みなら既存の登録を使って確認ステップまで再開します。なお、この設定復旧がデータベースを過去のバックアップへ巻き戻すことはありません）。
- 復旧用ファイルには TLS や OIDC の機密設定が含まれる場合があるため手動で編集せず、問い合わせ時は画面のエラーコードと発生段階だけを伝えてください。

## 端末で開く

```sh
sudo /usr/bin/n624-latex server setup --cui
```

カテゴリを開き、変更する項目を選んで値を入力します。Enter で現在の値を維持できます。変更後はメニューに戻って内容を確認してください。LAN の自動 HTTPS はネットワークと HTTPS のカテゴリで選択します。

初回は前提条件と空き容量が表示されます。構築後のエージェント登録はスキップできます。構築済みのサーバーでは準備状態や更新後の復旧状態を確認し、エージェント管理や障害時のローカル管理を選べます。`APPLY` の入力前に対象を確認してください。外部キーの一括失効は変換用キーも対象です。TeXの操作理由と結果は `n624-latex admin` の `tex` → `history` で確認できます。

端末では `config apply`、HTTPS リレーの切り替え、チケット鍵の交換と削除で `--approval` を省き、内容を確認して `y` で適用できます。`restore apply` ではバックアップ名を正確に入力します。

復元が中断したら、一覧が開かなくても復元メニューで `RECOVER` を選び、`RECOVER` と入力して確認します。

### 端末での非対話設定 {#non-interactive-server-settings}

初回の独自 HTTPS、Cloudflare、既存の認証切替、公開設定、Runtime 制限、アイドル設定は非対話コマンドでも設定できます。スキーマを確認し、プレビューの差分と影響を確認してから、その承認 ID を `approval` に設定して同じ変更を適用します。

[初回設定](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress)（`--scope initial`）では `--reason` を省きます。次の例は構築済みのサーバーのキュー上限を変更します。

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

既定は JSON です。表で読むには `--format text` を付けます。終了コードは成功 0、入力、承認の不備 2、認証、権限の不足 3、操作失敗 4、復旧が必要 5 です。中断したら `server config status` で確認し、必要に応じて `server config recover` を使います。認証を切り替える前に `server auth prepare-owner` で移行先の認証方法を既存 Owner に準備します。秘密情報は標準入力か権限を制限したファイルで渡します。 [初回設定、秘密情報の渡し方、JSON 仕様](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### 端末でのログイン設定の復旧 {#interactive-auth-recovery}

`server auth oidc status` で OIDC の状態を確認します。端末で `server auth oidc confirm --owner-id ID` を実行し、所有者が新たにログインした後に承認します。`server auth oidc discard` は以前のシークレットのローカルコピーを削除します。 漏えいしたシークレットは直ちにプロバイダーで失効させ、ローカルに保管したコピーを削除してください。

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

root 専用の非公開の端末を使い、端末の記録を止めてください。OIDC では事前にエッジでの本文、クエリ、ヘッダー、応答の記録も止めてください。 以前のログイン設定に戻すには `POLICY`、確認済みの以前の OIDC シークレットに戻すには `RETAINED` を入力します。入力は表示されません。承認前は `Ctrl+C` で中止できます。

**OIDC**  プライベートウィンドウで信頼できる公開サイトの `/login/recovery/` を開きます。HTTPS のホストとポートを照合してから使い捨てコードを入力し、ログイン前にプロバイダーのアドレスを確認してください。

### 稼働中のキュー上限を変更する

管理CLIの `system config` で、各設定の実効値、設定元、ホスト既定値、単位、設定可能範囲を確認できます。例えば、待機中や実行中など、未完了ジョブの全体上限を50件に変更するには次を実行します。

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

上書きを解除してホスト既定値に戻すには、次を実行します。

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[設定](/admin/settings/) → **最大キュー長** → **編集**。上書きを解除するときは「ホスト既定値に戻す」を選び、理由を入力して確定します。上書きと解除には管理APIの書き込み権限が必要です。上限が現在より高くなる操作にはOwner権限が必要です。

管理画面の「ユーザー」で対象者の「使用量と上限」を開くと、保存容量と未完了ジョブ数の使用量、上限、設定元を確認できます。引き上げには解除で上がる場合も含めて所有者権限が必要です。引き下げてもデータは削除されず、受付済みのジョブは続行します。自分の上限は保存容量の画面と `n624-latex projects storage <project-id>` で確認できます。

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### レンダリングの開始条件 {#start-conditions}

Worker は開始前に、空き RAM、メモリ圧迫、ディスク I/O 圧迫、ストレージの空きを確認します。1 つでも条件を満たさない間、新しいジョブは待機し、条件を満たすと自動で始まります。実行中のジョブは継続します。この確認はメモリを予約せず、実行中のメモリ上限も変えません。

圧迫の値（Linux の PSI）は、直近 10 秒間に、動作中のすべての処理がメモリまたはディスク I/O を待って止まっていた時間の割合です。既定の上限はメモリが 10%、ディスク I/O が 50% です。0 より大きく 100 以下の割合か、その確認を行わない `off` を指定します。`off` にしても空き RAM の確認は続きます。

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

メモリ圧迫の上限は `renderer_memory_psi_limit_percent` です。上限を高くするか`off`にすると、ホストのメモリ不足やストレージの過負荷の最中でも処理が始まることがあります。変換により他のサービスが遅くなったり、メモリが不足したりする場合があります。上限の引き上げと `off` には Owner 権限が必要です。PSI に対応していないホストでは、この確認を省きます。

定期バックアップ、TeX の定期更新、イメージの自動整理、期限切れファイルの追加の整理も、開始前にこの負荷を確認します。バックアップとイメージの処理が同時に始まることも避けます。定期バックアップは最大 30 分、TeX の更新とイメージの整理は最大 24 時間待ち、その後は負荷が高くても開始します。ただし、ストレージの空きが不足したままの場合、TeX の更新は開始せずにエラーを表示します。ファイルの追加の整理は、必ず実行される 1 時間ごとの整理に引き継ぎます。セキュリティ更新、復旧、アプリの更新、手動で開始した処理は待ちません。待機中の処理と理由は[システム画面](/admin/system/)で確認できます。

### 稼働状態とメトリクス {#operating-states}

管理Webのシステム画面の「稼働状態」と、`n624-latex admin system status --json` の `health` で、各サービス、Worker、Docker、新しいジョブの受付、レンダリングの開始を別々に確認できます。

- 待機中は正常な停止です。次のリクエストやジョブが届くと起動します。
- ホストの資源が足りない間、レンダリングは待機し、回復すると自動で始まります。障害ではないため、サービスの再起動は不要です。
- 「未確認」は、現在の情報がないことを示します。Docker は Worker が使ったときにだけ確認します。

監視システム向けに、Prometheus 形式のメトリクスも出力できます。初期設定では無効です。有効にしても、読み取れるのはこのホストの管理者だけで、ローカルのソケットを使います。Web サイトや API からは取得できません。履歴の保存や外部への送信は行いません。設定を適用すると Worker が再起動します。

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

各値の意味、Prometheus の node exporter への接続例、制限は[稼働状態とメトリクスの説明（英語）](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md)を参照してください。

### Image Manager でビルド {#runtime-builder}

既定はオフです。有効にする前にビルダーを準備してください。使用中の Runtime は変わりません。 [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md)、`renderer.env`、`RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### プレビュー用に以前の描画イメージを残す {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — オフにすると容量を節約できます。元のイメージがないときは現在のイメージでプレビューを作るため、見た目が変わることがあります。保存済みの PDF と作成済みのプレビューは変わりません。

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### 長い資源不足の間だけ新しいジョブを制限する {#shortage-limit}

既定では、資源が不足している間もジョブを受け付け、待機させます。どのジョブも開始できない状態が指定した分数だけ続いたときに、新しいジョブの受付を止めることもできます。5〜1440 分を指定します。既定値の `0` は無効です。

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

制限中は、新しいジョブ、新しい下書きプレビュー、再試行が `503 RESOURCE_SHORTAGE` を返します。受付済みのジョブは待機を続け、状態の確認、キャンセル、成果物の取得もできます。処理を開始できると測定されたとき、資源を読み取れないとき、または 2 分間測定がないときに制限は終わります。再び制限するのは、指定した時間がもう一度経過した後です。保守モードとは独立しており、この制限が保守モードを変えることはありません。

制限中かどうかは[システム画面](/admin/system/)で確認できます。時間の延長と無効化には Owner 権限が必要です。上の 30 分は例であり、測定に基づく推奨値ではありません。同じ画面の「待機時間」を観察し、そのホストで普段起こる資源不足より長い時間を選んでください。

### レンダリングと Source の保持 {#render-retention-controls}

**既存データに保持設定を適用** — `POST /system/retention`、`admin:jobs:write`

- **変更するデータ** — 変換結果 (`outputs`) / 入力ファイル (`sources`)
- **適用範囲** — 1人の利用者 (`--user <user-id>`) / 全員

管理画面で「変更せず次のページへ」を選ぶと、今のページは変更されません。適用すると、このページの対象件数分だけ期限が短くなります。内容が変わった場合は「最新の内容を確認」で同じページを見直し、改めて確定してください。

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

利用者の上限画面で保持時間と長期保存の許可を変更できます。解除を含む履歴の延長はオーナーのみ可能です。

- 次回の整理 — 入力履歴の保存期間 (`source_history_retention_days`), 監査ログの保存期間 (`audit_log_retention_days`).
- 新規プロジェクト (`project_output_mode`) — 期限付き `timed`, 最終版のみ `final`, 選んだ変換 `individual`, 成功した最新の変換 `latest`, 成功した変換すべて `all`
- 変換結果を期限なしで保存することを許可 (`allow_project_artifact_pinning`) — はい `allow`, いいえ `deny`

全体または利用者別の設定で期限なしの保存を許可しない場合、既定の設定にかかわらず新規プロジェクトの結果は期限付きになります。すでに期限なしで保存した結果に期限は付きません。

`--user` でサーバーの上限内で利用者別に制限できます。`allow_project_artifact_pinning` を `deny` にすると新しい長期保存を禁止します。保存済みの成果物は残ります。禁止を解除できるのはオーナーだけです。

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

[管理画面の設定](/admin/settings/)で現在の設定を確認し、変更の影響をプレビューできます。CLI では `n624-latex admin system config preview <key> [value]` を使用します。単発の成果物、Project の成果物、単発 Source の保持期間を個別に設定でき、新規ジョブに受付時の値が記録されます。下書きプレビューにも受付時の保持設定が記録されます。新たに受け付けるジョブに適用されます。保持設定が記録されていない古い項目は、ホストの既定値に従って整理されます。[レンダリングの保持とダウンロード中の保護](/docs/api/#render-retention)を参照してください。

### 旧版、手動配置の場合

> [!DETAILS] server-setup.mjs を直接実行する手順
>
> APT を使わず、専用ユーザー、Node.js、rootless Docker を用意して `/opt/latex-renderer/current` に検証済みリリースを手動配置したサーバーでは、`server-setup.mjs` を直接呼び出します（未構築サーバーの手動準備は[セルフホストの手動手順](/docs/self-hosting/#現在の提供状況)を参照）。
>
> | したいこと                 | 起動時の引数 | 条件                                                                    |
> | -------------------------- | ------------ | ----------------------------------------------------------------------- |
> | 既存の認証や実行制限を変更 | `--existing` | 所有者が登録済みで、サービスが正常稼働中                                |
> | 初めて設定と所有者を登録   | `--initial`  | 準備済みリリースと Runtime があり、運用中の設定や DB が未作成           |
> | 管理下の専用 HTTPS を変更  | `--ingress`  | 専用の standalone HTTPS を使用中（既存の共有 Nginx からの移行は別作業） |
>
> - **端末（CUI）で開く場合**：
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **ブラウザー（Web）で開く場合**：
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

実装詳細：[ウィザードの入力形式と復旧の実装仕様](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md)

## チケット署名鍵 {#ticket-keys}

署名鍵はサーバー設定（`server setup --web` または `server setup --cui`）で交換します。API の再起動には数分かかります。実行中のレンダリングは続きます。通常は35分後に旧鍵を削除します。漏えい時は所有者が管理画面の「システム」で直ちに失効させます。旧鍵のチケットは使えなくなります。

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

復旧待ち：`sudo n624-latex server config recover`

## フォントの設定と実行条件 {#font-status}

導入済みのサーバーで端末のメニューから「フォントの設定と実行条件」を選ぶと、確認方法が表示されます。

**管理者としてログイン → [フォント](/admin/fonts/) → 外部からの取得**

外部からの取得は初期設定ではオフです。配布元は Google Fonts だけが選択されています。オフのままでも、利用者は自分のフォントを、管理者は共有フォントを手元のファイルから追加できます。

「取得を許可」を選び、使う配布元を指定します。必要に応じて「一般の利用者にも許可」を選び、保存します。

管理者が配布元からの取得を許可し、所有者が対象と週次の通常更新を有効にします。安全性は自動で検査します。固定版は更新せず、復元後の一時停止も維持します。

参照中の古い版は保護します。最後の参照がなくなってから30日以上たつと削除の対象になります。サーバーは書庫の作成、検査、公開が終わり、作成処理がフォントを読み終えたことを確認します。現在の世代で同じ書庫の検証に成功した記録も必要です。

古い版の削除は外部送信の完了を待ちません。送信に失敗した場合は引き続き通知します。

CLI で自分の更新対象と履歴を確認するには、自分の管理キーで次を実行します。キーにはシステム情報を読み取る権限 `admin:system:read` が必要です。「古い版の削除（固定値）」は、削除の実行状況を示すものではありません。

`n624-latex admin system font-updates --format text`

## 通知の送信 {#notification-delivery}

既定では送信しません。導入後にサーバー所有者が Web または端末で送信先ごとに種類を選び、保存してテストします。HTTPS と32文字以上の HMAC 鍵、または SMTP を設定します。SMTP は接続時から TLS を使う方式（通常465番）か、STARTTLS で暗号化する方式（通常587番）を選びます。

フォントの通知は種類ごとに選べます。個人用フォント名、ファイル名、文書名、プロジェクト名は送りません。

種類を選びます。宛先欄をすべて空にすると現在の宛先を維持します。変更または無効化すると送信待ちを削除します。宛先を変えない場合は、選択を外した種類の送信待ちだけを削除します。

テストは保存済みの宛先に送ります。先にその送信方法の変更を適用し、確認画面で ID を確認してください。ID は宛先を変更すると変わります。アドレスは表示しません。

送信待ちはテストの受け付けを示します。到着は宛先で確認してください。受け付けたか不明な場合は、再試行の前に管理 Web の通知画面で送信状況を確認してください。

確認中にその送信方法の宛先や通知の種類が変わると、保存、停止、テストは中止されます。「通知の送信」を開き直し、最新の設定を確認してください。

発生と解決を送信します。失敗時は最大5回まで試行します。所有者は送信待ち件数と失敗を確認し、設定を直してテストしてください。

**Webhook (JSON)**

| 項目 | 内容 |
| --- | --- |
| `id` | イベントID |
| `kind` | 通知の種類 |
| `state` | 状態 |
| `severity` | 重要度 |
| `time` | イベント日時 |
| `text` | 通知文 |
| `link` | 通知画面へのリンク |
| `backupFailure` | [失敗理由（任意）](/docs/backups/)。例：`data_growth`（実行中にデータが増えた） |
| `nextBackupAt` | 次回の自動バックアップ日時（UTC、任意） |

最後の2項目は `backup_failed` の `opened` のときだけ送ることがあります。

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
