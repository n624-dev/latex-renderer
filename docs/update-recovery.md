# Application update recovery points

The independent Updater now separates two results: application deployment and
Updater activation. The authenticated `/updates/state` API reports the verified
running Updater identity and whether its activation is still pending. Operation
responses retain the existing `status` field (application result) and add
`expectedUpdater` and `outcome`. Only `outcome.complete=true` confirms both parts
for a new apply/rollback operation. A same-version but different slot/commit is
not accepted. A pending activation stops being treated as normal waiting after
10 minutes. Unreadable state, a failed cutover or mismatched payload is not success.

Older controllers did not record the expected slot. Their completed operations
are explicitly `legacy-unconfirmed`; this does not mean the application failed.
Past operations are `historical`, since the currently running controller cannot
prove a historical activation. Independently upgrading the Updater ahead of the
application is supported; the two version cards need not match.

## 更新ロック・正常版・作業残骸の管理

更新の準備中はControllerが共通mutation lockを持ちます。実変更の直前に解放し、
独立root Helperが同じlockを取得してから、現在の不変release IDを再確認します。
競合や版の変更があれば変更を開始しません。新しい `apply-locked` / `rollback-locked`
要求は旧Helperが拒否し、旧要求も新Helperが拒否するため、対応しない組合せで
ロックなし実行へ降格しません。対応する独立Updaterへ切り替えてから再試行してください。
凍結Bootstrap-v1のファイルは変更しません。移行直前の旧Helperによる処理まで
遡って新方式で保護できるわけではありません。

直接デプロイ、ホスト準備、更新、自動・手動のロールバックは、共通ロックの取得後と
`current` の切替直前に `/etc/latex-renderer/installation-transaction/` を確認します。
`journal.json`、`ingress-reload.json`、それぞれの末尾に `.server-setup-tmp` が付く
作業ファイルのいずれかが残っている場合や、安全に確認できない場合は停止します。
ファイルを消さずに現地で確認し、対応する版で復旧を終えてから再試行してください。
切替直前の停止では、すでに完了した準備作業も確認してください。

root Helperは開いた同一file descriptionをflockし、変更を行う子コマンドと復旧用
systemctl・暗号化処理へfd 3を引き継ぎます。親のSIGKILLや解放だけでは子の参照は
解放されません。変更ツールやラッパーにfd 3を閉じる処理を追加しないでください。
Helperのsystemdサービスは2時間上限・停止猶予1分・control-group終了です。
Controllerのログ保存失敗時もパイプを読み捨て、Helperの終了を待ってから失敗を返します。
再起動時にlockが使用中なら操作を実行中のまま保護し、stagingを回収しません。
lock解放後、結果を証明できない中断操作は失敗として要確認にし、成功を推定しません。

`prepare-host` はcurrent切替前にroot専用の
`/opt/latex-renderer/update-staging/release-retention.json` へ旧正常版を記録します。
周期GCは共有ロックのために `root:latex-renderer` で動作します。台帳の各書込みでは
新規の `.next` をファイル記述子経由で `root:root`、`0600` に設定し、公開直前に
同じファイルと属性を確認します。設定や確認に失敗すると旧台帳を置換せずに停止します。
既存の台帳の所有者や権限を一括変更する処理はありません。
検証済みの成功履歴3世代、直前の正常版、全保持中の復旧点・Controllerの前版参照と
currentを削除から保護します。失敗候補やpackageのmtimeは成功順位に使いません。
初回移行では既存currentのmetadataを検査して取り込みます。破損状態や外部リンク・
mountは自動で修復・削除しません。保持したコードがあっても、schema非互換の
コードのみのrollbackを許可するものではありません。

削除予定をfsyncした記録に残し、同一filesystem内の専用trash名へrenameしてから削除します。
中断時は次回GCでその記録だけを再開します。実行中コピーは共通lockとpublication lockで保護し、
停止済みのコピー残骸は直近2件・24時間まで保持します。保持超過は更新前後と15分ごとの
復旧GCで回収します。未知の残骸・破損journalは停止理由として扱い、推測で消しません。
既存backupやGHCR、TeXミラーsnapshotの保持処理は変更しません。

Helperの非公開build領域には、作成直後に永続化した `.helper-stage-v2` を付けます。
周期GCは共通mutation lock→Helper専用lockの順で取得してから、停止済みの識別済み領域だけを
回収します。削除途中の専用名も次回に再開します。旧方式の未識別領域は自動削除しません。
Controller側の期限切れstagingも、共通lockの取得後に周期回収します。

通常のunit試験は一時fixtureで強制終了・競合・削除途中の再開を扱います。
署名付き候補の実ホストCIは、専用tmpfsの実ENOSPCと、専用systemdサービス・rootless Dockerで
独立ロック／正常停止／期限超過後のコンテナ回収も実行します。これらは使い捨て
GitHub-hostedホスト専用で、本番で障害注入するコマンドではありません。

Workerは `KillMode=mixed` で初期SIGTERMをNodeだけへ送り、キューの新規claimを止めて
実行中の処理を待ちます。Docker CLIの既定のsignal proxyで正常なコンテナを中断しません。
15分の停止期限後は全cgroupをSIGKILLします。通常のjob timeoutは420秒、設定ウィザードの
上限は840秒です。手動のtimeout変更でも、検証・コンテナ回収の猶予を停止期限内に残してください。
Dockerの管理コマンドは1回15秒・stdout 1MiB・stderr 8KiBまでです。
daemon管理のコンテナはCLI終了だけでは停止を証明できないため、名前またはIDで確認します。
確認不能ならleaseとattempt領域を残し、同じWorkerは新規claimを止めて期限後の回復を待ちます。
再起動時も前Workerの未完了jobを追跡し、回復のgeneration更新と停止確認が済むまで待ちます。
元のWriterをfenceせず再キューしたり、不明なコンテナが書く領域を削除したりしません。

## What a recovery point contains

New Updater helpers create a consistent point **before application deployment**,
after the normal build and standard backup gates. They stop previously active
mutation timers and application writers, refuse to interrupt active backup,
cleanup or audit-export jobs, and keep writers quiesced until deployment returns.
Only originally active units are restored by the recovery wrapper, including on
failure. The existing deployment's service-enablement policy is unchanged.

Each point includes an SQLite `VACUUM INTO` snapshot, all regular files and empty
directories below application storage, and the prior release version/commit.
That includes generated artifacts, unlike the normal Project Source backup.
Both SQLite integrity and foreign keys are checked. The archive is encrypted with
the host's age recipient, decrypted into private temporary storage with the host
identity, and compared by SHA-256/size before publication. No live database is
restored automatically. The archive stores logical data, not OS configuration,
secrets, ACLs, Docker images, TeX snapshots, or a copy of application executables.

Symlinks, special files, nested mounts, changing files and corrupt metadata cause
a refusal. Hosts storing application data through these layouts must resolve the
layout explicitly; the updater does not silently omit them. Only private,
root-owned managed points are eligible for collection.

## Limits and activation

The dedicated root is `/var/lib/latex-renderer-update-recovery`, outside the
group-writable application data parent and outside existing backup directories.
Existing backups are neither imported nor deleted. Defaults are:

| Setting                                      | Default            |
| -------------------------------------------- | ------------------ |
| Entire managed root, including working files | 4 GiB              |
| Filesystem free space remaining              | 3 GiB              |
| Completed points retained                    | 2                  |
| Age after which unprotected points expire    | 168 hours (7 days) |
| Source entries                               | 100,000            |

1 GiB = 1,073,741,824 bytes. Customize with the keys in
`deploy/update-recovery.example.json`, installed as root-owned mode 0600
`/etc/latex-renderer/update-recovery.json`. Unknown keys, invalid integers and
unsupported limits fail closed. Defaults are used only when the file is absent,
not when it is unreadable or corrupt. There is no automatic disk expansion.

Admission budgets plaintext, ciphertext, decrypted verification, SQLite growth
allowance and metadata/directory overhead, not just final archive size. Actual
allocated bytes and filesystem availability are measured after collection.
Copies/streams are bounded; insufficient space or ENOSPC prevents deployment.
This is an application-managed admission budget, not a filesystem quota. It does
not replace the separate TeX mirror's 15 GiB OS-enforced storage boundary.

Collection runs before/after updates and every 15 minutes using
`latex-renderer-update-recovery-gc.timer` (persistent calendar timer, boot pass).
The GC service takes the same mutation lock and defers while an update is active.
Its root-only shim resolves the verified independent Updater slot, not the
application's `current` link. During migration, an old slot without this feature
defers GC. No CI or controller credential gains a deletion or restore verb.

Setup and ingress reload recovery can leave a journal between stopped
recovery and online verification. Either journal, either `.server-setup-tmp`
entry or uncertain metadata stops collection under the shared lock. This
includes space reclamation for a new point, postflight pruning and retries
of interrupted deletions. The helper leaves marked work for a later GC
when it cannot verify that cleanup is safe. Status and acknowledgement
remain available. Finish the pending recovery before retrying creation
or collection. Keep the evidence in place for local review.

An existing controller from before this feature cannot acquire these points
automatically when updating to the first new release. For that first transition,
[create and verify the full recovery point manually](#manual-full-recovery-point),
or explicitly upgrade the independent Updater to the verified RC first and then
apply the application.

## Manual full recovery point

Before applying the RC, verify the server bundle checksum and attestation as
specified in the [release procedure](../DEPLOYMENT.md). Extract the verified
bundle into a private, root-owned directory. Set `rc_dir` to the absolute path
of that extracted bundle and run both commands as root on the validation host.

```sh
/usr/local/bin/node "$rc_dir/deploy/scripts/update-recovery-host.mjs" create
/usr/local/bin/node "$rc_dir/deploy/scripts/update-recovery-host.mjs" status
```

The `create` command acquires the shared mutation lock, stops application
writers and mutation timers, and captures the SQLite database and complete
application storage, including generated artifacts and empty directories, while
writers are stopped. It decrypts the archive and verifies the files and SQLite
integrity and foreign keys before publishing it. Record the point ID from
`update.recovery_verified`. Require both commands to succeed and `status` to
list that exact ID. The ordinary `n624-latex admin backup create` and `verify`
commands cover the [Project Source backup](../OPERATIONS.md#backup-and-restore-boundaries).

The manually triggered point uses the same format as an automatic point. Its
files are `recovery.tar.age` and the root-owned `summary.json` under
`/var/lib/latex-renderer-update-recovery/points/<point-id>/`. The `status`
command checks the encrypted archive's size and SHA-256 against
`summary.json`. Confirm that `release.version` and `release.commit` match the
attested release running before the upgrade, `applicationSchemaVersion` matches
the [release schema](#recovering-v17x), and `storageIncluded` is `true`.
Retain both files together in private, root-owned
storage outside the managed recovery directory before applying the RC. Keep
the age identity available and back up any required host configuration separately.

## Failure, inspection and recovery

Inspect from a root shell:

```sh
/usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
```

A failed/interrupted deployment retains its point and journal and blocks another
deployment with `RECOVERY_REVIEW_REQUIRED`. A live owner is checked using boot ID,
PID and process start time; PID reuse is not enough to discard protection.
GC never discards a pending journal or its data. A crash before deployment starts
can restore the recorded units and clean abandoned staging on the next locked
attempt. On reboot, normally enabled services/timers follow their systemd policy;
this mechanism does not automatically roll back the application database.

This review gate also takes precedence over a future release's code-only automatic
rollback eligibility. The controller reports that review is required instead of
attempting a second deployment against a protected failed operation. A GC error
after successful deployment is logged separately, not misreported as a failed
application deployment. Interrupted point deletion resumes from a private trash
directory at the next GC; that directory is included in the same capacity budget.

After checking application and Updater identities, migration state, service
health and the appropriate release's rollback compatibility, an operator can
acknowledge **the exact pending point**:

```sh
/usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID
```

This only releases protection and restores previously active units. It does not
restore/delete application data. The point then becomes eligible for normal age,
count and capacity collection. Do not acknowledge merely to bypass a failed
migration. There is no unbounded failure retry or automatic data rollback.

For a release with `rollbackCompatible=false` in its signed manifest, the
Updater skips automatic application rollback after a failed deployment and
refuses application-only rollback from that active release.

### Recovering v1.7.x

Select a verified full recovery point taken **before** the upgrade. If the
older helper did not create one, use the manual full point saved beforehand.
Restoring it discards subsequent writes. Test on a disposable host first.

To recover data, first stop writers under the shared mutation lock, verify the
selected `recovery.tar.age` size and SHA-256 against `archive.bytes` and
`archive.sha256` in its root-owned `summary.json`, and decrypt/extract into a
**new private empty directory**. Verify `renderer.sqlite3` and the complete
storage tree against the file sizes, SHA-256 hashes, and directory list in the
embedded `manifest.json`. Run `PRAGMA integrity_check` and
`PRAGMA foreign_key_check` on the private database. Require `ok` from the first
check and zero rows from the second. The highest `schema_migrations.version`
must match the number of the last SQL file in `deploy/migrations` of the
attested release recorded in the point's `manifest.json`.

| Release | Highest migration |
| --- | ---: |
| v1.7.8 | 49 |
| v1.7.3–v1.7.7 | 48 |
| v1.7.2 | 32 |

Restore the database, complete storage and attested release from the manifest
as one coordinated operation. Reapply that release's service ownership and
storage ACL setup.
Restore any required external configuration from the host's independent backup.

Regular age collection may leave no points after a week without updates; this is
not a permanent backup archive. A pending failed deployment is the exception and
requires review rather than forced deletion. All temporary plaintext is below
the managed root, normally removed immediately, and covered by admission.

### Recovering v1.7.3 through v1.7.8

These releases support signed TeX advisories. Skip the v1.7.2 overrides and
`--record-recovery-pause`. If either `preserve-runtime.conf` override remains
from v1.7.2, run the following as root after restoring host configuration and
before restarting services. Set `advisory_release` to the verified release you
upgraded to, under `/opt/latex-renderer/releases`, and `recovery_release` to the attested target release directory.
The helper detects the target's `deploy/scripts/security-advisories.mjs` and
removes both the Image Manager and image refresh overrides.

```sh
/usr/local/bin/node "$advisory_release/deploy/scripts/install-manager-tmpfiles.mjs" \
  --configure-runtime-restore "$recovery_release"
systemctl daemon-reload
```

Leave any existing `securityDowngradePause` in Image Manager state. After
restart, ensure `latex-renderer-image-refresh.timer` is active. Once idle,
Image Manager rechecks the Runtime, records the result and clears the pause.
Check the result in **TeX environment** or the operation log even if the
pause has cleared.

The pause can persist in these releases while no signed advisory catalog has
been published. Automatic image refresh then stays paused until a catalog is
published or you upgrade to v1.8 or later. Leave the state file unchanged in
the meantime. A failed check, such as a network error, also clears the pause,
so always inspect the recorded result.

### Recovering v1.7.2

Only this target requires the following overrides and pause.

Before switching to v1.7.2 or restarting services, keep application writers and
TeX mutations quiesced under the shared mutation lock. Preserve the configured
TeX Runtime, its inventory, and Image Manager state. From a root shell, use
the scripts from the verified, installed release that supports signed advisories.
Set `advisory_release` to the absolute path of that immutable release and
`recovery_release` to the absolute path of the attested v1.7.2 release under
`/opt/latex-renderer/releases`.

```sh
/usr/local/bin/node "$advisory_release/deploy/scripts/install-manager-tmpfiles.mjs" \
  --configure-runtime-restore "$recovery_release"
/usr/local/bin/node "$advisory_release/deploy/scripts/image-update-policy.mjs" \
  --record-recovery-pause /etc/latex-renderer/renderer.env "${recovery_release##*/}"
systemctl daemon-reload
```

The unit overrides preserve the configured Runtime at Image Manager startup
and suppress automatic TeX image refresh while v1.7.2 is active. Compact mode
keeps Docker socket activation. The startup wait for Docker applies in classic
mode. Keep the overrides in place when restoring host configuration. The pause command records
the reason, time, and release ID and revokes the prior checkpoint's confirmation.
Save its output alongside the recovery point ID in the operator's recovery log.
Complete the database, storage, and release switch together before restarting
writers.

Signed-advisory checks, activation safeguards, and automatic fixes and retries
are paused while v1.7.2 runs. Avoid **Check for the latest version**, **Apply**,
and **TeX rollback**. These operations can still change the Runtime without a
signed check. After upgrading to v1.8 or later, check the Image Manager's
recheck result in **TeX environment** or the operation log. After an upgrade to
v1.7.3–v1.7.8, the pause can persist until a signed advisory catalog is
published.

## RC backup verification

For RC validation, record the effective legacy `ARTIFACT_RETENTION_HOURS`
value, renderer image selection, and backup timer schedule before the update.
If migration 041 ran, verify it stored that retention value on existing Jobs.
Confirm the saved image selection, active Runtime, and configured schedule of
the running `latex-renderer-backup.timer`.

On a validation host with a local identity, record the current
`latestVerification` and the UTC time before requesting a new backup.
Wait for creation to succeed. Poll `n624-latex admin backup status` until
the receipt changes, names the newest completed archive and shows a
`verifiedAt` later than the request. Let automatic verification run first.
The release check fails if the service fails or there is no fresh matching
receipt. To exercise manual retries separately, run
`n624-latex admin backup verify` and require another fresh receipt.

The pre-update backup uses the installed service under exclusive host
admission. The verifier releases work locks between attempts. Recovery
drains creation, cleanup and audit export and can proceed while verification
waits. The recovery point still requires its own synchronous check and local
keys. An ordinary verification failure does not change the update result.

On the first upgrade the previous service may lack the success trigger.
The Admin API checks for a missed start at startup.
Check the effective `OnSuccess` and the local timer calendar after deployment.
Restoring the predecessor restores its service definitions. It needs no new
timer or request files. Follow the existing rollback policy. The public
gateway keeps its own backup service and keys.

## リリースコピーの中断と再試行

新しい導入処理は、最終リリース名へ直接コピーしません。非公開の作業ディレクトリで
ファイル・リンク・実行権限を元の配布内容と照合し、所有者・権限を設定して永続化した後、
同じファイルシステム内のrenameで公開します。完成前に`current`を切り替えることはありません。
コピーには同じNodeプロセスのファイル操作を使い、コピー元の署名・digest検証は従来どおり
Updaterが先に実施します。コピー内容の照合はその検証の代わりにはなりません。

コピー途中のI/Oエラーや容量不足では、最終名を公開せず、root専用の記録と作業ディレクトリを
残します。復旧レビューが必要な場合は先に既存のレビュー手順を完了してください。
原因を取り除いて同じ不変リリースへ通常の更新を再試行すると、版・内容・所有者・パスが
記録と一致する途中コピーだけを回収してやり直します。コピー完了後やrename直後の中断も
同じ記録から復旧します。完成済み配置は記録された全ファイルのhashで検査して再利用し、
上書きや権限の再設定はしません。署名検証済みリリースのmetadataと非生成ソースが同一なら、
再ビルド時のクライアント署名などの生成物の違いだけで拒否しません。rollback時に検証済みの
稼働Updaterが実行用driverを差し替える既存経路も、旧配置を書き換えずに維持します。

作業記録は`/opt/latex-renderer/update-staging/release-publications`、途中コピーは
`/opt/latex-renderer/releases/.pending-*`です。通常のリリース整理では途中コピーを完成版の
保持数に数えません。同じ版の再試行が成功すると記録と途中コピーは取り除かれます。
再試行しない版の残骸の収集は、完成版・復旧点の保持判定と合わせて扱う必要があります。

古い方式で残った、完了マーカーも信頼できる作業記録もないディレクトリは自動削除しません。
記録の破損、異なる配布内容、想定外の所有者、外部symlink、特殊ファイル、配下のmountも
安全側で拒否します。マーカーだけを手作業で作ったり、署名・復旧レビューを省略したりせず、
必要なデータと復旧点を保護した上で原因を調べてください。

通常テストでは小さな一時ディレクトリでI/Oエラー・容量不足相当の失敗、公開前後の中断、
実SIGKILL、同時実行、改変・不正パスを検証します。使い捨てホストでの実ENOSPC・再起動・
systemd経由の更新は別の統合試験であり、これらのfixtureの成功だけでは合格としません。
署名付き更新検証CIは、使い捨てホストのrun/bootマーカーを検査してから、専用の小さいtmpfsで
実ENOSPCと同じ内容への再試行も試験します。本番ホストや通常のローカルテストでは実行しません。

## Validation

Local tests use tiny SQLite/storage fixtures and ephemeral age keys, exercise
real encryption/decryption, retention, capacity refusal, corruption, unsafe paths,
service quiescence/restoration, interrupted owners and activation read races.
A delayed-zero-padding fixture reproduces early tar reader exit deterministically.
Extraction drains producer EOF (`--ignore-zeros`, with end-block warnings enabled)
and still requires both process exit codes, age authentication and every file/DB
check to pass. Pipe failures identify the failing command pair, not only a generic
stream error. See [GNU tar's EOF behavior](https://www.gnu.org/software/tar/manual/html_node/Ignore-Zeros.html).
The two disposable-host E2E baselines additionally check that the new helper's
baseline recovery point decrypts to the preserved storage sentinel. Neither
successful local tests nor branch artifacts authorize production rollout.
