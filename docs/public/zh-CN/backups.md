---
slug: backups
category: 自托管
title: 创建、验证和恢复备份
description: 了解定期备份与更新恢复点的区别，验证备份并恢复数据。
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "893161f922a0"
translatedFrom: "264d62cac203"
---

## 备份包含哪些内容 {#何が保存されるか}

定期备份包含长期保留的 PDF 和 SVG 原件。删除在线文件后，已有备份仍会保留到期。

| 类型 | 内容 | 主要用途 |
| --- | --- | --- |
| **定期备份** | SQLite 数据库以及有效版本、草稿和处理中的预览所引用的输入 ZIP、项目长期保留的 PDF 和 SVG | 日常保护数据库、已保存的项目和正在编辑的文档 |
| **更新恢复点** | 更新前的 SQLite、全部应用存储和原版本信息 | 调查更新失败原因并恢复更新前的状态 |
| **主机配置的单独备份** | `/etc/latex-renderer/` 等配置文件、私钥、TLS 证书和 Akebi 状态等 | 主机故障后重建服务器 |

- 恢复预览中的 `finalFiles` 对每个文件只计数一次。
- 从定期备份恢复后，请在编辑器中打开项目重新生成预览。临时作业的输出文件和工作缓存不在定期备份范围内。
- 请单独备份主机配置、证书和备份解密密钥（age identity）。**加密备份与解密密钥应分别存放在不同的安全位置，以免同一故障造成两者同时丢失。**

## 手动创建备份 {#手動で作成する}

1. 以所有者身份登录，打开**[管理 → 备份](/admin/backups/)**。
2. 选择**创建备份**并确认。在**最新备份**中查看时间和大小。
3. 如果服务器上有解密密钥，默认会在每次创建备份后自动验证。如需重新验证，请选择**验证最新备份**。在**上次验证成功时间**中查看验证时间。在**已保存的备份**中查看标为**已验证**的备份的创建时间。
4. 在**下次清理**中查看待删除备份的日期。保存新限制前，请核对**将删除的备份**和**将保留的备份**中的日期。

### 通过命令行创建并验证 {#コマンドで作成-検証する}

在客户端配置所有者的 Admin API 密钥，然后请求备份。

```sh
n624-latex admin backup create
n624-latex admin backup status
```

管理页面和终端会显示 systemd 安排的下次备份、验证和系统清理时间。 [自 v1.12.2 Stable 以来的权限变更](/zh-CN/docs/updates/#permission-changes)

所有者可以在备份页面和未解决的通知中查看失败原因。下次备份等待或运行时仍显示上次失败的原因，备份成功后清除。仅在已知下次自动运行时间时显示该时间。

| 字段 | 含义 |
| --- | --- |
| `insufficient_space` | 可用空间不足。 |
| `timeout` | 备份超时。 |
| `mismatch` | 比对结果不一致。 |
| `key` | 备份密钥有问题。 |
| `conflict` | 备份与其他操作发生冲突。 |
| `data_growth` | 备份期间数据量增加了。 |
| `other` | 备份因其他原因失败。 |

如需重新验证，请运行`n624-latex admin backup verify`。使用 `n624-latex admin backup status` 核对 `latestVerification` 中的文件名和时间。服务器将备份保存在 `BACKUP_DIRECTORY`，默认为 `/var/lib/latex-renderer/backups`。旧版客户端没有 `backup` 命令时，请使用上述管理页面。

在服务器设置的**产能和时间限制**部分，可选择每天 02:15（默认）、每 12 小时的 02:15 和 14:15，或每周日 02:15。所有时间均采用服务器时区。

首次安装时，设置向导可以创建第一份备份，并根据备份大小和可用空间建议保留上限。核对并确认上限和删除列表后，即会启用清理。也可以先完成设置，稍后再处理此步骤。非交互式安装请使用 [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention)。

`n624-latex admin backup retention` 显示已配置的计划、建议上限和当前的本地保留方案。同时指定 `--max-age-days`、`--max-generations` 和 `--max-total-bytes`，可预览删除列表和警告。核对后，使用相同的上限运行 `backup retention set`，并通过 `--preview-token` 传入返回的 `previewToken`，同时提供 `--reason` 和 `--yes`。升级后，现有保留策略也要等待此确认才会清理。确认后立即清理，此后每次备份成功后也会清理。最新归档和最近一次通过恢复验证的归档受到保护。已上传的副本遵循其自身的保留策略。

如需为其他任务保留空间，请在服务器设置中打开**产能和时间限制** → **高级设置**，以字节为单位设置备份工作区和备份位置的预留空间。两者默认均为 `0`，并会加到备份所需的估算空间中。如果两个位置在同一文件系统上，检查会将两个估算值相加，并采用较大的预留值。新设置从下一次备份起生效。对应的 `sudo n624-latex server config` 设置请参阅[服务器配置参考](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings)。

### 在另一台主机上验证 {#別のホストで検証する}

1. 将生成的 `.tar.age` 归档复制到用于验证的 Linux 主机。准备 GNU `tar`、`age`、支持 `node:sqlite` 的 Node.js（24 或 26）及解密密钥。长期保存时，请将归档和解密密钥分开存放。
2. 按[手动下载和验证步骤](/zh-CN/docs/self-hosting/#v1-6-9をダウンロードして検証)取得与创建备份的应用版本相符的服务器发行包并解压。先按该版本设置 `version=` 和 `asset=`，再把 `release_dir` 设为解压目录，并运行发行包中的脚本。

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

显示 `restore_test.completed` 即表示验证完成。测试会在临时目录解压并校验 SQLite 与输入 ZIP 的一致性。较新的备份可通过 `application.version` 和 `application.commit` 确认创建备份的版本。对于 `application: null` 的旧备份，请从自己的记录中查找当时使用的版本。已转移到外部存储的备份也可从保存位置取回验证。

- `projectFinalArtifactCount`：项目长期保留的 PDF 和 SVG

## v1.7.2 保存副本 {#save-172}

首次升级到 v1.7.3 后，请先将已验证的 v1.7.2 恢复点复制到自动清理范围之外，再继续升级。默认只保留两个恢复点。将 `POINT_ID` 替换为 `release.version = 1.7.2` 对应的 ID。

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

## 更新失败后检查恢复点 {#更新失敗後の復旧点を確認する}

如果应用更新失败后显示 `RECOVERY_REVIEW_REQUIRED`，请使用管理员权限检查恢复点状态。

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　在旧版本上查看状态
>
> v1.7.2–v1.7.3、v1.7.4–v1.7.8 (预检前)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. 核对恢复点 ID（`POINT_ID`）、应用和更新程序版本、数据库模式以及正在运行的服务。如需恢复数据，请先将归档和当前配置保存在其他位置。
2. 调查完成后，仅当确认无需恢复数据且可以解除该恢复点的保护时，才执行 `acknowledge`。

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3、v1.7.4–v1.7.8 (预检前)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` 会结束恢复审查，并在条件允许时恢复服务。如需回滚数据，请保留恢复点保护并按下文操作。

## 恢复数据 {#データを復旧する場合}

**从备份恢复**

`sudo n624-latex server setup --cui`

只使用来自可信位置的本地归档。用 `age` 解密并检查完整性，无法证明归档由谁创建。

将替换数据库、账户、任务和输入文件。较新的更改及备份之外的文件都会丢失。 在服务器上指定同一版本的本地备份文件名。检查 `lostOrChanged`，然后用 `approval` 的值替换 `ID`。中断后运行 `recover`。解除锁定前请检查访问权限。

`server restore` 会从与数据库相同的备份中恢复已验证的注册字体，替换 `storage/fonts/`。如果旧备份不含字体，预览会显示 `restoreFonts: false`，并保留当前字体。

如果恢复结果显示 `fontsourcePaused: true`，则部分首次检查记录可能缺失。仅暂停从 Fontsource 下载和更新，已恢复的字体和文档仍可使用。

备份后创建的记录可能已丢失。如果某个版本的文件没有留下记录，下次通过检查的下载将视为首次下载。所有保留的哈希值仍须匹配。

在管理界面的“[字体](/admin/fonts/)”中检查已存储的文件，或运行 `n624-latex admin system preview-fontsource`。检查通过后，在同一界面确认一次。使用命令行时，将返回的令牌填入 `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes`。如有不匹配，则无法确认。

`BACKUP_INPUT_UNAVAILABLE`：备份中缺少输入文件，任务已取消。

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

备份时间点之后的更改会丢失。此版本不支持单独回滚应用。如需回滚数据，请先在测试主机演练。

1. **确定目标并保存现状。** 找出目标备份，并确定与其数据库模式兼容的应用版本。操作生产环境前，单独保存现有数据库、存储和配置。
2. **停止服务。** 在共享管理锁保护下，停止所有写入数据库或存储的服务和定时器，以免与更新或定期清理冲突。
3. **解压并验证。** 将归档解密、解压至空的私有工作目录，验证完整性。使用更新恢复点时还要将 root 管理的 `summary.json` 与内部清单核对。
4. **恢复至相同时间点。** SQLite 与输入和输出存储必须来自**同一恢复点**。从定期备份恢复时，将输入 ZIP 放在已恢复数据库记录且已验证的 `storage_key` 位置。应用版本、配置文件、所有者和权限也应匹配。 将 `projectFinalArtifacts` 中的每个文件恢复到存储根目录下已验证的 `storagePath`。
5. **恢复已注册的字体。** 将 `manifest.fonts` 中的每个字体文件恢复到已验证的 `storagePath`，该路径相对于存储根目录。所有者和权限应与其他存储文件一致。如果旧备份不含字体，请保留 `storage/fonts/` 原样。
6. **启动并验证。** 启动服务，验证登录、已保存项目的重新转换、输出下载和再次执行备份。如果审计日志因输出位置不一致停止导出，请参见[恢复审计日志](/zh-CN/docs/reference/#監査ログの復旧)。

参见[运行环境的备份格式和验证条件](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries)及[更新恢复点设计](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)。

## 票据签名密钥 {#ticket-keys}

恢复时保留目标服务器的密钥，并采用两个数据库中较晚的吊销截止时间。
