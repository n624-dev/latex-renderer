---
slug: api
category: API
title: Publikt API
description: Skicka ett ZIP-arkiv via HTTP, kontrollera konverteringen och hämta PDF-filen.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "db82e566d003"
translatedFrom: "ce91cc588729"
---

## Arbetsgång {#利用の流れ}

Förbered en API-nyckel för rendering (`lrk_...`) och ett [ZIP-arkiv som stöds](/sv/docs/projects/#構成). För att testa hela flödet, se [exemplet med curl](#curlの例).

1. **Reservera underlaget.** Beräkna ZIP-arkivets storlek i byte och dess SHA-256. Reservera källfilerna (Source) med `POST /api/v1/source-tickets`.
2. **Ladda upp ZIP-arkivet.** Endast om `uploadRequired` är `true` använder du den returnerade adressen och kortlivad `uploadTicket` för att skicka arkivet med `PUT`. Ett identiskt giltigt arkiv från samma användare återanvänds.
3. **Skapa jobbet.** Skicka förberett `sourceId` och huvuddokumentets relativa sökväg (`entrypoint`) till `POST /api/v1/render-tickets`. För en enda konvertering kan du även använda det [äldre flödet](#ジョブ作成) som förenar steg 1–3.
4. **Kontrollera status och hämta.** Använd den kortlivade `jobTicket` för att regelbundet fråga `GET /api/v1/jobs/{jobId}` och hämta PDF och övriga filer när jobbet är klart.

OpenAPI-definitionerna täcker [reservation och skapande av jobb (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) samt [uppladdning och hämtning av resultat (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Autentisering och behörighetsomfång {#認証とスコープ}

Skicka alla åtkomstuppgifter i HTTP-huvudet `Authorization: Bearer <TOKEN>`.

- **API-nyckel (`lrk_...`).** Används för att reservera underlag, skapa jobb, hantera projekt, utfärda jobbtoken på nytt (`job-tickets`) och göra nya SVG-försök.
  - `render:create` låter dig skapa jobb, skapa, byta namn på och ta bort projekt, spara versioner och ställa in skydd för dem.
  - `render:read:own` låter dig förnya kortlivade token för egna jobb och läsa projekt och historik.
  - `render:project:read` — Läsa filer, skillnader och Source-ZIP-filer i sparade versioner, se projektets lagringsanvändning och planera rensning av versioner. Välj den uttryckligen när nyckeln utfärdas.
  - `render:project:state:read` — Läsa dokumentvillkor, antagen version och registrerade PDF-granskningar.
  - `render:project:state:write` — Ändra dokumentvillkor, anta en version och registrera en PDF-granskning.
  - `render:project:delete` — Utföra rensning av sparade versioner.
  - `render:draft:read` — Läsa det delade utkastets metadata och filer.
  - `render:draft:write` — Öppna, redigera och spara delade utkast.
  - `render:pdf:inspect` — Begära och läsa PDF-kontroller för jobb som ägs av nyckeln.
  - `render:fonts:prepare` — Local MCP får bara hämta och registrera nyckelägarens privata teckensnitt. Utan detta val visas inte verktyget i listan. Även `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` krävs. Befintliga nycklar får inte behörigheten vid nyckelbyte, uppdatering eller återanslutning. [Ändrade behörigheter sedan v1.12.2 Stable](/sv/docs/updates/#permission-changes)
- **Kortlivade token (`uploadTicket` och `jobTicket`).** För att ladda upp ZIP, kontrollera status, avbryta, hämta filer eller ta bort ett jobb. För att avbryta eller ta bort med en förnyad biljett behöver nyckeln även `render:create`.

Välj uttryckligen behörigheterna för att läsa eller ändra dokumentets tillstånd och för att rensa versioner när nyckeln utfärdas.

> [!WARNING]
> Håll API-nyckeln, `uploadTicket` och `jobTicket` borta från loggar, frågesträngar i webbadresser och ZIP-indata.

När en API-nyckel roteras i administrationen kan den nya nyckeln för befintliga jobb förnya token, hämta svaret från skapandet igen med samma `Idempotency-Key` och göra ett nytt försök med SVG-extrahering. Den gamla nyckeln och dess token upphör genast att gälla. Köade jobb kan fortsätta om den nya nyckeln har behörighet för rendering. Detta gäller rotationer som görs efter uppgraderingen.

Nycklar som utfärdats separat får `404` för dessa åtgärder, även om de hör till samma tjänstkonto. Återkalla en nyckel som har komprometterats. En användare delar underlag och sparade projekt mellan sina nycklar och kan skapa ett nytt jobb från ett delat underlag. Om en post i historiken har `detailAccess: "different_connection"` öppnar du detaljerna med den anslutning som äger jobbet.

## API-ändpunkter {#apiエンドポイント}

| Metod | Sökväg | Syfte |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Jobbhistorik (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Kontrollera om gatewayen svarar. Kräver ingen autentisering. HEAD returnerar inget innehåll. |
| `GET` | `/api/v1/source-tickets` | Läs aktuella ZIP-gränser med en API-nyckel för rendering |
| `POST` | `/api/v1/source-tickets` | Reservera underlag eller återanvänd samma användares ZIP |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Ladda upp och verifiera ZIP-underlaget |
| `GET` | `/api/v1/sources/downloads/list` | Lista underlag för fristående renderingar, nyast först (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Hämta status, utgångstid och fillista för en fristående renderings underlag |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Hämta det ursprungliga ZIP-arkivet för en fristående renderings underlag |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Hämta de ursprungliga byten för filen som anges med `path` |
| `POST` | `/api/v1/render-tickets` | Skapa ett jobb från underlag, försök med SVG igen eller reservera en uppladdning för ett enda jobb |
| `POST` | `/api/v1/job-tickets/{jobId}` | Utfärda en ny `jobTicket` för ett eget jobb |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Hämta resultaten från ett avslutat jobb som en ZIP-fil (med underlaget om `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Ladda upp ZIP direkt i det äldre flödet för ett jobb |
| `GET` | `/api/v1/jobs/{jobId}` | Hämta jobbstatus och fel |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Avbryt ett jobb i kö eller under körning |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Hämta PDF, loggar, strukturerade fel eller SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Hämta en förhandsvisning `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Markera ett slutfört jobb för borttagning |
| `GET` / `POST` | `/api/v1/projects` | Lista eller skapa sparade projekt |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Visa detaljer och versioner, byt namn på eller ta bort projektet (dölj posten) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Hämta metadata och fillista för det delade utkastet |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Läs text från den angivna utkastversionen |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Öppna ett delat utkast |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Tillämpa en uppsättning ändringar på exakt den angivna utkastversionen |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Skapa eller återanvänd en PDF-förhandsvisning av den angivna versionen |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Spara ett utkast som en oföränderlig version |

### Miljö, teckensnitt och diagnostik {#api-environment}

Resultat med `not_checked` har inte verifierats. Paketsökningen kan även hitta distributionsnamn och hjälpfiler.

| Metod | Sökväg | Syfte |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Läs renderingsmiljön och gränserna |
| `GET` | `/api/v1/environment/profiles` | Läs skrivprofiler och deras kontrollstatus |
| `POST` | `/api/v1/environment/packages/check` | Kontrollera om de angivna paketen är installerade |
| `GET` | `/api/v1/environment/packages/search` | Sök efter paketnamn |
| `GET` | `/api/v1/fonts` | Lista teckensnitt (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Kontrollera nödvändiga teckensnitt (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importera teckensnittspaket (Endast administratörer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Exportera teckensnittspaket (Endast administratörer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Kontrollera teckensnittslagring (Endast administratörer, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Ladda upp teckensnitt (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Visa detaljer om teckensnitt (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Dela med alla (endast administratörer) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Inaktivera teckensnitt (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Ta bort teckensnitt (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Kontrollera om de angivna typsnitten är installerade |
| `GET` | `/api/v1/environment/fonts/search` | Sök efter typsnittsnamn |
| `POST` | `/api/v1/environment/requirements/check` | Jämför dokumentets krav med Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Köa ett litet provdokument eller läs resultatet |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Köa ett nytt jobb med ett avslutat jobbs bevarade underlag och inställningar |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Läs ett avsnitt av diagnostiken |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Läs loggen efter byteposition eller radnummer |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Läs identifierarna för jobbets underlag, Runtime och resultat |
| `POST` | `/api/v1/pdf-inspections/compare` | Jämför kontrollresultaten för två PDF-filer |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Läs eller begär kontroll av den angivna PDF-filen |

Använd `Prefer: render-production-v1` för att få uppgifter om körningen eller `Prefer: render-production-v2` för att även få information om teckensnitt. Äldre servrar kan ignorera ett val som de inte stöder och returnera HTTP 200. Om `production` saknas i manifestet eller `executionComparison` i PDF-jämförelsen med v2, skicka samma begäran igen med v1.

`fontEvidence` / `fontDiff` — Teckensnittens namn, inbäddning och delmängder i PDF-filen jämförs separat från de registrerade versioner som låsts för varje jobb. Ingen ny granskning startar. Saknade eller ofullständiga uppgifter hoppas över.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Granska indata, villkor och mätvärden per steg. Ange `limit` och använd `page.nextOffset` som `offset` för nästa sida. (`Prefer: render-production-v5`) Med `render:pdf:inspect` kan du även läsa sparade meddelanden från qpdf. PDF-filen kan gå att öppna även om strukturkontrollen misslyckas.
  - **Kontroll av PDF-struktur**
    - `passed` — Godkänd
    - `failed` — Underkänd
    - `requires_review` — Behöver granskas
    - `not_checked` — Det gick inte att kontrollera PDF-strukturen. Före version 8 kunde ett läsfel visas som en underkänd kontroll. Begär en ny rapport.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Rapporten visar upp till sex rader från qpdf och anger om text har utelämnats. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Begär först en granskning av varje PDF och vänta på båda rapporterna. Jämför rapporterna med jobb-ID och PDF-filens SHA-256. Granska metadata, text och sidbilder var för sig. Enbart ett hashvärde garanterar inte att resultatet kan återskapas. PDF och SVG kan skilja sig åt.

### Versioner och lagring {#api-revisions}

| Metod | Sökväg | Syfte |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Spara ett färdigt underlag som oföränderlig version |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Hämta jobbhistoriken för en version |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Lista filerna i en sparad version eller läs text genom att ange `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Jämför en fil i två sparade versioner av samma projekt. Fortsätt med `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Konvertera en version på nytt |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Läs villkor, antagande och vid behov versionernas ändringshistorik |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Ersätt villkoren vid förväntad version |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Ange eller ta bort den antagna versionen |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Visa hur projektresultat sparas](/sv/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Ta bort oskyddade resultat (`plan.cleanup`). Granska och förklara följderna. Upprepa med `planHash` först efter bekräftelse. När skyddet tas bort kan resultat löpa ut direkt. `release-all` tar bort allt extra skydd. Slutversionen är fortfarande skyddad. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Slutversion av ett projekt](/sv/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Slutversion av ett projekt](/sv/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Lista eller registrera projektets PDF-granskningar |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Läs projektets lagringsanvändning, Source-referenser som ägaren kan se och kontots kvot |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Ange eller ta bort uttryckligt skydd för en sparad version |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planera rensning av valda sparade versioner |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Utför rensning med den aktuella planens hash. Samma urval och hash ger det ursprungliga resultatet på nytt inom 24 timmar. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Ange `planHash` som frågeparameter för att inom 24 timmar efter rensningen se vilka versioner som togs bort. Ett saknat eller utgånget resultat returnerar `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Hämta exakt den sparade Source-ZIP-filen |

> [!DETAILS] Sparade projekt och underhållslägen
>
> - **Förhandsvisning av delat utkast.** Skicka `version` med en API-nyckel som har `render:create` och `render:draft:write`. När token för returnerat `jobId` hämtas kan samma användare läsa förhandsvisningens status och resultat. Token för delade förhandsvisningar ger inte behörighet att avbryta eller ta bort.
> - Använd `cursor` och `pageSize` för listor. Skicka `sourceId`, `entrypoint`, `displayName` och `originalFilename` till `POST .../revisions` för att spara en version. Åtgärden återanvänder en version i samma projekt utan författarprofil om `sourceId`, `entrypoint`, `engine`, `outputs` och `fontIds` stämmer överens. Rendering av en version (`POST .../render`) kräver `Idempotency-Key` med 16–200 tecken. Utelämnas `outputs` används de ursprungliga inställningarna.
> - **Begränsningar vid underhåll**
>   - `reject-new-jobs` tillåter att visa, byta namn på och ta bort projekt, spara versioner och förbereda underlag. Nya jobb avvisas.
>   - `read-only` — Läsning är tillåten. Projektändringar och skrivning till källfiler blockeras, även för redan reserverade uppladdningar.
>   - `lockdown` (`503 LOCKDOWN`) — Nya förfrågningar, visningar och nedladdningar blockeras. Överföringar avbryts. Pågående jobb återgår till kön tills en administratör häver stoppet. Även vid ett kort stopp återgår förhandsvisningar, PDF-kontroller och dokumenttester till kön.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Ange `pageSize` (1–50) för att läsa utkastets fillista sida för sida. Skicka `nextCursor` som `cursor` tills `nextCursor` är `null`. Vid `DRAFT_VERSION_CONFLICT` ska du kasta tidigare sidor och börja om utan `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtrera kontots jobb efter status, även engångsjobb. Förhandsvisningar av utkast ingår inte. Nästa sida — `status=failed&cursor=<nextCursor>`.

Efter automatisk rensning finns jobben kvar i historiken tills posten löper ut. När både `status` och `detailAccess` är `expired` kan du inte öppna detaljerna.

**`POST /api/v1/projects`** Rubriken `Idempotency-Key` är valfri. Skicka samma namn och nyckel igen inom 24 timmar för att hämta projektets ID. Om du ändrar `displayName` returnerar servern `409 IDEMPOTENCY_CONFLICT`. Om projektet har tagits bort returnerar den `410 IDEMPOTENT_RESOURCE_GONE`.

## Hämta underlag för en fristående rendering {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Sök på en del av sökvägen, projektnamn eller ID och skapandedatum (UTC). Du kan kombinera filtren. Behåll filtren och använd `nextCursor` även om sidan är tom. `nextCursor` → `cursor`.

Ange två UTC-tider i stället för `date`. Starttiden `createdFrom` ingår men inte sluttiden `createdBefore`.

`skippedFileNameCount` — Varje sida visar hur många källor som hoppades över vid sökning på filnamn eftersom fillistan saknades.

`retentionReason=project` — Sparas så länge ett projekt använder källan. `retentionReason=job` — Sparas så länge ett jobb använder källan.

`retention.state=none`, `retention.reasons=["revision"]` — Sparas så länge ett projekt använder källan. `retention.reasons=["job"]` — Sparas så länge ett jobb använder källan.

Använd en renderingsnyckel med `render:read:own` och underlagets ID från reservationen, jobbstatusen eller svaret från `create_source` (`source.id`) vid en direktanslutning till Remote MCP. Klara underlag som du äger och som kan hämtas fristående går att hämta så länge de lagras, även utan ett jobb eller efter ett misslyckat jobb. Möjligheten att hämta underlaget registreras när det skapas. Hämta underlag som skapades när ett projekt ändrades eller sparades via projektens API:er.

`create_source` återanvänder i första hand ett matchande underlag som kan hämtas. Om bara ett äldre underlag med okänt ursprung matchar sparas en kopia för hämtning om ägarens lagringskvot tillåter det. Annars returnerar verktyget det äldre underlaget med det valfria fältet `source.downloadUnavailableReason` satt till `"legacy_origin"`. ID:t fungerar fortfarande för rendering, men båda hämtningsvägarna returnerar `404 SOURCE_NOT_FOUND`.

För en enskild fil URL-kodar du hela den relativa sökvägen i ZIP-arkivet som värde för frågeparametern `path`. Behåll exakt stavning och skiftläge. Båda vägarna returnerar en bilaga med SHA-256 i `Content-Digest`, hexadecimal SHA-256 inom citattecken i `ETag` och storleken i byte i `X-Source-Download-Size`. Du kan ladda upp ZIP-arkivet igen.

`404` betyder att underlaget är okänt eller otillgängligt, eller att filen saknas. `409 SOURCE_NOT_READY` betyder att uppladdningen är ofullständig. `410` skiljer mellan `SOURCE_EXPIRED`, `SOURCE_DELETED` och `SOURCE_ARCHIVE_UNAVAILABLE` (arkivet saknas eller klarade inte integritetskontrollen). `429 SOURCE_DOWNLOAD_LIMIT` betyder att ägaren eller tjänsten har nått gränsen för samtidiga hämtningar. Försök igen när en överföring är klar.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` returnerar resultaten från ett avslutat jobb och det ursprungliga underlaget (`source.zip`) i en ZIP-fil. Du behöver den renderings-API-nyckel som äger jobbet, med `render:read:own`. Ingen `jobTicket` behövs. Utan `includeSource` innehåller ZIP-filen bara resultaten. Den omfattar resultat som fortfarande sparas; förhandsvisningar och loggar kan upphöra att gälla före PDF-filen. Alla filer kontrolleras innan överföringen börjar, och om någon inte är tillgänglig misslyckas hela begäran. Ett pågående jobb ger `409 JOB_NOT_FINISHED` och resultat som inte är tillgängliga ger `410 ARTIFACT_NOT_AVAILABLE`. Om anslutningen bryts i förtid är ZIP-filen ofullständig. Kassera den och försök igen.

`manifest.json` visar jobb, motor, tider, produktionsuppgifter, filstorlekar, SHA-256-värden och varför filer saknas. `source.zip` är oförändrad.

För sparade projekt innehåller ZIP-filen `source.zip` från den revision som användes för jobbet. För att hämta revisionen krävs även `render:project:read`. För utkast visar `omitted` orsaken `unsaved_draft` och hur du hämtar filerna. Om versionen fortfarande är aktuell kan du spara den som en revision och hämta den.

## Skapa ett jobb {#ジョブ作成}

### Metod 1. Förbered återanvändbart underlag innan du skapar jobbet (rekommenderas) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reservera underlaget.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**När du upprepar `POST` för samma åtgärd med samma giltiga `Idempotency-Key`**

Ändrad storlek eller SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Vid en identisk begäran beror svaret på status för Source.

- Aktiv reservation med en användbar nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Uppladdning pågår → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-filen finns och har den registrerade storleken → `200` (`uploadRequired: false`)
- `ready` — ZIP-filen saknas eller har en annan storlek → `409 SOURCE_NOT_READY`. Reservera igen med en ny nyckel.

2. Ladda bara upp arkivet om `uploadRequired: true`. Storlek och SHA-256 måste exakt matcha reservationen. Vid lyckad `PUT` returneras HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Skapa jobbet med färdigt `sourceId`. Standardvärdet för `entrypoint` är `main.tex` och för `outputs` är det `["pdf"]`. Det går inte att begära enbart `["svg"]`. Om det lediga utrymmet underskrider den inställda gränsen returnerar nya jobbförfrågningar `503 STORAGE_PRESSURE`. Det gäller även konvertering av sparade versioner, nya utkastförhandsvisningar och nya försök med enbart SVG. Reservationer i det äldre flödet med ett jobb kontrollerar utrymmet vid uppladdning. Om en administratör har slagit på den automatiska begränsningen returnerar nya jobbförfrågningar `503 RESOURCE_SHORTAGE` under en lång resursbrist. Mottagna jobb och upprepade förfrågningar med samma `Idempotency-Key` påverkas inte.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Svaret utelämnar `uploadTicket` och `uploadUrl` eftersom ZIP-arkivet redan är tillgängligt.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metod 2. Reservera och ladda upp direkt för ett enda jobb {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Skicka arkivet till returnerad `uploadUrl` (`/api/v1/jobs/{jobId}/source`) med `uploadTicket` och metoden `PUT`. Ett lyckat svar är HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Lagring av underlag och Idempotency-Key
>
> - **Föräldralösa underlag och referenser.** Den senare av den ursprungliga tidsgränsen (normalt 1 timme, justerbar från 5 minuter till 24 timmar med `source_orphan_retention_minutes`) och en eventuell lagringsfrist från renderingen gäller. När ett engångsjobb tas emot sparas underlagets lagringstid (normalt 7 dagar). Ett senare engångsjobb kan förlänga tidsgränsen för ett delat underlag. Sparade versioner, utkastunderlag och äldre jobb utan lagringspolicy för underlag kan göra underlaget tillgängligt för återanvändning även efter tidsgränsen. Om tiden redan gått ut när den sista sådana referensen försvinner blir underlaget otillgängligt och kan rensas. En referens gör inte ett underlag som håller på att laddas upp eller tas bort redo igen.
> - **Betydelse av `expiresAt`.** När `uploadRequired` är `true` anger underlagsbiljetten när uppladdningsreservationen löper ut (10 minuter). För ett färdigt underlag anger den tidsgränsen som beskrivs ovan. Nedladdningsmetadata på [underlagssidan i webbappen](/sv/docs/web/#source-downloads) använder samma tidsgräns. Där är `expiresAt` lika med `null` om referenser gör att underlaget kan återanvändas eller om det inte går att ladda ned. En MCP-`sourceRef` gäller i högst 15 minuter och förlänger inte lagringstiden.
> - Hur underlaget skapades avgör om det går att hämta som fristående underlag. Äldre underlag där det går att fastställa att de skapades fristående går också att hämta. Ett äldre underlag med okänt ursprung kan fortfarande gå att rendera. Hämta indata för projektversioner via projektets nedladdningsanrop.
> - **Hantering av `Idempotency-Key`.** Vid återanvändning av ett identiskt ZIP-arkiv registreras nyckeln i 24 timmar från godtagandet. Upprepad sändning förlänger inte tiden. Under perioden ger annat innehåll `409`, utgånget ursprungsunderlag `410`, borttaget underlag `404` och pågående uppladdning `409`. Efter 24 timmar kan nyckeln återanvändas utan att invänta periodisk rensning. Det återställer inte ursprungsunderlaget.

### Tidig tillgång till PDF och nya SVG-försök {#pdfの先行公開とsvgの再試行}

För webb och CLI, se [Hämta PDF, PNG och SVG](/sv/docs/outputs/).

- **Tidig åtkomst och `stages`.** I ett jobb med PDF och SVG kan verifierad PDF och förhandsvisningar hämtas innan SVG är klart. Övergripande `status` anger hela uppsättningens resultat. `stages.pdf` (med `sha256`) och `stages.svg` (med `attempt`) anger status, sluttid och fel för respektive fas. Fälten härleds inte för äldre jobb.
- **Försök igen med endast SVG.** Använd `POST /api/v1/render-tickets` med API-nyckelautentisering (`jobTicket` godtas inte), innehållet `{"retrySvgJobId":"job_..."}` och en `Idempotency-Key`. Ursprungligt `jobTicket` returneras. Extraktionen körs om utan att kompilera PDF på nytt eller förlänga lagringstiden. Högst 8 försök inklusive det första tillåts om underlag, PDF och körmiljö matchar. SVG-diagnostik finns i `svg/compile.log`, `svg/errors.json` och `svg/dependencies.json`.

> [!DETAILS] Koordinater och schema för svg/manifest.json (schemaVersion 2)
>
> SVG-filer sparas som `svg/objects/math-NNNNNN.svg` eller `tikz-NNNNNN.svg` med `Content-Type: image/svg+xml` och `Content-Disposition: attachment`. Fel antal objekt eller aktivt innehåll (externa referenser, skript eller händelseattribut) gör att hela jobbet misslyckas. `svg/manifest.json` anger kopplingarna. Nya resultat använder alltid `schemaVersion: 2` och version `1` kan fortfarande läsas. Om inget extraheras är `objects` en tom array.
>
> - **Koordinater (`coordinateSystem`).** `id` och `page` börjar på 1. Enheten är PDF-punkter (1/72 tum). Origo är övre vänstra hörnet, med x åt höger och y nedåt.
> - **Känd position (`placementStatus: "known"`)**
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
> - **Okänd position (`placementStatus: "unknown"`).** Om SyncTeX till exempel inte kan skilja flera uttryck på samma rad utelämnas `page`, `x` och `y` utan att koordinater uppskattas. Då anger `width` och `height` måtten på den extraherade SVG-filen, inte positionen i PDF-filen. Kontrollera `schemaVersion` och `placementStatus` innan du lägger objektet ovanpå PDF-filen.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Ladda upp ZIP-arkivet {#zipアップロード}

Ändpunkten laddar upp ett ZIP-arkiv till ett jobb som reserverats med det äldre flödet. Använd `PUT /api/v1/sources/{sourceId}/content` för ett underlag som förberetts separat.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Jobbstatus {#ジョブ状態}

| Status | Betydelse | Klientåtgärd |
| --- | --- | --- |
| `reserved` / `uploading` | Reserverat eller under uppladdning | Skicka ZIP före utgångstiden |
| `queued` / `validating` / `running` | I kö, validering eller kompilering | Vänta mellan statusanropen |
| `succeeded` | Lyckades | Hämta PDF och önskade filer |
| `failed` / `timeout` / `rejected` | Fel, tidsgräns eller avvisning | Kontrollera felen |
| `canceled` | Avbrutet | Skapa ett nytt jobb vid behov |
| `deleting` / `deleted` / `expired` | Under borttagning, borttaget eller utgånget | Skapa ett nytt jobb vid behov |

### Lagring och skydd för pågående hämtningar {#render-retention}

`retention.deadline`, `retention.reasons` — Tidsgräns och skäl för lagring av indata eller resultat. Länken har en egen giltighetstid. `none` = Utan tidsgräns, `unknown` = Okänt.

Efter automatisk rensning av engångsresultat kan du köra jobbet igen så länge Source och jobbhistoriken finns kvar.

Resultat från nya jobb sparas som standard i 7 dagar för engångsrendering och 30 dagar för rendering av projektversioner. Tiden räknas från PDF-publiceringen eller från jobbets slut eller senaste uppdatering. Efter utgången går det inte att påbörja en hämtning även om filer väntar på rensning. Det gäller webb, API, renderaren och Remote MCP. Hämtningar, återläsning av ZIP och MCP-läsningar som startats i tid förnyar ett skydd mot radering endast under dataöverföringen. Det släpps vid avslut eller frånkoppling. Vid onormalt avbrott går det ut 5 minuter efter senaste förnyelsen. Om förnyelsen misslyckas avbryts överföringen utan att utgångna filer återaktiveras.

Varje nytt jobb sparar lagringsinställningarna när det tas emot. Ändringar gäller nya jobb. PDF-filen och publicerade SVG-resultat från en [slutversion av ett projekt](/sv/docs/projects/#project-final-version) sparas utan tidsgräns. Se [lagringsinställningar i administrationen](/sv/docs/server-setup/#render-retention-controls). Separat skydd finns kvar när du ändrar slutversionen. Ta bort båda skydden innan du tar bort ett jobb eller projekt eller försöker skapa SVG igen.

## Vanliga fel {#共通エラー}

Ange värdet i svarshuvudet `X-Request-Id` när du rapporterar ett fel. Vid standardfel i JSON har `error.requestId` samma värde. Använd svarshuvudet för MCP och OAuth.

HTTP-API:erna returnerar svarshuvudet både när begäran lyckas och när den misslyckas. De godtar ett id på 1–128 ASCII-tecken (bokstäver, siffror, `_`, `-`, `=`). Om id:t saknas, är ogiltigt eller följer ett känt format för inloggningsuppgifter genererar de ett UUID. Huvudet loggas, så ange aldrig inloggningsuppgifter eller dokumentinnehåll där. Den offentliga MCP-gatewayen tilldelar alltid ett nytt UUID och skickar det vidare till Renderer vid autentiserade HTTPS-anrop.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-status | Betydelse | När ska klienten försöka igen? |
| --- | --- | --- |
| `400` | Ogiltiga indata, HTTP-huvuden eller ZIP-innehåll | Rätta data före omsändning |
| `401` / `403` | Ogiltig eller utgången token eller otillräcklig behörighet | Kontrollera inloggningsuppgifter och rättigheter |
| `404` / `410` | Jobbet eller filen saknas, tillhör en annan nyckel eller underlaget har gått ut | Skapa ett nytt jobb vid behov |
| `408` | `UPLOAD_TIMEOUT` | Försök ladda upp igen |
| `409` | Oförenligt tillstånd eller konflikt med `Idempotency-Key` | Kontrollera aktuell status |
| `429` / `503` | Frekvensgräns, kapacitetsbrist, full kö eller underhåll | Vänta före nästa försök |

## Exempel med curl {#curlの例}

Detta fullständiga Bash-exempel för Linux reserverar underlag, laddar upp `source.zip`, frågar efter status varannan sekund upp till 60 gånger och sparar PDF-filen. Kör det i ZIP-arkivets katalog. Du behöver `curl`, `jq`, `sha256sum` och `uuidgen`. För egen drift ändrar du `base`.

> [!DETAILS] Ladda upp ett ZIP-arkiv och hämta PDF-filen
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

Om jobbet fortfarande pågår efter 60 frågor kan du använda visat `jobId` för att kontrollera samma jobb senare. Om `jobTicket` går ut, anropa `POST /api/v1/job-tickets/{jobId}` med API-nyckeln som skapade jobbet. Följande exempel omfattar reservation och uppladdning av ZIP.

## PowerShell {#powershell}

> [!DETAILS] PowerShell-exempel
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

> [!DETAILS] Exempel i JavaScript / TypeScript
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

> [!DETAILS] Python-exempel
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

## Extra teckensnitt {#追加フォント}

Uppladdade teckensnitt är privata. Endast administratörer kan dela sina egna. Andra kan läsa originalet via TeX. Dela bara om vidare spridning är tillåten.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Skicka en TTF-, OTF-, TTC- eller OTC-fil på högst 32 MiB till `POST /api/v1/fonts` som `application/octet-stream`. Gränsen för `licenseText` är 64 KiB. Servern registrerar det ursprungliga `.otc`-namnet och sparar filen som `.ttc`. En namnkonflikt stoppar hela importen. För alla format jämförs de sparade filnamnen utan att skilja på stora och små bokstäver.

Använd ett filnamn i ASCII på högst 128 byte inklusive filändelsen.
Skicka en JSON-rad i UTF-8, LF och teckensnittets byte. Ange den totala storleken i Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Ange `fontIds` när du renderar en Source och sparar en version. Redigeringar och utkastets förhandsvisning ärver valet. MCP tillåter inte uppladdning av teckensnitt. Extra teckensnitt kräver LuaLaTeX eller XeLaTeX. Välj högst 16 teckensnitt (64 MiB). `"fontIds": ["font_…"]`

När du försöker spara ett utkast igen spelar ordningen i `fontIds` ingen roll. Utelämna fältet för att ärva teckensnitten eller skicka `[]` för att rensa urvalet.

Regular och Bold i samma familj kan ha separata filer. Använd unika filnamn och stilnamn. Vikt, lutning eller bredd måste skilja sig åt. Välj ett variabelt typsnitt som det enda i sin familj.

Kontrollera teckensnitt genom att skicka `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` eller `{"projectId":"project_…","revisionId":"revision_…"}` till `POST /api/v1/fonts/check`. Svaret innehåller `items`, `candidates`, `unavailable`, `truncated`.

Lägg till `"diagnosis":{"characters":"A字"}` för att få lokal diagnostik i `diagnosis.items` i samma ordning. Textprovet får innehålla högst 32 UTF-16-kodenheter. `not_checked` betyder att uppgiften är obekräftad. Inga teckensnitt hämtas eller väljs.

Skicka `GET /api/v1/job-tickets/{jobId}/diagnostics` med `Prefer: diagnostics-fonts` för att få `diagnostics.missingFonts`.

Administratörer kan skicka `{"fontIds":["font_…"]}` till `/fonts/export` och skicka den mottagna `application/octet-stream`-filen till `/fonts/import` (≤ 16 teckensnitt, 32 MiB). Rensa utgångna uppladdningar genom att skicka `{}` till `/fonts/diagnose` och använda returnerat `plan` i `{"repair":"…"}`.

När du sparar kontrolleras också att ärvda teckensnitt fungerar med den valda motorn. Varje process kan exportera två paket åt gången. `503 FONT_EXPORT_BUSY` innebär att du ska vänta det antal sekunder som anges i `Retry-After` innan du försöker igen.

Kontrollera att licensen tillåter serveranvändning, inbäddning och delning. Ladda upp en fil i taget utan arkiv.

Använd LuaLaTeX för variabla teckensnitt. Färgteckensnitt stöds inte. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

I `faces[]` är `version` versionen från filen eller en tom sträng om versionen är okänd. `licenseName` och `licenseText` visas bara när de går att läsa. Du kan registrera ett teckensnitt även om `fsType` inte är noll. Om inbäddning nekas vid konverteringen kan diagnostiken visa `font-embedding-restricted`.
