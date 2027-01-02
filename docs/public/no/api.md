---
slug: api
category: API
title: Offentlig API
description: Send et ZIP-arkiv via HTTP, kontroller konverteringsstatusen og last ned PDF-filen.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "3112e6055236"
translatedFrom: "ce91cc588729"
---

## Arbeidsflyt {#利用の流れ}

Klargjør en API-nøkkel for rendering (`lrk_...`) og et [støttet ZIP-arkiv](/no/docs/projects/#構成). Prøv hele prosessen med [curl-eksempelet](#curlの例).

1. **Reserver inndata.** Beregn ZIP-arkivets størrelse i byte og SHA-256. Reserver settet med kildefiler (Source) med `POST /api/v1/source-tickets`.
2. **Last opp arkivet.** Bare hvis `uploadRequired` er `true`, bruk den returnerte adressen og det kortlivede `uploadTicket` for å sende ZIP-arkivet med `PUT`. Et identisk gyldig arkiv fra samme bruker gjenbrukes.
3. **Opprett jobben.** Bruk klargjort `sourceId` og relativ sti til hoveddokumentet (`entrypoint`) i `POST /api/v1/render-tickets`. For én konvertering kan du også bruke den [eldre arbeidsflyten](#ジョブ作成) som kombinerer trinn 1–3.
4. **Sjekk status og last ned.** Bruk det kortlivede `jobTicket` til å spørre `GET /api/v1/jobs/{jobId}` jevnlig og laste ned PDF og andre filer når jobben er ferdig.

OpenAPI-definisjonene dekker [reservasjon og oppretting av jobber (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) og [opplasting og nedlasting av resultater (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Autentisering og tilgangsomfang {#認証とスコープ}

Send alle påloggingsopplysninger i HTTP-hodet `Authorization: Bearer <TOKEN>`.

- **API-nøkkel (`lrk_...`).** Brukes til å reservere inndata, opprette jobber, arbeide med prosjekter, utstede nytt jobbtoken (`job-tickets`) og prøve SVG på nytt.
  - `render:create` gir tilgang til å opprette jobber, opprette, endre navn på og slette prosjekter, lagre versjoner og angi beskyttelse av dem.
  - `render:read:own` gir tilgang til å fornye kortlivede token for egne jobber og lese prosjekter og historikk.
  - `render:project:read` — Lese filer, forskjeller og Source-ZIP-er i lagrede versjoner, se prosjektets lagringsbruk og planlegge opprydding av versjoner. Velg den uttrykkelig når nøkkelen utstedes.
  - `render:project:state:read` — Lese dokumentvilkår, godkjent versjon og registrerte PDF-gjennomganger.
  - `render:project:state:write` — Endre dokumentvilkår, godkjenne en versjon og registrere en PDF-gjennomgang.
  - `render:project:delete` — Utføre opprydding av lagrede versjoner.
  - `render:draft:read` — Lese metadata og filer i det delte utkastet.
  - `render:draft:write` — Åpne, redigere og lagre delte utkast.
  - `render:pdf:inspect` — Be om og lese PDF-kontroller for jobber som eies av nøkkelen.
  - `render:fonts:prepare` — Local MCP kan bare hente og registrere nøkkeleierens private skrifter. Uten dette valget vises ikke verktøyet i listen. Verktøyet krever også `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Eksisterende nøkler får ikke tillatelsen ved nøkkelbytte, oppdatering eller ny tilkobling. [Endrede tillatelser siden v1.12.2 Stable](/no/docs/updates/#permission-changes)
- **Kortlivede token (`uploadTicket` og `jobTicket`).** Brukes til å laste opp ZIP, sjekke status, avbryte, laste ned filer eller slette en jobb. For å avbryte eller slette med en fornyet billett trenger nøkkelen også `render:create`.

Velg uttrykkelig tilgangene for å lese eller endre dokumenttilstand og utføre opprydding av versjoner når nøkkelen utstedes.

> [!WARNING]
> Hold API-nøkkelen, `uploadTicket` og `jobTicket` utenfor logger, spørringsstrenger i nettadresser og ZIP-inndata.

Når en API-nøkkel roteres i administrasjonen, kan den nye nøkkelen for eksisterende jobber fornye token, hente svaret fra opprettelsen på nytt med samme `Idempotency-Key` og prøve SVG-uttrekk på nytt. Den gamle nøkkelen og tokenene utløper umiddelbart. Jobber i kø kan fortsette hvis den nye nøkkelen har tilgang til rendering. Dette gjelder rotasjoner som er utført etter oppgraderingen.

Nøkler som er utstedt hver for seg, får `404` for disse handlingene, også når de hører til samme tjenestekonto. Tilbakekall en nøkkel som er kompromittert. En bruker deler inndata og lagrede prosjekter mellom nøklene sine og kan opprette en ny jobb fra delte inndata. Hvis en oppføring i historikken har `detailAccess: "different_connection"`, åpner du detaljene med tilkoblingen som eier jobben.

## API-endepunkter {#apiエンドポイント}

| Metode | Sti | Formål |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Jobbhistorikk (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Kontrollere om gatewayen svarer. Krever ikke autentisering. HEAD returnerer ikke noe innhold. |
| `GET` | `/api/v1/source-tickets` | Lese gjeldende ZIP-grenser med en API-nøkkel for rendering |
| `POST` | `/api/v1/source-tickets` | Reservere inndata eller gjenbruke en ZIP fra samme bruker |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Laste opp og kontrollere ZIP-inndata |
| `GET` | `/api/v1/sources/downloads/list` | List opp inndata til enkeltstående konverteringer, nyeste først (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Hent status, utløpstid og filliste for inndata til en enkeltstående konvertering |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Last ned den opprinnelige ZIP-filen med inndata til en enkeltstående konvertering |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Last ned de opprinnelige bytene til en fil angitt med `path` |
| `POST` | `/api/v1/render-tickets` | Opprette jobb fra inndata, prøve SVG på nytt eller reservere opplasting for én jobb |
| `POST` | `/api/v1/job-tickets/{jobId}` | Utstede et nytt `jobTicket` for egen jobb |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Hent resultatene fra en avsluttet jobb som én ZIP-fil (med inndata ved `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Laste opp ZIP direkte i den eldre flyten for én jobb |
| `GET` | `/api/v1/jobs/{jobId}` | Hente status og feil for jobben |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Avbryte en jobb i kø eller under kjøring |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Hente PDF, logger, strukturerte feil eller SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Hente en forhåndsvisning `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Merke en avsluttet jobb for sletting |
| `GET` / `POST` | `/api/v1/projects` | Liste opp eller opprette lagrede prosjekter |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Lese detaljer og versjoner, endre navn eller slette prosjektet (skjule oppføringen) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Hente metadata og filliste for det delte utkastet |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Lese tekst fra den angitte versjonen av utkastet |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Åpne et delt utkast |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Ta i bruk et sett endringer på nøyaktig denne versjonen av utkastet |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Generere eller gjenbruke en PDF-forhåndsvisning av den angitte versjonen |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Lagre et utkast som uforanderlig versjon |

### Miljø, skrifter og diagnostikk {#api-environment}

Resultater merket med `not_checked` er ikke bekreftet. Pakkesøk kan også finne distribusjonsnavn og hjelpefiler.

| Metode | Sti | Formål |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Lese renderingsmiljøet og grensene |
| `GET` | `/api/v1/environment/profiles` | Lese forfatterprofiler og verifiseringsstatusen deres |
| `POST` | `/api/v1/environment/packages/check` | Kontrollere om de angitte pakkene er installert |
| `GET` | `/api/v1/environment/packages/search` | Søke etter pakkenavn |
| `GET` | `/api/v1/fonts` | Vis skrifter (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Kontroller nødvendige skrifter (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importer skriftpakke (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Eksporter skriftpakke (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Kontroller skriftlageret (Kun administratorer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Last opp skrift (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Vis skriftdetaljer (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Del med alle (kun administratorer) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Deaktiver skrift (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Slett skrift (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Kontrollere om de angitte skriftene er installert |
| `GET` | `/api/v1/environment/fonts/search` | Søke etter skriftnavn |
| `POST` | `/api/v1/environment/requirements/check` | Sammenligne dokumentets krav med Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Legge et lite prøvedokument i kø eller lese resultatet |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Legge en ny jobb i kø med bevarte inndata og innstillinger fra en avsluttet jobb |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Lese et utdrag av diagnostikken |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Lese loggen etter byteposisjon eller linjenummer |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Lese identifikatorene for jobbens inndata, Runtime og utdata |
| `POST` | `/api/v1/pdf-inspections/compare` | Sammenligne kontrollresultatene for to PDF-er |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Lese eller be om kontroll av den angitte PDF-en |

Bruk `Prefer: render-production-v1` for å få detaljer om kjøringen eller `Prefer: render-production-v2` for også å få opplysninger om skrifttyper. Eldre servere kan ignorere et valg de ikke støtter og returnere HTTP 200. Hvis `production` mangler i manifestet eller `executionComparison` i PDF-sammenligningen med v2, sender du den aktuelle forespørselen på nytt med v1.

`fontEvidence` / `fontDiff` — Skriftnavn, innebygging og delsett i PDF-filen sammenlignes separat fra de registrerte versjonene som er låst for hver jobb. Ingen ny kontroll starter. Manglende eller ufullstendige oppføringer hoppes over.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Se inndata, vilkår og målinger per trinn. Angi `limit` og bruk `page.nextOffset` som `offset` for neste side. (`Prefer: render-production-v5`) Med `render:pdf:inspect` kan du også lese lagrede meldinger fra qpdf. PDF-en kan åpnes i noen tilfeller selv om strukturkontrollen mislykkes.
  - **Kontroll av PDF-struktur**
    - `passed` — Godkjent
    - `failed` — Ikke godkjent
    - `requires_review` — Må gjennomgås
    - `not_checked` — Kunne ikke kontrollere PDF-strukturen. Før versjon 8 kunne en lesefeil vises som en underkjent kontroll. Be om en ny rapport.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Rapporten viser opptil seks linjer fra qpdf og angir om noe er utelatt. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Be først om en kontroll av hver PDF og vent på begge rapportene. Sammenlign rapportene med jobb-ID og PDF-filens SHA-256. Sjekk metadata, tekst og sidebilder hver for seg. En hashverdi alene garanterer ikke at resultatet kan gjenskapes. PDF og SVG kan være ulike.

### Versjoner og lagring {#api-revisions}

| Metode | Sti | Formål |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Lagre klargjorte inndata som uforanderlig versjon |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Hente jobbhistorikken for en versjon |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Vise filene i en lagret versjon eller lese tekst ved å oppgi `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Sammenligne én fil i to lagrede versjoner av samme prosjekt. Fortsett med `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Konvertere en versjon på nytt |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Lese vilkår, godkjenning og eventuelt endringshistorikken for versjoner |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Erstatte vilkårene ved forventet versjon |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Angi eller fjerne godkjent versjon |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Vis hvordan prosjektresultater lagres](/no/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Slett ubeskyttede resultater (`plan.cleanup`). Se gjennom og forklar konsekvensene. Gjenta med `planHash` først etter bekreftelse. Resultater kan utløpe straks beskyttelsen fjernes. `release-all` fjerner all ekstra beskyttelse. Sluttversjonen er fortsatt beskyttet. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Sluttversjon av et prosjekt](/no/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Sluttversjon av et prosjekt](/no/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Vise eller registrere PDF-gjennomganger for prosjektet |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Lese prosjektets lagringsbruk, Source-referanser som eieren kan se, og kontoens kvote |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Angi eller fjerne uttrykkelig beskyttelse av en lagret versjon |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planlegge opprydding av valgte lagrede versjoner |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Utføre opprydding med gjeldende planhash. Gjenta samme valg og hash innen 24 timer for å få det opprinnelige resultatet på nytt. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Oppgi `planHash` som spørringsparameter for å se hvilke versjoner som ble fjernet, innen 24 timer etter oppryddingen. Et manglende eller utløpt resultat returnerer `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Laste ned nøyaktig den lagrede Source-ZIP-en |

> [!DETAILS] Lagrede prosjekter og vedlikeholdsmoduser
>
> - **Forhåndsvisning av delt utkast.** Send `version` med en API-nøkkel som har `render:create` og `render:draft:write`. Når tokenet for returnert `jobId` hentes, kan samme bruker lese status og utdata for forhåndsvisningen. Token for delte forhåndsvisninger gir ikke tilgang til å avbryte eller slette.
> - Bruk `cursor` og `pageSize` for lister. Send `sourceId`, `entrypoint`, `displayName` og `originalFilename` til `POST .../revisions` for å lagre en versjon. Operasjonen gjenbruker en versjon i samme prosjekt uten forfatterprofil når `sourceId`, `entrypoint`, `engine`, `outputs` og `fontIds` er like. Rendering av en versjon (`POST .../render`) krever `Idempotency-Key` på 16–200 tegn. Utelater du `outputs`, brukes de opprinnelige innstillingene.
> - **Begrensninger ved vedlikehold**
>   - `reject-new-jobs` tillater visning, endring av navn og sletting av prosjekter, lagring av versjoner og klargjøring av inndata. Nye jobber avvises.
>   - `read-only` — Lesing er tillatt. Prosjektendringer og skriving til kildefiler blokkeres, også for tidligere reserverte opplastinger.
>   - `lockdown` (`503 LOCKDOWN`) — Nye forespørsler, visninger og nedlastinger blokkeres. Overføringer avbrytes. Pågående jobber går tilbake til køen til en administrator opphever stoppen. Selv ved en kort stopp går forhåndsvisninger, PDF-kontroller og dokumenttester tilbake i køen.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Angi `pageSize` (1–50) for å lese fillisten for utkastet side for side. Send `nextCursor` som `cursor` til `nextCursor` er `null`. Ved `DRAFT_VERSION_CONFLICT` forkaster du tidligere sider og starter på nytt uten `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtrer kontoens jobber etter status, inkludert engangsjobber. Forhåndsvisninger av utkast er utelatt. Neste side — `status=failed&cursor=<nextCursor>`.

Etter automatisk opprydding blir jobbene i loggen til oppføringen utløper. Når både `status` og `detailAccess` er `expired`, er detaljene utilgjengelige.

**`POST /api/v1/projects`** Headeren `Idempotency-Key` er valgfri. Send samme navn og nøkkel på nytt innen 24 timer for å hente prosjektets ID. Hvis du endrer `displayName`, returnerer serveren `409 IDEMPOTENCY_CONFLICT`. Hvis prosjektet er slettet, returnerer den `410 IDEMPOTENT_RESOURCE_GONE`.

## Last ned inndata til en enkeltstående konvertering {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Søk etter en del av filstien, prosjektnavn eller ID og opprettelsesdato (UTC). Du kan kombinere filtrene. Behold filtrene og bruk `nextCursor` selv om siden er tom. `nextCursor` → `cursor`.

Angi to UTC-tidspunkter i stedet for `date`. Starten `createdFrom` er med, men ikke slutten `createdBefore`.

`skippedFileNameCount` — Hver side viser hvor mange kilder som ble hoppet over ved søk på filnavn fordi fillisten manglet.

`retentionReason=project` — Beholdes så lenge et prosjekt bruker kilden. `retentionReason=job` — Beholdes så lenge en jobb bruker kilden.

`retention.state=none`, `retention.reasons=["revision"]` — Beholdes så lenge et prosjekt bruker kilden. `retention.reasons=["job"]` — Beholdes så lenge en jobb bruker kilden.

Bruk en konverteringsnøkkel med `render:read:own` og inndata-ID-en fra en reservasjon, jobbstatusen eller resultatet av `create_source` (`source.id`) via en direkte Remote MCP-tilkobling. Klare inndata som du eier og som kan lastes ned som enkeltstående inndata, er tilgjengelige så lenge de beholdes, også uten en jobb eller etter at en jobb har mislyktes. Dette registreres ved opprettelse. Bruk prosjekt-API-ene for inndata som ble opprettet ved å redigere eller lagre et prosjekt.

`create_source` gjenbruker fortrinnsvis samsvarende inndata som kan lastes ned. Hvis det eneste treffet er eldre inndata med ukjent opphav, lagres en nedlastbar kopi dersom eierens lagringskvote tillater det. Ellers returnerer verktøyet de eldre inndataene med det valgfrie feltet `source.downloadUnavailableReason` satt til `"legacy_origin"`. ID-en fungerer fortsatt til konvertering, men begge nedlastingsrutene returnerer `404 SOURCE_NOT_FOUND`.

For én fil URL-koder du hele den relative stien i ZIP-filen som verdien til spørringsparameteren `path`. Behold skrivemåten med store og små bokstaver. Begge rutene returnerer et vedlegg med en SHA-256-`Content-Digest`, en heksadesimal SHA-256-`ETag` i anførselstegn og `X-Source-Download-Size` i byte. ZIP-filen kan lastes opp igjen.

`404` betyr at inndataene er ukjente eller utilgjengelige, eller at filen mangler. `409 SOURCE_NOT_READY` betyr at opplastingen ikke er fullført. `410` skiller mellom `SOURCE_EXPIRED`, `SOURCE_DELETED` og `SOURCE_ARCHIVE_UNAVAILABLE` (arkivet mangler eller bestod ikke integritetskontrollen). `429 SOURCE_DOWNLOAD_LIMIT` betyr at eieren eller tjenesten har nådd grensen for samtidige nedlastinger. Prøv igjen når en overføring er ferdig.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` returnerer resultatene fra en avsluttet jobb og de opprinnelige inndataene (`source.zip`) i én ZIP-fil. Du trenger API-nøkkelen for rendering som eier jobben, med `render:read:own`. `jobTicket` er ikke nødvendig. Uten `includeSource` inneholder ZIP-filen bare resultatene. Den omfatter resultater som fortsatt er lagret; forhåndsvisninger og logger kan utløpe før PDF-en. Alle filer kontrolleres før overføringen starter, og hele forespørselen mislykkes hvis en av dem ikke er tilgjengelig. En jobb som kjører, gir `409 JOB_NOT_FINISHED`, og resultater som ikke er tilgjengelige, gir `410 ARTIFACT_NOT_AVAILABLE`. Hvis forbindelsen brytes for tidlig, er ZIP-filen ufullstendig. Forkast den og prøv igjen.

`manifest.json` viser jobb, motor, tidspunkter, produksjonsdata, filstørrelser, SHA-256-verdier og hvorfor filer mangler. `source.zip` er uendret.

For lagrede prosjekter inneholder ZIP-filen `source.zip` fra revisjonen som ble brukt i jobben. Nedlasting av revisjonen krever også `render:project:read`. For utkast viser `omitted` årsaken `unsaved_draft` og hvordan du henter filene. Hvis versjonen fortsatt er gjeldende, kan du lagre den som en revisjon og laste den ned.

## Opprett en jobb {#ジョブ作成}

### Metode 1. Klargjør gjenbrukbare inndata før jobben opprettes (anbefalt) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reserver inndataene.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Når du gjentar `POST` for samme handling med samme gyldige `Idempotency-Key`**

Endret størrelse eller SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Ved identisk forespørsel avhenger svaret av statusen til Source.

- Aktiv reservasjon med en brukbar nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Opplasting pågår → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-filen finnes og har registrert størrelse → `200` (`uploadRequired: false`)
- `ready` — ZIP-filen mangler eller har en annen størrelse → `409 SOURCE_NOT_READY`. Reserver på nytt med en ny nøkkel.

2. Last bare opp ZIP når `uploadRequired: true`. Størrelse og SHA-256 må stemme nøyaktig med reservasjonen. En vellykket `PUT` returnerer HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Opprett jobben med klargjort `sourceId`. Standardverdien for `entrypoint` er `main.tex` og for `outputs` er den `["pdf"]`. Du kan ikke be om bare `["svg"]`. Hvis ledig plass er under den angitte grensen, returnerer nye jobbforespørsler `503 STORAGE_PRESSURE`. Det gjelder også konvertering av lagrede versjoner, nye forhåndsvisninger av utkast og nye forsøk på bare SVG. Reservasjoner i den eldre flyten med én jobb kontrollerer plassen ved opplasting. Hvis en administrator har slått på den automatiske begrensningen, returnerer nye jobbforespørsler `503 RESOURCE_SHORTAGE` under en lang ressursmangel. Mottatte jobber og gjentatte forespørsler med samme `Idempotency-Key` påvirkes ikke.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Svaret utelater `uploadTicket` og `uploadUrl` fordi ZIP-arkivet allerede er tilgjengelig.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metode 2. Reserver og last opp direkte for én jobb {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Send ZIP til den returnerte `uploadUrl` (`/api/v1/jobs/{jobId}/source`) med `uploadTicket` og metoden `PUT`. Vellykket svar er HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Lagring av inndata og Idempotency-Key
>
> - **Foreldreløse inndata og referanser.** Den seneste av den opprinnelige fristen (normalt 1 time, justerbar fra 5 minutter til 24 timer med `source_orphan_retention_minutes`) og en eventuell oppbevaringsfrist fra konverteringen gjelder. Når en enkeltstående jobb tas imot, lagres oppbevaringstiden for inndataene (normalt 7 dager). En senere enkeltstående jobb kan forlenge fristen for felles inndata. Lagrede versjoner, utkastinndata og eldre jobber uten en oppbevaringsregel kan gjøre inndataene tilgjengelige for gjenbruk etter fristen. Har fristen gått ut når den siste slike referansen forsvinner, blir inndataene utilgjengelige og kan ryddes. En referanse gjør ikke inndata som lastes opp eller slettes, klare igjen.
> - **Betydningen av `expiresAt`.** Når `uploadRequired` er `true`, oppgir inndatabilletten fristen for opplastingsreservasjonen (10 minutter). For klargjorte inndata oppgir billetten den gjeldende fristen beskrevet ovenfor. Nedlastingsmetadataene på [inndatasiden i nettappen](/no/docs/web/#source-downloads) bruker samme frist. Der er `expiresAt` lik `null` hvis referanser gjør at inndataene fortsatt kan brukes, eller hvis de ikke kan lastes ned. En MCP-`sourceRef` er gyldig i høyst 15 minutter og forlenger ikke oppbevaringstiden.
> - Hvordan inndataene ble opprettet, avgjør om de kan lastes ned som enkeltstående inndata. Eldre inndata med bekreftet enkeltstående opphav kan også lastes ned. Eldre inndata med ukjent opphav kan fortsatt være tilgjengelige for konvertering. Bruk prosjektenes nedlastingsruter for inndata til versjoner.
> - **Behandling av `Idempotency-Key`.** Ved gjenbruk av en identisk ZIP registreres nøkkelen i 24 timer fra aksept. Gjentatt sending forlenger ikke fristen. I perioden gir annet innhold `409`, utløpte opprinnelige inndata `410`, slettede inndata `404` og pågående opplasting `409`. Etter 24 timer kan nøkkelen gjenbrukes uten å vente på periodisk opprydding. Dette gjenoppretter ikke de opprinnelige inndataene.

### Tidlig tilgang til PDF og nye SVG-forsøk {#pdfの先行公開とsvgの再試行}

For nettappen og CLI, se [Hent PDF, PNG og SVG](/no/docs/outputs/).

- **Tidlig tilgang og `stages`.** I en jobb med PDF og SVG kan den verifiserte PDF-filen og forhåndsvisningene hentes før SVG er ferdig. Overordnet `status` angir resultatet for hele settet. `stages.pdf` (med `sha256`) og `stages.svg` (med `attempt`) angir status, sluttid og feil i hver fase. Disse feltene utledes ikke for eldre jobber.
- **Prøv bare SVG på nytt.** Bruk `POST /api/v1/render-tickets` med autentisering via API-nøkkel (`jobTicket` godtas ikke), innholdet `{"retrySvgJobId":"job_..."}` og en `Idempotency-Key`. Opprinnelig `jobTicket` returneres, og uthentingen gjentas uten ny PDF-kompilering eller lengre lagringstid. Høyst 8 forsøk inkludert det første tillates når inndata, PDF og kjøremiljø stemmer. SVG-diagnostikk finnes i `svg/compile.log`, `svg/errors.json` og `svg/dependencies.json`.

> [!DETAILS] Koordinater og skjema for svg/manifest.json (schemaVersion 2)
>
> SVG-filene lagres som `svg/objects/math-NNNNNN.svg` eller `tikz-NNNNNN.svg` med `Content-Type: image/svg+xml` og `Content-Disposition: attachment`. Feil antall objekter eller aktivt innhold (eksterne referanser, skript eller hendelsesattributter) gjør at hele jobben mislykkes. `svg/manifest.json` beskriver koblingene. Nye utdata bruker alltid `schemaVersion: 2`, og lesing av versjon `1` støttes fortsatt. Hvis ingenting hentes ut, er `objects` en tom tabell.
>
> - **Koordinater (`coordinateSystem`).** `id` og `page` begynner på 1. Enheten er PDF-punkt (1/72 tomme), med origo øverst til venstre, x mot høyre og y nedover.
> - **Kjent posisjon (`placementStatus: "known"`)**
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
> - **Ukjent posisjon (`placementStatus: "unknown"`).** Hvis SyncTeX for eksempel ikke kan skille mellom flere uttrykk på én linje, utelates `page`, `x` og `y` i stedet for å anslå koordinater. Da angir `width` og `height` størrelsen på den uthentede SVG-filen, ikke plasseringen i PDF-filen. Kontroller `schemaVersion` og `placementStatus` før du legger objektet over PDF-filen.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Last opp ZIP-arkivet {#zipアップロード}

Dette endepunktet laster opp ZIP til en jobb som ble reservert i den eldre flyten. Bruk `PUT /api/v1/sources/{sourceId}/content` for separat klargjorte inndata.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Jobbstatuser {#ジョブ状態}

| Status | Betydning | Hva bør klienten gjøre? |
| --- | --- | --- |
| `reserved` / `uploading` | Reservert eller under opplasting | Send ZIP før utløp |
| `queued` / `validating` / `running` | I kø, validering eller kompilering | Vent mellom statusforespørslene |
| `succeeded` | Vellykket | Last ned PDF og nødvendige filer |
| `failed` / `timeout` / `rejected` | Feil, tidsavbrudd eller avvisning | Kontroller feilene |
| `canceled` | Avbrutt | Opprett en ny jobb ved behov |
| `deleting` / `deleted` / `expired` | Under sletting, slettet eller utløpt | Opprett en ny jobb ved behov |

### Lagring og beskyttelse av aktive nedlastinger {#render-retention}

`retention.deadline`, `retention.reasons` — Frist og grunner til å lagre inndata eller resultat. Lenken har egen utløpstid. `none` = Uten frist, `unknown` = Ukjent.

Etter automatisk opprydding av engangsresultater kan du kjøre jobben på nytt så lenge Source og jobbhistorikken finnes.

Resultater fra nye jobber utløper som standard etter 7 dager for engangsgjengivelse og 30 dager for gjengivelse av prosjektversjoner. Fristen regnes fra publisering av PDF, eller fra fullføring eller siste oppdatering av jobben. Etter utløp kan ingen nedlasting startes selv om filer fortsatt venter på opprydding. Dette gjelder nettapp, API, renderer og Remote MCP. Nedlastinger, henting av ZIP og MCP-lesinger som starter i tide, fornyer beskyttelsen mot sletting bare mens data overføres. Den frigjøres ved fullføring eller frakobling. Ved unormalt avbrudd utløper den 5 minutter etter siste fornyelse. Mislykkes fornyelsen, avbrytes overføringen uten å gjøre utløpte filer tilgjengelige igjen.

Hver ny jobb lagrer oppbevaringsinnstillingene når den tas imot. Endringer gjelder nye jobber. En [sluttversjon av et prosjekt](/no/docs/projects/#project-final-version) beholder valgt PDF og publiserte SVG-filer uten utløpsfrist. Se [oppbevaringsinnstillingene i administrasjonen](/no/docs/server-setup/#render-retention-controls). Separat beskyttelse beholdes når du endrer sluttversjonen. Fjern begge beskyttelsene før du sletter en jobb eller et prosjekt eller prøver SVG på nytt.

## Vanlige feil {#共通エラー}

Oppgi verdien av svarhodet `X-Request-Id` når du rapporterer en feil. I standardiserte JSON-feil har `error.requestId` samme verdi. Bruk svarhodet for MCP og OAuth.

HTTP-API-ene returnerer svarhodet både når forespørselen lykkes og når den mislykkes. De godtar en ID på 1–128 ASCII-tegn (bokstaver, sifre, `_`, `-`, `=`). Hvis ID-en mangler, er ugyldig eller følger et kjent format for påloggingsopplysninger, genererer de en UUID. Svarhodet logges, så legg aldri inn påloggingsopplysninger eller dokumentinnhold. Den offentlige MCP-gatewayen tildeler alltid en ny UUID og sender den videre til Renderer ved autentiserte HTTPS-kall.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-status | Betydning | Når kan du prøve igjen? |
| --- | --- | --- |
| `400` | Ugyldige inndata, HTTP-hoder eller ZIP-innhold | Rett dataene før ny innsending |
| `401` / `403` | Ugyldig eller utløpt token eller utilstrekkelig tilgang | Kontroller påloggingsopplysninger og rettigheter |
| `404` / `410` | Jobb eller fil mangler, tilhører annen nøkkel eller inndataene har utløpt | Opprett ny jobb ved behov |
| `408` | `UPLOAD_TIMEOUT` | Prøv å laste opp på nytt |
| `409` | Uforenlig tilstand eller konflikt med `Idempotency-Key` | Kontroller gjeldende status |
| `429` / `503` | Frekvensgrense, kapasitetsmangel, full kø eller vedlikehold | Vent før nytt forsøk |

## Eksempel med curl {#curlの例}

Dette fullstendige Bash-eksempelet for Linux reserverer inndata, laster opp `source.zip`, spør etter status hvert 2. sekund opptil 60 ganger og lagrer PDF-filen. Kjør det i mappen med ZIP-arkivet. Du trenger `curl`, `jq`, `sha256sum` og `uuidgen`. Endre `base` for egen drift.

> [!DETAILS] Last opp ZIP og hent PDF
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

Hvis jobben fortsatt pågår etter 60 forespørsler, bruk den viste `jobId` til å sjekke samme jobb senere. Hvis `jobTicket` utløper, kall `POST /api/v1/job-tickets/{jobId}` med API-nøkkelen som opprettet jobben. Eksemplene nedenfor dekker reservasjon og opplasting av ZIP.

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

## Ekstra skrifter {#追加フォント}

Opplastede skrifter er private. Bare administratorer kan dele sine egne skrifter. Andre kan lese originalen via TeX. Del bare hvis videre distribusjon er tillatt.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Send en TTF-, OTF-, TTC- eller OTC-fil på opptil 32 MiB til `POST /api/v1/fonts` som `application/octet-stream`. Grensen for `licenseText` er 64 KiB. Serveren registrerer det opprinnelige `.otc`-navnet og lagrer filen som `.ttc`. En navnekonflikt stopper hele importen. For alle formater sammenlignes de lagrede filnavnene uten å skille mellom store og små bokstaver.

Bruk et ASCII-filnavn på høyst 128 byte inkludert filtypen.
Send én JSON-linje i UTF-8, LF og skriftens byte. Oppgi total størrelse i Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Bruk `fontIds` når du gjengir en Source og lagrer en versjon. Redigeringer og forhåndsvisning av utkast arver valget. MCP tillater ikke opplasting av skrifter. Ekstra skrifter krever LuaLaTeX eller XeLaTeX. Velg opptil 16 skrifter (64 MiB). `"fontIds": ["font_…"]`

Når du prøver å lagre et utkast på nytt, spiller rekkefølgen i `fontIds` ingen rolle. Utelat feltet for å arve skrifttypene eller send `[]` for å tømme utvalget.

Regular og Bold i samme familie kan ha egne filer. Bruk unike filnavn og stilnavn. Vekt, helling eller bredde må være forskjellig. Velg en variabel skrift som den eneste i familien.

Send `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` eller `{"projectId":"project_…","revisionId":"revision_…"}` til `POST /api/v1/fonts/check` for å kontrollere skrifter. Svaret inneholder `items`, `candidates`, `unavailable`, `truncated`.

Legg til `"diagnosis":{"characters":"A字"}` for å få lokal diagnostikk i `diagnosis.items` i samme rekkefølge. Tekstprøven kan inneholde opptil 32 UTF-16-kodeenheter. `not_checked` betyr at opplysningen er ubekreftet. Ingen skrifter lastes ned eller velges.

Send `GET /api/v1/job-tickets/{jobId}/diagnostics` med `Prefer: diagnostics-fonts` for å få `diagnostics.missingFonts`.

Administratorer kan sende `{"fontIds":["font_…"]}` til `/fonts/export` og sende den mottatte `application/octet-stream`-filen til `/fonts/import` (≤ 16 skrifter, 32 MiB). Fjern utløpte opplastinger ved å sende `{}` til `/fonts/diagnose` og bruke returnert `plan` i `{"repair":"…"}`.

Ved lagring sjekkes også om arvede skrifter fungerer med den valgte motoren. Hver prosess kan eksportere to pakker samtidig. `503 FONT_EXPORT_BUSY` betyr at du må vente så mange sekunder som angitt i `Retry-After` før du prøver igjen.

Sjekk at lisensen tillater bruk på serveren, innebygging og deling. Last opp én fil om gangen uten arkiv.

Bruk LuaLaTeX for variable skrifter. Fargeskrifter støttes ikke. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

I `faces[]` er `version` versjonen fra filen eller en tom streng hvis versjonen er ukjent. `licenseName` og `licenseText` vises bare når de kan leses. Du kan registrere en skrift selv om `fsType` ikke er null. Hvis innbygging avvises under konverteringen, kan diagnostikken vise `font-embedding-restricted`.
