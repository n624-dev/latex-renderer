# 署名付き APT パッケージの配布仕様

`n624-latex` パッケージは、CLI クライアント、専用のプライベート Node.js ランタイム、およびサーバー構築のエントリポイントを一括で導入します。

- パッケージをインストールまたはアップグレードしただけでは、サーバーは起動せず、稼働中の既存デプロイメントも変更されません。
- サーバー管理者がプロビジョニングを開始するときは、明示的に `sudo /usr/bin/n624-latex server setup` を実行します。

## APT リポジトリの公開手順（リリース担当者向け）

初回は先に n624-dev/apt のワークフローをマージし、main を保護して署名・Pages の両環境が main 限定であることを確認します。次に latex-renderer のツールをマージしてから最初の対象リリースを作成します。旧版の復旧前に `APT_RECOVERY_TOOLS_COMMIT` にレビュー済み main の完全なコミット SHA を設定します。ガイドの Stable 参照先の変更は昇格成功までリリースブランチに留めます。

信頼できる Debian ホストを 1 台決め、同じ担当者のアカウントで作業します。v1.7.4 の履歴を含むレビュー済みの作業ツリー、Node.js、Git、flock、curl、GnuPG、APT、dpkg と最新の GitHub CLI を用意します。既存の `gh` ログインにはリポジトリの書き込み権限と `repo`・`workflow` の両スコープが必要です。別経路で確認した主鍵のフィンガープリントを環境変数 `N624_APT_FINGERPRINT` に設定します。

公開から昇格まで他のリリース作業を止め、Latest の変更には下記のコマンドだけを使います。両コマンドは `/run/user/$UID/n624-latex-stable.lock` を共有します。変更のない作業ツリーのルートで実行します。公開時は取得した正式版タグのコミット（同じ位置のリリースブランチも可）、昇格時は取得し直した `origin/main` と HEAD が一致することを確認します。他のホストからの操作は排除できません。書き込み前に復元に必要な権限を検査しますが、GitHub には条件付き更新や書き込み権限の試行機能がなく、認証の失効や設定変更、API 障害で復元できない場合があります。

1. [サーバーのリリース手順](../../DEPLOYMENT.md)に従い、RC の検証、Stable とのソース比較、最終ドラフトの検証を完了します。`node deploy/apt/publish-stable.mjs vX.Y.Z` で正式版を `make_latest=false` として公開します。出力されたタグ、リリース ID、コミット、サーバーアーカイブの SHA-256 を記録し、`/releases/latest` が直前の正式版を指していることを確認します。
2. [n624-dev/apt](https://github.com/n624-dev/apt) の `main` で **publish-apt** を実行します。正式版のタグを指定し、通常は `verify_only` と `recovery` を無効にします。`amd64` と `arm64` の各ホストでビルドとインストールを検証し、両方をまとめて署名・公開します。RC の場合は `verify_only` を有効にしてインストールまでを検証します。
3. 公開先 `https://apt.n624.jp/latex-renderer/` の署名、両アーキテクチャの索引とパッケージ、APT による指定版の取得がすべて成功したことを確認します。実行 ID と試行番号、署名付き検証記録 `apt-evidence.json` を保管します。登録済みの Debian / Ubuntu でも導入と更新を確認し、リリース告知には `n624-latex.sources` の取得先、署名鍵のフィンガープリント、更新前の確認手順を掲載します。
4. 同じホストのレビュー済み `main` で `node deploy/apt/promote-stable.mjs vX.Y.Z RUN_ID ATTEMPT` を実行します。指定した実行・試行の成功、検証記録の来歴と実際の配布内容を照合してから Latest を変更します。3 回連続で同じ結果が得られることと、v1.7.4 の自動更新が保留されることを再確認します。終了コードが 0（昇格完了）または 2（昇格済み、再検証のみ）なら[公開ガイド](../../docs/public/client.md)と各配布先を更新します。

**失敗時の対応**

- 正式版の公開に失敗した場合は、タグで公開状態を調べます。ドラフトなら修正後に再検証します。公開済みの資産に修正が必要な場合は、新しい RC と正式版を用意します。
- APT の署名・配布・取得に失敗した場合は、Latest を据え置き、鍵、署名、両方のパッケージ、Pages の反映を確認します。Pages 配布が失敗したら新規実行するか、署名を含む全ジョブを再実行します。配布後の検証だけが失敗した場合は、反映を待って検証ジョブから再試行し、成功した試行番号を使います。旧版を再公開する場合に限り、旧タグと `recovery` を指定します。旧版の公開では、それより新しい版を索引から外します。
- 終了コード 1 は事前確認などの失敗、3 は直前の Latest への復元完了、4 は復元未確認です。中断や復元未確認の場合は作業を止め、別の担当者による変更がないか確認します。手動復旧が必要な場合に限り、記録した直前の ID を指定して `gh api --hostname github.com repos/n624-dev/latex-renderer/releases/PREVIOUS_ID -X PATCH -f make_latest=true` を実行し、`gh api repos/n624-dev/latex-renderer/releases/latest` で 3 回連続して同じ ID を確認します。検証記録が古い場合は APT の公開・検証からやり直します。昇格後の障害でも Latest、APT、[稼働中のアプリケーションの復旧](../../docs/update-recovery.md) は個別に扱います。

**アーカイブの上限とバージョン管理の境界**

通常は対象版と直前の正式版の各ペアを公開します。初回の直前版は APT では 1.7.2（実行 ID 46023193957）、GitHub の Latest では v1.7.8 です。直近の Pages 配布記録と公開中の署名付き索引を照合し、同じ版を再公開するときも配布済みの対象版と旧版のペアをそのまま使います。`sudo apt install n624-latex=X.Y.Z` で版を選べるのはそのインストール時だけです。継続的な固定には APT の設定が別途必要です。生成ツールの上限は 3 世代、1 パッケージ 90 MiB、全体 600 MiB です。APT の再インストールやダウングレード後もサーバーのホスト保護設定は維持します。

## APT パッケージとサーバー構築の関係

- `/usr/bin/n624-latex server setup` のランチャーは、差し替え禁止（immutable）の正式版リリース資産と GitHub Attestation（ビルド来歴署名）を検証してサーバーを構築します。
- セットアップを実行する前に、ホスト側へ rootless extras を含む Docker Engine と Nginx を導入します。
- `--plan` を付けて実行すると、既存の導入状態、ホストの前提条件、およびディスク空き容量を事前検査できます。HTTPS や ID プロバイダー（OIDC 等）の設定手順はウィザード内で案内されます。

初回セットアップで Node.js と Corepack のサーバー専用コピーを作成した環境では、`apt upgrade` で入った同じ Node.js メジャー版の更新をサーバーにも自動で適用します。利用中の描画・更新と重なったときは次回に持ち越します。切り替え後にサービスが正常に起動しなければ旧版に戻ります。

稼働版と適用候補は **管理 → 更新 → Node.js / Corepack** で確認できます。配備済みの専用コピーは、APT のクライアントパッケージを削除した後も利用できます。ホストで用意した Node.js と Corepack の更新は、そのホストの管理方法に従います。

## amd64 / arm64 パッケージのローカルビルドと検証

公開 APT リポジトリには正式版（Stable）のみを登録します。ローカル検証では対象タグをチェックアウトし、依存関係をインストールした Linux 環境（Node.js 24 以降、`curl`、`tar`、`xz`、`dpkg-deb`）で次を実行します。以下は `v2.3.4-rc.1` の例です。

```sh
node client/build-client.mjs
for arch in amd64 arm64; do
  node deploy/apt/build-package.mjs "$arch" packages-out
  node deploy/apt/check-package.mjs "packages-out/n624-latex_2.3.4~rc.1_${arch}.deb" v2.3.4-rc.1
done
```

クライアントとサーバー構築用の JavaScript は両アーキテクチャで共通です。ビルド時に対象アーキテクチャの公式 Node.js バイナリをダウンロードし、固定の SHA-256 と照合して同梱します。どちらの `.deb` も同じホスト上でビルドできます。

検証には `/usr/bin/dpkg-deb` と、`/var/tmp` にファイルを作成して実行できる環境が必要です。`check-package.mjs` は `TMPDIR` の設定にかかわらず、`/var/tmp` に検証専用のディレクトリを作り、検証後に削除します。

専用の ingress 処理に必要なホスト側のモジュールは `server-files.mjs` に列挙しています。検証時にパス、所有者、モード、ソースとの一致を確認します。リリース側の入口、サービス定義、LAN の実行ファイルとマニフェストは同梱しません。起動時や更新時の呼び出しはまだ無効です。[有効化前の確認事項](../../docs/standalone-ingress.md#restricted-runtime-review-before-activation)を参照してください。

`check-package.mjs` は `.deb` を展開し、パッケージのバージョンとアーキテクチャ、ランチャーの実行権限、同梱 Node.js の ELF ヘッダー、`server config schema`、指定タグに対するセットアップのバージョン選択を検証します。展開先のランチャーで `server --help` がセットアップのヘルプを表示することと、初期構築前の `server restore --help` が端末の言語で構築を促すことも確認します。復元処理は検証済みの導入済みリリースから読み込みます。

同じアーキテクチャでは同梱 Node.js でサーバーコマンドを実行します。amd64 ホスト上の arm64 パッケージではホストの Node.js を使います。この場合、arm64 バイナリの起動と共有ライブラリの互換性、インストール済みランチャーの動作、arm64 ホストの事前検査は対象外です。

インストール済みランチャーとセットアップ計画は、各 `.deb` を対応するアーキテクチャの、未構築の Debian / Ubuntu systemd 検証ホストにインストールして確認します。`arch` をそのホストのアーキテクチャに設定します。

```sh
arch=$(dpkg --print-architecture)
sudo apt install "./packages-out/n624-latex_2.3.4~rc.1_${arch}.deb"
sudo /usr/bin/n624-latex server config schema
sudo /usr/bin/n624-latex server setup --candidate v2.3.4-rc.1 --plan
```

`--plan` は対象リリースと不足している前提条件を表示し、サーバーの構築を開始せずに終了します。正式版では正式版タグと `.deb` のファイル名を使い、`--candidate` を省略します。amd64 / arm64 の各ランナーで、latex-renderer の CI は `server config schema` とセットアップの `--plan` を実行し、n624-dev/apt の公開ワークフローは `--plan` とランチャーの動作を確認します。

## リリース候補（RC）の初期構築テスト

実際の初期構築をテストする場合は、公開済み RC と対応するローカルパッケージを使い、使い捨ての検証用ホストで `sudo /usr/bin/n624-latex server setup --candidate v2.3.4-rc.1` を実行します。

- 初期セットアップが途中で中断した場合は、同じパッケージと同じ `--candidate` タグを指定して再開します。ブートストラップ処理は、バージョン番号の完全一致、immutable な GitHub Release、アセットの SHA-256、および Attestation 署名をすべて検証してからアプリケーションを配置します。
- **稼働中の v1.7.4 サーバー**で初めて新しい手順の RC を試す場合は、`verify_only` で検証した対象 RC のパッケージを導入し、`sudo /usr/bin/n624-latex server update-preflight`、`sudo /usr/bin/n624-latex server updater-bootstrap upgrade 2.3.4-rc.1` の順に実行します。新しい Updater が有効になったことを確認してから、管理画面または Admin CLI で対象 RC を明示して適用します。自動更新は「確認と通知のみ」のままにします。

## リポジトリの信頼性維持と鍵ローテーション

- 主鍵を変更する前に、新旧両鍵を登録した `.sources` を信頼できる経路で配布し、各端末で登録を確認します。`APT_PREDECESSOR_FINGERPRINT` に旧主鍵を設定し、`APT_SIGNING_FINGERPRINT`、署名用副鍵、昇格用の `N624_APT_FINGERPRINT` を新鍵に切り替えます。新鍵での配布を確認後、次の公開前に旧主鍵の変数を解除します（既定は署名主鍵）。端末で新鍵による更新を確認してから旧鍵を外します。
- メタデータやパッケージの署名・ハッシュ検証に失敗した場合は、稼働中のアプリケーションをそのまま維持し、公開ジョブ（publish-apt）の状態を調査します。リポジトリ署名、`Signed-By` 指定、およびパッケージのハッシュ検証は常に有効のまま維持してください。
