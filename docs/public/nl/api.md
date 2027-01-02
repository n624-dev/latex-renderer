---
slug: api
category: API
title: Openbare API
description: Verstuur een ZIP via HTTP, volg de conversie en download de PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "0c845e6a525e"
translatedFrom: "ce91cc588729"
---

## Werkwijze {#利用の流れ}

Zorg voor een sleutel van de render-API (`lrk_...`) en een [ondersteund ZIP-archief](/nl/docs/projects/#構成). Zie het [curl-voorbeeld](#curlの例) om de volledige werkwijze te testen.

1. **Reserveer de invoer.** Bereken de ZIP-grootte in bytes en de SHA-256. Reserveer de set bronbestanden (Source) met `POST /api/v1/source-tickets`.
2. **Upload de ZIP.** Alleen als `uploadRequired` gelijk is aan `true`, gebruik je de geretourneerde URL met het kortlevende `uploadTicket` om de ZIP via `PUT` te versturen. Een identieke geldige ZIP van dezelfde gebruiker wordt hergebruikt.
3. **Maak de taak.** Gebruik de voorbereide `sourceId` en het relatieve pad van het hoofddocument (`entrypoint`) in `POST /api/v1/render-tickets`. Voor één conversie kun je ook de [oudere werkwijze](#ジョブ作成) gebruiken waarin stap 1 tot en met 3 zijn gecombineerd.
4. **Controleer de status en download de bestanden.** Vraag met het kortlevende `jobTicket` regelmatig `GET /api/v1/jobs/{jobId}` op en download na afloop de PDF en andere bestanden.

De OpenAPI-definities beschrijven [reserveringen en taken maken (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) en [bestanden uploaden en resultaten downloaden (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Authenticatie en scopes {#認証とスコープ}

Geef alle toegangsgegevens mee in de HTTP-header `Authorization: Bearer <TOKEN>`.

- **API-sleutel (`lrk_...`).** Voor invoer reserveren, taken aanmaken, projecten beheren, een taaktoken opnieuw uitgeven (`job-tickets`) en de SVG-extractie opnieuw proberen.
  - `render:create` staat toe om taken en projecten te maken, projecten te hernoemen of te verwijderen, revisies op te slaan en de bescherming ervan in te stellen.
  - `render:read:own` staat toe om kortlevende tokens van eigen taken te vernieuwen en projecten en geschiedenis op te vragen.
  - `render:project:read` — Bestanden, verschillen en Source-ZIP’s van opgeslagen revisies lezen, het opslaggebruik van het project bekijken en het opschonen van revisies plannen. Selecteer dit uitdrukkelijk bij het uitgeven van de sleutel.
  - `render:project:state:read` — Documentvoorwaarden, de goedgekeurde revisie en vastgelegde PDF-beoordelingen lezen.
  - `render:project:state:write` — Documentvoorwaarden wijzigen, een revisie goedkeuren en een PDF-beoordeling vastleggen.
  - `render:project:delete` — Opgeslagen revisies opschonen.
  - `render:draft:read` — De metagegevens en bestanden van het gedeelde concept lezen.
  - `render:draft:write` — Gedeelde concepten openen, bewerken en opslaan.
  - `render:pdf:inspect` — PDF-inspecties aanvragen en lezen voor taken van die sleutel.
  - `render:fonts:prepare` — Local MCP mag alleen privélettertypen van de sleuteleigenaar ophalen en registreren. Zonder deze optie verschijnt het hulpmiddel niet in de lijst. Ook `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` zijn vereist. Bestaande sleutels krijgen dit recht niet bij vervanging, updates of opnieuw verbinden. [Gewijzigde rechten sinds v1.12.2 Stable](/nl/docs/updates/#permission-changes)
- **Kortlevende tokens (`uploadTicket` en `jobTicket`).** Voor het uploaden van een ZIP, status opvragen, annuleren, bestanden downloaden of een taak verwijderen. Voor annuleren of verwijderen met een vernieuwd ticket heeft de sleutel ook `render:create` nodig.

Selecteer bij het uitgeven van de sleutel uitdrukkelijk de rechten om de documentstatus te lezen of te wijzigen en revisies op te schonen.

> [!WARNING]
> Houd de API-sleutel, `uploadTicket` en `jobTicket` uit logbestanden, URL-querystrings en invoer-ZIP's.

Als je in het beheer een API-sleutel roteert, kan de nieuwe sleutel voor bestaande taken tokens vernieuwen, het aanmaakantwoord met dezelfde `Idempotency-Key` opnieuw ophalen en de SVG-extractie opnieuw proberen. De oude sleutel en de bijbehorende tokens vervallen direct. Taken in de wachtrij kunnen doorgaan als de nieuwe sleutel renderrechten heeft. Dit geldt voor rotaties die na de upgrade zijn uitgevoerd.

Afzonderlijk uitgegeven sleutels krijgen bij deze bewerkingen `404`, ook als ze bij hetzelfde serviceaccount horen. Trek een gecompromitteerde sleutel in. Een gebruiker deelt invoer en opgeslagen projecten tussen de eigen sleutels en kan van gedeelde invoer een nieuwe taak maken. Staat er bij een item in de geschiedenis `detailAccess: "different_connection"`, open de details dan met de verbinding waarvan de taak is.

## API-endpoints {#apiエンドポイント}

| Methode | Pad | Doel |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Taakgeschiedenis (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Controleren of de gateway antwoordt. Geen authenticatie nodig. HEAD geeft geen inhoud terug. |
| `GET` | `/api/v1/source-tickets` | Huidige ZIP-limieten opvragen met een API-sleutel voor renderen |
| `POST` | `/api/v1/source-tickets` | Invoer reserveren of een ZIP van dezelfde gebruiker hergebruiken |
| `PUT` | `/api/v1/sources/{sourceId}/content` | De invoer-ZIP uploaden en verifiëren |
| `GET` | `/api/v1/sources/downloads/list` | Bronnen voor losse renderopdrachten weergeven, nieuwste eerst (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | De status, vervaltijd en bestandslijst van een bron voor een losse renderopdracht ophalen |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Download het originele ZIP-bestand van een bron voor een losse renderopdracht |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Download de oorspronkelijke bytes van het bestand dat je met `path` opgeeft |
| `POST` | `/api/v1/render-tickets` | Een taak maken vanuit invoer, SVG opnieuw proberen of een upload voor één taak reserveren |
| `POST` | `/api/v1/job-tickets/{jobId}` | Een `jobTicket` opnieuw uitgeven voor een eigen taak |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | De resultaten van een voltooide taak als één ZIP ophalen (met bron via `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | De ZIP rechtstreeks uploaden via de oudere werkwijze voor één taak |
| `GET` | `/api/v1/jobs/{jobId}` | Taakstatus en fouten opvragen |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Een wachtende of lopende taak annuleren |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | PDF, logboeken, gestructureerde fouten of SVG ophalen |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Een voorbeeld `page-N.png` ophalen (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Een voltooide taak voor verwijdering markeren |
| `GET` / `POST` | `/api/v1/projects` | Opgeslagen projecten opvragen of maken |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Details en revisies opvragen, het project hernoemen of verwijderen (de vermelding verbergen) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Metagegevens en bestandslijst van het gedeelde concept ophalen |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Tekst uit de opgegeven conceptversie lezen |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Een gedeeld concept openen |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Een reeks wijzigingen op precies de opgegeven conceptversie toepassen |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Een PDF-voorbeeld van de opgegeven versie maken of hergebruiken |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Een concept als onveranderlijke revisie opslaan |

### Omgeving, lettertypen en diagnostiek {#api-environment}

Resultaten met `not_checked` zijn niet geverifieerd. Bij het zoeken naar pakketten kunt u ook namen van distributies en hulpbestanden vinden.

| Methode | Pad | Doel |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | De renderomgeving en limieten opvragen |
| `GET` | `/api/v1/environment/profiles` | Schrijfprofielen en hun controlestatus opvragen |
| `POST` | `/api/v1/environment/packages/check` | Controleren of de opgegeven pakketten zijn geïnstalleerd |
| `GET` | `/api/v1/environment/packages/search` | Pakketnamen zoeken |
| `GET` | `/api/v1/fonts` | Lettertypen tonen (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Vereiste lettertypen controleren (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Lettertypepakket importeren (Alleen beheerders, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Lettertypepakket exporteren (Alleen beheerders, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Lettertypeopslag controleren (Alleen beheerders, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Lettertype uploaden (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Details van lettertype tonen (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Delen met iedereen (alleen beheerders) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Lettertype uitschakelen (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Lettertype verwijderen (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Controleren of de opgegeven lettertypen zijn geïnstalleerd |
| `GET` | `/api/v1/environment/fonts/search` | Lettertypenamen zoeken |
| `POST` | `/api/v1/environment/requirements/check` | Documentvereisten met de Runtime vergelijken |
| `POST` | `/api/v1/environment/requirements/probe` | Een klein proefdocument in de wachtrij zetten of het resultaat lezen |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Een nieuwe taak in de wachtrij zetten met de bewaarde invoer en instellingen van een voltooide taak |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Een deel van de diagnose lezen |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Het logboek lezen op bytepositie of regelnummer |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | De identificaties van invoer, Runtime en uitvoer van de taak lezen |
| `POST` | `/api/v1/pdf-inspections/compare` | De inspectieresultaten van twee PDF’s vergelijken |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Een inspectie van de opgegeven PDF lezen of aanvragen |

Gebruik `Prefer: render-production-v1` voor uitvoeringsdetails of `Prefer: render-production-v2` om ook lettertypegegevens op te vragen. Oudere servers kunnen een onbekende voorkeur negeren en HTTP 200 teruggeven. Ontbreekt bij v2 het veld `production` in het manifest of `executionComparison` in de PDF-vergelijking, herhaal dan dat verzoek met v1.

`fontEvidence` / `fontDiff` — Namen, insluiting en deelverzamelingen van PDF-lettertypen worden apart vergeleken van de geregistreerde versies die per taak zijn vastgezet. Er start geen nieuwe inspectie. Ontbrekende of onvolledige gegevens worden overgeslagen.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Bekijk invoer, omstandigheden en metingen per fase. Stel `limit` in en geef `page.nextOffset` als `offset` door voor de volgende pagina. (`Prefer: render-production-v5`) Met `render:pdf:inspect` kun je ook opgeslagen qpdf-meldingen lezen. De pdf kan soms nog worden geopend als de structuurcontrole mislukt.
  - **Controle van de PDF-structuur**
    - `passed` — Geslaagd
    - `failed` — Mislukt
    - `requires_review` — Controle nodig
    - `not_checked` — De PDF-structuur kon niet worden gecontroleerd. Vóór versie 8 kon een leesfout als een mislukte controle worden weergegeven. Vraag een nieuw rapport aan.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Het rapport toont maximaal zes regels van qpdf en vermeldt of er tekst is weggelaten. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Vraag eerst voor elke PDF een inspectie aan en wacht op beide rapporten. Vergelijk beide rapporten met de taak-ID’s en de SHA-256 van de PDF’s. Controleer metadata, tekst en pagina-afbeeldingen apart. Een hash alleen garandeert geen reproduceerbaarheid. PDF en SVG kunnen verschillen.

### Revisies en opslag {#api-revisions}

| Methode | Pad | Doel |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Voorbereide invoer als onveranderlijke revisie opslaan |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Taakgeschiedenis van een revisie opvragen |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Bestanden van een opgeslagen revisie weergeven of tekst lezen met `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Eén bestand vergelijken tussen twee opgeslagen revisies van hetzelfde project. Ga verder met `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Een revisie opnieuw converteren |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Voorwaarden, goedkeuring en desgewenst de wijzigingsgeschiedenis van revisies lezen |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Voorwaarden vervangen bij de verwachte versie |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | De goedgekeurde revisie instellen of wissen |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Bewaarinstellingen van projectresultaten tonen](/nl/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Onbeschermde resultaten verwijderen (`plan.cleanup`). Controleer en leg de gevolgen uit. Herhaal pas na bevestiging met `planHash`. Na vrijgave kunnen resultaten direct verlopen. `release-all` heft alle extra bescherming op. De definitieve versie blijft beschermd. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Definitieve projectversie](/nl/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Definitieve projectversie](/nl/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | PDF-beoordelingen van het project weergeven of vastleggen |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Opslaggebruik van het project, voor de eigenaar zichtbare Source-verwijzingen en accountquotum opvragen |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Expliciete bescherming van een opgeslagen revisie instellen of opheffen |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Opschonen van geselecteerde opgeslagen revisies plannen |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Opschonen met de hash van het huidige plan. Herhaal binnen 24 uur dezelfde selectie en hash om het oorspronkelijke resultaat op te halen. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Geef `planHash` mee als queryparameter om tot 24 uur na het opschonen te zien welke revisies zijn verwijderd. Een ontbrekend of verlopen resultaat geeft `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Precies de opgeslagen Source-ZIP downloaden |

> [!DETAILS] Opgeslagen projecten en onderhoudsmodi
>
> - **Voorbeeld van het gedeelde concept.** Stuur `version` met een API-sleutel die `render:create` en `render:draft:write` heeft. Met het token voor de ontvangen `jobId` kan dezelfde gebruiker de status en uitvoer van het voorbeeld lezen. Tokens voor gedeelde voorbeelden geven geen recht om te annuleren of te verwijderen.
> - Gebruik `cursor` en `pageSize` voor lijsten. Stuur `sourceId`, `entrypoint`, `displayName` en `originalFilename` naar `POST .../revisions` om een revisie op te slaan. Deze bewerking hergebruikt een revisie van hetzelfde project zonder auteursprofiel als `sourceId`, `entrypoint`, `engine`, `outputs` en `fontIds` overeenkomen. Renderen van een revisie (`POST .../render`) vereist een `Idempotency-Key` van 16 tot 200 tekens. Laat je `outputs` weg, dan gelden de oorspronkelijke instellingen.
> - **Beperkingen tijdens onderhoud**
>   - `reject-new-jobs` staat het bekijken, hernoemen en verwijderen van projecten, het opslaan van revisies en het voorbereiden van invoer toe. Nieuwe taken worden geweigerd.
>   - `read-only` — Lezen blijft mogelijk. Projectwijzigingen en het schrijven van bronbestanden zijn geblokkeerd, ook bij eerder gereserveerde uploads.
>   - `lockdown` (`503 LOCKDOWN`) — Nieuwe aanvragen, bekijken en downloaden zijn geblokkeerd. Overdrachten stoppen. Lopende taken gaan terug naar de wachtrij totdat een beheerder de noodstop opheft. Ook bij een korte stop gaan voorvertoningen, PDF-controles en documenttests terug naar de wachtrij.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Stel `pageSize` (1–50) in om de bestanden van het concept per pagina te bekijken. Geef `nextCursor` door als `cursor` tot `nextCursor` gelijk is aan `null`. Negeer bij `DRAFT_VERSION_CONFLICT` de eerdere pagina’s en begin opnieuw zonder `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filter de taken van het account op status, inclusief eenmalige taken. Voorbeelden van concepten zijn uitgesloten. Volgende pagina — `status=failed&cursor=<nextCursor>`.

Na automatisch opschonen blijven taken in de geschiedenis staan tot de bewaartermijn van de vermelding verstrijkt. Als `status` en `detailAccess` beide `expired` zijn, zijn de details niet meer beschikbaar.

**`POST /api/v1/projects`** De header `Idempotency-Key` is optioneel. Stuur dezelfde naam en sleutel binnen 24 uur opnieuw om de project-ID op te vragen. Bij een andere `displayName` geeft de server `409 IDEMPOTENCY_CONFLICT` terug. Als het project is verwijderd, geeft hij `410 IDEMPOTENT_RESOURCE_GONE` terug.

## Een bron voor een losse renderopdracht downloaden {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Zoek op een deel van het bestandspad, projectnaam of ID en aanmaakdatum (UTC). Je kunt filters combineren. Behoud de filters en gebruik `nextCursor` ook bij een lege pagina. `nextCursor` → `cursor`.

Geef in plaats van `date` twee UTC-tijdstippen op. Het begin `createdFrom` telt mee, het einde `createdBefore` niet.

`skippedFileNameCount` — Elke pagina vermeldt hoeveel bronnen bij het zoeken op bestandsnaam zijn overgeslagen omdat de bestandslijst ontbrak.

`retentionReason=project` — Bewaard zolang een project dit gebruikt. `retentionReason=job` — Bewaard zolang een taak dit gebruikt.

`retention.state=none`, `retention.reasons=["revision"]` — Bewaard zolang een project dit gebruikt. `retention.reasons=["job"]` — Bewaard zolang een taak dit gebruikt.

Gebruik een render-API-sleutel met `render:read:own` en het bron-ID uit de bronreservering, de taakstatus of het resultaat van `create_source` (`source.id`) bij een rechtstreekse Remote MCP-verbinding. Je kunt een beschikbare bron voor een losse renderopdracht downloaden als die van jou is en nog wordt bewaard, ook zonder bijbehorende taak of na een mislukte taak. Bij het aanmaken wordt vastgelegd of de bron kan worden gedownload. Gebruik de project-API’s voor bronnen die ontstaan bij het bewerken of opslaan van een project.

`create_source` hergebruikt bij voorkeur een passende bron die kan worden gedownload. Is de enige overeenkomst een oudere bron van onbekende herkomst, dan wordt een downloadbare kopie opgeslagen als het opslagquotum van de eigenaar dat toelaat. Anders geeft het hulpmiddel de oude bron terug met het optionele veld `source.downloadUnavailableReason` ingesteld op `"legacy_origin"`. Het ID blijft bruikbaar voor renderen, maar beide downloadroutes geven `404 SOURCE_NOT_FOUND` terug.

Codeer voor een enkel bestand het volledige relatieve pad binnen het ZIP-bestand als URL-waarde van de queryparameter `path`. Behoud de precieze spelling en hoofdletters. Beide routes sturen een bijlage terug met een SHA-256-`Content-Digest`, een hexadecimale SHA-256-`ETag` tussen aanhalingstekens en `X-Source-Download-Size` in bytes. Je kunt het ZIP-bestand opnieuw uploaden.

`404` betekent dat de bron onbekend of ontoegankelijk is, of dat het bestand ontbreekt. `409 SOURCE_NOT_READY` betekent dat de upload nog niet is voltooid. `410` maakt onderscheid tussen `SOURCE_EXPIRED`, `SOURCE_DELETED` en `SOURCE_ARCHIVE_UNAVAILABLE` (het archief ontbreekt of de integriteitscontrole is mislukt). `429 SOURCE_DOWNLOAD_LIMIT` geeft aan dat de eigenaar of de dienst het maximumaantal gelijktijdige downloads heeft bereikt. Probeer het opnieuw zodra een overdracht klaar is.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` geeft de resultaten van een voltooide taak en de originele bron (`source.zip`) in één ZIP terug. Je hebt de render-API-sleutel nodig waarvan de taak is, met `render:read:own`. Een `jobTicket` is niet nodig. Zonder `includeSource` bevat de ZIP alleen de resultaten. Het gaat om resultaten die nog worden bewaard; voorbeelden en logboeken kunnen eerder verlopen dan de PDF. Alle bestanden worden vóór de overdracht gecontroleerd en als er één niet beschikbaar is, mislukt het hele verzoek. Een lopende taak geeft `409 JOB_NOT_FINISHED` en niet-beschikbare resultaten geven `410 ARTIFACT_NOT_AVAILABLE`. Wordt de verbinding voortijdig verbroken, dan is de ZIP onvolledig. Gooi hem weg en probeer het opnieuw.

`manifest.json` vermeldt de taak, de engine, de tijden, de productiegegevens, de bestandsgroottes, de SHA-256-hashes en waarom bestanden ontbreken. `source.zip` blijft ongewijzigd.

Voor opgeslagen projecten bevat de ZIP het bestand `source.zip` van de revisie die voor de taak is gebruikt. Voor het downloaden van die revisie is ook `render:project:read` nodig. Bij concepten vermeldt `omitted` de reden `unsaved_draft` en de stappen om de bestanden op te halen. Als die versie nog actueel is, sla je deze op als revisie en download je die.

## Een taak maken {#ジョブ作成}

### Methode 1. Eerst herbruikbare invoer voorbereiden en dan een taak maken (aanbevolen) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reserveer de invoer.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Bij herhaling van `POST` voor dezelfde bewerking met dezelfde nog geldige `Idempotency-Key`**

Andere grootte of SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Bij een identiek verzoek hangt het antwoord af van de status van de Source.

- Actieve reservering met een bruikbare nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Upload bezig → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-bestand aanwezig met de geregistreerde grootte → `200` (`uploadRequired: false`)
- `ready` — ZIP-bestand ontbreekt of heeft een andere grootte → `409 SOURCE_NOT_READY`. Reserveer opnieuw met een nieuwe sleutel.

2. Upload de ZIP alleen als `uploadRequired: true`. Grootte en SHA-256 moeten exact overeenkomen met de reservering. Een geslaagde `PUT` geeft HTTP `204` terug.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Maak een taak met de voorbereide `sourceId`. De standaardwaarde van `entrypoint` is `main.tex` en die van `outputs` is `["pdf"]`. Alleen `["svg"]` aanvragen is niet toegestaan. Als de vrije ruimte onder het ingestelde minimum komt, geven nieuwe taakaanvragen `503 STORAGE_PRESSURE` terug. Dat geldt ook voor het omzetten van opgeslagen revisies, nieuwe conceptvoorbeelden en nieuwe pogingen voor alleen SVG. Reserveringen in de oudere werkwijze met één taak controleren de ruimte bij het uploaden. Als een beheerder de automatische limiet heeft ingeschakeld, geven nieuwe taakverzoeken bij een langdurig tekort aan bronnen `503 RESOURCE_SHORTAGE` terug. Dit geldt niet voor aangenomen taken en herhaalde verzoeken met dezelfde `Idempotency-Key`.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Het antwoord bevat geen `uploadTicket` en `uploadUrl` omdat de ZIP al beschikbaar is.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Methode 2. Rechtstreeks reserveren en uploaden voor één taak {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Verstuur de ZIP naar de geretourneerde `uploadUrl` (`/api/v1/jobs/{jobId}/source`) met het `uploadTicket` en de methode `PUT`. Een geslaagd antwoord is HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Bewaartermijn van invoer en Idempotency-Key
>
> - **Verweesde invoer en verwijzingen.** De laatste van de oorspronkelijke vervaltijd (standaard na 1 uur, via `source_orphan_retention_minutes` instelbaar van 5 minuten tot 24 uur) en een eventuele bewaartermijn voor de render geldt. Bij acceptatie van een eenmalige taak wordt de bewaartermijn van de bron vastgelegd (standaard 7 dagen). Een latere eenmalige taak kan de vervaltijd van een gedeelde bron opschuiven. Door opgeslagen revisies, conceptinvoer en oudere taken zonder bewaarbeleid voor invoer kan de bron ook na de vervaltijd beschikbaar blijven voor hergebruik. Is de vervaltijd verstreken wanneer de laatste van deze verwijzingen wegvalt, dan wordt de bron ontoegankelijk en kan deze worden opgeruimd. Een verwijzing maakt een bron die wordt geüpload of verwijderd niet opnieuw beschikbaar.
> - **Betekenis van `expiresAt`.** Als `uploadRequired` gelijk is aan `true`, geeft het bronticket aan wanneer de uploadreservering verloopt (na 10 minuten). Voor een bron die klaar is, vermeldt het ticket de hierboven beschreven vervaltijd. De downloadmetadata op de [bronpagina in de webapp](/nl/docs/web/#source-downloads) gebruiken dezelfde vervaltijd. Daar is `expiresAt` gelijk aan `null` als verwijzingen hergebruik mogelijk maken of als de bron niet kan worden gedownload. Een MCP-`sourceRef` is maximaal 15 minuten geldig en verlengt de bewaartermijn niet.
> - Of je een losse bron kunt downloaden, hangt af van hoe deze is aangemaakt. Oudere bronnen komen ook in aanmerking als hun losse oorsprong is vastgesteld. Een oude bron met onbekende oorsprong kan nog wel bruikbaar zijn voor renderen. Haal de invoer van projectrevisies op via de downloadroutes van projecten.
> - **Verwerking van `Idempotency-Key`.** Bij hergebruik van een identieke ZIP blijft de sleutel 24 uur vanaf acceptatie vastgelegd. Herhaald versturen verlengt dit niet. Binnen die termijn geeft andere inhoud `409`, verlopen oorspronkelijke invoer `410`, verwijderde invoer `404` en een nog lopende upload `409`. Na 24 uur kun je de sleutel weer gebruiken zonder te wachten op de periodieke opschoning. Dit herstelt de oorspronkelijke invoer niet.

### Vroegtijdig beschikbare PDF en nieuwe SVG-pogingen {#pdfの先行公開とsvgの再試行}

Zie [PDF, PNG en SVG downloaden](/nl/docs/outputs/) voor de werkwijze op het web en in de CLI.

- **Vroege toegang en `stages`.** Bij een taak met PDF en SVG zijn de geverifieerde PDF en voorbeelden al beschikbaar voordat de SVG's klaar zijn. De overkoepelende `status` geeft het resultaat van de set aan. `stages.pdf` (met `sha256`) en `stages.svg` (met `attempt`) geven de status, het voltooiingstijdstip en de fouten per fase. Voor oudere taken worden deze velden niet afgeleid.
- **Alleen SVG opnieuw proberen.** Gebruik `POST /api/v1/render-tickets` met API-sleutelauthenticatie (`jobTicket` wordt geweigerd), de inhoud `{"retrySvgJobId":"job_..."}` en een `Idempotency-Key`. De oorspronkelijke `jobTicket` wordt teruggegeven en de extractie wordt herhaald zonder de PDF opnieuw te compileren of de bewaartermijn te verlengen. Er zijn maximaal 8 pogingen inclusief de eerste mogelijk als invoer, PDF en uitvoeringsomgeving overeenkomen. SVG-diagnostiek staat in `svg/compile.log`, `svg/errors.json` en `svg/dependencies.json`.

> [!DETAILS] Coördinaten en schema van svg/manifest.json (schemaVersion 2)
>
> SVG's worden opgeslagen als `svg/objects/math-NNNNNN.svg` of `tikz-NNNNNN.svg` met `Content-Type: image/svg+xml` en `Content-Disposition: attachment`. Een afwijkend aantal objecten of actieve inhoud (externe verwijzingen, scripts of gebeurtenisattributen) laat de hele taak mislukken. `svg/manifest.json` legt de koppelingen vast. Nieuwe uitvoer gebruikt altijd `schemaVersion: 2`, terwijl versie `1` leesbaar blijft. Als er niets wordt geëxtraheerd, is `objects` een lege array.
>
> - **Coördinaten (`coordinateSystem`).** `id` en `page` beginnen bij 1. De eenheid is het PDF-punt (1/72 inch). De oorsprong ligt linksboven, met x naar rechts en y naar beneden.
> - **Bekende positie (`placementStatus: "known"`)**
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
> - **Onbekende positie (`placementStatus: "unknown"`).** Als SyncTeX bijvoorbeeld meerdere uitdrukkingen op één regel niet kan onderscheiden, worden `page`, `x` en `y` weggelaten zonder coördinaten te schatten. In dat geval zijn `width` en `height` de afmetingen van de geëxtraheerde SVG, niet de plaats in de PDF. Controleer `schemaVersion` en `placementStatus` voordat je het object over de PDF legt.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## De ZIP uploaden {#zipアップロード}

Dit endpoint uploadt een ZIP naar een taak die via de oudere werkwijze is gereserveerd. Gebruik voor apart voorbereide invoer `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Taakstatussen {#ジョブ状態}

| Status | Betekenis | Actie van de client |
| --- | --- | --- |
| `reserved` / `uploading` | Gereserveerd of upload bezig | Verstuur de ZIP voor de vervaltijd |
| `queued` / `validating` / `running` | In de wachtrij, validatie of compilatie | Wacht tussen statusverzoeken |
| `succeeded` | Geslaagd | Download de PDF en benodigde bestanden |
| `failed` / `timeout` / `rejected` | Mislukt, tijd verstreken of geweigerd | Bekijk de fouten |
| `canceled` | Geannuleerd | Maak zo nodig een nieuwe taak |
| `deleting` / `deleted` / `expired` | Wordt verwijderd, is verwijderd of is verlopen | Maak zo nodig een nieuwe taak |

### Bewaartermijn en bescherming van lopende downloads {#render-retention}

`retention.deadline`, `retention.reasons` — Bewaartermijn en redenen voor de invoer of het resultaat. De link verloopt apart. `none` = Geen einddatum, `unknown` = Onbekend.

Na automatische opruiming van eenmalige uitvoer kun je de taak opnieuw uitvoeren zolang de Source en de taakgeschiedenis beschikbaar zijn.

Resultaten van nieuwe taken verlopen standaard na 7 dagen voor eenmalige renders en na 30 dagen voor renders van projectrevisies. De termijn begint bij publicatie van de PDF of valt terug op het voltooien of de laatste update van de taak. Na het verlopen van de termijn kunnen geen downloads meer beginnen, ook als bestanden nog op opschoning wachten. Dit geldt voor de webapp, API, renderer en Remote MCP. Tijdig gestarte downloads, het ophalen van ZIP's en MCP-leesacties vernieuwen alleen tijdens de overdracht een reservering tegen verwijdering. Deze vervalt bij voltooiing of verbreken van de verbinding. Bij een abnormale onderbreking verloopt de reservering 5 minuten na de laatste vernieuwing. Mislukt de vernieuwing, dan wordt de overdracht gestopt zonder verlopen bestanden opnieuw beschikbaar te maken.

Elke nieuwe opdracht legt de bewaartermijnen vast bij acceptatie. Wijzigingen gelden voor nieuwe opdrachten. De PDF en gepubliceerde SVG-bestanden van een [definitieve projectversie](/nl/docs/projects/#project-final-version) hebben geen vervaldatum. Zie de [bewaarinstellingen in het beheergedeelte](/nl/docs/server-setup/#render-retention-controls). Afzonderlijke beveiligingen blijven gelden als je de definitieve versie wijzigt. Hef beide op voordat je een taak of project verwijdert of SVG opnieuw probeert.

## Veelvoorkomende fouten {#共通エラー}

Vermeld bij een foutmelding de waarde van de antwoordheader `X-Request-Id`. Bij standaardfouten in JSON bevat `error.requestId` dezelfde waarde. Gebruik voor MCP en OAuth de header.

De HTTP-API’s sturen deze header mee bij zowel geslaagde als mislukte verzoeken. Ze accepteren een ID van 1 tot 128 ASCII-tekens (letters, cijfers, `_`, `-`, `=`). Als de ID ontbreekt, ongeldig is of overeenkomt met een bekend formaat voor toegangsgegevens, genereren ze een UUID. De header wordt gelogd. Neem er daarom nooit toegangsgegevens of documentinhoud in op. De openbare MCP-gateway kent altijd een nieuwe UUID toe en geeft deze bij geauthenticeerde HTTPS-aanroepen door aan Renderer.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-status | Betekenis | Wanneer opnieuw proberen? |
| --- | --- | --- |
| `400` | Ongeldige invoer, headers of ZIP-inhoud | Corrigeer de gegevens voordat je ze verstuurt |
| `401` / `403` | Ongeldig of verlopen token of onvoldoende scope | Controleer inloggegevens en rechten |
| `404` / `410` | Taak of bestand ontbreekt, andere eigenaarssleutel of verlopen invoer | Maak zo nodig een taak |
| `408` | `UPLOAD_TIMEOUT` | Probeer opnieuw te uploaden |
| `409` | Onverenigbare status of conflict met `Idempotency-Key` | Vraag de huidige status op |
| `429` / `503` | Frequentielimiet, onvoldoende capaciteit, volle wachtrij of onderhoud | Wacht voordat je het opnieuw probeert |

## Voorbeeld met curl {#curlの例}

Dit complete Bash-voorbeeld voor Linux reserveert de invoer, uploadt `source.zip`, vraagt om de 2 seconden maximaal 60 keer de status op en slaat de PDF op. Voer het uit in de map met de ZIP. Je hebt `curl`, `jq`, `sha256sum` en `uuidgen` nodig. Pas voor een eigen server `base` aan.

> [!DETAILS] Een ZIP uploaden en de PDF downloaden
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

Is de taak na 60 controles nog niet klaar, gebruik dan de weergegeven `jobId` om dezelfde taak later op te vragen. Verloopt `jobTicket`, roep dan `POST /api/v1/job-tickets/{jobId}` aan met de API-sleutel waarmee de taak is gemaakt. De volgende voorbeelden behandelen het reserveren en uploaden van de ZIP.

## PowerShell {#powershell}

> [!DETAILS] PowerShell-voorbeeld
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

> [!DETAILS] JavaScript-/TypeScript-voorbeeld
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

> [!DETAILS] Python-voorbeeld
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

## Extra lettertypen {#追加フォント}

Uploads zijn privé. Alleen beheerders kunnen hun eigen lettertypen delen. Anderen kunnen het origineel via TeX lezen. Deel alleen als herdistributie is toegestaan.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Stuur een TTF-, OTF-, TTC- of OTC-bestand van maximaal 32 MiB als `application/octet-stream` naar `POST /api/v1/fonts`. De limiet voor `licenseText` is 64 KiB. De server registreert de oorspronkelijke `.otc`-naam en slaat het bestand op als `.ttc`. Bij een naamconflict stopt de hele import. Voor alle indelingen worden de uiteindelijke bestandsnamen vergeleken zonder onderscheid tussen hoofdletters en kleine letters.

Gebruik een ASCII-bestandsnaam van maximaal 128 bytes inclusief de extensie.
Stuur één JSON-regel in UTF-8, LF en de bytes van het lettertype. Zet de totale grootte in Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Gebruik `fontIds` bij het renderen van een Source en het opslaan van een revisie. Bewerkingen en conceptvoorbeelden nemen de selectie over. Uploaden via MCP is niet mogelijk. Extra lettertypen vereisen LuaLaTeX of XeLaTeX. Kies maximaal 16 lettertypen (64 MiB). `"fontIds": ["font_…"]`

Bij een nieuwe poging om het concept op te slaan maakt de volgorde van `fontIds` niet uit. Laat het veld weg om de lettertypen over te nemen of stuur `[]` om de selectie te wissen.

Gebruik gerust aparte bestanden voor Regular en Bold van één familie. Kies unieke bestandsnamen en stijlnamen. Gewicht, helling of breedte moet verschillen. Kies een variabel lettertype als enige uit zijn familie.

Stuur `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` of `{"projectId":"project_…","revisionId":"revision_…"}` naar `POST /api/v1/fonts/check` om lettertypen te controleren. Het antwoord bevat `items`, `candidates`, `unavailable`, `truncated`.

Voeg `"diagnosis":{"characters":"A字"}` toe voor lokale resultaten in `diagnosis.items` in dezelfde volgorde. Het tekstvoorbeeld mag maximaal 32 UTF-16-code-eenheden bevatten. `not_checked` betekent dat de controle niet is uitgevoerd. Er worden geen lettertypen gedownload of geselecteerd.

Stuur `GET /api/v1/job-tickets/{jobId}/diagnostics` met `Prefer: diagnostics-fonts` om `diagnostics.missingFonts` te krijgen.

Beheerders kunnen `{"fontIds":["font_…"]}` naar `/fonts/export` sturen en het ontvangen `application/octet-stream`-bestand naar `/fonts/import` (≤ 16 lettertypen, 32 MiB) sturen. Stuur `{}` naar `/fonts/diagnose` en gebruik de ontvangen `plan` in `{"repair":"…"}` om verlopen uploads op te ruimen.

Bij het opslaan wordt ook gecontroleerd of overgenomen lettertypen met de gekozen engine werken. Elk proces kan twee pakketten tegelijk exporteren. `503 FONT_EXPORT_BUSY` betekent dat u het aantal seconden in `Retry-After` moet wachten voordat u het opnieuw probeert.

Controleer of de licentie servergebruik, insluiten en delen toestaat. Upload één bestand tegelijk, zonder archief.

Gebruik LuaLaTeX voor variabele lettertypen. Kleurenlettertypen worden niet ondersteund. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

In `faces[]` bevat `version` de versie uit het bestand of een lege tekenreeks als de versie onbekend is. `licenseName` en `licenseText` verschijnen alleen als ze leesbaar zijn. Je kunt een lettertype ook registreren als `fsType` niet nul is. Als insluiten tijdens de conversie wordt geweigerd, kan de diagnose `font-embedding-restricted` vermelden.
