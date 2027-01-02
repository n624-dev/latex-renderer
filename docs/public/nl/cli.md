---
slug: cli
category: CLI
title: Converteren en resultaten downloaden met de CLI
description: Compileer TeX vanuit de terminal en download PDF's, logboeken en voorbeelden.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "c6b579482d5a"
translatedFrom: "97c9b3fde5e1"
---

Voer in de map met `main.tex` de opdracht `n624-latex main.tex` uit om de PDF in diezelfde map op te slaan. [Installeer bij het eerste gebruik de CLI](/nl/docs/client/) en stel de verbinding in.

Gebruik `n624-latex render --help` of `n624-latex admin --help` voor hulp in de taal van de terminal. Gebruik op de server `sudo n624-latex server config --help --format text`. De serverconfiguratie geeft standaard JSON terug. Voeg in scripts `--json` toe aan opdrachten voor documenten en beheer.

Voer in een terminal `n624-latex` zonder argumenten of `n624-latex menu` (`latex-render menu`) uit. Kies een nummer. Esc gaat één menu terug. Ctrl+C of het einde van de invoer sluit het menu. De verbinding wijzigt alleen voor deze sessie. Druk op Enter om verwijderen of vervangen te weigeren. Het menu blijft gesloten met `--json` of bij omgeleide invoer of uitvoer.

In de terminal kunt u de ID weglaten bij `n624-latex jobs download` en `n624-latex admin api-keys rotate`. Verplaats `>` met de pijltjestoetsen en druk op Enter of typ een nummer. Controleer de naam voordat u iets verwijdert of vervangt.

In de beheer-CLI toont `api-keys get` alle sleutels, `revoke` ook verlopen sleutels die nog niet zijn ingetrokken en `rotate` alleen actieve sleutels. Als de lijst en de details beide 403 teruggeven, controleer dan de ingevoerde ID voordat u de wijziging bevestigt. Controleer vóór goedkeuring van een aanmelding de naam, het e-mailadres en de aanbieder. Zonder identificatie van de aanvrager is goedkeuring onmogelijk. Controleer bij koppeling ook de naam en het e-mailadres van het bestaande account.

Voor goedkeuring of afwijzing vergelijkt de CLI de details van de gekozen aanvraag met de lijst. Controleer de aanmeldprovider en de ID bij die provider. Controleer of er een account wordt gemaakt of gekoppeld en welke rol het krijgt. Typ een kleine y om goed te keuren.

Kies een Project, revisie, Job of Source uit de lijst. **Meer** opent de volgende pagina. Filter de taken van het account op status, inclusief eenmalige taken. Voorbeelden van concepten zijn uitgesloten. Selecteer een Source om de bestanden te zien. Het laatst gekozen of gemaakte item staat bovenaan tot je van verbinding wisselt.

In het menu kun je ontbrekende bestanden toevoegen of doorgaan. Bij ontbrekende bestanden stopt `--check-files` vóór de upload. Herhaal `--add-file` voor elk vermeld pad. Alleen de te verzenden kopie verandert.

Controleer de verwijdering of integraties in het installatiemenu voordat je bevestigt. Verbindingen, sleutels en vaardigheden blijven standaard behouden.

Bij wijzigingen aan het concept of de vereisten toont en gebruikt het menu de huidige versie. Vergelijk bij een conflict beide kopieën en voeg ze samen voordat je het opnieuw probeert. Controleer na een render of proefrender de status en download de resultaten of bekijk de fout. Kies bij het opruimen revisies en controleer wat verdwijnt en wat blijft.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Authenticatie {#認証}

Open het instellingenscherm in een browser om de API-sleutel op te slaan.

```sh
n624-latex setup --gui
```

Kun je geen browser openen, bijvoorbeeld via SSH, voer de sleutel dan via **standaardinvoer** in zodat deze niet in de opdrachtargumenten staat. Voer in Bash of Zsh de eerste regel uit, plak de sleutel, druk op Enter en voer daarna de overige regels uit.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Op Windows kun je ook het [afgeschermde invoerveld van het installatieprogramma](/nl/docs/windows/#インストール) gebruiken.

Met de eerste opdracht controleer je of er een sleutel is opgeslagen. Met de tweede verwijder je deze.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` toont de gebruikte serveroorsprong en de bron van de inloggegevens: de naam van een opgeslagen profiel, de omgevingsvariabele `LATEX_RENDER_API_KEY` of geen bron. Met `--json` krijg je de velden `origin` en `credentialSource`.

- Als je geen verbinding uitdrukkelijk hebt gekozen, heeft `LATEX_RENDER_API_KEY` voorrang op de opgeslagen sleutel.
- `logout` verwijdert het geselecteerde profiel en toont het pad naar het oude bestand met aanmeldgegevens als dit nog bestaat (JSON: `legacyCredentialPath`). Bij succes is `removed` altijd true. `profileRemoved` en `legacyRemoved` geven aan wat er is verwijderd.
- `n624-latex auth logout --remove-legacy` verwijdert ook dit bestand, zelfs zonder profiel. Andere profielen behouden hun kopieën. De lokale MCP-server controleert de aanmeldgegevens bij elke aanroep. Lopende bewerkingen kunnen nog worden voltooid. Verwijder zo nodig apart de omgevingsvariabele of trek de sleutel in op de server.

### De server kiezen {#接続先サーバー}

Met **`n624-latex connection`** beheer je verbindingen via een menu in de terminal.

1. Voeg een verbinding toe met een naam, de HTTPS-URL van je server en een API-sleutel die door die server is uitgegeven. De sleutel wordt tijdens het invoeren niet getoond.
2. Heb je meerdere verbindingen, stel dan de meestgebruikte in als standaard.

`n624-latex main.tex` gebruikt de standaardverbinding. Met `n624-latex --profile work main.tex` kies je voor één opdracht een andere. Stel voor Local MCP `LATEX_RENDER_PROFILE=work` in de startomgeving in.

Kies **Import saved key** om een sleutel van een oudere versie te hergebruiken en bevestig de server waarbij die hoort. Gebruik voor automatisering `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Een opgeslagen sleutel wordt alleen met de bevestigde server gebruikt.

Geef de sleutel via standaardinvoer door om een server zonder vragen te registreren.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

In CI kun je `LATEX_RENDER_BASE_URL` en `LATEX_RENDER_API_KEY` samen instellen. Kies je uitdrukkelijk een verbinding, dan wordt de opgeslagen sleutel daarvan gebruikt.

## Instellingen en diagnostiek {#セットアップと診断}

Open met `n624-latex setup` de instellingen voor verbindingen en integraties. Lukt verbinden niet, controleer dan eerst de status met de volgende opdrachten. Wordt `n624-latex` niet gevonden, zie dan [Installatie en PATH](/nl/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` controleert de installatie en inloggegevens zonder ze te wijzigen en toont de waarde van de API-sleutel niet. Bij problemen is de afsluitcode `2`.

| Installatie | Bijwerken en herstellen |
| --- | --- |
| APT | [Werk bij met APT](/nl/docs/client/#apt-版の更新) of [installeer](/nl/docs/client/#状態確認と修復) beschadigde pakketten opnieuw. [Registreer Local MCP handmatig](/nl/docs/mcp/#local-mcpの登録). |
| Homebrew | [Werk bij met Homebrew](/nl/docs/client/#homebrew-版の更新) of [installeer](/nl/docs/client/#状態確認と修復) beschadigde pakketten opnieuw. Stel AI-integraties in met `n624-latex setup`. |
| Downloadbaar installatieprogramma | [Werk bij in de instellingen](/nl/docs/client/#配布インストーラー版の更新). Herstel beheerde integraties en starters met `n624-latex setup repair`. |

Volg voor verwijdering de [instructies voor je installatiemethode](/nl/docs/client/#アンインストール). Het instellingenscherm werkt lokaal en sluit wanneer de CLI wordt afgesloten.

## Renderen {#レンダリング}

### Een TeX-bestand rechtstreeks converteren {#tex-ファイルを直接変換する}

Geef het `.tex`-bestand in de projectmap op om de PDF te genereren. Je kunt via relatieve paden verwijzen naar afbeeldingen, bibliografieën en lokale `.sty`-bestanden.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Laat je `-o` weg, dan wordt in de map waarin je de opdracht uitvoerde een PDF met dezelfde basisnaam opgeslagen, bijvoorbeeld `main.pdf`.
- Als LaTeX een fout meldt, worden voor zover beschikbaar de bestandsnaam, regel en het taak-ID getoond. Mislukt de compilatie of download, dan blijft de laatste goed opgeslagen PDF behouden.

#### De LaTeX-engine kiezen {#latex-のエンジンを選ぶ}

Zet de naam van de engine vóór het bestand om XeLaTeX te gebruiken.

```sh
n624-latex xelatex main.tex
```

Geef je geen engine op, dan zoekt de CLI bovenaan het document naar `% !TeX program = xelatex` of
`% !TEX TS-program = xelatex`. Ontbreekt zo'n instructie, dan leest de CLI
`.n624-latex.json` in de hoofdmap van het project. Je kunt dit bestand
delen via Git om op andere computers dezelfde engine te gebruiken.

```json
{"engine":"xelatex"}
```

Zonder instelling wordt LuaLaTeX gebruikt. Voor pLaTeX en upLaTeX moet
de Japanse taalcollectie aanwezig zijn in de uitvoeringsomgeving op de server.

| Engine | Wat controleer je bij het overzetten van een document? |
| --- | --- |
| LuaLaTeX | Controleer de instellingen van documenten die `fontspec` of LuaTeX-ja gebruiken. |
| pdfLaTeX | Ondersteunt `fontspec` niet. Gebruik lettertype-instellingen voor pdfLaTeX. |
| XeLaTeX | Ondersteunt `fontspec`. Controleer op pakketten die alleen voor LuaTeX werken. |
| pLaTeX / upLaTeX | Gebruik een Japanse documentklasse voor de gekozen engine. Geef bij `jsarticle` in upLaTeX de klasseoptie `uplatex` op. |

Bibliografieverwerking hangt af van de pakketten en instellingen van het document. Voeg de `.bib`-bestanden en eigen `.bst`-bestanden toe. BibTeX-documenten gebruiken in pLaTeX en upLaTeX respectievelijk pBibTeX en upBibTeX. Zie de [renderomgeving](/app/environment/) voor de verificatie van PDF en SVG.

### Een ZIP converteren of meerdere uitvoerbestanden opvragen {#zip-複数の出力を指定する}

Gebruik het subcommando `render` om een ZIP te converteren of de hele uitvoerset met onder meer logboeken, voorbeelden en SVG's te downloaden.

Gebruik `--engine xelatex` bij `render` of `projects save`. De standaard is LuaLaTeX. `projects render` gebruikt de opgeslagen engine in de huidige omgeving. `jobs get` toont `runtimeDigest` en bij een wijziging ook `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Voorbeelden**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Het standaardpad is de huidige map en de standaardwaarde van `--entrypoint` is `main.tex`. De CLI bereidt invoer van maximaal 500 bestanden voor en wacht op voltooiing. Je kunt een relatief pad naar een `.tex` als invoerbestand opgeven. De server controleert of het pad veilig is en het bestand bestaat.
- Met `--svg` worden ook de buitenste wiskundige uitdrukkingen en TikZ-tekeningen op het hoogste niveau als afzonderlijke SVG's geëxtraheerd. Als er geen formules of diagrammen zijn om te extraheren, lukt de conversie en bevat de SVG-uitvoer alleen `manifest.json`.

### Invoer hergebruiken voor meerdere documenten {#同じ入力から複数の文書を作る-source-の再利用}

Bevat een map of ZIP meerdere hoofddocumenten, upload de invoer dan één keer met `source upload` en gebruik het ID opnieuw. Gebruik voor elke taak een andere uitvoermap (`--output`).

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Je kunt ook zien wanneer geüploade invoer verloopt, de bestanden bekijken en de originele ZIP of één bestand opslaan. Bestaat er al een bestand met die naam, dan stopt de opdracht zonder het te vervangen. Gebruik voor een revisie van een opgeslagen project `projects source`.

Zoek op een deel van het bestandspad, projectnaam of ID en aanmaakdatum (UTC). Je kunt filters combineren. Behoud de filters en gebruik `nextCursor` ook bij een lege pagina.

Geef in plaats van `--date` twee UTC-tijdstippen op. Het begin `--created-from` telt mee, het einde `--created-before` niet.

`skippedFileNameCount` — Elke pagina vermeldt hoeveel bronnen bij het zoeken op bestandsnaam zijn overgeslagen omdat de bestandslijst ontbrak.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Oude uitvoer opruimen, mappen uitsluiten en dubbele uploads
>
> - Gebruik een aparte uitvoermap. De client controleert de bestemming vóór het uploaden of indienen van de taak en opnieuw bij het opslaan. Hij kopieert de inhoud van andere bestanden en vervangt de hele map. De inodenummers veranderen, dus start de bestandsbewaking opnieuw. Bestanden met meerdere harde koppelingen worden geweigerd. Op POSIX-systemen krijgen de nieuwe mappen toegangsrechten 0700. De client herstelt de tijdstempels van bestanden als het bestandssysteem dit ondersteunt. Daarbij kan de nauwkeurigheid afnemen.
> - **Oude uitvoer opruimen.** Als je de resultaten van dezelfde taak opnieuw downloadt, blijven lokale bestanden behouden die de server niet meer vermeldt. Als de bewaartermijn voor alle resultaten van een geslaagde taak is verstreken, stopt de opdracht met afsluitcode `1` en blijven de bestanden ongewijzigd. Bij een andere taak verwijdert de CLI alleen gegenereerde bestanden die in het vorige bestand `job.json` staan en in het nieuwe resultaat ontbreken.
> - **Bestemming controleren.** Paden met symbolische koppelingen worden geweigerd. Op POSIX worden ook eigendom en schrijfrechten voor de groep en anderen gecontroleerd. Windows slaat de controle op POSIX-modusbits over.
> - **Uitvoermap uitsluiten.** Wijst `--output` naar een submap van het project, dan wordt uitsluitend die map uitgesloten van de volgende ZIP. Mappen met vergelijkbare namen blijven inbegrepen. De projecthoofdmap kan geen bestemming zijn.
> - **Dubbele uploads.** Heeft de server een geldige ZIP van dezelfde eigenaar met dezelfde SHA-256, dan geeft hij `uploadRequired: false` terug en slaat de overdracht over. Alleen deze eigenaar kan het invoer-ID voor latere taken gebruiken.

## Opgeslagen projecten en revisies {#保存projectと改訂}

Met de CLI beheer en hercompileer je projecten en revisies op de server. De webapp, API, MCP en andere sleutels van dezelfde gebruiker delen deze projecten. Voor tijdelijke bewerkingen met `render` en `source upload` hoef je geen project op te slaan.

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

- **`create`** Blijft het antwoord uit, herhaal dan `projects create` binnen 24 uur met dezelfde naam en sleutel (`--idempotency-key`). Laat je de sleutel weg, dan maakt de CLI er een aan en toont die bij een verbindingsfout.
- **`save`** bereidt de map of ZIP als invoer voor en slaat een onveranderlijke revisie in het project op. Met `--svg` worden PDF en SVG de oorspronkelijke uitvoerformaten van de revisie.
- **`render`** maakt een taak vanuit een opgeslagen revisie. Alleen `--svg` overschrijft de uitvoerinstellingen. Gaat het antwoord op de aanvraag verloren, herhaal de opdracht dan binnen 24 uur met dezelfde opties en de `--idempotency-key` uit de foutmelding. Gebruik een nieuwe sleutel voor een nieuwe taak.
- **`list`, `get` en `jobs`** accepteren `--cursor` om de volgende pagina op te halen.
- **`delete`** verbergt het project in de lijst. Bestaande taken worden niet onmiddellijk verwijderd. Na verwijdering kun je de ZIP-bestanden met bronbestanden van versies niet meer downloaden. Sla de benodigde bestanden eerst op.

### Gedeeld concept {#cli-draft}

Gebruik de versie uit `show`. Download de UTF-8-tekst naar een nieuw bestand, bewerk het en verstuur elk conceptpad met het lokale bestand. Gebruik de ontvangen versie voor een voorbeeld of om op te slaan. Download bij een conflict een aparte kopie en voeg de wijzigingen eerst samen.

`draft show` — Stel `--page-size` (1–50) in om de bestanden van het concept per pagina te bekijken. Geef `nextCursor` door als `--cursor` tot `nextCursor` gelijk is aan `null`. Negeer bij `DRAFT_VERSION_CONFLICT` de eerdere pagina’s en begin opnieuw zonder `--cursor`.

`draft put` — Maximaal 100 bestanden per bewerking, 1 MiB per bestand en 4 MiB in totaal.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Documentvereisten {#cli-requirements}

Geef voor `edit` de hele array `conditions.entries` en de versie op (0 indien afwezig). Geef voor `check` een verzoek om de omgeving te controleren.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Functies, pakketten en lettertypen van de renderer {#cli-renderer}

Resultaten met `not_checked` zijn niet geverifieerd. Bij het zoeken naar pakketten kunt u ook namen van distributies en hulpbestanden vinden.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Bewaarinstellingen wijzigen {#project-output-retention}

`cleanup` — Onbeschermde resultaten verwijderen. Bevestig elke pagina binnen 15 minuten. Beschermde resultaten blijven behouden. De overige zijn direct niet meer beschikbaar. Er komt later ruimte vrij bij het opschonen.

`hours` bepaalt de termijn voor nieuwe taken. `inherit` herstelt de huidige standaard. Controleer bij `target` eerst `plan.job` voordat je een taak wijzigt. Een kortere termijn kan direct verlopen.

[Bewaarinstellingen van projectresultaten tonen](/nl/docs/projects/#project-output-retention). Controleer en leg de gevolgen uit. Herhaal pas na bevestiging met `--plan-hash`. Na vrijgave kunnen resultaten direct verlopen. `release-all` heft alle extra bescherming op. De definitieve versie blijft beschermd. Activeer `individual` vóór `pin`. Je kunt `release` in elke modus gebruiken.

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

### Definitieve projectversie {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Definitieve projectversie](/nl/docs/projects/#project-final-version)

### Opslag controleren en revisies opschonen {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

Laat in de terminal `--plan-hash` weg bij `cleanup` of `set-retention`. Controleer het nieuwe plan en typ y om het toe te passen. Geef bij `--plan-hash` de ID’s van het project en alle doelen op. Kies in het menu een opruimactie uit deze sessie. Geef anders de oorspronkelijke `planHash` op.

- **`storage`** toont de grootte van bronnen, uitvoer en reserveringen, de revisies, concepten en taken die elke bron gebruiken en de limiet van je account. Het werkelijke schijfgebruik wordt niet gemeten.
- **`plan-cleanup`** controleert de gekozen revisies alleen en verwijdert niets. Een revisie met lege `reasons` kan worden verwijderd. `estimatedSourceBytes` is de ruimte die later kan vrijkomen. `sharedSourceBytes` blijft in gebruik omdat andere revisies, concepten of taken dezelfde bronnen gebruiken.
- **Revisies die blijven.** De nieuwste en de overgenomen revisie, revisies die met `protect` zijn beschermd, revisies met een vastgelegde PDF-controle, de beginrevisie van een concept en revisies die nog aan de taakgeschiedenis zijn gekoppeld, kunnen niet worden verwijderd.
- **`cleanup`** heeft dezelfde revisies als het plan en de bijbehorende `planHash` nodig. Zijn verwijzingen of bescherming intussen gewijzigd, dan wordt niets verwijderd en verschijnen de redenen. De ruimte komt vrij na de bewaartermijn en de back-upbescherming. `cleanup-status` toont het resultaat 24 uur lang.
- **Rechten.** Controleren en plannen vereisen `render:project:read`, `cleanup` vereist `render:project:delete` en bescherming wijzigen vereist `render:create`.

## Taken beheren {#ジョブ操作}

In het menu Jobs kunt u de productiegegevens bekijken. Laat bij het vergelijken van pdf’s een SHA-256-veld leeg om de waarde uit het manifest te lezen. De opdracht vereist beide hashes.

`jobs list` vereist `render:read:own`. Gebruik `--cursor <nextCursor>` voor de volgende pagina. Kies voor `--page-size` een waarde van 1 tot 100 (standaard 50).

Na automatisch opschonen blijven taken in de geschiedenis staan tot de bewaartermijn van de vermelding verstrijkt. Als `status` en `detailAccess` beide `expired` zijn, zijn de details niet meer beschikbaar.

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Bekijk invoer, omstandigheden en metingen per fase. Stel `--limit` in en geef `page.nextOffset` als `--offset` door voor de volgende pagina. Met `render:pdf:inspect` kun je ook opgeslagen qpdf-meldingen lezen. De pdf kan soms nog worden geopend als de structuurcontrole mislukt. Voer na `projects render` of `jobs retry` via dezelfde verbinding `jobs manifest <jobId>` uit met het ontvangen taak-ID. `fontEvidence.pinned` toont de vastgezette versies en ID’s. Als de server deze gegevens bij acceptatie terugstuurt, verschijnen ze automatisch op stderr in de terminal of in het menuresultaat, zonder extra verzoek. De selectie bewijst geen gebruik in de PDF.
  - **Controle van de PDF-structuur**
    - `passed` — Geslaagd
    - `failed` — Mislukt
    - `requires_review` — Controle nodig
    - `not_checked` — De PDF-structuur kon niet worden gecontroleerd. Vóór versie 8 kon een leesfout als een mislukte controle worden weergegeven. Vraag een nieuw rapport aan.
- `jobs compare` (`render:pdf:inspect`) — Vraag eerst voor elke PDF een inspectie aan en wacht op beide rapporten. Vergelijk beide rapporten met de taak-ID’s en de SHA-256 van de PDF’s. Controleer metadata, tekst en pagina-afbeeldingen apart. Een hash alleen garandeert geen reproduceerbaarheid. PDF en SVG kunnen verschillen.
  Namen, insluiting en deelverzamelingen van PDF-lettertypen worden apart vergeleken van de geregistreerde versies die per taak zijn vastgezet. Er start geen nieuwe inspectie. Ontbrekende of onvolledige gegevens worden overgeslagen.

- **Downloaden en wachten.** Deze opdrachten gebruiken de API-sleutel om een kortlevend token te vernieuwen. `jobs download` wacht tot de taak klaar is voordat de opgeslagen set wordt vervangen. Bij een fout of onderbreking tijdens het wachten blijft de vorige set behouden. `delete` geldt alleen voor voltooide taken.
- **Ook de invoer opslaan.** `jobs download --include-source` slaat de originele ZIP van de invoer als `<sourceId>.zip` op bij de resultaten. Is de invoer niet beschikbaar, dan meldt de opdracht de reden en slaat niets op.
- **`--bundle`** — Het origineel en de resultaten in één ZIP opslaan. `manifest.json` vermeldt de taak, de engine, de tijden, de productiegegevens, de bestandsgroottes, de SHA-256-hashes en waarom bestanden ontbreken. `source.zip` blijft ongewijzigd.
  Voor opgeslagen projecten bevat de ZIP het bestand `source.zip` van de revisie die voor de taak is gebruikt. Voor het downloaden van die revisie is ook `render:project:read` nodig. Bij concepten vermeldt `omitted` de reden `unsaved_draft` en de stappen om de bestanden op te halen. Als die versie nog actueel is, sla je deze op als revisie en download je die.
- **De hele taak opnieuw uitvoeren.** `jobs retry` plaatst een nieuwe taak in de wachtrij met de invoer, het hoofdbestand, de engine en de uitvoer van de voltooide taak. Daarvoor moet de invoer nog bewaard zijn en moet de actieve rendersleutel van de taak (ook een opvolger na rotatie) de machtiging `render:create` hebben. Herhaal je binnen 24 uur dezelfde taak-ID en `--idempotency-key`, dan krijg je dezelfde nieuwe taak terug. Sleutels bestaan uit 16–200 ASCII-letters, cijfers, `.`, `_`, `:` of `-` en beginnen met een letter of cijfer. Laat je de sleutel weg, dan maakt de CLI er een en toont die in de foutmelding als de aanvraag niet kan worden bevestigd. Met `--json` bevat het resultaat `jobId`, `retryOfJobId` en de huidige `status`. Afsluitcode `0` betekent acceptatie of een geslaagde herhaling, `1` een CLI- of API-fout en `130` Ctrl+C tijdens het indienen. Controleer met `jobs get` en de nieuwe ID of de taak klaar is.
- **Tijdslimiet.** Uploaden, renderen en downloaden hebben samen een limiet van 30 minuten. De server kan een geaccepteerde taak daarna blijven verwerken. Ga met dezelfde taak-ID verder via `jobs get` of `jobs download`.
- **Meer PNG-voorbeelden downloaden.** In eerste instantie wordt alleen de eerste pagina gemaakt. Een normale download haalt de bestaande PNG's op. Gebruik bijvoorbeeld `--preview-page 2 5` om die pagina's te genereren, hun grootte en SHA-256 te controleren en ze op te slaan. De PDF wordt niet opnieuw gecompileerd en de bewaartermijn blijft gelijk.
- **PDF eerder downloaden en SVG opnieuw proberen.** Voor een taak met PDF en SVG gebruik je `--pdf-only` om de PDF te downloaden zonder op SVG te wachten. Mislukt alleen SVG, dan blijft de PDF behouden en is het resultaat gedeeltelijk geslaagd. `retry-svg` herhaalt alleen de extractie. Er zijn maximaal 8 pogingen inclusief de eerste, zonder verlenging van de bewaartermijn. Maak een nieuwe taak als de uitvoeringsomgeving veranderd is. Zie [De definitieve PDF downloaden en SVG opnieuw proberen](/nl/docs/api/#pdfの先行公開とsvgの再試行).
- **Opnieuw proberen bij netwerkproblemen.** Tijdelijke fouten bij het opvragen van de status leiden tot een nieuwe poging. Authenticatie- en rechtenfouten worden direct teruggegeven. De server kan doorwerken nadat de CLI is gestopt met wachten. Controleer hetzelfde `<jobId>` voordat je een nieuwe taak maakt. Zie [Wachttijden en nieuwe pogingen in de CLI](/nl/docs/reference/#cliの待機と再試行).

## Uitvoerbestanden {#成果物}

Zie [PDF, PNG en SVG downloaden](/nl/docs/outputs/) voor vroegtijdige PDF-downloads, specifieke PNG-pagina's en het herhalen van SVG-extractie.

| Pad | Inhoud |
| --- | --- |
| `.render/result.pdf` | Succesvol gegenereerde PDF |
| `.render/compile.log` | LaTeX-compilatielogboek |
| `.render/errors.json` | Fouten en waarschuwingen uit alle rondes. Eerdere waarschuwingen worden apart geteld. |
| `.render/job.json` | Eindstatus van de taak |
| `.render/previews/page-N.png` | Voorbeelden van maximaal 100 pagina's |
| `.render/svg/manifest.json` | Koppeling van SVG's aan bronposities en PDF-coördinaten |
| `.render/svg/objects/*.svg` | Afzonderlijke SVG voor elke wiskundige uitdrukking of TikZ-tekening |

## JSON-uitvoer {#json出力}

Voeg `--json` toe aan een opdracht om één JSON-object zonder voortgangsberichten naar standaarduitvoer te schrijven. Dit gebruikt hetzelfde `client-core`-resultaat als de normale weergave en bevat geen API-sleutels of kortlevende tokens.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Zie het [JSON-formaat van de CLI](/nl/docs/reference/#cliのjson形式) voor succes- en foutschema's en afsluitcodes.

## Extra lettertypen {#追加フォント}

Uploads zijn privé. Alleen beheerders kunnen hun eigen lettertypen delen. Anderen kunnen het origineel via TeX lezen. Deel alleen als herdistributie is toegestaan.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Kies op ID. Herhaal voor meer lettertypen. Extra lettertypen vereisen LuaLaTeX of XeLaTeX. Kies maximaal 16 lettertypen (64 MiB).

Gebruik gerust aparte bestanden voor Regular en Bold van één familie. Kies unieke bestandsnamen en stijlnamen. Gewicht, helling of breedte moet verschillen. Kies een variabel lettertype als enige uit zijn familie.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Lettertypen weergeven en bekijken
- `render:fonts:write` — Lettertypen uploaden, uitschakelen en verwijderen
- `render:fonts:share` — Delen met iedereen (alleen beheerders)

- Vereiste lettertypen controleren (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Bron of revisie onderzoeken zonder wijzigingen — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Geef met `--diagnosis` één voorbeeld van 1–32 UTF-16-code-eenheden op. Alleen losse tekens worden gecontroleerd als de Runtime één lettertypevariant herkent. Ongecontroleerde tekens kunnen beschikbaar zijn.
  - `tex_environment` — Vraag de beheerder de TeX-pakketten en taalondersteuning te controleren en probeer het opnieuw.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Alleen beheerders (`render:fonts:write` + `render:fonts:share`)
  - Lettertypepakket exporteren — `fonts export pack.bin <id> [ids...]`
  - Lettertypepakket importeren — `fonts import pack.bin`
  - Lettertypeopslag controleren — `fonts diagnose` → `plan`
  - Verlopen uploads opruimen — `fonts diagnose --repair <plan>`

Controleer of de licentie servergebruik, insluiten en delen toestaat. Upload één bestand tegelijk, zonder archief.

Gebruik LuaLaTeX voor variabele lettertypen. Kleurenlettertypen worden niet ondersteund. `fonts show <id>` → `engines`.

## Auditlogboek {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` toont fouten, inclusief weigeringen en time-outs. JSON behoudt elke gebeurtenis en voegt het veld `outcome` toe.

Met een eigenaarssleutel die het auditlogboek en de systeemstatus kan lezen, kan de tekstuitvoer aangeven dat de hoeveelheid gegevens tijdens een mislukte back-up toenam.
