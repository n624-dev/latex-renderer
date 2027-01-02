---
slug: cli
category: CLI
title: Konverter dokumenter og last ned resultater med CLI
description: Kompiler TeX i terminalen og hent PDF-filer, logger og forhåndsvisninger.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "fe7ac2999a25"
translatedFrom: "97c9b3fde5e1"
---

I mappen med `main.tex` kjører du `n624-latex main.tex` for å lagre PDF-filen i samme mappe. Ved første gangs bruk, [installer CLI](/no/docs/client/) og sett opp tilkoblingen.

Kjør `n624-latex render --help` eller `n624-latex admin --help` for hjelp på terminalens språk. Bruk `sudo n624-latex server config --help --format text` på serveren. Serverkonfigurasjonen gir JSON som standard. Legg til `--json` for dokument- og administrasjonskommandoer i skript.

Kjør `n624-latex` uten argumenter eller bruk `n624-latex menu` (`latex-render menu`) i en terminal. Skriv inn et nummer. Esc går én meny tilbake. Ctrl+C eller slutt på inndata lukker menyen. Tilkoblingen endres bare for denne økten. Trykk Enter for å avvise sletting eller erstatning. Menyen åpnes ikke med `--json` eller hvis inn- eller utdata omdirigeres.

I terminalen kan du utelate ID for `n624-latex jobs download` og `n624-latex admin api-keys rotate`. Flytt `>` med piltastene og trykk Enter eller skriv inn et nummer. Kontroller navnet før sletting eller bytte.

I administratorens CLI viser `api-keys get` alle nøkler, `revoke` også utløpte nøkler som ikke er tilbakekalt, og `rotate` bare aktive nøkler. Hvis både listen og detaljene gir 403, må du kontrollere angitt ID før du bekrefter endringen. Kontroller navn, e-post og leverandør før du godkjenner innlogging. Hvis søkeren ikke kan identifiseres, kan forespørselen ikke godkjennes. Kontroller også navn og e-post for en eksisterende konto som skal kobles til.

Før du godkjenner eller avslår, sammenligner CLI detaljene i den valgte forespørselen med listen. Kontroller innloggingsleverandøren og ID-en hos leverandøren. Sjekk om kontoen opprettes eller kobles til, og hvilken rolle den har. Skriv liten y for å godkjenne.

Velg Project, versjon, Job eller Source fra listen. **Vis flere** åpner neste side. Filtrer kontoens jobber etter status, inkludert engangsjobber. Forhåndsvisninger av utkast er utelatt. Velg en Source for å se filene. Det du sist valgte eller opprettet, vises først til du bytter tilkobling.

I menyen kan du legge til manglende filer eller fortsette. Hvis en fil mangler, stopper `--check-files` før opplasting. Gjenta `--add-file` for hver angitte bane. Bare kopien som sendes, endres.

Se over fjerning eller integrasjoner i installasjonsmenyen før du bekrefter. Tilkoblinger, nøkler og ferdigheter beholdes som standard.

Når du endrer et utkast eller krav, viser og bruker menyen gjeldende versjon. Ved konflikt må du sammenligne og slå sammen begge kopiene før du prøver igjen. Etter en gjengivelse eller prøvekjøring kan du sjekke status og laste ned resultatene eller se feilen. Ved opprydding velger du versjoner og sjekker hva som slettes og beholdes.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Autentisering {#認証}

Åpne innstillingene i en nettleser for å lagre API-nøkkelen.

```sh
n624-latex setup --gui
```

Hvis du ikke kan åpne en nettleser, for eksempel over SSH, les inn nøkkelen via **standard inndata** slik at den ikke vises i kommandoargumentene. I Bash eller Zsh kjører du den første linjen, limer inn nøkkelen, trykker på Enter og fortsetter med de andre linjene.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

I Windows kan du også bruke [det skjulte inndatafeltet i installasjonsprogrammet](/no/docs/windows/#インストール).

Den første kommandoen kontrollerer om en nøkkel er lagret, den andre fjerner den.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` viser serveradressen som brukes og kilden til påloggingsinformasjonen: navnet på en lagret profil, miljøvariabelen `LATEX_RENDER_API_KEY` eller ingen kilde. Med `--json` får du feltene `origin` og `credentialSource`.

- Hvis du ikke uttrykkelig har valgt en tilkobling, har `LATEX_RENDER_API_KEY` forrang foran den lagrede nøkkelen.
- `logout` fjerner den valgte profilen og viser filbanen til den gamle filen med påloggingsinformasjon hvis den fortsatt finnes (JSON: `legacyCredentialPath`). Når kommandoen lykkes, er `removed` alltid true. `profileRemoved` og `legacyRemoved` viser hva som ble slettet.
- `n624-latex auth logout --remove-legacy` sletter også filen, selv uten en profil. Andre profiler beholder kopiene sine. Den lokale MCP-serveren sjekker påloggingsinformasjonen ved hvert kall. Pågående operasjoner kan fullføres. Fjern miljøvariabelen eller trekk nøkkelen tilbake på serveren separat ved behov.

### Velg server {#接続先サーバー}

Kjør **`n624-latex connection`** for å administrere tilkoblinger fra en meny i terminalen.

1. Legg til en tilkobling ved å oppgi et navn, HTTPS-adressen til serveren din og en API-nøkkel utstedt av den serveren. Nøkkelen vises ikke mens du skriver den inn.
2. Hvis du har flere tilkoblinger, setter du den mest brukte som standard.

`n624-latex main.tex` bruker standardtilkoblingen. Med `n624-latex --profile work main.tex` velger du en annen for én kommando. For Local MCP setter du `LATEX_RENDER_PROFILE=work` i oppstartsmiljøet.

Velg **Import saved key** for å bruke en nøkkel lagret av en eldre versjon, og bekreft serveren den hører til. Ved automatisering kjører du `n624-latex connection migrate work https://latex.example.com --confirm-origin`. En lagret nøkkel brukes bare med den bekreftede serveren.

Send nøkkelen via standard inndata for å registrere en server uten spørsmål.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

I CI kan du angi `LATEX_RENDER_BASE_URL` og `LATEX_RENDER_API_KEY` sammen. Hvis du uttrykkelig velger en tilkobling, brukes den lagrede nøkkelen for den.

## Innstillinger og diagnostikk {#セットアップと診断}

Åpne oppsettet for tilkoblinger og integrasjoner med `n624-latex setup`. Hvis tilkoblingen ikke virker, sjekk status med de følgende kommandoene først. Hvis `n624-latex` ikke finnes, se [Installasjon og PATH](/no/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` kontrollerer installasjonen og påloggingsopplysningene uten å endre dem eller vise verdien av API-nøkkelen. Hvis det oppdages problemer, returneres avslutningskoden `2`.

| Installasjon | Oppdatering og reparasjon |
| --- | --- |
| APT | [Oppdater med APT](/no/docs/client/#apt-版の更新) eller [installer skadede pakker på nytt](/no/docs/client/#状態確認と修復). [Registrer Local MCP manuelt](/no/docs/mcp/#local-mcpの登録). |
| Homebrew | [Oppdater med Homebrew](/no/docs/client/#homebrew-版の更新) eller [installer skadede pakker på nytt](/no/docs/client/#状態確認と修復). Sett opp KI-integrasjoner med `n624-latex setup`. |
| Nedlastbart installasjonsprogram | [Oppdater fra innstillingene](/no/docs/client/#配布インストーラー版の更新). Reparer administrerte integrasjoner og startfiler med `n624-latex setup repair`. |

Ved avinstallasjon, følg [veiledningen for din installasjonsmetode](/no/docs/client/#アンインストール). Oppsettsgrensesnittet er lokalt og lukkes når CLI avsluttes.

## Rendering {#レンダリング}

### Konverter en TeX-fil direkte {#tex-ファイルを直接変換する}

Oppgi `.tex`-filen i prosjektmappen for å lage PDF-filen. Du kan vise til bilder, bibliografi og lokale `.sty`-filer med relative stier.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Utelater du `-o`, lagres en PDF med samme grunnnavn, for eksempel `main.pdf`, i mappen der du kjørte kommandoen.
- Ved LaTeX-feil vises filnavn, linje og jobb-ID så langt de kan identifiseres. Den siste vellykkede PDF-filen beholdes hvis kompilering eller nedlasting mislykkes.

#### Velg LaTeX-motor {#latex-のエンジンを選ぶ}

For å bruke XeLaTeX skriver du motornavnet før filen.

```sh
n624-latex xelatex main.tex
```

Hvis ingen motor er oppgitt, ser CLI først i begynnelsen av dokumentet etter `% !TeX program = xelatex` eller
`% !TEX TS-program = xelatex`. Uten et slikt direktiv leser det
`.n624-latex.json` i prosjektroten. Du kan dele denne filen
i Git for å bruke samme motor på andre maskiner.

```json
{"engine":"xelatex"}
```

Uten noen innstilling brukes LuaLaTeX. pLaTeX og upLaTeX krever
at kjøremiljøet på serveren inneholder den japanske språksamlingen.

| Motor | Hva bør kontrolleres når et dokument flyttes? |
| --- | --- |
| LuaLaTeX | Kontroller oppsettet i dokumenter som bruker `fontspec` eller LuaTeX-ja. |
| pdfLaTeX | Støtter ikke `fontspec`. Bruk skriftoppsett for pdfLaTeX. |
| XeLaTeX | Støtter `fontspec`. Se etter pakker som bare virker med LuaTeX. |
| pLaTeX / upLaTeX | Bruk en japansk dokumentklasse som passer til motoren. For `jsarticle` i upLaTeX, oppgi klassevalget `uplatex`. |

Behandling av bibliografi avhenger av pakkene og dokumentoppsettet. Ta med `.bib` og egne `.bst`. BibTeX-dokumenter bruker pBibTeX i pLaTeX og upBibTeX i upLaTeX. Se [renderingsmiljøet](/app/environment/) for kontroll av PDF og SVG.

### Konverter et ZIP-arkiv eller be om flere utdatafiler {#zip-複数の出力を指定する}

Bruk underkommandoen `render` for å konvertere en ZIP eller hente hele resultatsettet med logger, forhåndsvisninger og SVG.

Bruk `--engine xelatex` med `render` eller `projects save`. Standardvalget er LuaLaTeX. `projects render` bruker den lagrede motoren i gjeldende miljø. `jobs get` viser `runtimeDigest` og ved endring også `previousRuntimeDigest`.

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

- Standard sti er gjeldende mappe, og standardverdien for `--entrypoint` er `main.tex`. CLI klargjør inndata med høyst 500 filer og venter på fullføring. Startfilen kan angis med en relativ sti til en `.tex`. Serveren kontrollerer at stien er trygg, og at filen finnes.
- Med `--svg` hentes også de ytterste matematiske uttrykkene og TikZ-figurer på øverste nivå ut som separate SVG-filer. Hvis det ikke er noen formler eller diagrammer å hente ut, lykkes konverteringen, og SVG-resultatet inneholder bare `manifest.json`.

### Gjenbruk inndata for flere dokumenter {#同じ入力から複数の文書を作る-source-の再利用}

Hvis en mappe eller ZIP inneholder flere hoveddokumenter, last opp inndataene én gang med `source upload` og bruk ID-en om igjen. Bruk en egen utdatamappe (`--output`) for hver jobb.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Du kan også se når opplastede inndata utløper, vise filene og lagre den opprinnelige ZIP-filen eller én enkelt fil. Hvis det allerede finnes en fil med samme navn, stopper kommandoen uten å erstatte den. Bruk `projects source` for en versjon av et lagret prosjekt.

Søk etter en del av filstien, prosjektnavn eller ID og opprettelsesdato (UTC). Du kan kombinere filtrene. Behold filtrene og bruk `nextCursor` selv om siden er tom.

Angi to UTC-tidspunkter i stedet for `--date`. Starten `--created-from` er med, men ikke slutten `--created-before`.

`skippedFileNameCount` — Hver side viser hvor mange kilder som ble hoppet over ved søk på filnavn fordi fillisten manglet.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Opprydding i målet, unntak og dupliserte opplastinger
>
> - Bruk en egen mappe for resultatene. Klienten kontrollerer målet før opplasting eller innsending av jobben og på nytt ved lagring. Den kopierer innholdet i de andre filene og erstatter hele mappen. Inodenumrene endres, så start filovervåkingen på nytt. Filer med flere harde lenker avvises. På POSIX-systemer får de nye mappene tilgangsrettighetene 0700. Klienten gjenoppretter filenes tidsstempler hvis filsystemet støtter det, men presisjonen kan bli lavere.
> - **Opprydding i tidligere utdata.** Når du laster ned resultatene for samme jobb på nytt, beholdes lokale filer som serveren ikke lenger viser. Hvis lagringstiden er utløpt for alle resultatene av en vellykket jobb, avsluttes kommandoen med kode `1` uten å endre filene. For en annen jobb fjernes bare genererte filer som står i forrige `job.json` og mangler i det nye resultatet.
> - **Kontroll av mål.** Stier med symbolske lenker avvises. På POSIX-systemer kontrolleres også eierskap og skriverett for gruppe og andre. Windows hopper over kontrollen av POSIX-modusbiter.
> - **Utelat utdatamappen.** Peker `--output` på en undermappe i prosjektet, utelates akkurat denne mappen fra neste ZIP. Mapper med lignende navn blir med. Prosjektroten kan ikke være mål.
> - **Dupliserte opplastinger.** Har serveren en gyldig ZIP fra samme eier med samme SHA-256, returnerer den `uploadRequired: false` og hopper over overføringen. Bare eieren kan bruke inndata-ID-en i senere jobber.

## Lagrede prosjekter og versjoner {#保存projectと改訂}

Bruk CLI til å administrere og kompilere prosjekter og versjoner på serveren på nytt. Nettappen, API-et, MCP og andre nøkler fra samme bruker deler prosjektene. Midlertidige operasjoner med `render` og `source upload` krever ikke at prosjektet lagres.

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

- **`create`** Hvis svaret uteblir, kjør `projects create` på nytt innen 24 timer med samme navn og nøkkel (`--idempotency-key`). Uten nøkkel lager CLI en og viser den ved tilkoblingsfeil.
- **`save`** klargjør en mappe eller ZIP som inndata og lagrer en uforanderlig versjon i prosjektet. Med `--svg` blir versjonens opprinnelige utdata PDF og SVG.
- **`render`** oppretter en jobb fra en lagret versjon. Bare `--svg` overstyrer utdatainnstillingene. Hvis svaret på innsendingen går tapt, gjentar du kommandoen innen 24 timer med de samme valgene og verdien for `--idempotency-key` som vises i feilen. Bruk en ny nøkkel for å be om en ny jobb.
- **`list`, `get` og `jobs`** godtar `--cursor` for å hente neste side.
- **`delete`** skjuler prosjektet i listen. Eksisterende jobber slettes ikke med en gang. Etter sletting kan du ikke laste ned ZIP-filer med kildefilene til versjonene. Lagre dem du trenger først.

### Delt utkast {#cli-draft}

Bruk versjonen fra `show`. Last ned UTF-8-teksten til en ny fil, rediger den og send stier i utkastet og lokale filer parvis. Bruk den returnerte versjonen til forhåndsvisning eller lagring. Ved konflikt laster du ned en egen kopi og slår sammen endringene først.

`draft show` — Angi `--page-size` (1–50) for å lese fillisten for utkastet side for side. Send `nextCursor` som `--cursor` til `nextCursor` er `null`. Ved `DRAFT_VERSION_CONFLICT` forkaster du tidligere sider og starter på nytt uten `--cursor`.

`draft put` — Høyst 100 filer per endring, 1 MiB per fil og 4 MiB totalt.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Dokumentkrav {#cli-requirements}

For `edit` angir du hele listen `conditions.entries` og versjonen (0 hvis den mangler). For `check` angir du en forespørsel om miljøkontroll.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Funksjoner, pakker og skrifter i miljøet {#cli-renderer}

Resultater merket med `not_checked` er ikke bekreftet. Pakkesøk kan også finne distribusjonsnavn og hjelpefiler.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Endre hvordan resultater lagres {#project-output-retention}

`cleanup` — Slett ubeskyttede resultater. Bekreft hver side innen 15 minutter. Beskyttede resultater beholdes. De andre blir utilgjengelige med en gang. Plass frigjøres ved opprydding.

`hours` angir tiden for nye jobber. `inherit` gjenoppretter gjeldende standard. Sjekk `plan.job` før du endrer én jobb med `target`. En kortere frist kan utløpe med en gang.

[Vis hvordan prosjektresultater lagres](/no/docs/projects/#project-output-retention). Se gjennom og forklar konsekvensene. Gjenta med `--plan-hash` først etter bekreftelse. Resultater kan utløpe straks beskyttelsen fjernes. `release-all` fjerner all ekstra beskyttelse. Sluttversjonen er fortsatt beskyttet. Aktiver `individual` før `pin`. Du kan bruke `release` i alle moduser.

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

### Sluttversjon av et prosjekt {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Sluttversjon av et prosjekt](/no/docs/projects/#project-final-version)

### Kontroller lagringsplass og rydd i versjoner {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

I terminalen kan du utelate `--plan-hash` for `cleanup` og `set-retention`. Kontroller den nye planen og skriv y for å bruke den. Oppgi prosjektets ID og alle mål-ID-er med `--plan-hash`. Velg en opprydding du ba om i denne økten fra menyen. Ellers må du oppgi opprinnelig `planHash`.

- **`storage`** viser størrelsen på kilder, resultater og reservasjoner, versjonene, utkastene og jobbene som bruker hver kilde, og grensen for kontoen din. Faktisk diskbruk måles ikke.
- **`plan-cleanup`** kontrollerer bare de valgte versjonene og fjerner ingenting. En versjon med tom `reasons` kan fjernes. `estimatedSourceBytes` er plassen som kan frigjøres senere. `sharedSourceBytes` blir værende fordi andre versjoner, utkast eller jobber bruker de samme kildene.
- **Versjoner som beholdes.** Den nyeste og den godkjente versjonen, versjoner beskyttet med `protect`, versjoner med registrert PDF-kontroll, startversjonen til et utkast og versjoner som jobbhistorikken fortsatt viser til, kan ikke fjernes.
- **`cleanup`** krever de samme versjonene som planen og tilhørende `planHash`. Hvis referanser eller beskyttelse er endret siden da, fjernes ingenting, og årsakene vises. Plassen frigjøres når lagringstiden og sikkerhetskopibeskyttelsen er over. `cleanup-status` viser resultatet i 24 timer.
- **Tillatelser.** Kontroll og planlegging krever `render:project:read`, `cleanup` krever `render:project:delete`, og endring av beskyttelse krever `render:create`.

## Behandle jobber {#ジョブ操作}

I Jobs-menyen kan du se produksjonsdetaljer. Når du sammenligner PDF-filer, kan du la et SHA-256-felt stå tomt for å lese verdien fra manifestet. Kommandoen krever begge verdiene.

`jobs list` krever `render:read:own`. Bruk `--cursor <nextCursor>` for neste side. Sett `--page-size` til 1–100 (standard 50).

Etter automatisk opprydding blir jobbene i loggen til oppføringen utløper. Når både `status` og `detailAccess` er `expired`, er detaljene utilgjengelige.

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Se inndata, vilkår og målinger per trinn. Angi `--limit` og bruk `page.nextOffset` som `--offset` for neste side. Med `render:pdf:inspect` kan du også lese lagrede meldinger fra qpdf. PDF-en kan åpnes i noen tilfeller selv om strukturkontrollen mislykkes. Etter `projects render` eller `jobs retry` kjører du `jobs manifest <jobId>` via samme tilkobling med jobb-ID-en du fikk. `fontEvidence.pinned` viser låste versjoner og ID-er. Hvis serveren returnerer opplysningene ved mottak, vises de automatisk på stderr i terminalen eller i menyresultatet uten en ny forespørsel. Valget viser ikke om skriftene brukes i PDF-filen.
  - **Kontroll av PDF-struktur**
    - `passed` — Godkjent
    - `failed` — Ikke godkjent
    - `requires_review` — Må gjennomgås
    - `not_checked` — Kunne ikke kontrollere PDF-strukturen. Før versjon 8 kunne en lesefeil vises som en underkjent kontroll. Be om en ny rapport.
- `jobs compare` (`render:pdf:inspect`) — Be først om en kontroll av hver PDF og vent på begge rapportene. Sammenlign rapportene med jobb-ID og PDF-filens SHA-256. Sjekk metadata, tekst og sidebilder hver for seg. En hashverdi alene garanterer ikke at resultatet kan gjenskapes. PDF og SVG kan være ulike.
  Skriftnavn, innebygging og delsett i PDF-filen sammenlignes separat fra de registrerte versjonene som er låst for hver jobb. Ingen ny kontroll starter. Manglende eller ufullstendige oppføringer hoppes over.

- **Last ned og vent.** Disse kommandoene bruker API-nøkkelen til å fornye et kortlivet token. `jobs download` venter på at jobben blir ferdig før det lagrede settet erstattes. Hvis ventingen mislykkes eller avbrytes, beholdes forrige sett. `delete` gjelder bare avsluttede jobber.
- **Lagre også inndataene.** `jobs download --include-source` lagrer den opprinnelige ZIP-filen med inndata som `<sourceId>.zip` sammen med resultatene. Hvis inndataene ikke er tilgjengelige, oppgir kommandoen årsaken og lagrer ingenting.
- **`--bundle`** — Lagre originalen og resultatene i én ZIP-fil. `manifest.json` viser jobb, motor, tidspunkter, produksjonsdata, filstørrelser, SHA-256-verdier og hvorfor filer mangler. `source.zip` er uendret.
  For lagrede prosjekter inneholder ZIP-filen `source.zip` fra revisjonen som ble brukt i jobben. Nedlasting av revisjonen krever også `render:project:read`. For utkast viser `omitted` årsaken `unsaved_draft` og hvordan du henter filene. Hvis versjonen fortsatt er gjeldende, kan du lagre den som en revisjon og laste den ned.
- **Kjør hele jobben på nytt.** `jobs retry` legger en ny jobb i kø med inndataene, hovedfilen, motoren og utdataene fra den avsluttede jobben. Inndataene må fortsatt være lagret, og den aktive renderingsnøkkelen for jobben (også en etterfølger etter rotasjon) må ha tillatelsen `render:create`. Gjentar du samme jobb-ID og `--idempotency-key` innen 24 timer, får du tilbake den samme nye jobben. Nøkler består av 16–200 ASCII-bokstaver, sifre, `.`, `_`, `:` eller `-` og begynner med en bokstav eller et siffer. Utelater du nøkkelen, lager CLI-en en og viser den i feilen hvis innsendingen ikke kan bekreftes. Med `--json` inneholder resultatet `jobId`, `retryOfJobId` og gjeldende `status`. Avslutningskode `0` betyr godtatt eller vellykket gjentakelse, `1` en CLI- eller API-feil og `130` Ctrl+C under innsendingen. Bruk `jobs get` med den nye ID-en for å se om jobben er ferdig.
- **Tidsgrense.** Opplasting, rendering og nedlasting har en samlet grense på 30 minutter. Serveren kan fortsette å behandle en godtatt jobb etterpå. Fortsett med samme jobb-ID via `jobs get` eller `jobs download`.
- **Hent flere PNG-forhåndsvisninger.** Først genereres bare den første siden. Vanlig nedlasting henter eksisterende PNG-filer. Bruk for eksempel `--preview-page 2 5` for å generere disse sidene, kontrollere størrelse og SHA-256 og lagre dem. PDF-filen kompileres ikke om, og lagringstiden forlenges ikke.
- **Hent PDF tidlig og prøv SVG på nytt.** For jobber med PDF og SVG bruker du `--pdf-only` for å hente PDF-filen uten å vente på SVG. Hvis bare SVG mislykkes, beholdes PDF-filen, og resultatet er delvis vellykket. `retry-svg` gjentar bare uthentingen. Høyst 8 forsøk medregnet det første er tillatt, uten forlenget lagringstid. Opprett en ny jobb hvis kjøremiljøet er endret. Se [Hent ferdig PDF og prøv SVG på nytt](/no/docs/api/#pdfの先行公開とsvgの再試行).
- **Nye forsøk ved nettverksproblemer.** Forbigående feil under statuskontroll fører til nytt forsøk. Autentiserings- og rettighetsfeil returneres straks. Serveren kan fortsette selv om CLI slutter å vente. Kontroller samme `<jobId>` før du oppretter en ny jobb. Se [Ventetid og nye forsøk i CLI](/no/docs/reference/#cliの待機と再試行).

## Utdatafiler {#成果物}

For å laste ned PDF tidlig, velge PNG-sider eller prøve SVG igjen, se [Hent PDF, PNG og SVG](/no/docs/outputs/).

| Sti | Innhold |
| --- | --- |
| `.render/result.pdf` | PDF fra vellykket kompilering |
| `.render/compile.log` | LaTeX-kompileringslogg |
| `.render/errors.json` | Feil og advarsler fra alle kjøringer. Tidligere advarsler telles separat. |
| `.render/job.json` | Jobbens sluttstatus |
| `.render/previews/page-N.png` | Forhåndsvisninger av høyst 100 sider |
| `.render/svg/manifest.json` | Kobling mellom SVG, kildeposisjoner og PDF-koordinater |
| `.render/svg/objects/*.svg` | Separat SVG for hvert matematisk uttrykk eller hver TikZ-figur |

## JSON-utdata {#json出力}

Legg til `--json` i en hvilken som helst kommando for å skrive ett JSON-objekt til standard utdata uten fremdriftsmeldinger. Det inneholder samme `client-core`-resultat som den vanlige visningen, uten API-nøkler eller kortlivede token.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Se [JSON-formatet for CLI](/no/docs/reference/#cliのjson形式) for skjemaene for vellykkede svar og feil samt avslutningskodene.

## Ekstra skrifter {#追加フォント}

Opplastede skrifter er private. Bare administratorer kan dele sine egne skrifter. Andre kan lese originalen via TeX. Del bare hvis videre distribusjon er tillatt.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Velg etter ID. Gjenta for flere. Ekstra skrifter krever LuaLaTeX eller XeLaTeX. Velg opptil 16 skrifter (64 MiB).

Regular og Bold i samme familie kan ha egne filer. Bruk unike filnavn og stilnavn. Vekt, helling eller bredde må være forskjellig. Velg en variabel skrift som den eneste i familien.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Vis og undersøk skrifter
- `render:fonts:write` — Last opp, deaktiver og slett skrifter
- `render:fonts:share` — Del med alle (kun administratorer)

- Kontroller nødvendige skrifter (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnose av kilde eller revisjon uten endringer — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Angi én prøve på 1–32 UTF-16-kodeenheter med `--diagnosis`. Bare frittstående tegn kontrolleres når én skriftvariant kan identifiseres i kjøremiljøet. Ukontrollerte tegn kan være støttet.
  - `tex_environment` — Be administratoren kontrollere TeX-pakker og språkstøtte, og prøv igjen.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Kun administratorer (`render:fonts:write` + `render:fonts:share`)
  - Eksporter skriftpakke — `fonts export pack.bin <id> [ids...]`
  - Importer skriftpakke — `fonts import pack.bin`
  - Kontroller skriftlageret — `fonts diagnose` → `plan`
  - Fjern utløpte opplastinger — `fonts diagnose --repair <plan>`

Sjekk at lisensen tillater bruk på serveren, innebygging og deling. Last opp én fil om gangen uten arkiv.

Bruk LuaLaTeX for variable skrifter. Fargeskrifter støttes ikke. `fonts show <id>` → `engines`.

## Revisjonslogg {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` viser feil, inkludert avslag og tidsavbrudd. JSON beholder hver hendelse og legger til `outcome`.

Med en eiernøkkel som gir lesetilgang til revisjonsloggen og systemstatusen, kan tekstutdata vise at datamengden økte under en mislykket sikkerhetskopiering.
