---
slug: self-hosting
category: セルフホスト
title: 自分のサーバーで運用する
description: 対応するサーバー構成、導入前の準備、初期設定、更新とバックアップを説明します。
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "c6bf33bd1db8"
---

## 現在の提供状況

新しいサーバーは、[APT パッケージ](/docs/client/#debian-ubuntu-の-apt-パッケージ)を入れてセットアップウィザードで構築できます。ウィザードで HTTPS、ログイン方法、最初の管理者（Owner）を設定します。

### 初回導入の順序

1. **サーバーを準備する。** [対応 OS と公開方法](#対応する構成)を確認し、[Docker Engine と Nginx を準備](#準備するもの)します。
2. **APT パッケージを入れる。** [Debian / Ubuntu の手順](/docs/client/#debian-ubuntu-の-apt-パッケージ)で `n624-latex` をインストールします。
3. **構築する。** 非 root のデプロイ用アカウントで `sudo /usr/bin/n624-latex server setup --plan` を実行します。表示された不足項目を解消したら、[ブラウザーでセットアップ](/docs/server-setup/#ブラウザで開く)を進めます。
4. **最初の PDF を作る。** 設定した HTTPS URL を開き、[ログインしてテスト文書を変換](#導入完了の確認)します。最初の TeX 実行環境はセットアップで用意されます。

既存サーバーのバージョンを上げる場合は [管理画面で更新する](/docs/updates/)に進みます。tarball から構築する場合は [手動配置の手順](#v1-6-9をダウンロードして検証)を参照してください。

## LAN 内の自動 HTTPS

LAN 内で利用するときは、**Akebi** でプライベート IP アドレスから決まる HTTPS URL を設定できます。共通の証明書サービスを使う設定から始められます。[LAN で HTTPS を使う（Akebi）](/docs/lan-https/)

## 対応する構成

APT で新規構築できるのは、`systemd` が動作する単一の Debian 12、13 または Ubuntu 24.04、26.04 ホスト（amd64、arm64）です。LaTeX の変換には専用ユーザーの rootless Docker が使われます。

| 公開方法（`DEPLOYMENT_MODE`） | 入口（Ingress） | 選べるログイン方法 |
| --- | --- | --- |
| `standalone` | Nginx、Caddy、Apache のいずれか、または LAN HTTPS（Akebi） | ローカルパスワード、OIDC、または両方併用 |
| `cloudflare` | Cloudflare Tunnel ＋ Worker | Cloudflare Access、またはネイティブ認証（パスワード、OIDC、または両方併用） |

- **OIDC**：組織で運用中の ID プロバイダー（IdP）を使う場合に適しています。
- **Cloudflare Access**：Cloudflare 側で利用者用の Access Application を用意します。
- **ローカルパスワード**：外部 IdP を使わず、サーバー管理画面で利用者を登録します。
- **パスワードと OIDC の併用**：ネイティブ認証（`AUTH_BACKEND=native`、`AUTH_PASSWORD_ENABLED=true`、`AUTH_OIDC_ENABLED=true`）で両方を有効化できます（従来の単一方式は `AUTH_MODE` で指定）。

## 準備するもの

管理用ツールは信頼できるパッケージから root だけが書き込めるディレクトリに導入します。個別に導入した [Node.js 24/26 と Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) はセットアップ前に登録します。更新時は[更新前の確認](/docs/updates/#update-preflight)に従ってください。

Updater 用に 4 GiB の空きを確保します。バックアップを送信する場合は、`BACKUP_UPLOAD_EXECUTABLE` に `/usr/local/bin` 以外の場所にある信頼できるプログラムを指定します。

- **作業アカウント。** 非 root のアカウントで接続し、サーバー設定コマンドを `sudo` で実行します。
- **ディスク。** 初回の事前確認では `/opt` と `/var/lib` の各ファイルシステムに **5 GiB 以上の空き**が必要です。これに加えて TeX イメージ、リリース、成果物、暗号化バックアップの分を確保してください。
- **Docker Engine。** 公式リポジトリから Docker Engine と `docker-ce-rootless-extras` を導入します。ウィザードが変換用の rootless Docker を構成します。[Docker の公式手順（Debian）](https://docs.docker.com/engine/install/debian/)：[Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- **Nginx。** `sudo apt install nginx` で導入します。Caddy、Apache、Cloudflare で公開する場合も、APT 版の新規セットアップは Nginx の存在を確認します。
- **公開経路と TLS。** 独自の HTTPS を使う場合はホスト名、証明書、秘密鍵を用意し、組み込み HTTPS で使うアドレスとポートを空けます。Cloudflare を使う場合は Tunnel、DNS、Worker を準備します。[LAN HTTPS を選ぶ場合の前提](#lan-内の自動-https)
- **認証情報**：
  - OIDC：issuer URL、Client ID、Client Secret、最初の所有者の固定 `subject`
  - Cloudflare Access：Access Application の情報と所有者の `subject`
  - パスワード：所有者のログイン名と初期パスワード
- **外部通信要件**：サーバーから GitHub（Releases / Attestations）、GHCR（`ghcr.io`）、TeX Live アーカイブ、Debian / Ubuntu パッケージリポジトリへ HTTPS 接続できること。
- **APT パッケージ。** Node.js はパッケージに同梱されます。[APT パッケージの導入手順](/docs/client/#debian-ubuntu-の-apt-パッケージ)

## 導入完了の確認

1. 設定した HTTPS URL の `/admin/` を開き、セットアップで登録した所有者としてログインします。
2. 同じ HTTPS URL の `/app/` を開き、[サンプルの `main.tex`](/docs/#最短でpdfを作る)を選んで **PDFに変換** を押します。
3. 結果画面から PDF を開き、サンプルの本文が表示されることを確認します。

> [!DETAILS] サービスと出力を追加で検証する
>
> 管理者は公開 URL 経由で変換するスモークテストを実行できます。テストで発行した API キーは直後に失効します。
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> 一般利用者としてのログイン、公開ガイドの閲覧、TeX 環境に表示される言語とイメージ、日本語や SVG など運用で使う出力も確認できます。

### 利用者と API キーの発行

所有者として `/admin/` にログインできたら、利用者を登録します。ログイン方法が複数ある場合は、先に方法を選びます。

- パスワードでログインする場合は、12文字以上のパスワードを入力するか、**パスワードを生成**を選びます。生成したパスワードは登録前に**コピー**して安全に保管してください。登録後は表示できません。
- **Cloudflare Access / OIDC**：先にアプリのURLを案内します。ログイン後に**利用を申請**を選びます。**管理 → ユーザー**で本人を確認し、ロールを選んで**承認**するか、**承認しない**を選びます。所有者だけが、名前やメールアドレスで既存ユーザーを選んで紐付けられます。選んだアカウントの全権限が付与されます。承認後に再度ログインします。申請は14日で失効し、承認されなかった場合は7日後に再申請できます。申請が無効な場合は「ユーザーを作成」の**識別子を指定して登録**を選びます。
- **Web、Remote MCP の利用者**：管理画面の**ユーザー**から利用者を作成し、ログイン方式に対応する識別情報を登録して Web アプリの URL を案内します。
- **CLI、Local MCP、HTTP API の利用者**：管理画面で利用者に紐づく**サービスアカウント**を作成し、**APIキー → APIキーを発行**から `render:create` と `render:read:own` を付けたレンダリングキー（`lrk_...`）を発行して安全な経路で渡します。サービスアカウントが無効の間はAPIキーも使えません。有効に戻すと、所有者が有効で、失効も期限切れもしていないキーはまた使えます。

### 発行済み API キーのシークレットを受け取れなかった場合

発行が完了していても、一度だけ表示されるシークレットが利用者に届かなかった場合は、発行済みのキーを失効させ、同じサービスアカウントに必要なスコープで新しいキーを発行します。

管理 CLI では、発行済みのキー ID、サービスアカウント、スコープを確認してから、失効と新規発行を行います。次はレンダリングキーの例です。ID、名前、スコープは実際の値に置き換えてください。

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

管理画面では、`/admin/` の **APIキー**を開き、名前とプレフィックスで対象のキーを探します。**詳細**でキー ID、サービスアカウント、スコープを確認し、その行の**失効**を押して確認画面でも**失効**を押します。続けて **APIキーを発行**を開き、サービスアカウント、キーの種類、必要なスコープを選び、名前を入力して**発行**を押します。**コピー**でキーを安全な場所に保存してから、**閉じる**を押します。キーは再表示できません。安全な経路で利用者に渡してください。

## 公開ゲートウェイに接続する {#ai-relay}

管理者が最初に一度だけ、HTTPS リレーかエージェントを有効にします。

**HTTPS**

サーバー設定で **HTTPS リレー** を開き、公開アドレスを確認します。HTTPS の 443 番ポートで `/mcp` と `/.well-known/oauth-protected-resource/mcp` が必要です。

状態は `sudo n624-latex server ai https status --json` でも確認できます。`sudo n624-latex server ai https enable` または `sudo n624-latex server ai https disable` で変更内容を確認し、同じコマンドに `--approval ID` を付けて承認します。通常は Remote MCP が再起動します。障害などで停止している場合は、起動せずにリレーを無効にできます。次回起動時もリレーは無効です。無効にしてもエージェントと共用の鍵は残ります。

**エージェント**

`server ai` の旧名 `server chatgpt` も使えます。`--skip` で設定を見送れます。`sudo n624-latex server ai --connect https://latex-mcp.n624.jp` で登録し、サービスを別途設定して起動します。`sudo n624-latex server ai --status` で状態を確認します。

`--stop` は停止と無効化、`--retire-key` は鍵の失効後に停止と無効化を行います。鍵を交換するには登録コマンドに `--rotate-agent-key` を追加します。交換に成功したらエージェントを再起動します。`--retire-key` の後に登録し直した場合は、代わりに `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` を実行します。

[アプリを追加する](/docs/ai-connections/#アプリを追加する)

### ChatGPT の添付ファイル {#chatgpt-attachments}

Remote MCP に直接接続する場合と HTTPS リレーでは、Renderer がファイルを取得します。`REMOTE_MCP_FILE_ORIGINS` が未設定または空なら取り込みは無効です。エージェントでは[ゲートウェイの設定](#public-mcp-gateway)を使います。

OpenAI は配信ホストを公表していません。配信元が変わると個別指定では取得できなくなります（`ATTACHMENT_ORIGIN_INVALID`）。ChatGPT には `/etc/latex-renderer/renderer.env` で `REMOTE_MCP_FILE_ORIGINS=*` を指定するのが実用的です。

> [!WARNING]
> `*` は単独で使います。個別指定と混ぜると起動できません。`mcp:render` を持つログイン済みの利用者は、時間、容量、同時実行数の範囲内で、公開 HTTPS URL（443 番ポート）からの取得をサービスに依頼できます。
>
> どちらの設定でも認証情報やフラグメントを含む URL、リダイレクト、IP アドレスの直接指定、非公開アドレス、既知の Renderer とゲートウェイのホスト名は拒否されます。未登録の別名は判別できません。署名付き URL や配信ホスト名はログに残さないでください。

`sudo systemctl restart latex-renderer-remote-mcp.service` を実行します。ChatGPT でツールを再読み込みし、`get_renderer_capabilities` の `attachmentImport` を確認して ZIP の取り込みと PDF 検査を試します。無効にするには `REMOTE_MCP_FILE_ORIGINS` を空にし、再起動して再読み込みします。

個別指定する場合だけ、Remote MCP に直接接続したテストアカウントで `get_profile` を呼びます。その ID を `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` に設定し、再起動して再読み込みします。ChatGPT にサンプルを添付して `verify_attachment_delivery_origin` を呼ぶと、ファイルを取得せず HTTPS オリジンだけを返します。公開ゲートウェイではこのツールを使えません。

確認した HTTPS オリジン（DNS 名、443 番ポート）を `REMOTE_MCP_FILE_ORIGINS` にカンマ区切りで指定します。`REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` を削除し、再起動して再読み込みします。

### 公開ゲートウェイを自分で運用する場合 {#public-mcp-gateway}

`/etc/latex-renderer-mcp-gateway/gateway.env` を編集します。新規アップロードの受付を止め、実行中の操作、アップロード、完了処理の再試行が同じプロセスで終わってからゲートウェイを再起動します。

外向きのエージェントではゲートウェイが取得します。`GATEWAY_FILE_ORIGINS` が未設定なら `https://files.oaiusercontent.com` だけを許可し、空なら取り込みを無効にします。確認済みのオリジンをカンマ区切りで指定します。ChatGPT には `GATEWAY_FILE_ORIGINS=*` が実用的です。[取得できる範囲と除外条件](#chatgpt-attachments)は共通です。再起動後にツールを再読み込みし、ZIP と PDF で試します。

- [添付の上限](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), エージェント中継 (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- 通常の呼び出しの同時実行数は `GATEWAY_MAX_OPERATIONS`（プロセスあたり 256 件）、`GATEWAY_MAX_OPERATIONS_PER_PROFILE`（通常はプロファイルあたり 32 件）までです。各上限は `0` で解除できます。以前の `GATEWAY_MAX_OPERATIONS=2` が残っていると 2 件までなので、値を増やすか行を削除します。
- `GATEWAY_QUEUE_WAIT_MS` は通常 10000 ミリ秒で、`0` なら即座に拒否します。待機件数は `GATEWAY_MAX_QUEUED`（全体で 16 件）、`GATEWAY_MAX_QUEUED_PER_PROFILE`（通常はプロファイルあたり 4 件）で制限します。待機枠が埋まっているか待ち時間を過ぎると `gateway_busy` が返ります。ダウンロード開始前の待機にも適用されます。
- `GATEWAY_ORDINARY_RESPONSE_BYTES`（既定 160 KiB）を超える応答は全体を `GATEWAY_LARGE_BUDGET_BYTES`（既定 48 MiB）に計上します。`GATEWAY_MAX_RESPONSE_BYTES`（設定例 24 MiB）は応答ごとの上限です。全体またはプロファイル別の上限（`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`）に達すると、新しい呼び出しと HTTPS およびエージェントのファイル通信の読み取りが待機します。キャンセルは可能です。実行枠や待機枠、メモリを確保している応答は、サイズにかかわらず、送信準備が整ってから既定で 60 秒以内に送信を終える必要があります（`GATEWAY_REPLY_DELIVERY_MS`）。[サービスのメモリ上限](#service-memory-limits)と[設定一覧](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md)も確認してください。

既定の `GATEWAY_NATIVE_UPLOADS=off` では直接アップロードを表示しません。`test` は指定したプロファイル、`on` は全プロファイルが対象で、いずれも `mcp:render` が必要です。全権限があれば既定で 74 個、有効時は 77 個のツールが使えます。ダウンロードと URL からの取り込みには影響しません。

`test` では各アカウントでゲートウェイ経由で `get_profile` を呼び、`structuredContent.id` を `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` に設定します。重複しない ID を 1 件以上、空白なしのカンマ区切りで入力します。`off` と `on` では空にします。

## 更新とロールバック

### アプリケーションを更新する

[更新前の確認](/docs/updates/#update-preflight)

- アプリ本体を更新するには、所有者として **管理 → 更新** を開きます。[正式版への更新とロールバック](/docs/updates/)
- TeX Live の版や言語を変更するには **管理 → TeX環境** を開きます。[TeX 環境の設定](#tex環境の初期設定)

> [!DETAILS] 履歴資料と特殊な復旧手順へのリンク
>
> ### v1.2.xのroot Updaterから権限分離Updaterへ移行する場合
>
> [権限分離 Updater への移行手順](/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)を参照してください。
>
> ### GNU tarの展開がFunction not implementedで停止する場合
>
> [展開エラーの確認手順](/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合)を参照してください。
>
> ### mutation lockが使用中と表示される場合
>
> [ロックを使用している処理の確認手順](/docs/reference/#mutation-lockが使用中と表示される場合)を参照してください。

## バックアップ

定期バックアップと更新直前の復旧点の作成、復元テスト、データ復旧の手順は、[バックアップを作成、検証、復旧する](/docs/backups/)を参照してください（復元後に監査ログの出力位置不一致が出た場合は[監査ログの復旧](/docs/reference/#監査ログの復旧)を参照）。

## 問題が起きた場合

| 状況 | 最初に確認すること |
| --- | --- |
| `/app/` へ到達できない | DNS、TLS 証明書、Tunnel / リバースプロキシ設定、ループバックサービスの起動順序 |
| 管理者だけログインできない | Owner の明示的な identity / credential、`AUTH_MODE`、issuer / audience、ロール設定 |
| TeX Image を取得できない | `ghcr.io` への HTTPS 疎通、Package の公開設定、指定タグのアーキテクチャ対応 |
| TeX 変更が長時間終わらない | 操作 ID（operation ID）と Image Manager の redacted ログ |
| アプリ更新が拒否される | 対象リリースが immutable か、asset digest、アップグレード経路、ディスク空き容量 |
| host bootstrap が unsafe path で止まる | `/var/lib/latex-renderer` が所有者 `root:latex-renderer`、mode `2770` になっているか |
| 更新画面だけ起動しない | リリース内の `client-dist/manifest.json` の有無と Admin Web のサービス状態 |
| レンダリングが開始されない | キュー状態、ディスク空き容量（5 GiB 以上か）、worker サービス、rootless Docker ソケット |
| 更新直後に問題が起きた | 新規ジョブ受付を止め、新旧の Release / Runtime を確認してからロールバックを判断 |

調査時は操作 ID、失敗した段階、安全なエラーコードを控えてください。あわせて[問題解決ガイド](/docs/troubleshooting/)、[アカウント、文書の安全な扱い](/docs/security/)、[デプロイ構成の詳細と設定ファイル一覧（DEPLOYMENT.md）](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md)も参照できます。

## サービスのメモリ上限 {#service-memory-limits}

常駐するサービスには、メモリとタスク数の暫定的な上限が設定されています。値は本番ホストでの計測後に見直します。

| サービス | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`、`latex-renderer-admin-api`、`latex-renderer-internal-api`、`latex-renderer-remote-mcp` | 1 GiB | 1.5 GiB |
| `latex-renderer-public-mcp-gateway` | 1.5 GiB | 2 GiB |
| `latex-renderer-web`、`latex-renderer-standalone-gateway`、`latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

各サービスには `TasksMax=256`、`MemorySwapMax=0`、`OOMPolicy=stop` も設定されています。カーネルがメモリを確保するためにユニット内のプロセスを終了すると、systemd がサービスを停止して再起動します。

上限はユニットごとに適用され、単一のサービスによるメモリの過剰な消費を抑えます。ホストの RAM を予約する仕組みではなく、ホスト全体でメモリが不足することもあります。3 つの API、リモート MCP、Web の `MemoryMax` の合計は約 7 GiB、スタンドアロンゲートウェイを含めると約 8 GiB で、小規模なホストの RAM を超えます。同じホストに公開 MCP ゲートウェイを置く場合はさらに 2 GiB、エージェントを置く場合はさらに 1 GiB 加わります。小規模なホストでは、使用するユニットの上限の合計に、レンダラーワーカー、レンダリングジョブ、OS に必要な余裕を加えても RAM に収まるように上限を下げてください。

Node.js はこの上限から JavaScript ヒープの大きさを決めるため、`MemoryHigh` は事実上ヒープの上限になります。ヒープの上限は値の半分強で、768 MiB では約 432 MiB、1 GiB では約 560 MiB、1.5 GiB では約 864 MiB です。以前のリリースでは、ホストの RAM からヒープの大きさが決まっていました。

上限を変えるには、実際に動いているユニット名に対して `sudo systemctl edit UNIT` を実行し、新しい値を追加してからサービスを再起動します。

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

統合 Web サービスより前に導入したホストでは、Web サービスが `latex-renderer-admin-web.service` の名前で動いています。その場合はこの名前に drop-in を置きます。どちらが読み込まれているかは `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` で確認できます。`/etc/systemd/system/UNIT.d/` の drop-in はアプリケーションを更新しても残ります。

公開 MCP ゲートウェイとエージェントの上限は、設定したリクエストの上限に見合う必要があります。`gateway.env` の `GATEWAY_MAX_*` や `agent-limits.env` の `RENDERER_RELAY_MAX_*` を上げるときは、同じサービスの `MemoryHigh` と `MemoryMax` も上げてください。停止の原因の見分け方は、問題解決ガイドの[サービスのメモリ上限](/docs/troubleshooting/#service-memory-limits)を参照してください。

## レンダリング出力ストレージ {#output-storage}

出力ストレージは、レンダリングの各工程で生成する一時ファイルの置き場です。Worker は結果を受け取る前に、出力ファイルの論理バイト数、ファイル数、ディレクトリ数も検査します。保存済みの文書や成果物には別の容量制限が適用されます。

| 方式 | ホストの条件と保護状態 |
| --- | --- |
| `auto`（自動、推奨） | ext4 ボリューム、プロジェクトクォータの順に試し、ファイルシステムで両方の上限を確認できる方式を選びます。どちらも利用できない場合は監視に切り替えます。ループデバイスやプロジェクトクォータを利用できない LXC などでもレンダリングを継続できます。 |
| `ext4-volume`（ext4 ボリューム） | Worker の検証後に**完全**。利用可能なループデバイス、ボリュームを作る空き領域、`e2fsprogs` と `quota` が必要です。ホストサービスが専用の ext4 ボリュームを用意し、バイト数と inode 数を制限します。 |
| `project-quota`（プロジェクトクォータ） | Worker がバイト数と inode 数のハード上限を検証できる場合に**完全**。既存の ext4 または XFS のストレージで有効なプロジェクトクォータと、クォータ用ツールが必要です。ソフト上限や Worker が読み取れない上限は未検証として表示します。セットアップは専用ディレクトリに上限を設定します。XFS は `prjquota`、ext4 は `project` と `quota` のファイルシステム機能とプロジェクトクォータの有効化が必要です。 |
| `zfs-quota`（ZFS クォータ） | 最大で**部分的**。OpenZFS のツールと POSIX ACL のサポートが必要です。確認できたデータセットの `quota` または `refquota` が共有のバイト上限になります。プロジェクトのバイト数とオブジェクト数の上限は非同期で適用されるため、別に表示します。 |
| `btrfs-quota`（Btrfs クォータ） | 最大で**部分的**。`btrfs-progs`、専用サブボリューム、Worker が読み取れるクォータ情報が必要です。qgroup または simple quota の上限を確認できれば、共有のバイト上限になります。この方式ではファイル数の上限は適用されません。共有エクステントやスナップショットの多い環境ではクォータの集計負荷が増えることがあります。 |
| `external-storage`（外部ストレージ） | Worker が確認できた上限に応じて**部分的**または**監視のみ**。Proxmox LXC のマウントポイント、専用パーティション、LVM、データセット、サブボリューム、クォータ付きディレクトリなどを事前に用意します。上限はストレージ領域全体に適用されます。 |
| `tmpfs`（非推奨） | Worker がマウントを確認すると**完全**。TeX と出力がホストの RAM を共有するため、大きな文書ではメモリ不足になることがあります。出力枠を TeX のメモリ上限と起動時に必要な空きメモリに加え、両方を賄えない場合はセットアップで警告します。 |
| `monitoring`（監視） | **監視のみ**。Worker が実行中の出力を確認し、上限超過を検出した工程を停止します。確認間隔のあいだに上限を超えることがあります。 |

**完全**では、ファイルシステムが作業領域のバイト上限とファイル、ディレクトリ共通の inode 上限を強制します。**部分的**では、共有領域で少なくとも一方の上限を確認できています。設定した出力枠に対してどちらの上限も確認できない場合は**監視のみ**です。自動方式が最初に専用ボリュームを試すのは、既存のストレージのファイルシステム設定を変更せずに両方の上限を設けられるためです。プロジェクトクォータ方式は、すでにプロジェクトクォータが有効なファイルシステムを利用します。ZFS、Btrfs、外部ストレージは共有領域を使うため、明示的に選択します。通常のレンダリングで `tmpfs` を使うには明示指定が必要です。ディスク方式でも、上限が小さいステージには専用の tmpfs を使用し、その容量をコンテナのメモリ上限に加えます。

明示的に選んだ方式が利用できない場合は理由が表示され、Worker はその方式が復旧するまで新しいレンダリングの開始を待ちます。方式を変更する場合はサーバーセットアップを使います。

ZFS、Btrfs、外部ストレージを使う場合は、保存領域と分けて `/var/lib/latex-renderer/output-storage` を用意します。そのパスは root が所有し、グループやその他のユーザーに書き込み権限を与えず、Worker と rootless Docker のコンテナに対応する UID が親ディレクトリを通過できるようにします。セットアップが管理するのはその中の作業領域と権限です。ホスト全体のパーティション、ファイルシステム、マウント、クォータ設定は変更しません。LXC 内でも Docker は rootless のまま動作します。

Admin Web の **システム → 状態** で、**設定された出力方式**、**実効出力方式**、**出力ファイルシステム**、出力容量と出力ファイル数の上限、**出力の保護状態**、**最終検証**を確認します。**代替方式または失敗の理由**が表示されていれば、その内容も確認します。`n624-latex admin system status --json` では `rendering.output`、ホスト上の `sudo n624-latex server config status` では `output` に表示されます。`sudo /usr/bin/n624-latex server setup --plan` でも状態と警告を確認できます。

方式を変えるには、`sudo /usr/bin/n624-latex server setup --web` または `--cui` の **容量と時間の制限 → 出力ストレージ方式** を選びます。確認画面から適用した後、Admin Web で実効方式と上限を確認してください。非対話 CLI では `server config preview` に `--set runtime.outputMode=MODE` を渡し、同じ変更内容と返された `--approval` ID を `server config apply` に渡します。

## TeX 環境を変更する {#tex環境の初期設定}

初回セットアップで変換に使う TeX 環境が準備されます。言語を追加したいときや TeX Live の版を変更したいときは、**管理 → TeX環境**（`/admin/tex-environment/`）を開きます。英語、日本語を使う場合の設定例です。

| 項目 | 推奨値 |
| --- | --- |
| バージョンの選択方法 | `latest`（日付固定タグを使う場合はホストのアーキテクチャ対応版を指定） |
| 言語 | `collection-langenglish`、`collection-langjapanese` |
| 通常の自動更新 | `weekly` |

**バージョンの選択方法 → 日付** を選び、**バージョン** に `2026-12-03-r2`（`-r2`～`-r99`）を入力します。適用すると、通常の自動更新は「手動」になります。指定したイメージがないときのローカルビルドは、日付のみの指定で使えます。既定では有効です。ただし、`operator.managerBuilder=true` の場合は公開済みのベースイメージが必要です。

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- `n624-latex admin tex status`の出力で`current.debianSnapshot`を確認します。
- `n624-latex admin tex history`で ID を調べ、`n624-latex admin tex operation <id>`で詳細を確認します。

通常更新は `daily`、`weekly`、`monthly`、`manual` から選びます。週、月の固定タグは期間中に変わりません。セキュリティ更新を別途許可すると、手動モードや固定環境でも署名済みの修正版に切り替わることがあります。重要度と修正候補は `n624-latex admin tex status`、履歴は `n624-latex admin tex history` で確認できます。

- 公開 GHCR パッケージから取得するのは言語を含まない **Base イメージ**（取得後はダイジェスト固定）だけです。サーバー上で選択した言語と現在の Renderer コードを重ねて **Runtime イメージ**をビルドします（同一構成のローカル Runtime が残っていれば再利用し、Runtime を外部へ公開することはありません）。
- ビルドはブラウザーを閉じても継続します。完了後に管理画面で稼働中の Runtime と選択言語を確認してください（取得失敗時は `ghcr.io` への HTTPS 疎通と対応アーキテクチャを確認します）。

### 自動容量整理

> [!DETAILS] 未使用イメージ、ビルドキャッシュの自動容量整理を表示
>
> Image Manager は既定で 24 時間ごとに未使用の管理対象イメージを整理します（現行、直前のロールバック用 Base / Runtime と設定参照中のイメージは保護し、それ以外の管理イメージは作成 24 時間後に削除対象、未使用ビルドキャッシュは 2 GiB を目安に整理します。Docker 全体の容量上限ではありません）。
>
> `/etc/latex-renderer/renderer.env` で調整でき、TeX 更新中でないときに `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` で反映します。
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — プレビュー用に以前の描画イメージを残す。オフにすると容量を節約できます。元のイメージがないときは現在のイメージでプレビューを作るため、見た目が変わることがあります。
> - `INTERVAL_HOURS`：`0` で自動整理無効、`1`〜`720` 時間で指定（起動 5 分後から 5 分おきに期限確認し、更新、デプロイ中は共通ロックで延期。Web / CLI の手動 Cleanup は保持期間を待たず保護対象外を整理します）。
> - `RETENTION_HOURS`：`0`〜`8760` 時間、`BUILD_CACHE_MAX_GIB`：`0`〜`1024` GiB。
> - `1.3.4-rc.2` 以降は非 root Docker の Buildx メタデータをワーカーホーム配下の `.docker/buildx-worker` へ分離し、root ビルドとの権限競合を防止しています。旧構成イメージや手動復旧ディレクトリは自動削除対象外のため、不要と確認したものだけを個別に消し、Docker データディレクトリ自体は直接削除しないでください。

## sudoと通常運用の境界

初回セットアップでは、専用システムユーザー、ディレクトリ、`systemd` ユニット、rootless Docker、秘密鍵ファイルを準備するために `sudo` を使います。一方、**導入後の通常運用では Web や Admin API に `sudo` 権限を渡しません。**

- **TeX 環境の変更**：権限制限された Unix ソケット経由で root 所有の Image Manager へ依頼します。
- **アプリの更新**：Unix ソケット経由で非 root の Update Manager controller へ依頼し、固定された操作のみを短命な root helper へ委譲します。
- **排他制御**：TeX 変更とアプリ更新は共通の host lock で直列化され、Web / API から任意のコマンド、パス、URL を root へ渡すことはできません。

## 設定と秘密情報

ホスト固有の設定と秘密情報は、アプリ本体や Git 作業ツリーの外側（`/etc/latex-renderer/` 等）に分離して保存されます。

| パス | 内容 | 推奨 mode |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | 公開モード、URL、制限値、非秘密の IdP 設定 | `0640` |
| `/etc/latex-renderer/deployment.env` | Cloudflare プロファイル専用の識別子、トークン | `0600` |
| `/etc/latex-renderer/update-manager.env` | 非 root のデプロイ用ユーザー設定 | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | 本番 Worker の binding と route | `0600` |
| `/etc/cloudflared/config.yml` | Cloudflare Tunnel の ingress 設定 | `0640` |
| `/etc/latex-renderer/secrets/` | pepper、manager 資格情報 | 個別指定 |
| `/etc/latex-renderer/ticket-keys/` | チケット署名鍵 (`TICKET_SIGNING_KEY_DIR`) | フォルダー `0750`、鍵ファイル `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | OIDC プロファイル専用の Client Secret | `0440` |

> [!WARNING]
> `.env`、Cloudflare トークン、Tunnel 資格情報、API キー、SQLite データベース、利用者の文書、PDF、未編集の実ログを Git にコミットしたり、Issue、サポート依頼に貼り付けたりしないでください（リポジトリ内の `*.example` は項目確認用の雛形です）。

## 手動配置、旧版向けの構築手順（tarball 導入）

APT パッケージと `sudo /usr/bin/n624-latex server setup` を使う標準手順では、以下の手動展開、ホスト準備、所有者スクリプト実行はウィザードが案内、処理します。手動で `v1.12.2` 配布物から構築する場合や、内部の公開境界、認証変更手順を確認したい場合は以下を開いてください。

> [!DETAILS] v1.12.2 の手動ダウンロード、検証、配置、Owner 登録の詳細手順を表示
>
> 新規の手動導入には、正式版リリース [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2)（`latex-renderer-server-1.12.2-managed.tar.gz`）を使用します。このリリースは公開後にタグや配布ファイルを差し替えできない設定です。開発中の `main` ブランチからの直接配置やローカルでの TeX 用 `docker build` は一般運用ではサポート対象外です。
>
> ### v1.12.2をダウンロードして検証 {#v1-6-9をダウンロードして検証}
>
> 版を変えたら `asset=` も合わせます。 v1.8 以降は `latex-renderer-server-$version-managed.tar.gz` を使い、それ以前の版では `-managed` を省きます。
>
> ダウンロード用に `curl`、`jq`、`tar`、`sha256sum`、`gh attestation verify` が使える GitHub CLI を準備します。サーバー用の Node.js と Corepack は、後述のホスト準備で導入します。
>
> 通常のユーザーで、同じ Bash セッション内で次を実行します。GitHub Releases の SHA-256 と GitHub Actions のビルド来歴署名（Attestation）の両方を検証します（公開 API の来歴データを `gh` に渡すため、GitHub ログインやトークンは不要です）。途中で失敗した場合は `bundle_root` が設定されないため、原因を解決してからやり直してください。
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### ホストを準備
>
> ストレージ権限設定用の `setfacl`、制限付き Updater 内で展開に使う `bsdtar`、配布 ZIP 検査用の `unzip` を導入します。また、公式手順で Node.js 26 または 24（`/usr/local/bin/node`、`/usr/local/bin/corepack`）、Docker rootless ツール（`cloudflare` の場合は `cloudflared` も）を事前に用意します（Update Manager は Corepack で指定版の pnpm をデプロイ用ユーザーへ導入、照合します）。
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # DEPLOYMENT_MODE=cloudflare の場合だけ
> cloudflared --version
> ```
>
> 続いて、通常のデプロイ用ユーザーからホスト初期化と `latex-render-worker` 用の rootless Docker 設定を実行します。
>
> ```bash
> sudo sh "${bundle_root:?配布物の検証を完了してください}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?配布物の検証を完了してください}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### ホスト固有設定を作成
>
> 手動で新規導入する場合は `renderer.env` の `RENDERER_OUTPUT_MODE` を設定します。初期値は `auto` です。各方式の条件と既存環境での変更手順は[レンダリング出力ストレージ](/docs/self-hosting/#output-storage)を参照してください。
>
> 全プロファイル共通で `renderer.env` を作成し、`PUBLIC_ORIGIN`、`DEPLOYMENT_MODE`、`AUTH_MODE` を設定します（`ADMIN_ALLOWED_ORIGINS` のような別名設定はなく、ブラウザー操作の許可 Origin は `PUBLIC_ORIGIN` の完全一致のみです）。
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **`cloudflare` プロファイルの場合**：`example.com`、`REPLACE_*`、UUID、Access audience をすべて自分の環境の値へ置き換えます（remote 管理 Tunnel を使う場合はローカルの `config.yml` を置かず、事前に connector が active であることを確認します）。
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # host-local Tunnel 設定を使用する場合だけ
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **`standalone` プロファイルの場合**：Nginx、Caddy、Apache のいずれかを導入し、`deploy/reverse-proxy/` の設定例をコピーして FQDN と証明書パスを設定します（プロキシは受信した `CF-Access-*` を削除し、クライアント IP ヘッダーを上書きし、ポート 3100〜3105 のループバックサービスを外部へ直接 bind しません）。
>
> ```bash
> # Nginx の例
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **`AUTH_MODE=oidc` の場合**：IdP に `https://<PUBLIC_ORIGINのホスト>/auth/oidc/callback` を登録し、`renderer.env` に `OIDC_ISSUER` と `OIDC_CLIENT_ID` を記入したうえで、改行なしの Client Secret を別ファイルに保存します。サインインの状態は IdP の ID トークンの期限までで、最長 8 時間です。短すぎる場合は、IdP 側で ID トークンの有効期間を延ばしてください。
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### サービスを配置
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?配布物の検証を完了してください}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?配布物の検証を完了してください}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - 初回専用 bootstrap は公開済み immutable artifact を再取得、署名検証し、root 所有の制御ツリーと非 root のビルドツリーを分離して `client-dist` をビルドし、`/opt/latex-renderer/releases/$release_id` へ配置します（既存 DB や `current` がある環境では拒否されるため、導入後は通常の更新機能を使います）。
> - 配置前に `renderer.env`（root 所有、`0640`、重複キーなし）、`PUBLIC_ORIGIN`、認証設定と pepper / secret の所有者、権限、長さを検査します（秘密値自体は出力しません）。
> - Updater 本体は `/opt/latex-renderer/updater` に分離保持され（詳細はリポジトリの `docs/independent-updater.md`）、更新用一時領域 `/opt/latex-renderer/update-staging` はデプロイ用ユーザーの primary group のみ通過可能＋各ステージ `0700` で隔離され、終了時（中断時も 24 時間後起動時）に削除されます。
>
> ### 公開境界
>
> - **`cloudflare-access`**：同一の human-user Access Application で `/auth/*`、`/app/`、`/admin/`、`/oauth/authorize` を保護し、origin 側でも audience を検証します（Cloudflare＋OIDC / password の場合は `/auth/*` を Access で遮断しません）。公開 Docs とダウンロードは認証不要で、Renderer API の公開面のみ Worker Routes で処理します。Tunnel ingress は固有 API / 管理パス → Web fallback → `http_status:404` の順にします。
> - **`standalone`**：TLS リバースプロキシがパスをループバックへ振り分け、小さな JSON チケット操作のみポート 3105 の Standalone Gateway へ渡します。Nginx 設定例には接続数と password login / ticket API のレート制限が含まれます。標準 Caddy / Apache には同等の per-client リクエスト制限がないため、上位のロードバランサーやホスティング側でのレート制限が必須です。`/internal/*`、DB、manager ソケットは一切公開しません。
>
> ### 最初のOwner
>
> 外部認証の一意キーは `provider + issuer + subject`、パスワード認証は `login name` です（email は表示属性であり、email 一致による自動リンクや JIT 作成はありません）。選んだ方式の片方だけを一度実行します。
>
> **Cloudflare Access / OIDC の場合**：
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **ローカルパスワードの場合（ログイン名 `owner` の例）**：
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### 後からAUTH_MODEを変更する場合
>
> 以下は[サーバー設定ウィザード](/docs/server-setup/)が使えない場合の手順です。
> 先に暗号化バックアップを取り、Admin API を停止してから、管理画面または `users list` で確認した不変の `user_...` ID に対して新しい認証方式を追加します（既存 credential の上書きは拒否され、既存ブラウザーセッションは失効します）。追加後に `renderer.env` を書き換えて Admin API と Web を再起動し、プライベートウィンドウで新方式でのログインを確認するまで旧資格情報は消さないでください。
>
> 次の準備を実行してから、変更先の方式に対応するコマンドだけを実行します。
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **OIDC または Cloudflare Access へ変更する場合**は、`oidc` または `cloudflare-access` を入力します。
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **パスワード認証へ変更する場合**は、パスワードを非表示で入力します。
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
