---
slug: client
category: インストール
title: CLI のインストール
description: Windows、macOS、LinuxにCLIを導入し、ターミナルから最初のPDFを作ります。
navOrder: 15
updated: "2027-01-01"
since: "v1.0.0"
revision: "40e5ed11e42d"
---

## 対応環境

別名：`latex-render` → `n624-latex`, `latex-render-admin` → `n624-latex admin`

OSに合う方法でインストールし、サーバー管理者から受け取った API キー（`lrk_...`）を登録します。LaTeX の変換処理はサーバーで行います。

| 環境 | インストール手順 | Node.js の準備 |
| --- | --- | --- |
| Debian 12 / 13、Ubuntu 24.04 / 26.04（amd64、arm64） | **[APT パッケージ](#debian-ubuntu-の-apt-パッケージ)** | パッケージに同梱 |
| Windows | **[Windows の手順](/docs/windows/)** | 24 以降 |
| macOS（Apple Silicon） | **[Homebrew](#homebrew-でインストール)** | Homebrew が用意 |
| macOS / その他の Linux | **[配布インストーラー](#linux-macos)** | 24 以降 |

## Debian / Ubuntu の APT パッケージ

1. [`n624-latex.sources` をダウンロード](https://apt.n624.jp/latex-renderer/n624-latex.sources)します。ファイルには LaTeX Renderer の APT 署名公開鍵が含まれています。
2. ファイルを保存したフォルダーで次を実行し、パッケージをインストールします。

```sh
sudo install -m 0644 n624-latex.sources /etc/apt/sources.list.d/n624-latex.sources
sudo apt update
sudo apt install n624-latex
```

3. [最初の PDF を作る](#最初の-pdf-を作る)へ進みます。サーバーを構築する場合は[セルフホストの導入手順](/docs/self-hosting/)へ進みます。

パッケージを入れただけでは稼働中のサーバーは変わりません。

## Homebrew でインストール

Homebrew 版は Apple Silicon 搭載の Mac 専用です。Intel 搭載の Mac では[配布インストーラー](#linux-macos)を使ってください。

Homebrew が入っている Mac で実行します。

```sh
brew install n624-dev/tap/n624-latex
n624-latex setup
```

API キーを登録したら、[最初の PDF を作る](#最初の-pdf-を作る)へ進みます。

### 配布インストーラー版から Homebrew へ移行する

インストール後も、保存済みの API キーと既存の MCP 設定を使えます。`type -a n624-latex` で、最初に見つかるコマンドを確認してください。以前の版が先に表示された場合は、次のコマンドで Homebrew 版を直接起動できます。

```sh
"$(brew --prefix)/bin/n624-latex" setup
```

通常の `n624-latex` も Homebrew 版に切り替えるには、シェルの `PATH` で Homebrew の `bin` を以前のインストール先より前に置きます。

Local MCP も切り替える場合は、AI ツールの既存設定で `latex-renderer` のコマンドを Homebrew の `bin/n624-latex` の絶対パスに変更します。`brew --prefix` で Homebrew の場所を確認できます。`args` は `["mcp"]` に設定します。

以前の版を削除する場合は、AI ツールを再起動して Homebrew 版の Local MCP に接続できることを先に確認します。旧ランチャーの絶対パスを指定し、API キーと Skill を残して削除してください。標準の場所に導入した旧版なら、次のコマンドを使います。

```sh
launcher="$HOME/.local/bin/n624-latex"
if [ ! -x "$launcher" ]; then
  launcher="$HOME/.local/bin/latex-render"
fi
"$launcher" setup remove --yes --keep-credential --keep-skills
```

## 配布インストーラーの準備

配布インストーラーを使う場合は、普段使うユーザーで **Node.js 24 以降**を用意します。`node --version` で確認できます。Windows では[Windows の手順](/docs/windows/)を使います。

## Linux / macOS

ターミナルでインストーラーを一時フォルダーにダウンロードし、Node.js で実行します。

```sh
installer_dir=$(mktemp -d) &&
  curl -fsSL https://latex-render.n624.jp/downloads/client/install.mjs -o "$installer_dir/install.mjs" &&
  node "$installer_dir/install.mjs"
```

`n624-latex` が見つからない場合は、新しいターミナルを開きます。引き続き見つからなければ、`export PATH="$HOME/.local/bin:$PATH"` を実行し、使用中のシェルの設定ファイル（`~/.bashrc` や `~/.zshrc` など）にも同じ行を追加します。

## 最初の PDF を作る

1. 普段使うユーザーで設定画面を開き、API キーを保存します。セルフホスト環境に接続するときは、先に[接続先サーバーを指定](/docs/cli/#接続先サーバー)します。ブラウザーのない環境では[標準入力からキーを登録](/docs/cli/#認証)できます。

```sh
n624-latex setup
```

2. `main.tex` があるフォルダーで次を実行します。[最初のサンプル文書](/docs/#最短でpdfを作る)も使えます。

```sh
n624-latex main.tex
```

同じフォルダーに `main.pdf` ができます。出力先の指定や、ZIP、PDF、SVG を扱うコマンドは[CLI で変換と結果取得](/docs/cli/#レンダリング)を参照してください。

## Windows

[Windows の手順](/docs/windows/)では PowerShell を使用します。登録した API キーは Windows DPAPI によって現在の Windows ユーザーに紐づけて暗号化されます（[配置先の変更と PATH の修復](/docs/reference/#windowsの配置と保護)）。

## 更新

### APT 版の更新

```sh
sudo apt update
sudo apt install --only-upgrade n624-latex
```

保存済みの接続設定や API キーはそのまま引き継がれます。[更新前の確認](/docs/updates/#update-preflight)

### Homebrew 版の更新

Apple Silicon 搭載の Mac では、次のコマンドで更新します。

```sh
brew upgrade n624-dev/tap/n624-latex
```

### Intel 搭載の Mac で Homebrew 版から移行する {#migrate-intel-homebrew}

1. Node.js 24 以降を用意し、[配布インストーラー](#linux-macos)でクライアントをインストールします。
2. `type -a n624-latex` で、シェルが最初に見つけるランチャーを確認します。Homebrew 版が先に見つかる場合は、配布インストーラー版のランチャーのディレクトリ（標準では `$HOME/.local/bin`）を `PATH` の先頭に置きます。新しいターミナルで順序を確認し、`n624-latex --version` で配布インストーラー版の CLI が動くことを確かめます。
3. Local MCP を使っている場合は、`codex mcp get latex-renderer --json` または `claude mcp get latex-renderer` で既存の登録を確認します。`args` は `["mcp"]` に設定します。`latex-renderer` の `command` に配布インストーラー版のランチャーの絶対パスを指定します。標準の場所は `~/Library/Application Support/LaTeXRenderer/bin/n624-latex` です。`~` はホームディレクトリの絶対パスに置き換えます。他の設定はそのままにして AI ツールを再起動し、Local MCP に接続できることを確認します。
4. `brew uninstall n624-dev/tap/n624-latex` で Homebrew 版をアンインストールします。保存済みの API キーは引き継がれます。

### 配布インストーラー版の更新

更新後も Skill と MCP の選択は維持されます。変更するには、`--skill-target` と `--mcp-target` を指定します。

次のコマンドを実行するか、初回と同じインストールコマンドを再実行します。

```sh
n624-latex setup
```

`latex-render setup` は、設定画面を開かずに更新します。

> [!DETAILS] 履歴資料　v1.6.9 以前のクライアントを更新する
>
> インストール手順をもう一度実行して、`n624-latex` を追加します。[Windows では保存済みの API キーを再入力せずに更新できます](/docs/windows/#更新)。

> [!DETAILS] セットアップ、更新時の内部動作を表示
>
> - 配布 ZIP の SHA-256 が導入済みの版と同じ場合はファイルを再配置せず、管理対象の設定だけを確認します。
> - クライアントを更新する際は、以前の版を日時付きバックアップへ移動します。既存の別ランチャー、別 MCP 登録、ユーザーが変更した Skill は上書きしません。

## 状態確認と修復

導入方式を問わず、次のコマンドで状態を確認できます。

```sh
n624-latex setup status
n624-latex doctor --json
```

- APT 版は `sudo apt install --reinstall n624-latex` でパッケージを再インストールします。
- Homebrew 版は `brew reinstall n624-dev/tap/n624-latex` でパッケージを再インストールします。
- 配布インストーラー版は `n624-latex setup repair` で管理対象のランチャーや連携設定を修復します。

## 成果物の保存と復旧

`n624-latex main.tex` で作った PDF は現在のフォルダーに保存されます。`render` や `jobs download` で保存するPDF、ログ、画像については[CLI の成果物](/docs/cli/#成果物)を参照してください。保存先が使用中の場合は[問題解決ガイド](/docs/troubleshooting/#成果物の取得)を確認してください。

## アンインストール

APT 版は `sudo apt remove n624-latex` で削除します。ユーザーの API キーも消したいときは、削除前に `n624-latex auth logout --remove-legacy` を実行します。選択中のプロファイルと旧形式のファイルが削除されます。他のプロファイルは個別に削除してください。

Homebrew 版は `brew uninstall n624-dev/tap/n624-latex` で削除します。保存済みの API キーと AI ツールの MCP 設定は残ります。不要な場合は、アンインストール前に `n624-latex auth logout --remove-legacy` を実行し、AI ツール側の MCP 設定も削除してください。

配布インストーラー版は次のコマンドで削除します。

```sh
n624-latex setup remove --yes
```

手動で登録した `n624-latex mcp` の設定は削除されません。不要な場合は AI ツールで削除してください。

Linux または macOS で v1.8.1 以前に戻した場合は、残ったリンク `~/.local/bin/latex-render-admin` を削除してください。

配布インストーラー版で資格情報や Skill を残す場合は、`--keep-credential` または `--keep-skills` を指定します。Windows 用スクリプトで削除する場合は[Windows の手順](/docs/windows/#アンインストール)を参照してください。
