---
slug: api
category: API
title: Offentligt API
description: Send et ZIP-arkiv via HTTP, kontroller konverteringens status, og hent PDF-filen.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "455585a09d5a"
translatedFrom: "ce91cc588729"
---

## Arbejdsgang {#利用の流れ}

Klargør en API-nøgle til rendering (`lrk_...`) og et [understøttet ZIP-arkiv](/da/docs/projects/#構成). Du kan prøve hele forløbet med [curl-eksemplet](#curlの例).

1. **Reservér input.** Beregn ZIP-arkivets størrelse i byte og dets SHA-256. Reservér sættet af kildefiler (Source) med `POST /api/v1/source-tickets`.
2. **Upload ZIP-arkivet.** Kun hvis `uploadRequired` er `true`, skal du bruge den returnerede URL og det kortlivede `uploadTicket` til at sende ZIP-arkivet med `PUT`. Et identisk, gyldigt ZIP-arkiv fra samme bruger genbruges.
3. **Opret jobbet.** Brug det klargjorte `sourceId` og hoveddokumentets relative sti (`entrypoint`) i `POST /api/v1/render-tickets`. Til én konvertering kan du også bruge den [tidligere arbejdsgang](#ジョブ作成), der samler trin 1 til 3.
4. **Kontroller status og hent.** Brug det kortlivede `jobTicket` til regelmæssigt at forespørge `GET /api/v1/jobs/{jobId}` og hente PDF og øvrige filer efter afslutning.

OpenAPI-definitionerne dækker [reservation og oprettelse af job (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) samt [upload og download af resultater (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Godkendelse og adgangsomfang {#認証とスコープ}

Send alle loginoplysninger i HTTP-headeren `Authorization: Bearer <TOKEN>`.

- **API-nøgle (`lrk_...`).** Bruges til at reservere input, oprette job, arbejde med projekter, genudstede jobtokens (`job-tickets`) og forsøge SVG igen.
  - `render:create` giver adgang til at oprette job, oprette, omdøbe og slette projekter, gemme versioner og indstille beskyttelse af versioner.
  - `render:read:own` giver adgang til at forny kortlivede tokens til egne job og læse projekter og historik.
  - `render:project:read` — Læs filer, forskelle og Source-ZIP-filer i gemte versioner, se projektets lagerforbrug, og planlæg oprydning af versioner. Vælg den udtrykkeligt, når nøglen udstedes.
  - `render:project:state:read` — Læs dokumentbetingelser, den godkendte version og registrerede PDF-gennemgange.
  - `render:project:state:write` — Ændr dokumentbetingelser, godkend en version, og registrer en PDF-gennemgang.
  - `render:project:delete` — Udfør oprydning af gemte versioner.
  - `render:draft:read` — Læs den delte kladdes metadata og filer.
  - `render:draft:write` — Åbn, rediger og gem delte kladder.
  - `render:pdf:inspect` — Anmod om og læs PDF-kontroller for job, der ejes af nøglen.
  - `render:fonts:prepare` — Local MCP må kun hente og registrere nøgleejerens private skrifttyper. Uden dette valg vises værktøjet ikke på listen. Værktøjet kræver også `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Eksisterende nøgler får ikke tilladelsen ved nøgleskift, opdatering eller genoprettelse af forbindelsen. [Ændrede tilladelser siden v1.12.2 Stable](/da/docs/updates/#permission-changes)
- **Kortlivede tokens (`uploadTicket` og `jobTicket`).** Bruges til at uploade ZIP, kontrollere status, annullere, hente filer eller slette et job. For at annullere eller slette med en fornyet billet skal nøglen også have `render:create`.

Vælg udtrykkeligt rettighederne til at læse eller ændre dokumenttilstand og udføre oprydning af versioner, når nøglen udstedes.

> [!WARNING]
> Hold API-nøglen, `uploadTicket` og `jobTicket` ude af logfiler, URL-forespørgselsstrenge og input-ZIP'er.

Når en API-nøgle roteres i administrationen, kan den nye nøgle for eksisterende job forny tokens, hente oprettelsessvaret igen med samme `Idempotency-Key` og gentage SVG-udtrækning. Den gamle nøgle og dens tokens ophører straks med at virke. Job i kø kan fortsætte, hvis den nye nøgle har tilladelse til rendering. Dette gælder rotationer, der er udført efter opgraderingen.

Nøgler, der er udstedt uafhængigt, får `404` ved disse handlinger, også når de hører til samme servicekonto. Tilbagekald en nøgle, hvis den er kompromitteret. Brugeren deler input og gemte projekter på tværs af sine nøgler og kan oprette et nyt job ud fra et delt input. Hvis en post i historikken har `detailAccess: "different_connection"`, skal du åbne detaljerne med den forbindelse, der ejer jobbet.

## API-endepunkter {#apiエンドポイント}

| Metode | Sti | Formål |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Jobhistorik (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Kontrollér, om gatewayen svarer. Kræver ikke godkendelse. HEAD returnerer intet indhold. |
| `GET` | `/api/v1/source-tickets` | Læs de aktuelle ZIP-grænser med en API-nøgle til rendering |
| `POST` | `/api/v1/source-tickets` | Reservér input, eller genbrug et ZIP-arkiv fra samme bruger |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Upload og verificer input-ZIP |
| `GET` | `/api/v1/sources/downloads/list` | Vis input til enkeltstående konverteringer, nyeste først (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Hent status, udløbstid og filliste for input til en enkeltstående konvertering |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Hent den oprindelige ZIP-fil for input til en enkeltstående konvertering |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Hent en fils oprindelige bytes ved hjælp af `path` |
| `POST` | `/api/v1/render-tickets` | Opret et job fra input, prøv SVG igen, eller reservér upload til ét job |
| `POST` | `/api/v1/job-tickets/{jobId}` | Genudsted et `jobTicket` til et eget job |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Hent resultaterne fra et afsluttet job som én ZIP-fil (med input ved `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Upload ZIP direkte i det tidligere forløb for ét job |
| `GET` | `/api/v1/jobs/{jobId}` | Hent jobbets status og fejl |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Annuller et job i kø eller under kørsel |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Hent PDF, logfiler, strukturerede fejl eller SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Hent en forhåndsvisning `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Markér et afsluttet job til sletning |
| `GET` / `POST` | `/api/v1/projects` | Vis eller opret gemte projekter |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Læs detaljer og versioner, omdøb eller slet projektet (skjul posten) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Hent den delte kladdes metadata og filliste |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Læs tekst fra den angivne kladdeversion |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Åbn en delt kladde |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Anvend et sæt ændringer på den nøjagtige kladdeversion |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Generér eller genbrug en PDF-forhåndsvisning af den angivne version |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Gem en kladde som en uforanderlig version |

### Miljø, skrifttyper og diagnosticering {#api-environment}

Resultater mærket `not_checked` er ikke bekræftet. Pakkesøgning kan også finde distributionsnavne og hjælpefiler.

| Metode | Sti | Formål |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Læs renderingsmiljøet og grænserne |
| `GET` | `/api/v1/environment/profiles` | Læs forfatterprofiler og deres verificeringsstatus |
| `POST` | `/api/v1/environment/packages/check` | Kontrollér, om de angivne pakker er installeret |
| `GET` | `/api/v1/environment/packages/search` | Søg efter pakkenavne |
| `GET` | `/api/v1/fonts` | Vis skrifttyper (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Kontrollér nødvendige skrifttyper (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importér skrifttypepakke (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Eksportér skrifttypepakke (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Kontrollér skrifttypelager (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Upload skrifttype (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Vis skrifttypedetaljer (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Del med alle (kun administratorer) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Deaktiver skrifttype (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Slet skrifttype (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Kontrollér, om de angivne skrifttyper er installeret |
| `GET` | `/api/v1/environment/fonts/search` | Søg efter skrifttypenavne |
| `POST` | `/api/v1/environment/requirements/check` | Sammenlign dokumentets krav med Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Sæt et lille prøvedokument i kø, eller læs resultatet |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Sæt et nyt job i kø med et afsluttet jobs bevarede input og indstillinger |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Læs et udsnit af diagnostikken |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Læs loggen efter byteposition eller linjenummer |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Læs id’erne for jobbets input, Runtime og output |
| `POST` | `/api/v1/pdf-inspections/compare` | Sammenlign kontrolresultaterne for to PDF-filer |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Læs eller anmod om kontrol af den angivne PDF |

Brug `Prefer: render-production-v1` for at få oplysninger om kørslen eller `Prefer: render-production-v2` for også at få oplysninger om skrifttyper. Ældre servere kan ignorere et valg, de ikke understøtter, og returnere HTTP 200. Hvis v2 mangler `production` i manifestet eller `executionComparison` i PDF-sammenligningen, skal du gentage den pågældende forespørgsel med v1.

`fontEvidence` / `fontDiff` — Skriftnavne, integrering og delmængder i PDF-filen sammenlignes adskilt fra de registrerede versioner, der er låst for hvert job. Der startes ingen ny kontrol. Manglende eller ufuldstændige oplysninger springes over.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Se input, betingelser og målinger for hvert trin. Angiv `limit`, og brug `page.nextOffset` som `offset` på næste side. (`Prefer: render-production-v5`) Med `render:pdf:inspect` kan du også læse gemte beskeder fra qpdf. PDF-filen kan muligvis åbnes, selv om strukturkontrollen mislykkes.
  - **Kontrol af PDF-struktur**
    - `passed` — Godkendt
    - `failed` — Ikke godkendt
    - `requires_review` — Kræver gennemgang
    - `not_checked` — PDF-strukturen kunne ikke kontrolleres. Før version 8 kunne en læsefejl blive vist som en underkendt kontrol. Bed om en ny rapport.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Rapporten viser op til seks linjer fra qpdf og angiver, om noget er udeladt. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Bestil først et eftersyn af hver PDF, og vent på begge rapporter. Sammenlign rapporterne med job-id og PDF-filens SHA-256. Tjek metadata, tekst og sidebilleder hver for sig. En hashværdi alene garanterer ikke, at resultatet kan genskabes. PDF og SVG kan være forskellige.

### Versioner og lagerplads {#api-revisions}

| Metode | Sti | Formål |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Gem klargjort input som en uforanderlig version |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Hent jobhistorikken for en version |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Vis filerne i en gemt version, eller læs tekst ved at angive `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Sammenlign én fil i to gemte versioner af samme projekt. Fortsæt med `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Konvertér en version igen |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Læs betingelser, godkendelse og eventuelt versionernes ændringshistorik |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Erstat betingelserne ved den forventede version |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Angiv eller ryd den godkendte version |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Vis hvordan projektresultater gemmes](/da/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Slet ubeskyttede resultater (`plan.cleanup`). Gennemgå og forklar følgerne. Gentag først med `planHash` efter bekræftelse. Resultater kan udløbe straks efter frigivelse. `release-all` fjerner al ekstra beskyttelse. Den endelige version er stadig beskyttet. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Slutversion af et projekt](/da/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Slutversion af et projekt](/da/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Vis eller registrer PDF-gennemgange for projektet |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Læs projektets lagerforbrug, Source-referencer, som ejeren kan se, og kontoens kvote |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Angiv eller fjern udtrykkelig beskyttelse af en gemt version |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planlæg oprydning af udvalgte gemte versioner |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Udfør oprydning med den aktuelle planhash. Gentag samme valg og hash inden for 24 timer for at få det oprindelige resultat igen. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Angiv `planHash` som forespørgselsparameter for inden for 24 timer efter oprydningen at se, hvilke versioner der blev fjernet. Et manglende eller udløbet resultat returnerer `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Hent den nøjagtige gemte Source-ZIP |

> [!DETAILS] Gemte projekter og vedligeholdelsestilstande
>
> - **Forhåndsvisning af delt kladde.** Send `version` med en API-nøgle, der har `render:create` og `render:draft:write`. Når tokenet for det returnerede `jobId` hentes, kan samme bruger læse forhåndsvisningens status og output. Tokens til delte forhåndsvisninger giver ikke adgang til at annullere eller slette.
> - Brug `cursor` og `pageSize` til lister. Send `sourceId`, `entrypoint`, `displayName` og `originalFilename` til `POST .../revisions` for at gemme en version. Handlingen genbruger en version i samme projekt uden forfatterprofil, når `sourceId`, `entrypoint`, `engine`, `outputs` og `fontIds` er ens. Rendering af en version (`POST .../render`) kræver en `Idempotency-Key` på 16–200 tegn. Udelades `outputs`, bruges de oprindelige indstillinger.
> - **Begrænsninger under vedligeholdelse**
>   - `reject-new-jobs` tillader visning, omdøbning og sletning af projekter, lagring af versioner og klargøring af input. Nye job afvises.
>   - `read-only` — Læsning er tilladt. Projektændringer og skrivning til kildefiler blokeres, også for tidligere reserverede uploads.
>   - `lockdown` (`503 LOCKDOWN`) — Nye anmodninger, visninger og downloads blokeres. Overførsler afbrydes. Igangværende job går tilbage i køen, indtil en administrator ophæver stoppet. Selv ved et kort stop kommer forhåndsvisninger, PDF-kontroller og dokumenttest tilbage i køen.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Angiv `pageSize` (1–50) for at læse kladdens filliste side for side. Send `nextCursor` som `cursor`, indtil `nextCursor` er `null`. Ved `DRAFT_VERSION_CONFLICT` skal du kassere de tidligere sider og starte forfra uden `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtrer kontoens job efter status, også engangsjob. Forhåndsvisninger af kladder er udeladt. Næste side — `status=failed&cursor=<nextCursor>`.

Efter automatisk oprydning bliver job i historikken, indtil posten udløber. Når både `status` og `detailAccess` er `expired`, er detaljerne ikke tilgængelige.

**`POST /api/v1/projects`** Headeren `Idempotency-Key` er valgfri. Send samme navn og nøgle igen inden for 24 timer for at hente projektets ID. Ændres `displayName`, returnerer serveren `409 IDEMPOTENCY_CONFLICT`. Hvis projektet er slettet, returnerer den `410 IDEMPOTENT_RESOURCE_GONE`.

## Hent input til en enkeltstående konvertering {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Søg efter en del af filstien, projektnavn eller ID og oprettelsesdato (UTC). Du kan kombinere filtrene. Behold filtrene og brug `nextCursor` selv på en tom side. `nextCursor` → `cursor`.

Angiv to UTC-tidspunkter i stedet for `date`. Starten `createdFrom` er med, men ikke slutningen `createdBefore`.

`skippedFileNameCount` — Hver side viser, hvor mange kilder der blev sprunget over ved søgning på filnavn, fordi fillisten manglede.

`retentionReason=project` — Gemmes, så længe et projekt bruger kilden. `retentionReason=job` — Gemmes, så længe et job bruger kilden.

`retention.state=none`, `retention.reasons=["revision"]` — Gemmes, så længe et projekt bruger kilden. `retention.reasons=["job"]` — Gemmes, så længe et job bruger kilden.

Brug en konverterings-API-nøgle med `render:read:own` og input-id'et fra en reservation, jobbets status eller resultatet af `create_source` (`source.id`) via en direkte Remote MCP-forbindelse. Klargjort input, som du ejer, og som må hentes som enkeltstående input, kan hentes, så længe det opbevares, også uden et job eller efter et mislykket job. Adgangen til download registreres ved oprettelsen. Brug projekt-API'et til input fra projektredigering eller -lagring.

`create_source` genbruger først matchende input, der kan hentes. Hvis det eneste match er ældre input af ukendt oprindelse, gemmes en kopi, der kan hentes, hvis ejerens lagerkvote tillader det. Ellers returneres det ældre input med det valgfrie felt `source.downloadUnavailableReason` sat til `"legacy_origin"`. Id'et virker stadig til konvertering, mens begge downloadruter returnerer `404 SOURCE_NOT_FOUND`.

Ved download af en enkelt fil skal du URL-kode hele den relative sti i ZIP-filen som værdien af forespørgselsparameteren `path`. Behold stavningen og brugen af store og små bogstaver. Begge ruter returnerer en vedhæftet fil med SHA-256 i `Content-Digest`, SHA-256 som en hexadecimal værdi i anførselstegn i `ETag` og størrelsen i byte i `X-Source-Download-Size`. ZIP-filen kan uploades igen.

`404` dækker ukendt eller utilgængeligt input og manglende filer. `409 SOURCE_NOT_READY` betyder, at uploaden ikke er fuldført. `410` skelner mellem `SOURCE_EXPIRED`, `SOURCE_DELETED` og `SOURCE_ARCHIVE_UNAVAILABLE` (arkivet mangler eller bestod ikke integritetskontrollen). `429 SOURCE_DOWNLOAD_LIMIT` betyder, at ejeren eller tjenesten har nået grænsen for samtidige downloads. Prøv igen, når en overførsel er færdig.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` returnerer resultaterne fra et afsluttet job og det oprindelige input (`source.zip`) i én ZIP-fil. Du skal bruge den API-nøgle til rendering, som ejer jobbet, med `render:read:own`. `jobTicket` er ikke nødvendig. Uden `includeSource` indeholder ZIP-filen kun resultaterne. Den omfatter resultater, der stadig er gemt; forhåndsvisninger og logge kan udløbe før PDF-filen. Alle filer kontrolleres, før overførslen starter, og hele anmodningen mislykkes, hvis en af dem ikke er tilgængelig. Et kørende job giver `409 JOB_NOT_FINISHED`, og resultater, der ikke er tilgængelige, giver `410 ARTIFACT_NOT_AVAILABLE`. Hvis forbindelsen afbrydes for tidligt, er ZIP-filen ufuldstændig. Kassér den, og prøv igen.

`manifest.json` viser job, motor, tidspunkter, produktionsdata, filstørrelser, SHA-256-værdier og årsager til manglende filer. `source.zip` er uændret.

For gemte projekter indeholder ZIP-filen `source.zip` fra den revision, der blev brugt til jobbet. Download af revisionen kræver også `render:project:read`. For kladder viser `omitted` årsagen `unsaved_draft` og hvordan du henter filerne. Hvis versionen stadig er aktuel, kan du gemme den som en revision og hente den.

## Opret et job {#ジョブ作成}

### Metode 1. Klargør genbrugeligt input, før du opretter jobbet (anbefalet) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reservér inputtet.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Ved gentagelse af `POST` for samme handling med samme gyldige `Idempotency-Key`**

Ændret størrelse eller SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Ved samme anmodning afhænger svaret af status for Source.

- Aktiv reservation med en brugbar nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Upload i gang → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-filen findes og har den registrerede størrelse → `200` (`uploadRequired: false`)
- `ready` — ZIP-filen mangler eller har en anden størrelse → `409 SOURCE_NOT_READY`. Reservér igen med en ny nøgle.

2. Upload kun ZIP-arkivet, hvis `uploadRequired: true`. Størrelse og SHA-256 skal stemme nøjagtigt med reservationen. Ved vellykket `PUT` returneres HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Opret jobbet med det klargjorte `sourceId`. Standardværdien for `entrypoint` er `main.tex` og for `outputs` er den `["pdf"]`. Det er ikke muligt kun at anmode om `["svg"]`. Hvis den ledige plads er under den indstillede grænse, returnerer nye jobanmodninger `503 STORAGE_PRESSURE`. Det gælder også konvertering af gemte versioner, nye kladdeforhåndsvisninger og gentagelse af kun SVG. Reservationer i det ældre forløb med ét job kontrollerer pladsen ved upload. Hvis en administrator har slået den automatiske begrænsning til, returnerer nye jobanmodninger `503 RESOURCE_SHORTAGE` under en lang ressourcemangel. Modtagne job og gentagne anmodninger med samme `Idempotency-Key` påvirkes ikke.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Svaret udelader `uploadTicket` og `uploadUrl`, da ZIP-arkivet allerede er tilgængeligt.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metode 2. Reservér og upload direkte til ét job {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Send ZIP-arkivet til den returnerede `uploadUrl` (`/api/v1/jobs/{jobId}/source`) med `uploadTicket` og metoden `PUT`. Et vellykket svar er HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Opbevaring af input og Idempotency-Key
>
> - **Forældreløst input og referencer.** Den seneste af den oprindelige frist (som standard 1 time, justerbar fra 5 minutter til 24 timer med `source_orphan_retention_minutes`) og en eventuel opbevaringsfrist fra en konvertering gælder. Når et enkeltstående job modtages, gemmes inputtets opbevaringstid (som standard 7 dage). Et senere enkeltstående job kan forlænge fristen for fælles input. Gemte versioner, input til kladder og ældre job uden en opbevaringsregel for input kan gøre inputtet tilgængeligt til genbrug efter fristen. Hvis fristen er udløbet, når den sidste af disse referencer forsvinder, bliver inputtet utilgængeligt og kan ryddes. En reference gør ikke en uafsluttet upload eller et input under sletning klar igen.
> - **Betydningen af `expiresAt`.** Når `uploadRequired` er `true`, angiver inputbilletten fristen for uploadreservationen (10 minutter). For klargjort input angiver billetten den gældende frist beskrevet ovenfor. Downloadoplysningerne på [inputsiden i webappen](/da/docs/web/#source-downloads) bruger samme frist. Her er `expiresAt` lig med `null`, hvis referencer gør det muligt at genbruge inputtet, eller hvis inputtet ikke kan hentes. En MCP-`sourceRef` gælder i højst 15 minutter og forlænger ikke opbevaringen.
> - Hvordan inputtet blev oprettet, afgør, om det kan hentes som enkeltstående input. Det gælder også ældre input, hvis enkeltstående oprindelse kunne fastslås. Ældre input af ukendt oprindelse kan stadig bruges til konvertering. Hent input til versioner via projekternes downloadruter.
> - **Håndtering af `Idempotency-Key`.** Ved genbrug af et identisk ZIP-arkiv registreres nøglen i 24 timer fra accept. Gentagen afsendelse forlænger ikke perioden. I perioden giver andet indhold `409`, udløbet oprindeligt input `410`, slettet input `404` og igangværende upload `409`. Efter 24 timer kan du genbruge nøglen uden at vente på periodisk oprydning. Det gendanner ikke det oprindelige input.

### Tidlig adgang til PDF og nye SVG-forsøg {#pdfの先行公開とsvgの再試行}

For webapp og CLI, se [Hent PDF, PNG og SVG](/da/docs/outputs/).

- **Tidlig adgang og `stages`.** I et PDF- og SVG-job kan verificeret PDF og forhåndsvisninger hentes, før SVG er færdig. Den overordnede `status` angiver resultatet for hele sættet. `stages.pdf` (med `sha256`) og `stages.svg` (med `attempt`) angiver status, afslutningstidspunkt og fejl for hver fase. Felterne udledes ikke for ældre job.
- **Prøv kun SVG igen.** Brug `POST /api/v1/render-tickets` med API-nøglegodkendelse (`jobTicket` accepteres ikke), indholdet `{"retrySvgJobId":"job_..."}` og en `Idempotency-Key`. Det oprindelige `jobTicket` returneres, og udtrækket gentages uden at genkompilere PDF eller forlænge opbevaringstiden. Højst 8 forsøg inklusive det første er tilladt, hvis input, PDF og kørselsmiljø stemmer overens. SVG-diagnostik findes i `svg/compile.log`, `svg/errors.json` og `svg/dependencies.json`.

> [!DETAILS] Koordinater og skema for svg/manifest.json (schemaVersion 2)
>
> SVG-filer gemmes som `svg/objects/math-NNNNNN.svg` eller `tikz-NNNNNN.svg` med `Content-Type: image/svg+xml` og `Content-Disposition: attachment`. Forkert antal objekter eller aktivt indhold (eksterne referencer, scripts eller hændelsesattributter) får hele jobbet til at fejle. `svg/manifest.json` beskriver tilknytningerne. Nye resultater bruger altid `schemaVersion: 2`, og version `1` kan stadig læses. Hvis intet udtrækkes, er `objects` et tomt array.
>
> - **Koordinater (`coordinateSystem`).** `id` og `page` begynder ved 1. Enheden er PDF-punkt (1/72 tomme), med nulpunkt øverst til venstre, x mod højre og y nedad.
> - **Kendt placering (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Ukendt placering (`placementStatus: "unknown"`).** Hvis SyncTeX f.eks. ikke kan skelne mellem flere udtryk på én linje, udelades `page`, `x` og `y` i stedet for at anslå koordinater. I så fald angiver `width` og `height` den udtrukne SVG-fils mål, ikke dens placering i PDF-filen. Kontroller `schemaVersion` og `placementStatus` før placering oven på PDF-filen.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Upload ZIP-arkivet {#zipアップロード}

Dette endepunkt uploader et ZIP-arkiv til et job reserveret i den tidligere arbejdsgang. Brug `PUT /api/v1/sources/{sourceId}/content` til separat klargjort input.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Jobstatusser {#ジョブ状態}

| Status | Betydning | Klientens handling |
| --- | --- | --- |
| `reserved` / `uploading` | Reserveret eller ved at uploade | Send ZIP inden udløb |
| `queued` / `validating` / `running` | I kø, validering eller kompilering | Vent mellem statusforespørgsler |
| `succeeded` | Gennemført | Hent PDF og de nødvendige filer |
| `failed` / `timeout` / `rejected` | Fejl, timeout eller afvisning | Kontroller fejlene |
| `canceled` | Annulleret | Opret om nødvendigt et nyt job |
| `deleting` / `deleted` / `expired` | Under sletning, slettet eller udløbet | Opret om nødvendigt et nyt job |

### Opbevaring og beskyttelse af igangværende downloads {#render-retention}

`retention.deadline`, `retention.reasons` — Frist og grunde til at gemme input eller resultat. Linket udløber separat. `none` = Ingen frist, `unknown` = Ukendt.

Efter automatisk oprydning af engangsresultater kan du køre jobbet igen, så længe Source og jobhistorikken er tilgængelige.

Resultater fra nye job udløber som standard efter 7 dage for engangsgengivelse og 30 dage for gengivelse af projektversioner. Fristen løber fra publiceringen af PDF'en eller fra afslutningen eller den seneste opdatering af jobbet. Efter udløb kan nye downloads ikke begynde, selvom filerne endnu ikke er ryddet. Det gælder for web, API, renderer og Remote MCP. Downloads, hentning af ZIP og MCP-læsninger, der begyndte i tide, fornyer kun en beskyttelse mod sletning under dataoverførslen. Den frigives ved afslutning eller afbrydelse af forbindelsen. Ved unormal afbrydelse udløber den 5 minutter efter seneste fornyelse. Mislykkes fornyelsen, standses overførslen uden at genaktivere udløbne filer.

Hvert nyt job gemmer opbevaringsindstillingerne ved modtagelsen. Ændringer gælder nye job. En [slutversion af et projekt](/da/docs/projects/#project-final-version) bevarer den valgte PDF og publicerede SVG-filer uden udløbsdato. Se [opbevaringsindstillingerne i administrationen](/da/docs/server-setup/#render-retention-controls). Særskilt beskyttelse bevares, når du ændrer den endelige version. Fjern begge beskyttelser, før du sletter et job eller projekt eller prøver SVG igen.

## Almindelige fejl {#共通エラー}

Angiv værdien af svarheaderen `X-Request-Id`, når du rapporterer en fejl. I standardfejl i JSON har `error.requestId` samme værdi. Brug headeren til MCP og OAuth.

HTTP-API’erne returnerer headeren både ved succes og ved fejl. De accepterer et id på 1–128 ASCII-tegn (bogstaver, cifre, `_`, `-`, `=`). Hvis id’et mangler, er ugyldigt eller følger et kendt format for adgangsoplysninger, genererer de et UUID. Headeren logges, så medtag aldrig adgangsoplysninger eller dokumentindhold. Den offentlige MCP-gateway tildeler altid et nyt UUID og sender det videre til Renderer ved godkendte HTTPS-kald.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-status | Betydning | Hvornår kan du prøve igen? |
| --- | --- | --- |
| `400` | Ugyldigt input, headere eller ZIP-indhold | Ret data før ny afsendelse |
| `401` / `403` | Ugyldigt eller udløbet token eller utilstrækkeligt omfang | Kontroller loginoplysninger og rettigheder |
| `404` / `410` | Job eller fil mangler, tilhører en anden nøgle, eller input er udløbet | Opret eventuelt et nyt job |
| `408` | `UPLOAD_TIMEOUT` | Prøv at uploade igen |
| `409` | Uforenelig tilstand eller konflikt med `Idempotency-Key` | Kontroller aktuel status |
| `429` / `503` | Frekvensgrænse, kapacitetsmangel, fuld kø eller vedligeholdelse | Vent før nyt forsøg |

## Eksempel med curl {#curlの例}

Dette komplette Bash-eksempel til Linux reserverer input, uploader `source.zip`, kontrollerer status hvert 2. sekund op til 60 gange og gemmer PDF-filen. Kør det i mappen med ZIP-arkivet. Du skal have `curl`, `jq`, `sha256sum` og `uuidgen`. Ved egen drift skal du ændre `base`.

> [!DETAILS] Upload en ZIP og hent PDF-filen
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

Er jobbet stadig i gang efter 60 forespørgsler, kan du bruge det viste `jobId` til at kontrollere samme job senere. Hvis `jobTicket` udløber, skal du kalde `POST /api/v1/job-tickets/{jobId}` med API-nøglen, der oprettede jobbet. De følgende eksempler dækker reservation og upload af ZIP.

## PowerShell {#powershell}

> [!DETAILS] PowerShell-eksempel
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] Eksempel i JavaScript / TypeScript
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python-eksempel
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Ekstra skrifttyper {#追加フォント}

Uploadede skrifttyper er private. Kun administratorer kan dele deres egne. Andre kan læse originalen via TeX. Del kun, hvis videredistribution er tilladt.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Send en TTF-, OTF-, TTC- eller OTC-fil på højst 32 MiB til `POST /api/v1/fonts` som `application/octet-stream`. Grænsen for `licenseText` er 64 KiB. Serveren registrerer det oprindelige `.otc`-navn og gemmer filen som `.ttc`. En navnekonflikt stopper hele importen. For alle formater sammenlignes de gemte filnavne uden forskel på store og små bogstaver.

Brug et ASCII-filnavn på højst 128 byte inklusive filtypenavnet.
Send en JSON-linje i UTF-8, LF og skrifttypens byte. Angiv den samlede størrelse i Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Brug `fontIds` ved gengivelse af en Source og lagring af en version. Ændringer og forhåndsvisning af kladden arver valget. MCP tillader ikke upload af skrifttyper. Ekstra skrifttyper kræver LuaLaTeX eller XeLaTeX. Vælg højst 16 skrifttyper (64 MiB). `"fontIds": ["font_…"]`

Når du prøver at gemme en kladde igen, er rækkefølgen i `fontIds` ligegyldig. Udelad feltet for at arve skrifttyperne, eller send `[]` for at rydde valget.

Regular og Bold i samme familie kan have hver sin fil. Brug entydige filnavne og stilnavne. Vægt, hældning eller bredde skal være forskellig. Vælg en variabel skrifttype som den eneste i sin familie.

Send `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` eller `{"projectId":"project_…","revisionId":"revision_…"}` til `POST /api/v1/fonts/check` for at kontrollere skrifttyper. Svaret indeholder `items`, `candidates`, `unavailable`, `truncated`.

Tilføj `"diagnosis":{"characters":"A字"}` for at få lokal diagnostik i `diagnosis.items` i samme rækkefølge. Tekstprøven må indeholde op til 32 UTF-16-kodeenheder. `not_checked` betyder, at oplysningerne er ubekræftede. Ingen skrifttyper hentes eller vælges.

Send `GET /api/v1/job-tickets/{jobId}/diagnostics` med `Prefer: diagnostics-fonts` for at få `diagnostics.missingFonts`.

Administratorer kan sende `{"fontIds":["font_…"]}` til `/fonts/export` og sende den modtagne `application/octet-stream`-fil til `/fonts/import` (≤ 16 skrifttyper, 32 MiB). Ryd udløbne overførsler ved at sende `{}` til `/fonts/diagnose` og bruge den returnerede `plan` i `{"repair":"…"}`.

Ved lagring kontrolleres også, om nedarvede skrifttyper virker med den valgte motor. Hver proces kan eksportere to pakker ad gangen. `503 FONT_EXPORT_BUSY` betyder, at du skal vente det antal sekunder, der står i `Retry-After`, før du prøver igen.

Kontrollér, at licensen tillader brug på serveren, indlejring og deling. Upload én fil ad gangen uden arkiv.

Brug LuaLaTeX til variable skrifttyper. Farveskrifttyper understøttes ikke. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

I `faces[]` er `version` versionen fra filen eller en tom streng, hvis den er ukendt. `licenseName` og `licenseText` vises kun, når de kan læses. Du kan registrere en skrifttype, selv om `fsType` ikke er nul. Hvis indlejring afvises under konverteringen, kan diagnosen vise `font-embedding-restricted`.
