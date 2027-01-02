---
slug: cli
category: CLI
title: Konvertera dokument och hämta resultat med CLI
description: Kompilera TeX i terminalen och hämta PDF-filer, loggar och förhandsvisningar.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "43098d7f3ec1"
translatedFrom: "97c9b3fde5e1"
---

I mappen med `main.tex` kör du `n624-latex main.tex` för att spara PDF-filen i samma mapp. Om du är ny användare, [installera CLI](/sv/docs/client/) och ställ in anslutningen.

Kör `n624-latex render --help` eller `n624-latex admin --help` för hjälp på terminalens språk. Använd `sudo n624-latex server config --help --format text` på servern. Serverkonfigurationen ger JSON som standard. Lägg till `--json` för dokument- och administrationskommandon i skript.

Kör `n624-latex` utan argument eller använd `n624-latex menu` (`latex-render menu`) i en terminal. Ange ett nummer. Esc går tillbaka en meny. Ctrl+C eller slut på indata avslutar menyn. Anslutningen ändras bara för denna session. Tryck på Enter för att avböja borttagning eller ersättning. Menyn öppnas inte med `--json` eller om indata eller utdata omdirigeras.

I terminalen kan du utelämna ID för `n624-latex jobs download` och `n624-latex admin api-keys rotate`. Flytta `>` med piltangenterna och tryck på Enter eller ange ett nummer. Kontrollera namnet före borttagning eller byte.

I administratörens CLI visar `api-keys get` alla nycklar, `revoke` även utgångna nycklar som inte har återkallats och `rotate` bara aktiva nycklar. Om både listan och detaljerna ger 403 ska du kontrollera angivet ID innan du bekräftar ändringen. Kontrollera namn, e-post och leverantör innan du godkänner inloggningen. Om sökanden inte kan identifieras går det inte att godkänna begäran. Kontrollera även namn och e-post för ett befintligt konto som ska länkas.

Före godkännande eller avslag jämför CLI uppgifterna i den valda begäran med listan. Kontrollera inloggningsleverantören och ID:t hos leverantören. Kontrollera om kontot skapas eller länkas och vilken roll det har. Skriv ett litet y för att godkänna.

Välj Project, version, Job eller Source i listan. **Visa fler** öppnar nästa sida. Filtrera kontots jobb efter status, även engångsjobb. Förhandsvisningar av utkast ingår inte. Välj en Source för att se filerna. Det du senast valde eller skapade visas först tills du byter anslutning.

I menyn kan du lägga till saknade filer eller fortsätta. Om en fil saknas stoppar `--check-files` konverteringen före uppladdning. Upprepa `--add-file` för varje angiven sökväg. Endast kopian som skickas ändras.

Granska borttagning eller integrationer i installationsmenyn innan du bekräftar. Anslutningar, nycklar och färdigheter sparas som standard.

När du ändrar utkast eller krav visar och använder menyn den aktuella versionen. Vid konflikt jämför du båda kopiorna och slår ihop dem innan du försöker igen. Efter en rendering eller provkörning kan du kontrollera status och ladda ned resultaten eller visa felet. Vid rensning väljer du versioner och ser vad som tas bort och vad som behålls.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Autentisering {#認証}

Öppna inställningssidan i en webbläsare för att spara API-nyckeln.

```sh
n624-latex setup --gui
```

Om du inte kan öppna en webbläsare, till exempel via SSH, läs in nyckeln via **standardindata** så att den inte visas i kommandoargumenten. I Bash eller Zsh kör du första raden, klistrar in nyckeln, trycker på Retur och fortsätter med övriga rader.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

I Windows kan du även använda [installationsprogrammets dolda inmatning](/sv/docs/windows/#インストール).

Det första kommandot kontrollerar om en nyckel finns sparad och det andra tar bort den.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` visar serveradressen som används och källan till inloggningsuppgifterna: namnet på en sparad profil, miljövariabeln `LATEX_RENDER_API_KEY` eller ingen källa. Med `--json` får du fälten `origin` och `credentialSource`.

- Om du inte uttryckligen har valt en anslutning har `LATEX_RENDER_API_KEY` företräde framför den sparade nyckeln.
- `logout` tar bort den valda profilen och visar sökvägen till den gamla filen med inloggningsuppgifter om den finns kvar (JSON: `legacyCredentialPath`). När kommandot lyckas är `removed` alltid true. `profileRemoved` och `legacyRemoved` visar vad som togs bort.
- `n624-latex auth logout --remove-legacy` raderar även filen, också när det saknas en profil. Andra profiler behåller sina kopior. Den lokala MCP-servern kontrollerar inloggningsuppgifterna vid varje anrop. Pågående åtgärder kan slutföras. Ta vid behov bort miljövariabeln eller återkalla nyckeln på servern separat.

### Välj server {#接続先サーバー}

Kör **`n624-latex connection`** för att hantera anslutningar från en meny i terminalen.

1. Lägg till en anslutning genom att ange ett namn, serverns HTTPS-adress och en API-nyckel som utfärdats av den servern. Nyckeln visas inte när du skriver in den.
2. Om du har flera anslutningar anger du den du använder mest som standard.

`n624-latex main.tex` använder standardanslutningen. Med `n624-latex --profile work main.tex` väljer du en annan för ett enda kommando. För Local MCP anger du `LATEX_RENDER_PROFILE=work` i startmiljön.

Välj **Import saved key** för att återanvända en nyckel som sparats av en äldre version, och bekräfta vilken server den hör till. Vid automatisering kör du `n624-latex connection migrate work https://latex.example.com --confirm-origin`. En sparad nyckel används bara med den bekräftade servern.

Skicka nyckeln via standard in för att registrera en server utan frågor.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

I CI kan du ange `LATEX_RENDER_BASE_URL` och `LATEX_RENDER_API_KEY` tillsammans. Om du uttryckligen väljer en anslutning används dess sparade nyckel.

## Inställningar och diagnostik {#セットアップと診断}

Öppna inställningarna för anslutning och integreringar med `n624-latex setup`. Om anslutningen inte fungerar, kontrollera först status med följande kommandon. Om `n624-latex` inte hittas, se [Installation och PATH](/sv/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` kontrollerar installation och inloggningsuppgifter utan att ändra dem eller skriva ut API-nyckelns värde. Vid problem returneras slutkoden `2`.

| Installation | Uppdatering och reparation |
| --- | --- |
| APT | [Uppdatera med APT](/sv/docs/client/#apt-版の更新) eller [installera om](/sv/docs/client/#状態確認と修復) skadade paket. [Registrera Local MCP manuellt](/sv/docs/mcp/#local-mcpの登録). |
| Homebrew | [Uppdatera med Homebrew](/sv/docs/client/#homebrew-版の更新) eller [installera om](/sv/docs/client/#状態確認と修復) skadade paket. Konfigurera AI-integreringar med `n624-latex setup`. |
| Nedladdat installationsprogram | [Uppdatera via inställningarna](/sv/docs/client/#配布インストーラー版の更新). Reparera hanterade integreringar och startfiler med `n624-latex setup repair`. |

Följ [anvisningarna för din installationsmetod](/sv/docs/client/#アンインストール) för att avinstallera. Inställningsgränssnittet är lokalt och stängs när CLI avslutas.

## Rendering {#レンダリング}

### Konvertera en TeX-fil direkt {#tex-ファイルを直接変換する}

Ange en `.tex`-fil i projektmappen för att skapa PDF-filen. Bilder, bibliografi och lokala `.sty`-filer kan anges med relativa sökvägar.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Om du utelämnar `-o` sparas en PDF med samma basnamn, till exempel `main.pdf`, i den mapp där du kör kommandot.
- Vid LaTeX-fel visas det filnamn, radnummer och jobb-ID som kunnat identifieras. Den senaste korrekt sparade PDF-filen behålls om kompileringen eller nedladdningen misslyckas.

#### Välj LaTeX-motor {#latex-のエンジンを選ぶ}

Skriv motorns namn före filen om du vill använda XeLaTeX.

```sh
n624-latex xelatex main.tex
```

Om du inte anger en motor söker CLI i början av dokumentet efter `% !TeX program = xelatex` eller
`% !TEX TS-program = xelatex`. Hittas inget direktiv läses
`.n624-latex.json` i projektroten. Du kan dela filen
via Git för att använda samma motor på andra datorer.

```json
{"engine":"xelatex"}
```

Om ingen motor anges används LuaLaTeX. pLaTeX och upLaTeX kräver
att serverns körmiljö innehåller den japanska språksamlingen.

| Motor | Vad ska kontrolleras när ett dokument flyttas? |
| --- | --- |
| LuaLaTeX | Granska inställningarna för dokument som använder `fontspec` eller LuaTeX-ja. |
| pdfLaTeX | Stöder inte `fontspec`. Använd typsnittsinställningar för pdfLaTeX. |
| XeLaTeX | Stöder `fontspec`. Kontrollera om dokumentet använder paket som enbart fungerar med LuaTeX. |
| pLaTeX / upLaTeX | Använd en japansk dokumentklass som passar motorn. För `jsarticle` i upLaTeX, ange klassalternativet `uplatex`. |

Bibliografihanteringen beror på dokumentets paket och inställningar. Ta med `.bib` och egna `.bst`. BibTeX-dokument använder pBibTeX i pLaTeX och upBibTeX i upLaTeX. Se [renderingsmiljön](/app/environment/) för kontroller av PDF och SVG.

### Konvertera ZIP eller begär flera utdatafiler {#zip-複数の出力を指定する}

Använd underkommandot `render` för att konvertera ett ZIP-arkiv eller hämta alla resultat, inklusive loggar, förhandsvisningar och SVG.

Använd `--engine xelatex` med `render` eller `projects save`. Standardvalet är LuaLaTeX. `projects render` använder den sparade motorn i den aktuella miljön. `jobs get` visar `runtimeDigest` och vid ändring även `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Exempel**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Standardsökvägen är aktuell mapp och standardvärdet för `--entrypoint` är `main.tex`. CLI förbereder ett underlag med högst 500 filer och väntar tills jobbet är klart. Startfilen kan anges som relativ sökväg till en `.tex`. Servern kontrollerar att sökvägen är säker och att filen finns.
- Med `--svg` extraheras även de yttersta matematiska uttrycken och TikZ-bilder på översta nivån som separata SVG-filer. Om det inte finns några formler eller diagram att extrahera lyckas konverteringen och SVG-resultatet innehåller bara `manifest.json`.

### Återanvänd ett underlag för flera dokument {#同じ入力から複数の文書を作る-source-の再利用}

Om en mapp eller ett ZIP-arkiv innehåller flera huvuddokument, ladda upp underlaget en gång med `source upload` och återanvänd ID:t. Använd en separat utdatamapp (`--output`) för varje jobb.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Du kan också se när ett uppladdat underlag upphör att gälla, lista dess filer och spara det ursprungliga ZIP-arkivet eller en enskild fil. Om det redan finns en fil med samma namn avbryts kommandot utan att ersätta den. Använd `projects source` för en version av ett sparat projekt.

Sök på en del av sökvägen, projektnamn eller ID och skapandedatum (UTC). Du kan kombinera filtren. Behåll filtren och använd `nextCursor` även om sidan är tom.

Ange två UTC-tider i stället för `--date`. Starttiden `--created-from` ingår men inte sluttiden `--created-before`.

`skippedFileNameCount` — Varje sida visar hur många källor som hoppades över vid sökning på filnamn eftersom fillistan saknades.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Rensning av mål, uteslutning och dubbla uppladdningar
>
> - Använd en separat mapp för resultaten. Klienten kontrollerar målet före uppladdning eller när jobbet ska skickas och på nytt när resultatet sparas. Den kopierar innehållet i övriga filer och ersätter hela mappen. Inodnumren ändras, så starta om filövervakningen. Filer med flera hårda länkar avvisas. På POSIX-system får de nya mapparna behörigheten 0700. Klienten återställer filernas tidsstämplar om filsystemet stöder det, men precisionen kan minska.
> - **Rensning av tidigare utdata.** När du hämtar resultatet för samma jobb igen behålls lokala filer som servern inte längre listar. Om lagringstiden för alla resultat av ett lyckat jobb har gått ut avslutas kommandot med kod `1` utan att filerna ändras. För ett annat jobb tas bara genererade filer som anges i föregående `job.json` och saknas i det nya resultatet bort.
> - **Kontroll av målet.** Sökvägar med symboliska länkar avvisas. På POSIX-system kontrolleras även ägare och skrivbehörighet för gruppen och andra. Windows hoppar över kontrollen av POSIX-lägesbitar.
> - **Uteslut utdatamappen.** Om `--output` pekar på en undermapp till projektet utesluts exakt den mappen från nästa ZIP. Mappar med liknande namn tas med. Projektroten får inte användas som mål.
> - **Dubbla uppladdningar.** Finns redan ett giltigt ZIP-arkiv med samma ägare och samma SHA-256 returnerar servern `uploadRequired: false` och hoppar över överföringen. Endast ägaren kan använda underlagets ID i senare jobb.

## Sparade projekt och versioner {#保存projectと改訂}

Använd CLI för att hantera och kompilera om projekt och versioner på servern. Webbappen, API:t, MCP och andra nycklar för samma användare delar projekten. Tillfälliga åtgärder med `render` och `source upload` kräver inte att projektet sparas.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Om svaret uteblir, kör `projects create` igen inom 24 timmar med samma namn och nyckel (`--idempotency-key`). Utan nyckel skapar CLI en och visar den vid anslutningsfel.
- **`save`** förbereder en mapp eller ett ZIP-arkiv som underlag och sparar en oföränderlig version i projektet. Med `--svg` blir PDF och SVG versionens ursprungliga utdataformat.
- **`render`** skapar ett jobb från en sparad version. Endast `--svg` skriver över utdatainställningarna. Om svaret på inskickningen går förlorat upprepar du kommandot inom 24 timmar med samma alternativ och det `--idempotency-key` som visas i felet. Använd en ny nyckel för att begära ett nytt jobb.
- **`list`, `get` och `jobs`** tar emot `--cursor` för att hämta nästa sida.
- **`delete`** döljer projektet i listan. Befintliga jobb raderas inte omedelbart. Efter borttagning kan du inte hämta versionernas ZIP-filer med källkod. Spara de du behöver först.

### Delat utkast {#cli-draft}

Använd versionen från `show`. Hämta UTF-8-texten till en ny fil, redigera och skicka utkastets sökvägar och lokala filer parvis. Använd den returnerade versionen för att förhandsgranska eller spara. Vid konflikt hämtar du en separat kopia och slår ihop ändringarna först.

`draft show` — Ange `--page-size` (1–50) för att läsa utkastets fillista sida för sida. Skicka `nextCursor` som `--cursor` tills `nextCursor` är `null`. Vid `DRAFT_VERSION_CONFLICT` ska du kasta tidigare sidor och börja om utan `--cursor`.

`draft put` — Högst 100 filer per ändring, 1 MiB per fil och 4 MiB totalt.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Dokumentkrav {#cli-requirements}

Ange hela listan `conditions.entries` och versionen (0 om den saknas) för `edit`. Ange en begäran om miljökontroll för `check`.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Renderarens funktioner, paket och typsnitt {#cli-renderer}

Resultat med `not_checked` har inte verifierats. Paketsökningen kan även hitta distributionsnamn och hjälpfiler.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Ändra hur resultat sparas {#project-output-retention}

`cleanup` — Ta bort oskyddade resultat. Bekräfta varje sida inom 15 minuter. Skyddade resultat finns kvar. Övriga blir genast otillgängliga. Utrymme frigörs vid rensningen.

`hours` anger tiden för nya jobb. `inherit` återställer aktuellt standardvärde. Kontrollera `plan.job` innan du ändrar ett jobb med `target`. En kortare tid kan löpa ut direkt.

[Visa hur projektresultat sparas](/sv/docs/projects/#project-output-retention). Granska och förklara följderna. Upprepa med `--plan-hash` först efter bekräftelse. När skyddet tas bort kan resultat löpa ut direkt. `release-all` tar bort allt extra skydd. Slutversionen är fortfarande skyddad. Aktivera `individual` före `pin`. Du kan använda `release` i alla lägen.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Slutversion av ett projekt {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Slutversion av ett projekt](/sv/docs/projects/#project-final-version)

### Kontrollera lagring och rensa versioner {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

I terminalen kan du utelämna `--plan-hash` för `cleanup` och `set-retention`. Granska den nya planen och skriv y för att tillämpa den. Ange projektets och alla måls ID med `--plan-hash`. Välj i menyn en rensning som begärts under den här sessionen. Ange annars ursprungligt `planHash`.

- **`storage`** visar storleken på källor, utdata och reservationer, de versioner, utkast och jobb som använder varje källa samt gränsen för ditt konto. Den faktiska diskanvändningen mäts inte.
- **`plan-cleanup`** kontrollerar bara de valda versionerna och tar inte bort något. En version med tomt `reasons` kan tas bort. `estimatedSourceBytes` är det utrymme som kan frigöras senare. `sharedSourceBytes` finns kvar eftersom andra versioner, utkast eller jobb använder samma källor.
- **Versioner som behålls.** Den senaste och den antagna versionen, versioner som skyddats med `protect`, versioner med en registrerad PDF-granskning, ett utkasts startversion och versioner som fortfarande hör till jobbhistoriken kan inte tas bort.
- **`cleanup`** kräver samma versioner som planen och dess `planHash`. Om referenser eller skydd har ändrats sedan dess tas inget bort och orsakerna visas. Utrymmet frigörs när lagringstiden och säkerhetskopieringens skydd har upphört. `cleanup-status` visar resultatet i 24 timmar.
- **Behörigheter.** Kontroll och planering kräver `render:project:read`, `cleanup` kräver `render:project:delete` och ändrat skydd kräver `render:create`.

## Hantera jobb {#ジョブ操作}

I menyn Jobs kan du se produktionsuppgifter. När du jämför PDF-filer kan du lämna ett SHA-256-fält tomt för att läsa värdet från manifestet. Kommandot kräver båda värdena.

`jobs list` kräver `render:read:own`. Använd `--cursor <nextCursor>` för nästa sida. Ange `--page-size` från 1 till 100 (standard 50).

Efter automatisk rensning finns jobben kvar i historiken tills posten löper ut. När både `status` och `detailAccess` är `expired` kan du inte öppna detaljerna.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Granska indata, villkor och mätvärden per steg. Ange `--limit` och använd `page.nextOffset` som `--offset` för nästa sida. Med `render:pdf:inspect` kan du även läsa sparade meddelanden från qpdf. PDF-filen kan gå att öppna även om strukturkontrollen misslyckas. Efter `projects render` eller `jobs retry` kör du `jobs manifest <jobId>` via samma anslutning med det jobb-ID du fick. `fontEvidence.pinned` visar låsta versioner och ID:n. Om servern skickar uppgifterna när jobbet tas emot visas de automatiskt på stderr i terminalen eller i menyresultatet utan en extra förfrågan. Valet visar inte om teckensnitten används i PDF-filen.
  - **Kontroll av PDF-struktur**
    - `passed` — Godkänd
    - `failed` — Underkänd
    - `requires_review` — Behöver granskas
    - `not_checked` — Det gick inte att kontrollera PDF-strukturen. Före version 8 kunde ett läsfel visas som en underkänd kontroll. Begär en ny rapport.
- `jobs compare` (`render:pdf:inspect`) — Begär först en granskning av varje PDF och vänta på båda rapporterna. Jämför rapporterna med jobb-ID och PDF-filens SHA-256. Granska metadata, text och sidbilder var för sig. Enbart ett hashvärde garanterar inte att resultatet kan återskapas. PDF och SVG kan skilja sig åt.
  Teckensnittens namn, inbäddning och delmängder i PDF-filen jämförs separat från de registrerade versioner som låsts för varje jobb. Ingen ny granskning startar. Saknade eller ofullständiga uppgifter hoppas över.

- **Hämta och vänta.** Kommandona använder API-nyckeln för att förnya en kortlivad token. `jobs download` väntar tills jobbet är klart innan den sparade filuppsättningen ersätts. Om väntan avbryts eller misslyckas behålls den tidigare uppsättningen. `delete` gäller bara slutförda jobb.
- **Spara även underlaget.** `jobs download --include-source` sparar underlagets ursprungliga ZIP-arkiv som `<sourceId>.zip` tillsammans med resultaten. Om underlaget inte är tillgängligt anger kommandot orsaken och sparar ingenting.
- **`--bundle`** — Spara originalet och resultaten i en ZIP-fil. `manifest.json` visar jobb, motor, tider, produktionsuppgifter, filstorlekar, SHA-256-värden och varför filer saknas. `source.zip` är oförändrad.
  För sparade projekt innehåller ZIP-filen `source.zip` från den revision som användes för jobbet. För att hämta revisionen krävs även `render:project:read`. För utkast visar `omitted` orsaken `unsaved_draft` och hur du hämtar filerna. Om versionen fortfarande är aktuell kan du spara den som en revision och hämta den.
- **Kör om hela jobbet.** `jobs retry` lägger ett nytt jobb i kön med det avslutade jobbets underlag, huvudfil, motor och utdataformat. Underlaget måste finnas kvar och jobbets aktiva renderingsnyckel (även en efterträdare efter rotation) måste ha behörigheten `render:create`. Om du inom 24 timmar upprepar samma jobb-id och `--idempotency-key` får du tillbaka samma nya jobb. Nycklar består av 16–200 ASCII-bokstäver, siffror, `.`, `_`, `:` eller `-` och börjar med en bokstav eller siffra. Utelämnar du nyckeln skapar CLI:t en och visar den i felet om inskickningen inte kan bekräftas. Med `--json` innehåller resultatet `jobId`, `retryOfJobId` och aktuell `status`. Slutkod `0` betyder att jobbet togs emot eller att upprepningen lyckades, `1` ett CLI- eller API-fel och `130` Ctrl+C under inskickningen. Kontrollera med `jobs get` och det nya id:t om jobbet är klart.
- **Tidsgräns.** Uppladdning, rendering och nedladdning har en gemensam gräns på 30 minuter. Servern kan fortsätta att bearbeta ett mottaget jobb därefter. Fortsätt med samma jobb-id via `jobs get` eller `jobs download`.
- **Hämta fler PNG-förhandsvisningar.** Först skapas endast den första sidan. En vanlig nedladdning hämtar befintliga PNG-filer. Använd till exempel `--preview-page 2 5` för att skapa de sidorna, verifiera storlek och SHA-256 och spara dem. PDF-filen kompileras inte om och lagringstiden förlängs inte.
- **Hämta PDF tidigare och försök med SVG igen.** För ett PDF- och SVG-jobb använder du `--pdf-only` för att hämta PDF-filen utan att vänta på SVG. Misslyckas bara SVG behålls PDF-filen och resultatet blir delvis slutfört. `retry-svg` upprepar endast extraktionen. Högst 8 försök inklusive det första tillåts, utan att lagringstiden förlängs. Skapa ett nytt jobb om körmiljön ändrats. Se [Hämta färdig PDF och försök med SVG igen](/sv/docs/api/#pdfの先行公開とsvgの再試行).
- **Nya försök vid nätverksproblem.** Tillfälliga fel vid statuskontroll utlöser nya försök. Autentiserings- och behörighetsfel returneras direkt. Servern kan fortsätta arbeta efter att CLI slutat vänta. Kontrollera samma `<jobId>` innan du skapar ett nytt jobb. Se [Väntetider och nya försök i CLI](/sv/docs/reference/#cliの待機と再試行).

## Utdatafiler {#成果物}

Se [Hämta PDF, PNG och SVG](/sv/docs/outputs/) för att hämta PDF tidigt, välja PNG-sidor eller försöka med SVG på nytt.

| Sökväg | Innehåll |
| --- | --- |
| `.render/result.pdf` | PDF-fil från lyckad kompilering |
| `.render/compile.log` | LaTeX-kompileringens logg |
| `.render/errors.json` | Fel och varningar från alla körningar. Tidigare varningar räknas separat. |
| `.render/job.json` | Jobbets slutstatus |
| `.render/previews/page-N.png` | Förhandsvisningar av högst 100 sidor |
| `.render/svg/manifest.json` | Koppling mellan SVG, källposition och PDF-koordinater |
| `.render/svg/objects/*.svg` | En separat SVG-fil per matematiskt uttryck eller TikZ-bild |

## JSON-utdata {#json出力}

Lägg till `--json` i ett kommando för att skriva ett enda JSON-objekt till standardutdata utan förloppsmeddelanden. Det innehåller samma `client-core`-resultat som vanlig visning och utelämnar API-nycklar och kortlivade token.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Se [CLI:s JSON-format](/sv/docs/reference/#cliのjson形式) för scheman vid framgång och fel samt slutkoder.

## Extra teckensnitt {#追加フォント}

Uppladdade teckensnitt är privata. Endast administratörer kan dela sina egna. Andra kan läsa originalet via TeX. Dela bara om vidare spridning är tillåten.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Välj med ID. Upprepa för fler. Extra teckensnitt kräver LuaLaTeX eller XeLaTeX. Välj högst 16 teckensnitt (64 MiB).

Regular och Bold i samma familj kan ha separata filer. Använd unika filnamn och stilnamn. Vikt, lutning eller bredd måste skilja sig åt. Välj ett variabelt typsnitt som det enda i sin familj.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Lista och granska teckensnitt
- `render:fonts:write` — Ladda upp, inaktivera och ta bort teckensnitt
- `render:fonts:share` — Dela med alla (endast administratörer)

- Kontrollera nödvändiga teckensnitt (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnos av källa eller revision utan ändringar — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Ange ett enda prov på 1–32 UTF-16-kodenheter med `--diagnosis`. Endast fristående tecken kontrolleras om en enda typsnittsvariant kan identifieras i körmiljön. Okontrollerade tecken kan ha stöd.
  - `tex_environment` — Be administratören kontrollera TeX-paket och språkstöd och försök igen.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Endast administratörer (`render:fonts:write` + `render:fonts:share`)
  - Exportera teckensnittspaket — `fonts export pack.bin <id> [ids...]`
  - Importera teckensnittspaket — `fonts import pack.bin`
  - Kontrollera teckensnittslagring — `fonts diagnose` → `plan`
  - Rensa utgångna uppladdningar — `fonts diagnose --repair <plan>`

Kontrollera att licensen tillåter serveranvändning, inbäddning och delning. Ladda upp en fil i taget utan arkiv.

Använd LuaLaTeX för variabla teckensnitt. Färgteckensnitt stöds inte. `fonts show <id>` → `engines`.

## Granskningslogg {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` visar fel, även avslag och överskridna tidsgränser. JSON behåller varje händelse och lägger till `outcome`.

Med en ägarnyckel som ger läsåtkomst till granskningsloggen och systemstatusen kan textutdata visa att datamängden ökade under en misslyckad säkerhetskopiering.
