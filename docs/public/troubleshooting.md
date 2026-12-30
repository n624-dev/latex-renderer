---
slug: troubleshooting
category: 問題解決と安全性
title: 問題解決
description: ログイン、インストール、変換、ダウンロードで止まったときの確認手順です。
navOrder: 60
updated: "2026-12-29"
since: "v1.0.0"
revision: "f40fa9b80af6"
---

## 確認する順序

1. **[稼働状況](/status/)を確認する**：サービス全体で障害やメンテナンスが発生していないか確認します。
2. **既存のジョブ状態を確認する**：すでに変換を実行した場合は、新しく作り直さずに同じジョブを開きます（Web では**履歴**、CLI では `n624-latex jobs get <jobId>`）。
3. **エラー診断とログを見る**：Web では結果画面の「診断」、CLI では `.render/errors.json` と詳細な `.render/compile.log` を確認します。

管理画面の[通知](/admin/notifications/)で未解決の問題と履歴を確認できます。メニューの数字は未解決で未読の件数です。各通知のリンクで対応する画面を開けます。「全員の既読にする」を選んでも問題は解決済みになりません。

フォント通知は所有者だけに表示されます。過去24時間の一時的な利用失敗と確認済みの破損は別です。ライセンスとセキュリティの通知は確認完了まで、破損と互換性の通知は再検査成功まで残ります。自動処理の失敗には次回の成功または明示的な対処が必要です。

管理者は `n624-latex admin notifications list` または `n624-latex admin` の `notifications` で未解決の通知を確認できます。履歴は `--all` を付けて表示します。`n624-latex admin notifications get ID` で詳細を確認し、`n624-latex admin notifications seen ID --yes` で全員の既読にできます。復旧を確認すると自動で閉じます。バックアップ通知は所有者だけに表示されます。

[通知の送信](/docs/server-setup/#notification-delivery) — 発生と解決を送信します。失敗時は最大5回まで試行します。所有者は送信待ち件数と失敗を確認し、設定を直してテストしてください。

## 代表的な問題

### インストール、ログイン

- **`n624-latex`が見つからない**
  新しいターミナルや PowerShell を開き直してください。改善しない場合は、Linux、macOS では [PATH の設定](/docs/client/#linux-macos)、Windows では[インストール手順](/docs/windows/#インストール)を確認します。
- **Web アプリにログインできない**
  管理者から案内されたログイン方式（パスワード / OIDC / Cloudflare Access）と登録済みアカウントを使っているか確認します。ChatGPT や Claude からの接続で止まる場合は[Remote MCP の接続確認](/docs/mcp/#chatgptなどの接続を確認する)へ進んでください。
- **CLI で `401` または `403` が返る**
  `n624-latex auth status` でキーの登録状態を確認します。管理者にキーが有効か、必要な権限（`render:create`、`render:read:own`）が付いているかを確認し、必要なら[キーを登録し直します](/docs/cli/#認証)。セルフホストの場合は[接続先 URL（`LATEX_RENDER_BASE_URL`）](/docs/cli/#接続先サーバー)も確認してください。

### アップロード、変換

- **ZIP 内に本文が見つからない**
  既定の本文はルート直下の `main.tex` です。親フォルダーごと圧縮していないか確認するか、本文の相対パスを指定してください（[ZIP の作り方](/docs/projects/#構成)）。
- **ファイルサイズや拡張子が拒否された**
  不要な生成済みファイルや未対応ファイルを外すか、`.latexrenderignore` を設定し、[対応ファイルと制限](/docs/projects/#制限)を確認してください。
- **変換が待機中のまま、または途中で通信が切れた**
  サーバー側では処理が継続している場合があります。ジョブを作り直さず、同じ結果ページやジョブ ID を開き直してください。
- **パッケージ、フォントが見つからない、またはタイムアウトする**
  [レンダリング環境](/app/environment/)で利用可能な名前を検索してください。タイムアウトする場合は、ログの停止箇所付近にある複雑なマクロ、大きな画像、TikZ 図を確認します。

### 成果物の取得

- **PDF はあるが SVG がない**
  結果が**部分成功**であれば、先に PDF を保存してから **SVGだけ再試行**を実行します（[SVG 失敗時の対処](/docs/outputs/#pdf-はあるが-svg-が失敗した場合)）。
- **PNG プレビューが「準備中」のまま**
  同じページを少し待つか開き直します。確定済みの PDF は待たずに取得できます。
- **保存先が使用中、または `OUTPUT_BUSY` になる**
  出力先の PDF を開いているビューアを閉じるか、同じフォルダーへ出力中の別プロセスが終わるのを待ってから再取得してください。
- **期限切れ、保存容量不足**
  保存期限が切れた場合は、改訂または手元のファイルから再変換します。個人の保存容量が上限に達した場合は不要な終了済みジョブを削除し、サーバー全体のディスク不足が表示された場合は管理者へ連絡してください。使わない改訂は、[計画を確認してから整理](/docs/cli/#revision-cleanup)できます。

## セルフホストの出力ストレージ {#output-storage}

Admin Web の **システム → 状態** を開くか、`n624-latex admin system status --json` を実行します。設定方式と実効方式を比較し、保護状態、バイト数とファイル数の上限、最終確認結果を確認します。フォールバックや失敗の理由が表示されていれば、その内容を確認します。セットアップの確認画面、`sudo n624-latex server config status`、`sudo /usr/bin/n624-latex server setup --plan` でも状態を確認できます。

- **自動で監視が選ばれた。** レンダリングは継続できます。Worker は上限超過を検出したジョブを停止しますが、検出までに使用量が上限を超えることがあります。利用可能なループデバイス、または既存の ext4、XFS ストレージでプロジェクトクォータが有効かを確認します。LXC のゲストによってはどちらも利用できません。Docker は rootless のまま、ホストで確認できる方式を使います。
- **指定した方式が利用不可、または最終確認が失敗した。** 表示された理由と出力サービス、Worker のログを確認します。事前に用意したストレージの場合は、マウントが存在して書き込み可能か、Worker とコンテナに対応する UID が作業領域に到達できるかを確認します。選んだ方式の条件を整えるか、セットアップで別の方式を選びます。明示指定から自動で別の方式に切り替わることはありません。
- **ZFS、Btrfs、外部ストレージが部分的または監視のみと表示される。** 共有領域の上限と、設定した出力枠に対して強制される上限を確認します。共有領域が出力枠より大きい場合、ZFS がプロジェクト使用量を非同期で集計する場合、ホスト側のクォータ情報が見えない場合などは、書き込み中の確認が監視に限られることがあります。
- **tmpfs のメモリ警告が出る、または大きな文書の変換に失敗する。** 事前確認は、TeX のメモリ上限と起動時の空きメモリ条件のそれぞれに出力枠を足し、ホストのメモリ上限と比較します。出力を tmpfs に置かないようにするには **自動（推奨）** を選びます。

ホストの条件を整えた後は、root で次のコマンドを実行します。サービス操作用のスクリプトは Worker の停止前に起動用ソケットを停止し、設定された方式に応じて Worker またはソケットを起動します。

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

実効方式と確認結果を再度確認してください。方式の変更と事前準備は[レンダリング出力ストレージ](/docs/self-hosting/#output-storage)を参照してください。

## サービスがメモリ上限で再起動する {#service-memory-limits}

`systemctl show -p Result,NRestarts,MemoryCurrent UNIT` を実行し、`journalctl -u UNIT` でサービスのログを確認します。公開 MCP ゲートウェイは専用のジャーナル名前空間に記録するため、`--namespace=latex-renderer-mcp-gateway` を付けます。

- **`Result=oom-kill` と表示される。** カーネルがユニット内のプロセスを終了しました。ユニットが `MemoryMax` に達していなくても、ホスト全体のメモリ不足で発生します。
- **ログに `Reached heap limit` または `JavaScript heap out of memory` がある。** `MemoryHigh` で上限が決まる JavaScript ヒープを Node.js が使い切りました。プロセスが自ら停止するため、`Result` は `oom-kill` ではなく `core-dump` または `signal` になります。
- **再起動せずに応答が遅くなる。** メモリ使用量が `MemoryHigh` を超えたままで、カーネルがメモリを回収しています。

OOM による終了の場合は、`/sys/fs/cgroup/system.slice/<unit>/memory.events` のカウンターの変化と、再起動時のカーネルログ（`journalctl -k`）を照合します。`oom_kill` はどちらの原因で終了したプロセスも数えます。`max` の増加はユニットのハード上限に達したことを示します。cgroup が作り直されるとカウンターがリセットされることがあります。

- `Memory cgroup out of memory` と記録されている場合は、制限に達した cgroup がそのユニット自身か確認します。そのユニットの上限超過が原因で、ホストの RAM に余裕がある場合に限り、drop-in で `MemoryHigh` と `MemoryMax` を上げます。
- ホスト全体の `Out of memory` が記録されている場合は、負荷を減らすか RAM を増設します。ユニットの上限を上げても解決しません。

公開 MCP ゲートウェイとエージェントでは、`GATEWAY_MAX_*` や `RENDERER_RELAY_MAX_*` を上げていないかも確認します。詳しくは[サービスのメモリ上限](/docs/self-hosting/#service-memory-limits)を参照してください。

## ジョブがサーバーの空きを待っている {#resource-wait}

サーバーの空きを待つジョブは待機中のまま残り、条件を満たすと自動で始まります。待機時間だけで失敗にはなりません。不要ならキャンセルできます。

管理者は[システム画面](/admin/system/)の「開始条件」か、`n624-latex admin system status --json` の `rendering.admission` で、満たしていない条件、測定値と必要な値、測定時刻を確認できます。ホストの状態は次のコマンドで調べます。

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **空き RAM が少ない。** 不要なサービスを止めるか、RAM を増やします。必要な空き RAM がホストの RAM を超える設定では開始できません。この場合は警告が表示されるため、設定値を見直してください。
- **圧迫が高い。** バックアップ、大量コピー、swap の使用を `vmstat 5` で確認します。上限を上げるのは原因を調べた後にしてください。
- **測定できない。** PSI の読み取りに失敗すると最大 30 秒待ち、その後はその確認を省いて開始します。画面には「未確認」と表示されます。

## 問い合わせ

- **サーバー管理者への連絡**：発生時刻、どの操作で止まったか、表示されたエラーコード、分かればジョブ ID（`job_...`）を伝えます。
- **LaTeX Rendererへの不具合報告、改善提案**は [GitHubのIssue](https://github.com/n624-dev/latex-renderer/issues) で受け付けます。問題が起きた操作、再現に必要な手順や条件、表示されたエラーコードがあればそのコードを添えてください。機密情報は除いてください。
- **公式ChatGPTプラグインへの個別の問い合わせ**は [contact@n624.jp](mailto:contact@n624.jp) へご連絡ください。プライバシーの相談や、接続情報の削除依頼も受け付けます。はじめの連絡では、困っている操作とエラーコードを伝えてください。

APIキー、Cookie、原稿、PDF、未編集の完全なログは、公開の報告や最初のメールには含めないでください。
