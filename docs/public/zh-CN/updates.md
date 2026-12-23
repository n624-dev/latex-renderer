---
slug: updates
category: 自托管
title: 更新服务器或回滚到上一版本
description: 应用正式版本、验证更新，并在失败时选择恢复或回滚步骤。
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## 更新前的准备 {#更新する前に}

| 更改内容 | 操作位置 |
| --- | --- |
| 服务器应用 | **管理 → 更新** |
| TeX Live 版本或语言 | **管理 → TeX 环境**。参见[更改 TeX 环境](/zh-CN/docs/self-hosting/#tex環境の初期設定)。 |
| 本机 APT 软件包 `n624-latex` | [更新 APT 版](/zh-CN/docs/client/#apt-版の更新) |

[≤ v1.6.9](/zh-CN/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [手动创建并验证加密备份](/zh-CN/docs/backups/#手動で作成する)。
2. 选择用户转换作业较少的时间段。
3. 维护模式保持 `normal`。

## 升级前检查 (v1.7.4–v1.7.8) {#update-preflight}

1. 从签名 APT 仓库安装 [`n624-latex`](/zh-CN/docs/client/#debian-ubuntu-の-apt-パッケージ)。仅安装软件包不会更改服务器。 [准备服务器](/zh-CN/docs/self-hosting/#準備するもの)
2. 运行 `sudo /usr/bin/n624-latex server update-preflight`，成功后运行 `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`。`VERSION` 为已发布的目标版本。
3. Updater 激活后，将应用更新到同一 [`VERSION`](#正式版を適用する)。重新启用自动应用前保持**仅检查并通知**。

如果单独安装的 Node.js 可执行文件和整个 Corepack 软件包与指定的官方归档文件内容一致，预检时会自动注册这两个工具。如果使用其他受支持的版本，或服务器无法联网，请[手动注册已验证的工具](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools)，然后重新运行预检。如果预检时无法复用所需版本的 GitHub CLI，服务器还需要访问 GitHub Releases 才能下载该版本。

## 更早的版本

每步确认 Updater 版本。

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([保存副本 · v1.7.2](/zh-CN/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [上述步骤](#update-preflight)

## 更新中断时 {#更新が失敗した場合}

查看日志中的操作 ID 和失败阶段。

- 旧版提示 `Release vX has no latex-renderer-server-X.tar.gz asset` 时需预检。若已尝试应用，请先成功检查一次更新。
- `Update preflight paused.` 完成待办操作或恢复，用可信软件包修复或重装所列工具，再次运行预检命令。
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **出现 `UPDATE_MAINTENANCE_ACTIVE`。** 维护结束后改回 `normal` 再更新。
- **出现 `Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`。** 按[更新失败后检查恢复点](/zh-CN/docs/backups/#更新失敗後の復旧点を確認する)中的步骤操作。

## 应用正式版本 {#正式版を適用する}

1. 以所有者账号登录，打开**管理 → 更新**（`/admin/updates/`）。
2. 每次输入准确的目标版本并选择**检查更新**。应用前重填并在对话框核对。
3. 选择**下载、验证并更新**，输入变更原因，然后点击**开始更新**。
4. 记下**操作 ID**，确认状态显示成功完成。
   - 如果显示应用已更新、等待切换更新程序，请检查同一操作的结果及更新程序详情。
   - 关闭浏览器不会中断更新。重启时如出现 `502`，请等待自动重连。
5. 在其他浏览器或隐私窗口中登录并转换一份典型文档，确认 PDF 可以下载，并检查应用和更新程序各自的版本。

## 通知和自动更新 {#通知と自動更新}

在**更新策略**中，可选择默认的**仅检查并通知**或**验证后自动应用**。

- 自动应用仅适用于正式版（Stable）。
- 要在专用验证环境试用候选版本（RC），请在版本栏明确指定形如 `vX.Y.Z-rc.N` 的已发布标签。

## 回滚到上一版本 {#前の版へ戻す}

此版本不支持单独回滚应用。请使用更新前已验证的恢复点还原数据库和全部存储内容，并恢复恢复点清单中记录的、已通过来源验证的发行版。 [恢复数据](/zh-CN/docs/backups/#データを復旧する場合)

`schema_migrations.version` 的最大值必须与该版本 `deploy/migrations` 中最后一个文件的编号一致（v1.7.8 → 49、v1.7.3–v1.7.7 → 48、v1.7.2 → 32）。

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** 这些版本支持已签名的 TeX 安全公告。如有为 v1.7.2 设置的 Runtime 覆盖配置，请将其移除。如果保护已暂停，Image Manager 会在重新检查后解除暂停。在公告目录发布之前，暂停可能会持续。这种情况下，目录发布后或更新到 v1.8 及更高版本后即会解除。

仅在恢复到 **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** 时，才需要通过覆盖配置保留 Runtime，并将 `--record-recovery-pause` 的输出保存到恢复日志中。

参见[旧版迁移与特殊恢复](/zh-CN/docs/reference/#旧版からの移行と特殊復旧)和[更新程序实现规范及保留策略](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)。
