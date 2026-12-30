---
slug: updates
category: セルフホスト
title: サーバーを更新する、前の版に戻す
description: 正式版の更新方針、適用後の確認、失敗時の確認とロールバックを説明します。
navOrder: 68
updated: "2026-12-30"
since: "v1.3.6"
revision: "0197dee4d0f3"
---

## v1.12.2 Stable からの権限変更 {#permission-changes}

自分の個人用フォントの取得と登録に限る任意権限が2つ増えました。共有フォントや他の人のフォントは対象外です。どちらも既定はオフで、既存の同意、旧 `mcp`、既存キーには、更新、再接続、キー交換だけでは追加されません。

- Remote MCP と公開 MCP では、再接続時に Renderer の同意画面で `mcp:fonts:prepare` を選んで承認し、ツール一覧を更新します。
- Local MCP では、管理者に `render:fonts:prepare` と既存の4権限（`render:create`, `render:project:read`, `render:fonts:read`, `render:fonts:write`）を付けた新しい描画用 API キーの発行を依頼し、接続に設定します。

選ばなければ提供後も該当ツールは一覧に出ません。現在は選択を保存するだけで、本番では取得、登録、旧版の回収、ツールの公開を行いません。

サーバー管理者向けに、次回の自動バックアップ日時を確認するため、`backup request` に限り `latex-renderer-backup.timer` の4項目（`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`）の読取が加わりました。タイマー変更、他のタイマーの照会、ジョブ一覧の取得はできません。旧ポリシーでは日時が表示されないことがあります。

起動後に HTTPS の復旧を確認する `latex-renderer-ingress-completion.service` の書込例外は `/etc/latex-renderer/installation-transaction` だけです。利用者の権限は増えません。

## 更新する前に

管理者は自分のフォント更新設定、保存容量、最近の操作を確認できます。

**[システム](/admin/system/) → 自分のフォント更新状況を確認**

対象の「編集」を開き、3項目を個別に選びます。対象を無効にしても更新の希望は残ります。固定バージョンは変更できません。監査用の理由を500文字以内で入力して保存します。競合時や保存を確認できないときは、再読込後の設定を確認してください。

配布元は未設定です。取得、更新、切り替え、自動修復は無効です。利用可否と新版の有無は未確認です。使用量には予約中の容量を含みます。残りはディスクの空き容量を保証しません。

保存先の変更で更新が取り消された場合は、操作履歴に「保存先が変わったため中断」と表示されます。

回収済みの版も更新成功の記録は残ります。履歴には、回収済みのためその版に戻せないことが表示されます。

旧版の回収は無効です。履歴が省略されても、記録があれば対象ごとに前回の見送り理由と確認時刻（UTC）が表示されます。現在のバックアップ状況は分かりません。記録がなくても、見送ったかどうかや回収の安全性は判断できません。

`n624-latex admin system font-updates --format text`

自分の既存の対象だけに設定を保存できます。下の例では対象を有効にし、週次の通常更新をオフ、セキュリティ更新をオンにします。3項目とも既定はオフです。番号、リビジョン、理由は置き換えてください。競合時は再確認してください。保存しても更新は実行されません。

`admin:system:write`

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates off --security-updates on --reason Review --yes`

| 変えたいもの | 操作する場所 |
| --- | --- |
| サーバーのアプリ本体 | **管理 → ソフトウェア更新** |
| TeX Live の版や言語 | **管理 → TeX環境**。[TeX 環境を変更する](/docs/self-hosting/#tex環境の初期設定) |
| 端末の APT パッケージ `n624-latex` | [APT 版の更新](/docs/client/#apt-版の更新) |

[≤ v1.6.9](/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [暗号化バックアップを手動作成して検証](/docs/backups/#手動で作成する)しておく。
2. 利用者の変換ジョブが落ち着いている時間帯を選ぶ。
3. 保守モードを通常（`normal`）のままにする。更新処理が必要なサービスの停止と起動、変換テストを行います。

## 更新前の確認 (v1.7.4–v1.7.8) {#update-preflight}

1. 署名付き APT リポジトリから対象版の [`n624-latex`](/docs/client/#debian-ubuntu-の-apt-パッケージ) をインストールします。パッケージを入れただけでは稼働中のサーバーは変わりません。 [準備するもの](/docs/self-hosting/#準備するもの)
2. `sudo /usr/bin/n624-latex server update-preflight` を実行し、完了したら `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` を実行します。`VERSION` は更新先の公開バージョンです。
3. Updater が切り替わったら、上のコマンドと同じ `VERSION` を[サーバー本体に適用](#正式版を適用する)します。自動適用を有効にしていた場合、事前確認で一時的に通知のみに切り替わり、アプリと Updater の更新が両方成功すると自動適用に戻ります。ポリシーを保存するか手動でロールバックすると、自動適用には戻りません。

個別に導入した Node.js の実行ファイルと Corepack パッケージ全体が指定の公式アーカイブと一致すれば、事前確認で自動的に登録されます。別の対応バージョンを使う場合やオフラインの場合は、[検証済みのツールを手動で登録](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools)してから、事前確認をやり直してください。指定の GitHub CLI を再利用できない場合は、ダウンロードのために GitHub Releases への接続も必要です。

## 旧版からの更新

各更新後に Updater の稼働版を確認します。

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([復旧点を保存、v1.7.2](/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [上の手順](#update-preflight)

## 更新が止まったら {#更新が失敗した場合}

失敗した操作には、**失敗した段階**または**最後に確認した段階**、原因、現在のバージョン、次にできることが表示されます。操作 ID、技術的なエラー、ログは**詳細ログ**で確認、コピーできます。

- 旧画面に `Release vX has no latex-renderer-server-X.tar.gz asset` と出たら事前確認が必要です。適用に失敗した場合は更新の確認を成功させてから進みます。
- `Update preflight paused.` 進行中の作業や必要な復旧を終え、同じ事前確認を再実行します。ツールの要件が表示されたら、信頼できるパッケージで修復または再インストールしてからやり直します。
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE` が表示された場合**：進行中の作業がないか確認し、保守モードを通常（`normal`）に戻してから更新を開始します。
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED` が表示された場合**：[更新失敗後の復旧点を確認する](/docs/backups/#更新失敗後の復旧点を確認する)の手順へ進んでください。

## 正式版を適用する

1. 所有者（Owner）アカウントでログインし、**管理 → ソフトウェア更新**（`/admin/updates/`）を開きます。
2. **更新を確認**で新しい版があるか調べます。「候補の一覧を取り直す…」は、選べるバージョンの一覧を新しくします。自動更新の時は、更新も始まることがあります。
3. 候補を選ぶか、**バージョンを指定** で対象の版を入力して確認します。版を照合し、理由を入力して **取得、検証して更新** を押します。
4. 表示された手順と経過時間で進み具合を確認し、ステータスが**正常に完了**になるまで待ちます。操作 ID は経過時間の横に表示されます。
   - **アプリ更新済み、Updater切替待ち**と表示された場合は、同じ操作の結果表示と**更新プログラムの詳細**を確認してください。
   - 更新処理はブラウザーを閉じても継続します。サービス再起動中に一時的な `502` が表示された場合は、少し待てば自動で再接続されます。再接続するまでは、最後に確認した進み具合を表示します。
   - 手順の記録に対応していない Updater が更新を実行している場合は、状態とログだけを表示します。**管理 → TeX環境**での更新とロールバックも同じ形で進み具合を確認できます。
   - 応答が届かなかった場合、表示された操作は別の管理者や自動更新が始めたものかもしれません。再試行の前に現在の版と操作ログを確認してください。
5. 別のブラウザー（またはプライベートウィンドウ）でログインして代表的な文書を変換し、PDF の取得とアプリ、Updater 両方のバージョンを確認します。

`n624-latex admin update status --json` の `toolchain.node` で、稼働中のUpdaterが使用しているNode.jsのバージョンと対応範囲を確認できます。インストール済みのCorepackのバージョンは `toolchain.corepack` に表示されます。取得できない場合は `null` です。

### v1.7.2–v1.10.x から更新する場合の Standalone リバースプロキシ {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

アプリケーションの Updater は導入済みのプロキシ設定を保持します。更新後の Renderer API は、v1.7.2 のプロキシがポート 3100 に送る環境情報、PDF 比較、単発 Source ダウンロードのリクエストを Standalone Gateway に転送します。転送経路ではクライアントアドレスごとに毎分 120 件、バースト 20 件の制限が適用され、超過時は HTTP `429` が返ります。

v1.10.x までのプロキシ設定では、Renderer API がフォントのリクエストも転送します。アップロード時は `Content-Length` を保持してください。

管理 Web のダッシュボードまたはシステム画面、`n624-latex admin system status`、管理 API のシステム状態に古いリバースプロキシ設定の警告が表示されたら、ルールを更新してください。Akebi LAN HTTPS などセットアップが管理する構成では、`sudo /usr/bin/n624-latex server setup --web --ingress` を再実行し、確認した設定を適用してください。

Nginx、Caddy、Apache を独自に管理している場合は、更新後のリリースの `deploy/reverse-proxy/` にある設定例から該当するルールを反映し、設定を検証してから再読み込みしてください。`/api/v1/fonts`、`/api/v1/fonts/*`、`/api/v1/environment`、`/api/v1/environment/*`、`/api/v1/pdf-inspections/compare`、`/api/v1/sources/downloads/*` の転送先は `127.0.0.1:3105` です。ホスト名、TLS 設定、アクセス制御は保持してください。

## 通知と自動更新

**更新ポリシー**から、既定の**確認と通知のみ**か、**検証後に自動適用**を選べます。

- 自動適用の対象は正式版（Stable）のみです。
- 自動適用を開始した場合、systemd の更新サービスは同じ更新の完了まで待ちます。アプリと Updater の切り替えまで確認できれば成功し、更新が中断、失敗した場合は失敗を記録します。
- 検証専用環境でリリース候補（RC）を試す場合は、バージョン欄に `vX.Y.Z-rc.N` の形式で公開済みタグを明示指定して適用します。

## 前の版へ戻す

このリリースではアプリだけを前の版に戻せません。検証済みの更新前の復旧点からデータベースとストレージ全体を、復旧点のマニフェストに記載された証明済みのリリースと一緒に復元します。 [データを復旧する場合](/docs/backups/#データを復旧する場合)

`schema_migrations.version` の最大値が、その版の `deploy/migrations` の最後のファイル番号と一致することを確認します（v1.7.8 → 49、v1.7.3–v1.7.7 → 48、v1.7.2 → 32）。

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** TeX の署名付き勧告に対応しています。v1.7.2 用の Runtime のオーバーライドが残っていれば解除し、保護が停止中なら Image Manager の再確認による解除を待ちます。勧告カタログが未公開の間は停止が続くことがあります。その場合は、カタログの公開後か v1.8 以降への更新後に解除されます。

**[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** に戻す場合に限り、オーバーライドで Runtime を維持し、`--record-recovery-pause` の出力を復旧ログに保存します。

v1.7.2 の稼働中は、TeX の署名付きセキュリティ勧告の確認、Runtime 切り替え時の保護、修正の自動適用と再試行、イメージの自動確認が停止します。**最新版を確認**、**変更を適用**、**TeX 環境のロールバック** を避けてください。これらの手動操作は、署名付き勧告の確認なしに Runtime を切り替えることがあります。

保護を再開するには、v1.8 以降に更新し、**管理 → TeX環境** で再確認の結果を見てください。v1.7.3–v1.7.8 への更新では、勧告カタログが公開されるまで停止が続くことがあります。Image Manager は現在の署名付きチェックポイントに照らして使用中の Runtime を再確認します。勧告の対象となる Runtime を安全に置き換えられない場合も変換を続け、警告を表示します。セキュリティの自動更新が有効なら再試行します。

TeX Runtime のビルドと実行では、ワーカーアカウントと、そのアカウントで動作する rootless Docker デーモンを信頼します。変換も同じデーモンで実行されるため、アカウントまたはデーモンが侵害されると、Image Manager がそのデーモンから取得して記録した署名付き修正の証拠も信頼できなくなります。Image Manager が所有するビルダーは [issue #553](https://github.com/n624-dev/latex-renderer/issues/553) で計画しています。

関連資料：[旧版からの移行と特殊復旧](/docs/reference/#旧版からの移行と特殊復旧)、[Updater の実装仕様と保持ポリシー](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)
