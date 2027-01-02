---
slug: backups
category: セルフホスト
title: バックアップを作成、検証、復旧する
description: 定期バックアップと更新時の復旧点の違い、確認方法、データ復旧の流れです。
navOrder: 69
updated: "2027-01-02"
since: "v1.3.6"
revision: "225ea26d73c0"
---

## 何が保存されるか

定期バックアップには長期保存中の PDF と SVG の原本も含まれます。稼働中のファイルを削除しても、既存のバックアップには期限まで残ります。

| 種類                           | 含まれるもの                                                                    | 主な用途                                        |
| ------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| **定期バックアップ**           | SQLite データベースと、有効な改訂、下書き、処理中のプレビューが参照する入力 ZIP、プロジェクトで長期保存中の PDF、SVG | 日常の DB、保存プロジェクト、編集中の文書の保全 |
| **更新時の復旧点**             | 更新直前の SQLite、アプリのストレージ全体、更新前のバージョン情報               | アプリ更新失敗時の調査と更新前状態への復旧      |
| **ホスト設定の別バックアップ** | `/etc/latex-renderer/` 等の構成ファイル、秘密鍵、TLS 証明書、Akebi 状態等       | サーバー故障時のホスト再構築                    |

- 復元前の確認では、同じファイルは `finalFiles` に 1 回だけ数えます。
- 定期バックアップから復元した直後は、エディターでプロジェクトを開いてプレビューを生成し直します。一時ジョブの成果物と作業キャッシュは、定期バックアップの対象外です。
- ホスト設定や証明書、バックアップ復号鍵（age identity）は別途保全し、**暗号化バックアップ本体と復号鍵は同じ障害で同時に失われないよう別の安全な場所に保管してください。**

## 手動で作成する

1. 所有者（Owner）でログインし、**[管理 → バックアップ](/admin/backups/)** を開きます。
2. **バックアップを作成** を押して確定します。**最新のバックアップ** で日時とサイズを確認します。
3. サーバーに復号鍵がある場合、標準では作成後に自動で検証します。手動で再検証する場合は**最新のバックアップを検証** を押します。**最後に成功した検証** には検証日時が表示されます。**保存中のバックアップ** で、**検証済み** の行の作成日時を確認します。
4. **次の整理で削除される予定** で、削除対象の日時を確認します。上限を変更するときは、確定前に**削除されるバックアップ**と**残るバックアップ**の日時を確認します。

### コマンドで作成、検証する

所有者の管理APIキーを設定した端末から、バックアップを作成できます。

```sh
n624-latex admin backup create
n624-latex admin backup status
```

管理画面と端末には、systemd が予定するバックアップ、検証、システム整理の次回日時が表示されます。 [v1.12.2 Stable からの権限変更](/docs/updates/#permission-changes)

所有者はバックアップ画面と未解決の通知で失敗理由を確認できます。次の処理が待機中でも実行中でも前回の失敗は残り、成功すると消えます。次回の自動実行日時は判明している場合だけ表示します。

| 項目 | 内容 |
| --- | --- |
| `insufficient_space` | 空き容量が不足しています。 |
| `timeout` | バックアップが時間切れになりました。 |
| `mismatch` | 照合した内容が一致しませんでした。 |
| `key` | バックアップの鍵に問題がありました。 |
| `conflict` | ほかの処理と競合しました。 |
| `data_growth` | 実行中にデータが増えた |
| `other` | その他の理由でバックアップに失敗しました。 |

手動で再検証する場合は `n624-latex admin backup verify` を実行します。`n624-latex admin backup status` の `latestVerification` に対象のファイル名と検証時刻が載ることを確認します。バックアップはサーバーの `BACKUP_DIRECTORY` に保存します。既定値は `/var/lib/latex-renderer/backups` です。`backup` コマンドに未対応の版では上記の管理画面を使えます。

サーバー設定の実行時設定で、毎日 02:15（既定）、12 時間ごとの 02:15 と 14:15、毎週日曜日の 02:15 から選べます。時刻はサーバーのタイムゾーンに従います。

初回セットアップでは、ウィザードから最初のバックアップを作成できます。バックアップのサイズと空き容量から保持上限の候補を表示します。上限と削除予定を確認して確定すると、整理が有効になります。セットアップを終了してから設定することもできます。非対話で導入した場合は [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention) を使います。

`n624-latex admin backup retention` は、自動バックアップの頻度、おすすめの上限、現在の上限で削除される予定のバックアップを表示します。`--max-age-days`、`--max-generations`、`--max-total-bytes` をまとめて指定すると、削除候補と警告をプレビューできます。確認後、`backup retention set` に同じ上限値、プレビューの `previewToken` を指定する `--preview-token`、`--reason`、`--yes` を渡します。アップグレード後も、既存の保持設定による整理はこの確定を待ちます。確定時と、それ以降のバックアップ成功時に整理します。最新のバックアップと、復元検証に成功した最新のバックアップは保持します。アップロード済みのコピーには保管先の保持設定が適用されます。

ほかの処理に空き容量を残すには、サーバー設定の **容量と時間の制限** → **高度な設定** で、バックアップ作業領域と保存先に残す空き容量をバイト単位で指定します。どちらも既定値は `0` で、バックアップに必要な見積もり容量に加算されます。作業領域と保存先が同じファイルシステムの場合は、両方の見積もり容量に大きい方の設定値を加算します。変更は次回のバックアップから適用されます。`sudo n624-latex server config` での設定方法は [サーバー設定リファレンス](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings)を参照してください。

### 別のホストで検証する

1. 作成した `.tar.age` アーカイブを検証用の Linux ホストにコピーします。GNU `tar`、`age`、`node:sqlite` を使える対応 Node.js（24 または 26）、復号鍵を準備します。長期保管時はアーカイブと復号鍵を別々に保管します。
2. バックアップを作成したアプリの版に対応するサーバー配布物を、[手動でダウンロードして検証する手順](/docs/self-hosting/#v1-6-9をダウンロードして検証)で取得、展開します。`version=` にその版を指定し、`asset=` もその版のファイル名に合わせます。展開先を `release_dir` に設定し、配布物のスクリプトを実行します。

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

`restore_test.completed` が表示されれば検証は完了です。一時領域に展開したデータベースと入力 ZIP、保存中の成果物の整合性を検証します。新しいバックアップでは、出力の `application.version` と `application.commit` で作成元を確認できます。古いバックアップの `application` が `null` の場合は、作成時の記録で対応する版を確認してください。外部ストレージへ移したバックアップも、その保管先から取り出して検証できます。

- `projectFinalArtifactCount`：検証した長期保存分の PDF、SVG のファイル数

## v1.7.2 復旧点を保存 {#save-172}

最初に v1.7.3 に更新したら、次に進む前に検証済みの v1.7.2 の復旧点を自動削除の対象外にコピーします。既定の保持数は 2 件です。`POINT_ID` は `release.version = 1.7.2` の ID に置き換えます。

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## 更新失敗後の復旧点を確認する

アプリ更新の失敗後に `RECOVERY_REVIEW_REQUIRED` が表示された場合は、管理者権限で復旧点の状態を確認します。

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　旧版で状態を確認する
>
> v1.7.2–v1.7.3、v1.7.4–v1.7.8 (事前確認前)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. 表示された復旧点 ID（`POINT_ID`）、アプリと Updater の版、DB スキーマ、稼働中サービスを照合します。データ復旧が必要な場合は、先にアーカイブと現在の設定を別領域へ保全してください。
2. 調査を終え、「データ復元は不要であり、この復旧点の保護を解除してよい」と判断した場合にのみ `acknowledge` を実行します。

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3、v1.7.4–v1.7.8 (事前確認前)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` は復旧レビューを終了し、条件に応じてサービスを再開します。データを戻す場合は、復旧点を保護した状態で次の手順へ進みます。

## データを復旧する場合

**バックアップから復元**

`sudo n624-latex server setup --cui`

信頼できる場所にあるローカルアーカイブだけを使ってください。`age` で復号し、整合性を確認しても、作成者は特定できません。

DB、アカウント、ジョブ、入力を置き換えます。新しい変更とバックアップに含まれないファイルは失われます。 サーバー上で同じ版のローカルバックアップ名を指定します。`lostOrChanged` を確認し、`ID` を `approval` の値に置き換えてください。中断後は `recover` を実行します。緊急停止の解除前にアクセス権を確認してください。

`server restore` は DB と同じバックアップから検証済みの登録フォントを `storage/fonts/` に復元します。フォントを含まない古いバックアップでは、プレビューに `restoreFonts: false` と表示し、現在のフォントを残します。

復元結果に `fontsourcePaused: true` と表示された場合は、初回検査の記録に欠落の可能性があり、Fontsource からのダウンロードと更新だけが停止します。復元したフォントと文書は引き続き使えます。

バックアップ後の記録が失われている場合があります。指定バージョンのファイルに記録が残っていない場合、次に検査に合格したダウンロードを初回とします。残っているハッシュ値との一致は引き続き必須です。

管理画面の「[フォント](/admin/fonts/)」で保存済みのファイルを検査するか、`n624-latex admin system preview-fontsource` を実行します。検査に合格したら、同じ画面または CLI で一度だけ承認します。CLI では返されたトークンを `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` に指定します。不一致があると承認できません。

`BACKUP_INPUT_UNAVAILABLE`：入力がバックアップに含まれないため、ジョブをキャンセルしました。

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

バックアップ時点以降の変更は失われます。このリリースではアプリだけを前の版に戻せません。データを巻き戻す場合は、まず検証用ホストで手順を試してから実施します。

1. **対象特定と現状保全**：戻したいバックアップと、その DB スキーマに対応するアプリのバージョンを特定します。本番作業前に現在の DB、ストレージ、設定も別途退避します。
2. **サービスの停止**：更新や定期クリーンアップと競合しないよう、共有の管理ロック下で DB、ストレージに書き込む全サービスとタイマーを停止します。
3. **展開と整合性検証**：空の非公開作業ディレクトリにアーカイブを復号、展開し、整合性を検証します（更新時の復旧点を使う場合は、root 管理の `summary.json` と内部マニフェストも照合します）。
4. **同時点への配置**：SQLite と入力、成果物ストレージを必ず**同じ復旧時点**に揃えて配置します（定期バックアップからの復旧では、復旧済み DB が示す検証済みの `storage_key` に入力 ZIP を配置します）。対応するバージョンのアプリ、設定ファイル、所有者、パーミッションも揃えます。 `projectFinalArtifacts` の各ファイルは、ストレージのルートから検証済みの `storagePath` に復元します。
5. **登録フォントの復元**：`manifest.fonts` の各フォントを、ストレージのルートから検証済みの `storagePath` に復元します。所有者と権限は他のストレージファイルに合わせます。フォントを含まない古いバックアップの場合は、`storage/fonts/` を変更しません。
6. **起動と確認**：サービスを起動し、ログイン、保存プロジェクトの再変換、成果物取得、バックアップの再実行を確認します。監査ログの出力位置不一致でエクスポートが止まった場合は[監査ログの復旧](/docs/reference/#監査ログの復旧)を実施します。

詳細資料：[運用時のバックアップ形式と検査条件（OPERATIONS.md）](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries)、[更新時の復旧点の設計](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)

## チケット署名鍵 {#ticket-keys}

復元先の鍵を使い、失効記録は両方のデータベースのうち期限が遅い方を残します。
