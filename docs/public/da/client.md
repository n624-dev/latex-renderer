---
slug: client
category: Installation
title: Installér CLI
description: Installér kommandolinjeværktøjet i Windows, macOS eller Linux, og lav din første PDF fra terminalen.
navOrder: 15
updated: "2027-01-01"
since: "v1.0.0"
revision: "5864f20647b8"
translatedFrom: "40e5ed11e42d"
---

## Understøttede platforme {#対応環境}

Aliasser — `latex-render` → `n624-latex`, `latex-render-admin` → `n624-latex admin`

Installér CLI med metoden til dit system, og gem API-nøglen (`lrk_...`) fra administratoren. Serveren kompilerer LaTeX-dokumenterne.

| Platform | Metode | Node.js |
| --- | --- | --- |
| Debian 12 / 13 eller Ubuntu 24.04 / 26.04 (amd64 eller arm64) | **[APT-pakke](#debian-ubuntu-の-apt-パッケージ)** | Medfølger |
| Windows | **[Vejledning til Windows](/da/docs/windows/)** | 24 eller nyere |
| macOS (Apple Silicon) | **[Homebrew](#homebrew-でインストール)** | Installeres af Homebrew |
| macOS eller andre Linux-distributioner | **[Installationsprogram til download](#linux-macos)** | 24 eller nyere |

## Installér med APT i Debian eller Ubuntu {#debian-ubuntu-の-apt-パッケージ}

1. [Hent `n624-latex.sources`](https://apt.n624.jp/latex-renderer/n624-latex.sources). Filen indeholder den offentlige signeringsnøgle til LaTeX Renderers APT-pakkearkiv.
2. Kør følgende kommandoer i mappen med den hentede fil for at installere pakken.

```sh
sudo install -m 0644 n624-latex.sources /etc/apt/sources.list.d/n624-latex.sources
sudo apt update
sudo apt install n624-latex
```

3. Fortsæt med [Lav din første PDF](#最初の-pdf-を作る). Vil du installere en server, skal du følge [vejledningen til egen drift](/da/docs/self-hosting/).

Installationen af pakken alene ændrer intet på serveren.

## Installér med Homebrew {#homebrew-でインストール}

Homebrew-pakken understøtter kun Mac-computere med Apple Silicon. Brug [installationsprogrammet til download](#linux-macos) på en Mac med Intel-processor.

Kør følgende på en Mac med Homebrew installeret.

```sh
brew install n624-dev/tap/n624-latex
n624-latex setup
```

Når du har gemt API-nøglen, kan du fortsætte med [Lav din første PDF](#最初の-pdf-を作る).

### Skift fra det downloadede installationsprogram til Homebrew {#配布インストーラー版から-homebrew-へ移行する}

Du kan beholde API-nøglen og MCP-opsætningen. Kør `type -a n624-latex` for at se, hvilken kommando skallen finder først. Hvis den finder den gamle installation først, skal du køre Homebrew-versionen direkte.

```sh
"$(brew --prefix)/bin/n624-latex" setup
```

Hvis `n624-latex` skal bruge Homebrew-versionen, skal du i skallens `PATH` placere Homebrews `bin`-mappe før den gamle installation.

Hvis du også vil flytte Local MCP, skal du ændre kommandoen i dit AI-værktøjs `latex-renderer`-post til den absolutte sti til Homebrews `bin/n624-latex`. Brug `brew --prefix` til at finde installationen. Sæt `args` til `["mcp"]`.

Genstart AI-værktøjet, før du fjerner den gamle version, og kontroller forbindelsen til Homebrews Local MCP. Brug den absolutte sti til den tidligere startfil ved afinstallationen, og behold nøglen og dine skills. Brug følgende kommando for en installation på standardplaceringen.

```sh
launcher="$HOME/.local/bin/n624-latex"
if [ ! -x "$launcher" ]; then
  launcher="$HOME/.local/bin/latex-render"
fi
"$launcher" setup remove --yes --keep-credential --keep-skills
```

## Klargør det downloadede installationsprogram {#配布インストーラーの準備}

Installér **Node.js 24 eller nyere** for din almindelige bruger, og kontroller versionen med `node --version`. Følg [vejledningen til Windows](/da/docs/windows/), hvis du bruger Windows.

## Linux og macOS {#linux-macos}

Hent installationsprogrammet til en midlertidig mappe fra terminalen, og kør det med Node.js.

```sh
installer_dir=$(mktemp -d) &&
  curl -fsSL https://latex-render.n624.jp/downloads/client/install.mjs -o "$installer_dir/install.mjs" &&
  node "$installer_dir/install.mjs"
```

Hvis `n624-latex` ikke bliver fundet, skal du åbne en ny terminal. Fortsætter problemet, skal du køre `export PATH="$HOME/.local/bin:$PATH"` og tilføje samme linje i skallens konfigurationsfil, f.eks. `~/.bashrc` eller `~/.zshrc`.

## Lav din første PDF {#最初の-pdf-を作る}

1. Åbn indstillingerne som almindelig bruger, og gem API-nøglen. Ved egen drift skal du [angive serveren først](/da/docs/cli/#接続先サーバー). Hvis du ikke kan åbne en browser, kan du [læse nøglen fra standardinput](/da/docs/cli/#認証).

```sh
n624-latex setup
```

2. Kør kommandoen i mappen med `main.tex`. Du kan bruge [eksempeldokumentet](/da/docs/#最短でpdfを作る).

```sh
n624-latex main.tex
```

`main.pdf` oprettes i samme mappe. Se [Konvertér og hent med CLI](/da/docs/cli/#レンダリング) for at vælge en destination eller arbejde med ZIP, PDF og SVG.

## Windows {#windows}

[Vejledningen til Windows](/da/docs/windows/) bruger PowerShell. Windows DPAPI krypterer den gemte nøgle for den aktuelle bruger. Se [Skift placering og reparer PATH](/da/docs/reference/#windowsの配置と保護).

## Opdateringer {#更新}

### Opdater APT-pakken {#apt-版の更新}

```sh
sudo apt update
sudo apt install --only-upgrade n624-latex
```

Den gemte forbindelse og API-nøgle bevares. [Før opgradering](/da/docs/updates/#update-preflight)

### Opdater Homebrew-pakken {#homebrew-版の更新}

Kør følgende kommando på en Mac med Apple Silicon.

```sh
brew upgrade n624-dev/tap/n624-latex
```

### Skift fra Homebrew på en Mac med Intel-processor {#migrate-intel-homebrew}

1. Sørg for, at Node.js 24 eller nyere er tilgængelig, og installer klienten med [installationsprogrammet til download](#linux-macos).
2. Kør `type -a n624-latex` for at se, hvilken startfil skallen finder først. Hvis Homebrew står først, skal du sætte mappen med den downloadede versions startfil (som standard `$HOME/.local/bin`) først i `PATH`. Tjek rækkefølgen i en ny terminal, og kontrollér med `n624-latex --version`, at CLI’en virker.
3. Hvis du bruger Local MCP, skal du tjekke den eksisterende registrering med `codex mcp get latex-renderer --json` eller `claude mcp get latex-renderer`. Sæt `args` til `["mcp"]`. Sæt `command` i posten `latex-renderer` til den fulde sti til den downloadede versions startfil. Standardstien er `~/Library/Application Support/LaTeXRenderer/bin/n624-latex`. Erstat `~` med den absolutte sti til din hjemmemappe. Behold de øvrige indstillinger, genstart dit AI-værktøj, og kontrollér forbindelsen til Local MCP.
4. Afinstaller Homebrew-pakken med `brew uninstall n624-dev/tap/n624-latex`. Din gemte API-nøgle bevares.

### Opdater klienten fra det downloadede installationsprogram {#配布インストーラー版の更新}

Opdateringer bevarer dine valg for Skill og MCP. Brug `--skill-target` og `--mcp-target` for at ændre dem.

Kør følgende kommando, eller gentag den oprindelige installationskommando.

```sh
n624-latex setup
```

`latex-render setup` opdaterer klienten uden at åbne indstillingssiden.

> [!DETAILS] 履歴資料　Opdater klienter fra v1.6.9 eller tidligere
>
> Kør installationsprogrammet igen for at tilføje `n624-latex`. [I Windows kan du opdatere uden at indtaste den gemte nøgle igen](/da/docs/windows/#更新).

> [!DETAILS] Sådan fungerer installation og opdatering
>
> - Hvis SHA-256 for det downloadede ZIP-arkiv svarer til den installerede version, kontrolleres de administrerede indstillinger, uden at filerne geninstalleres.
> - Ved opdatering flytter installationsprogrammet den gamle version til en tidsstemplet sikkerhedskopi. Andre startfiler, MCP-registreringer og brugertilpassede skills bevares.

## Kontroller og reparer installationen {#状態確認と修復}

Disse kommandoer kontrollerer status uanset installationsmetode.

```sh
n624-latex setup status
n624-latex doctor --json
```

- Ved APT geninstallerer du pakken med `sudo apt install --reinstall n624-latex`.
- Ved Homebrew geninstallerer du pakken med `brew reinstall n624-dev/tap/n624-latex`.
- Ved det downloadede installationsprogram reparerer du administrerede startfiler og integrationer med `n624-latex setup repair`.

## Gem og gendan outputfiler {#成果物の保存と復旧}

`n624-latex main.tex` gemmer PDF-filen i den aktuelle mappe. Se filerne fra `render` og `jobs download`, herunder PDF, logfiler og billeder, i [Outputfiler fra CLI](/da/docs/cli/#成果物). Hvis destinationen er i brug, se [Fejlfinding](/da/docs/troubleshooting/#成果物の取得).

## Afinstallation {#アンインストール}

Afinstallér APT-pakken med `sudo apt remove n624-latex`. Vil du også fjerne brugerens nøgle, skal du køre `n624-latex auth logout --remove-legacy` før afinstallation. Kommandoen sletter den valgte profil og den gamle fil. Slet andre profiler separat.

Afinstallér Homebrew-pakken med `brew uninstall n624-dev/tap/n624-latex`. Den gemte nøgle og AI-værktøjets MCP-opsætning bevares. Hvis du ikke længere skal bruge dem, skal du køre `n624-latex auth logout --remove-legacy` før afinstallation og fjerne MCP-opsætningen i AI-værktøjet.

For det downloadede installationsprogram skal du køre følgende kommando.

```sh
n624-latex setup remove --yes
```

Manuelle registreringer af `n624-latex mcp` bliver i dit AI-værktøj. Fjern dem der, hvis du ikke længere har brug for dem.

Hvis du går tilbage til v1.8.1 eller tidligere på Linux eller macOS, skal du slette det efterladte link `~/.local/bin/latex-render-admin`.

Tilføj `--keep-credential` for at beholde loginoplysninger eller `--keep-skills` for at beholde skills. Se [vejledningen til Windows](/da/docs/windows/#アンインストール) for afinstallation med Windows-scriptet.
