---
slug: cli
category: CLI
title: Konvertér dokumenter og hent resultater med CLI
description: Kompilér TeX i terminalen, og hent PDF-filer, logfiler og forhåndsvisninger.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "fafeef5bda43"
translatedFrom: "97c9b3fde5e1"
---

I mappen med `main.tex` skal du køre `n624-latex main.tex` for at gemme PDF-filen i samme mappe. Er det første gang, så [installér CLI](/da/docs/client/), og konfigurer forbindelsen.

Kør `n624-latex render --help` eller `n624-latex admin --help` for at få hjælp på terminalens sprog. Brug `sudo n624-latex server config --help --format text` på serveren. Serverkonfigurationen giver som standard JSON. Tilføj `--json` til dokument- og administrationskommandoer i scripts.

Kør `n624-latex` uden argumenter eller brug `n624-latex menu` (`latex-render menu`) i en terminal. Indtast et nummer. Esc går én menu tilbage. Ctrl+C eller afsluttet input lukker menuen. Forbindelsen ændres kun i denne session. Tryk på Enter for at afvise sletning eller erstatning. Menuen åbner ikke med `--json` eller ved omdirigering af input eller output.

I terminalen kan du udelade ID for `n624-latex jobs download` og `n624-latex admin api-keys rotate`. Flyt `>` med piletasterne og tryk Enter eller indtast et nummer. Tjek navnet før sletning eller udskiftning.

I administratorens CLI viser `api-keys get` alle nøgler, `revoke` også udløbne nøgler, der ikke er tilbagekaldt, og `rotate` kun aktive nøgler. Hvis både listen og detaljerne giver 403, skal du kontrollere det indtastede ID, før du bekræfter ændringen. Kontrollér navn, e-mail og udbyder før godkendelse af login. Hvis ansøgeren ikke kan identificeres, kan anmodningen ikke godkendes. Kontrollér også navn og e-mail på en eksisterende konto, der skal tilknyttes.

Før du godkender eller afviser, sammenholder CLI oplysningerne om den valgte anmodning med listen. Kontrollér loginudbyderen og ID’et hos udbyderen. Se, om kontoen oprettes eller tilknyttes, og kontrollér rollen. Skriv lille y for at godkende.

Vælg Project, version, Job eller Source på listen. **Vis flere** åbner næste side. Filtrer kontoens job efter status, også engangsjob. Forhåndsvisninger af kladder er udeladt. Vælg en Source for at se filerne. Det senest valgte eller oprettede element står øverst, indtil du skifter forbindelse.

I menuen kan du tilføje manglende filer eller fortsætte. Hvis en fil mangler, stopper `--check-files` før upload. Gentag `--add-file` for hver angivet sti. Kun den kopi, der sendes, ændres.

Gennemgå fjernelse eller integrationer i installationsmenuen, før du bekræfter. Forbindelser, nøgler og færdigheder bevares som standard.

Når du ændrer en kladde eller krav, viser og bruger menuen den aktuelle version. Ved konflikt skal du sammenligne og flette begge kopier, før du prøver igen. Efter en gengivelse eller prøvekørsel kan du tjekke status og hente resultaterne eller se fejlen. Ved oprydning vælger du versioner og tjekker, hvad der slettes og beholdes.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Godkendelse {#認証}

Åbn indstillingerne i en browser for at gemme API-nøglen.

```sh
n624-latex setup --gui
```

Hvis du ikke kan åbne en browser, f.eks. over SSH, skal du angive nøglen via **standardinput**, så den ikke vises i kommandoargumenterne. I Bash eller Zsh skal du køre første linje, indsætte nøglen, trykke på Enter og fortsætte med de øvrige linjer.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

I Windows kan du også bruge [installationsprogrammets skjulte inputfelt](/da/docs/windows/#インストール).

Den første kommando kontrollerer, om en nøgle er gemt, og den anden fjerner den.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` viser den anvendte serveradresse og kilden til legitimationsoplysningerne: et gemt profilnavn, miljøvariablen `LATEX_RENDER_API_KEY` eller ingen. Brug `--json` for at få felterne `origin` og `credentialSource`.

- Hvis du ikke udtrykkeligt har valgt en forbindelse, har `LATEX_RENDER_API_KEY` forrang for den gemte nøgle.
- `logout` fjerner den valgte profil og viser stien til den gamle fil med loginoplysninger, hvis den stadig findes (JSON: `legacyCredentialPath`). Når kommandoen lykkes, er `removed` altid true. `profileRemoved` og `legacyRemoved` viser, hvad der blev slettet.
- `n624-latex auth logout --remove-legacy` sletter også filen, selv uden en profil. Andre profiler beholder deres kopier. Den lokale MCP-server kontrollerer loginoplysningerne ved hvert kald. Igangværende handlinger kan fuldføres. Fjern miljøvariablen, eller tilbagekald nøglen på serveren separat, hvis det er nødvendigt.

### Vælg server {#接続先サーバー}

Kør **`n624-latex connection`** for at administrere forbindelser fra en menu i terminalen.

1. Tilføj en forbindelse ved at angive et navn, serverens HTTPS-URL og en API-nøgle udstedt af den pågældende server. Nøglen vises ikke, mens du indtaster den.
2. Hvis du har flere forbindelser, kan du vælge den mest brugte som standard.

`n624-latex main.tex` bruger standardforbindelsen. Med `n624-latex --profile work main.tex` vælger du en anden for en enkelt kommando. Til Local MCP angiver du `LATEX_RENDER_PROFILE=work` i startmiljøet.

Vælg **Import saved key** for at genbruge en nøgle gemt af en ældre version, og bekræft den server, den hører til. Ved automatisering kører du `n624-latex connection migrate work https://latex.example.com --confirm-origin`. En gemt nøgle bruges kun med den bekræftede server.

Hvis du vil registrere en server uden spørgsmål, skal du sende nøglen via standardinput.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

I CI kan du angive `LATEX_RENDER_BASE_URL` og `LATEX_RENDER_API_KEY` sammen. Hvis du udtrykkeligt vælger en forbindelse, bruges dens gemte nøgle.

## Indstillinger og diagnostik {#セットアップと診断}

Åbn opsætningen af forbindelser og integrationer med `n624-latex setup`. Hvis forbindelsen fejler, skal du først kontrollere status med følgende kommandoer. Kan `n624-latex` ikke findes, se [Installation og PATH](/da/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` læser og kontrollerer installationen og loginoplysningerne uden at vise API-nøglens værdi. Værktøjet returnerer afslutningskode `2`, hvis det finder problemer.

| Installation | Opdatering og reparation |
| --- | --- |
| APT | [Opdater med APT](/da/docs/client/#apt-版の更新), eller [geninstallér](/da/docs/client/#状態確認と修復) beskadigede pakker. [Registrer Local MCP manuelt](/da/docs/mcp/#local-mcpの登録). |
| Homebrew | [Opdater med Homebrew](/da/docs/client/#homebrew-版の更新), eller [geninstallér](/da/docs/client/#状態確認と修復) beskadigede pakker. Konfigurer AI-integrationer med `n624-latex setup`. |
| Downloadet installationsprogram | [Opdater i indstillingerne](/da/docs/client/#配布インストーラー版の更新). Reparer administrerede integrationer og startfiler med `n624-latex setup repair`. |

Ved afinstallation skal du følge [vejledningen til din installationsmetode](/da/docs/client/#アンインストール). Opsætningsgrænsefladen kører lokalt og lukker, når CLI afsluttes.

## Rendering {#レンダリング}

### Konvertér en TeX-fil direkte {#tex-ファイルを直接変換する}

Angiv en `.tex`-fil i projektmappen for at oprette en PDF. Du kan bruge relative stier til billeder, bibliografi og lokale `.sty`-filer.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Hvis du udelader `-o`, gemmes en PDF med samme grundnavn, f.eks. `main.pdf`, i den mappe, hvor du kørte kommandoen.
- Ved LaTeX-fejl vises det filnavn, linjenummer og job-ID, der kan identificeres. Den seneste korrekt gemte PDF bevares, hvis kompilering eller download mislykkes.

#### Vælg LaTeX-motor {#latex-のエンジンを選ぶ}

Skriv motornavnet før filen, hvis du vil bruge XeLaTeX.

```sh
n624-latex xelatex main.tex
```

Angiver du ikke en motor, søger CLI i begyndelsen af dokumentet efter `% !TeX program = xelatex` eller
`% !TEX TS-program = xelatex`. Findes ingen af direktiverne, læser det
`.n624-latex.json` i projektets rodmappe. Du kan dele filen
via Git for at bruge samme motor på andre computere.

```json
{"engine":"xelatex"}
```

Uden anden angivelse bruges LuaLaTeX. pLaTeX og upLaTeX kræver,
at serverens kørselsmiljø indeholder den japanske sprogsamling.

| Motor | Hvad skal kontrolleres ved flytning af et dokument? |
| --- | --- |
| LuaLaTeX | Kontroller opsætningen i dokumenter, der bruger `fontspec` eller LuaTeX-ja. |
| pdfLaTeX | Understøtter ikke `fontspec`. Brug skrifttypeindstillinger til pdfLaTeX. |
| XeLaTeX | Understøtter `fontspec`. Se efter pakker, som kun virker med LuaTeX. |
| pLaTeX / upLaTeX | Brug en japansk dokumentklasse, som passer til motoren. Ved `jsarticle` i upLaTeX skal du angive klassevalget `uplatex`. |

Bibliografibehandlingen afhænger af dokumentets pakker og indstillinger. Medtag `.bib` og dine egne `.bst`. BibTeX-dokumenter bruger henholdsvis pBibTeX og upBibTeX i pLaTeX og upLaTeX. Se [renderingsmiljøet](/app/environment/) for verifikation af PDF og SVG.

### Konvertér et ZIP-arkiv eller anmod om flere outputfiler {#zip-複数の出力を指定する}

Brug underkommandoen `render` til at konvertere et ZIP-arkiv eller hente et sæt resultater med bl.a. logfiler, forhåndsvisninger og SVG.

Brug `--engine xelatex` med `render` eller `projects save`. Standardvalget er LuaLaTeX. `projects render` bruger den gemte motor i det aktuelle miljø. `jobs get` viser `runtimeDigest` og ved ændringer også `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Eksempler**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Standardstien er den aktuelle mappe, og standardværdien for `--entrypoint` er `main.tex`. CLI klargør input med højst 500 filer og venter på afslutning. Startfilen kan angives med en relativ sti til en `.tex`. Serveren kontrollerer, at stien er sikker, og at filen findes.
- Med `--svg` udtrækkes også de yderste matematiske udtryk og TikZ-figurer på øverste niveau som selvstændige SVG-filer. Hvis der ikke er formler eller diagrammer at udtrække, lykkes konverteringen, og SVG-outputtet indeholder kun `manifest.json`.

### Genbrug input til flere dokumenter {#同じ入力から複数の文書を作る-source-の再利用}

Hvis en mappe eller et ZIP-arkiv indeholder flere hoveddokumenter, skal du uploade inputtet én gang med `source upload` og genbruge ID'et. Brug en særskilt outputmappe (`--output`) til hvert job.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Du kan også se, hvornår et uploadet input udløber, få vist dets filer og gemme det oprindelige ZIP-arkiv eller en enkelt fil. Hvis der allerede findes en fil med samme navn, stopper kommandoen uden at erstatte den. Brug `projects source` til en version af et gemt projekt.

Søg efter en del af filstien, projektnavn eller ID og oprettelsesdato (UTC). Du kan kombinere filtrene. Behold filtrene og brug `nextCursor` selv på en tom side.

Angiv to UTC-tidspunkter i stedet for `--date`. Starten `--created-from` er med, men ikke slutningen `--created-before`.

`skippedFileNameCount` — Hver side viser, hvor mange kilder der blev sprunget over ved søgning på filnavn, fordi fillisten manglede.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Oprydning i destinationen, udeladelser og gentagne uploads
>
> - Brug en særskilt mappe til output. Klienten kontrollerer destinationen før upload eller afsendelse af jobbet og igen, når den gemmer. Den kopierer indholdet af de øvrige filer og erstatter hele mappen. Inodenumrene ændres, så genstart filovervågningen. Filer med flere hårde links afvises. På POSIX-systemer får de nye mapper adgangsrettighederne 0700. Filernes tidsstempler gendannes, hvis filsystemet understøtter det, men kan miste præcision.
> - **Oprydning i tidligere output.** Når du henter resultaterne for samme job igen, bevares lokale filer, som serveren ikke længere viser. Hvis opbevaringsperioden er udløbet for alle resultater af et vellykket job, afsluttes kommandoen med kode `1` uden at ændre filerne. Ved et andet job fjernes kun genererede filer, som står i den tidligere `job.json` og mangler i det nye resultat.
> - **Kontrol af destination.** Stier med symbolske links afvises. På POSIX-systemer kontrolleres også ejerskab og skriverettigheder for gruppe og andre. Windows springer kontrollen af POSIX-tilstandsbitter over.
> - **Udelad outputmappen.** Hvis `--output` peger på en undermappe i projektet, udelades præcis denne mappe fra næste ZIP-arkiv. Mapper med lignende navne medtages. Projektets rodmappe må ikke bruges som destination.
> - **Gentagne uploads.** Har serveren et gyldigt ZIP-arkiv fra samme ejer med samme SHA-256, returnerer den `uploadRequired: false` og springer overførslen over. Kun ejeren kan bruge input-ID'et i efterfølgende job.

## Gemte projekter og versioner {#保存projectと改訂}

Brug CLI til at administrere og genkompilere projekter og versioner på serveren. Webappen, API'et, MCP og andre nøgler for samme bruger deler projekterne. Midlertidige handlinger med `render` og `source upload` kræver ikke, at du gemmer et projekt.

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

- **`create`** Hvis svaret udebliver, skal du gentage `projects create` inden for 24 timer med samme navn og nøgle (`--idempotency-key`). Udelader du nøglen, opretter CLI en og viser den ved forbindelsesfejl.
- **`save`** klargør en mappe eller et ZIP-arkiv som input og gemmer en uforanderlig version i projektet. Med `--svg` er versionens oprindelige output PDF og SVG.
- **`render`** opretter et job ud fra en gemt version. Kun `--svg` tilsidesætter outputindstillingerne. Hvis svaret på indsendelsen går tabt, skal du inden for 24 timer gentage kommandoen med samme indstillinger og den `--idempotency-key`, som vises i fejlen. Brug en ny nøgle til et nyt job.
- **`list`, `get` og `jobs`** tager imod `--cursor` for at hente næste side.
- **`delete`** skjuler projektet på listen. Eksisterende job slettes ikke med det samme. Efter sletning kan du ikke hente ZIP-filer med versionernes kildefiler. Gem dem, du har brug for, først.

### Delt kladde {#cli-draft}

Brug versionen fra `show`. Hent UTF-8-teksten til en ny fil, rediger den og send stier i kladden og lokale filer parvis. Brug den returnerede version til forhåndsvisning eller lagring. Ved konflikt skal du hente en separat kopi og flette ændringerne først.

`draft show` — Angiv `--page-size` (1–50) for at læse kladdens filliste side for side. Send `nextCursor` som `--cursor`, indtil `nextCursor` er `null`. Ved `DRAFT_VERSION_CONFLICT` skal du kassere de tidligere sider og starte forfra uden `--cursor`.

`draft put` — Højst 100 filer pr. ændring, 1 MiB pr. fil og 4 MiB i alt.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Dokumentkrav {#cli-requirements}

Angiv hele listen `conditions.entries` og versionen (0 hvis den mangler) til `edit`. Angiv en anmodning om miljøkontrol til `check`.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Miljøets funktioner, pakker og skrifttyper {#cli-renderer}

Resultater mærket `not_checked` er ikke bekræftet. Pakkesøgning kan også finde distributionsnavne og hjælpefiler.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Skift hvordan resultater gemmes {#project-output-retention}

`cleanup` — Slet ubeskyttede resultater. Bekræft hver side inden for 15 minutter. Beskyttede resultater bevares. De øvrige bliver straks utilgængelige. Plads frigøres ved oprydning.

`hours` angiver tiden for nye job. `inherit` gendanner den aktuelle standard. Tjek `plan.job`, før du ændrer et job med `target`. En kortere frist kan udløbe straks.

[Vis hvordan projektresultater gemmes](/da/docs/projects/#project-output-retention). Gennemgå og forklar følgerne. Gentag først med `--plan-hash` efter bekræftelse. Resultater kan udløbe straks efter frigivelse. `release-all` fjerner al ekstra beskyttelse. Den endelige version er stadig beskyttet. Aktivér `individual` før `pin`. Du kan bruge `release` i alle tilstande.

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

### Slutversion af et projekt {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Slutversion af et projekt](/da/docs/projects/#project-final-version)

### Kontrollér lagerplads, og ryd op i versioner {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

I terminalen kan du udelade `--plan-hash` for `cleanup` og `set-retention`. Gennemgå den nye plan, og skriv y for at anvende den. Angiv projektets ID og alle mål-ID’er med `--plan-hash`. Vælg en oprydning fra denne session i menuen. Angiv ellers det oprindelige `planHash`.

- **`storage`** viser størrelsen af kilder, output og reservationer, de versioner, kladder og job, der bruger hver kilde, og din kontos grænse. Den faktiske diskplads måles ikke.
- **`plan-cleanup`** kontrollerer kun de valgte versioner og fjerner intet. En version med tomme `reasons` kan fjernes. `estimatedSourceBytes` er den plads, der kan frigives senere. `sharedSourceBytes` bliver stående, fordi andre versioner, kladder eller job bruger de samme kilder.
- **Versioner, der bevares.** Den nyeste og den godkendte version, versioner beskyttet med `protect`, versioner med en registreret PDF-kontrol, en kladdes startversion og versioner, som jobhistorikken stadig henviser til, kan ikke fjernes.
- **`cleanup`** kræver de samme versioner som planen og dens `planHash`. Hvis referencer eller beskyttelse er ændret siden, fjernes intet, og årsagerne vises. Pladsen frigives, når opbevaringsperioden og backupbeskyttelsen er slut. `cleanup-status` viser resultatet i 24 timer.
- **Tilladelser.** Kontrol og planlægning kræver `render:project:read`, `cleanup` kræver `render:project:delete`, og ændring af beskyttelse kræver `render:create`.

## Arbejd med job {#ジョブ操作}

I menuen Jobs kan du se produktionsoplysninger. Når du sammenligner PDF-filer, kan du lade et SHA-256-felt stå tomt for at hente værdien fra manifestet. Kommandoen kræver begge værdier.

`jobs list` kræver `render:read:own`. Brug `--cursor <nextCursor>` til næste side. Vælg `--page-size` fra 1 til 100 (standard 50).

Efter automatisk oprydning bliver job i historikken, indtil posten udløber. Når både `status` og `detailAccess` er `expired`, er detaljerne ikke tilgængelige.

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Se input, betingelser og målinger for hvert trin. Angiv `--limit`, og brug `page.nextOffset` som `--offset` på næste side. Med `render:pdf:inspect` kan du også læse gemte beskeder fra qpdf. PDF-filen kan muligvis åbnes, selv om strukturkontrollen mislykkes. Efter `projects render` eller `jobs retry` kører du `jobs manifest <jobId>` via samme forbindelse med det returnerede job-id. `fontEvidence.pinned` viser de fastlåste versioner og id’er. Hvis serveren returnerer oplysningerne ved modtagelsen, vises de automatisk på stderr i terminalen eller i menuens resultat uden en ny forespørgsel. Valget viser ikke, om skrifttyperne bruges i PDF-filen.
  - **Kontrol af PDF-struktur**
    - `passed` — Godkendt
    - `failed` — Ikke godkendt
    - `requires_review` — Kræver gennemgang
    - `not_checked` — PDF-strukturen kunne ikke kontrolleres. Før version 8 kunne en læsefejl blive vist som en underkendt kontrol. Bed om en ny rapport.
- `jobs compare` (`render:pdf:inspect`) — Bestil først et eftersyn af hver PDF, og vent på begge rapporter. Sammenlign rapporterne med job-id og PDF-filens SHA-256. Tjek metadata, tekst og sidebilleder hver for sig. En hashværdi alene garanterer ikke, at resultatet kan genskabes. PDF og SVG kan være forskellige.
  Skriftnavne, integrering og delmængder i PDF-filen sammenlignes adskilt fra de registrerede versioner, der er låst for hvert job. Der startes ingen ny kontrol. Manglende eller ufuldstændige oplysninger springes over.

- **Hent og vent.** Kommandoerne bruger API-nøglen til at forny et kortlivet token. `jobs download` venter, til jobbet er afsluttet, før det gemte sæt erstattes. Hvis ventetiden afbrydes eller ender med en fejl, bevares det tidligere sæt. `delete` virker kun på afsluttede job.
- **Gem også inputtet.** `jobs download --include-source` gemmer det oprindelige ZIP-arkiv med inputtet som `<sourceId>.zip` sammen med resultaterne. Hvis inputtet ikke er tilgængeligt, angiver kommandoen årsagen og gemmer intet.
- **`--bundle`** — Gem originalen og resultaterne i én ZIP-fil. `manifest.json` viser job, motor, tidspunkter, produktionsdata, filstørrelser, SHA-256-værdier og årsager til manglende filer. `source.zip` er uændret.
  For gemte projekter indeholder ZIP-filen `source.zip` fra den revision, der blev brugt til jobbet. Download af revisionen kræver også `render:project:read`. For kladder viser `omitted` årsagen `unsaved_draft` og hvordan du henter filerne. Hvis versionen stadig er aktuel, kan du gemme den som en revision og hente den.
- **Gentag hele jobbet.** `jobs retry` sætter et nyt job i kø med det afsluttede jobs input, hovedfil, motor og outputformater. Det kræver, at inputtet stadig er gemt, og at jobbets aktive renderingsnøgle (også en efterfølger efter rotation) har tilladelsen `render:create`. Hvis du inden for 24 timer gentager samme job-id og `--idempotency-key`, får du det samme nye job igen. Nøgler består af 16–200 ASCII-bogstaver, cifre, `.`, `_`, `:` eller `-` og begynder med et bogstav eller et ciffer. Udelader du nøglen, opretter CLI’en en og viser den i fejlen, hvis indsendelsen ikke kan bekræftes. Med `--json` indeholder resultatet `jobId`, `retryOfJobId` og den aktuelle `status`. Afslutningskode `0` betyder accept eller vellykket gentagelse, `1` en CLI- eller API-fejl og `130` Ctrl+C under indsendelsen. Brug `jobs get` med det nye id for at se, om jobbet er færdigt.
- **Tidsgrænse.** Upload, rendering og download har en samlet grænse på 30 minutter. Serveren kan fortsætte med et accepteret job bagefter. Fortsæt med samme job-id via `jobs get` eller `jobs download`.
- **Hent flere PNG-forhåndsvisninger.** I begyndelsen oprettes kun første side. Almindelig download henter eksisterende PNG-filer. Brug f.eks. `--preview-page 2 5` til at oprette disse sider, verificere størrelse og SHA-256 og gemme dem. PDF-filen genkompileres ikke, og opbevaringstiden forlænges ikke.
- **Hent PDF tidligere, og prøv SVG igen.** Brug `--pdf-only` til et job med PDF og SVG for at hente PDF-filen uden at vente på SVG. Hvis kun SVG fejler, bevares PDF-filen, og resultatet er delvis gennemført. `retry-svg` gentager kun udtrækket. Højst 8 forsøg inklusive det første er tilladt uden forlænget opbevaring. Opret et nyt job, hvis kørselsmiljøet er ændret. Se [Hent den færdige PDF, og prøv SVG igen](/da/docs/api/#pdfの先行公開とsvgの再試行).
- **Nye forsøg ved netværksproblemer.** Forbigående fejl ved statusforespørgsler medfører nye forsøg. Fejl i godkendelse eller rettigheder returneres straks. Serveren kan stadig arbejde, efter at CLI holder op med at vente. Kontroller samme `<jobId>`, før du opretter et nyt job. Se [Ventetid og nye forsøg i CLI](/da/docs/reference/#cliの待機と再試行).

## Outputfiler {#成果物}

Se [Hent PDF, PNG og SVG](/da/docs/outputs/) for tidlig download af PDF, valg af PNG-sider og gentagelse af SVG-udtræk.

| Sti | Indhold |
| --- | --- |
| `.render/result.pdf` | PDF fra vellykket kompilering |
| `.render/compile.log` | Log fra LaTeX-kompileringen |
| `.render/errors.json` | Fejl og advarsler fra alle kørsler. Tidligere advarsler tælles separat. |
| `.render/job.json` | Jobbets slutstatus |
| `.render/previews/page-N.png` | Forhåndsvisninger af højst 100 sider |
| `.render/svg/manifest.json` | Sammenhæng mellem SVG, kildeplacering og PDF-koordinater |
| `.render/svg/objects/*.svg` | Separat SVG per matematisk udtryk eller TikZ-figur |

## JSON-output {#json出力}

Føj `--json` til en kommando for at skrive ét JSON-objekt til standardoutput uden statusmeddelelser undervejs. Det bruger samme `client-core`-resultat som normal visning og udelader API-nøgler og kortlivede tokens.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Se [CLI's JSON-format](/da/docs/reference/#cliのjson形式) for skemaer for succes og fejl samt afslutningskoder.

## Ekstra skrifttyper {#追加フォント}

Uploadede skrifttyper er private. Kun administratorer kan dele deres egne. Andre kan læse originalen via TeX. Del kun, hvis videredistribution er tilladt.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Vælg efter ID. Gentag for flere. Ekstra skrifttyper kræver LuaLaTeX eller XeLaTeX. Vælg højst 16 skrifttyper (64 MiB).

Regular og Bold i samme familie kan have hver sin fil. Brug entydige filnavne og stilnavne. Vægt, hældning eller bredde skal være forskellig. Vælg en variabel skrifttype som den eneste i sin familie.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Vis og undersøg skrifttyper
- `render:fonts:write` — Upload, deaktiver og slet skrifttyper
- `render:fonts:share` — Del med alle (kun administratorer)

- Kontrollér nødvendige skrifttyper (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnose af kilde eller revision uden ændringer — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Angiv én prøve på 1–32 UTF-16-kodeenheder med `--diagnosis`. Kun enkeltstående tegn kontrolleres, når én skriftvariant kan identificeres i kørselsmiljøet. Ukontrollerede tegn kan være understøttet.
  - `tex_environment` — Bed administratoren kontrollere TeX-pakker og sprogunderstøttelse, og prøv igen.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Kun administratorer (`render:fonts:write` + `render:fonts:share`)
  - Eksportér skrifttypepakke — `fonts export pack.bin <id> [ids...]`
  - Importér skrifttypepakke — `fonts import pack.bin`
  - Kontrollér skrifttypelager — `fonts diagnose` → `plan`
  - Ryd udløbne uploads — `fonts diagnose --repair <plan>`

Kontrollér, at licensen tillader brug på serveren, indlejring og deling. Upload én fil ad gangen uden arkiv.

Brug LuaLaTeX til variable skrifttyper. Farveskrifttyper understøttes ikke. `fonts show <id>` → `engines`.

## Revisionslog {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` viser fejl, også afvisninger og tidsudløb. JSON bevarer hver hændelse og tilføjer `outcome`.

Med en ejernøgle, der giver læseadgang til revisionsloggen og systemstatus, kan tekstoutputtet vise, at datamængden voksede under en mislykket sikkerhedskopiering.
