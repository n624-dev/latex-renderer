---
slug: api
category: API
title: Veřejné API
description: Odešlete ZIP přes HTTP, sledujte stav převodu a stáhněte PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "76223d56747d"
translatedFrom: "ce91cc588729"
---

## Průběh zpracování {#利用の流れ}

Připravte si klíč vykreslovacího API (`lrk_...`) a [podporovaný ZIP](/cs/docs/projects/#構成). Celý postup si můžete vyzkoušet v [příkladu s curl](#curlの例).

1. **Rezervujte vstup.** Spočítejte velikost ZIP v bajtech a SHA-256. Pomocí `POST /api/v1/source-tickets` rezervujte sadu zdrojových souborů (Source).
2. **Nahrajte ZIP.** Pouze pokud `uploadRequired` má hodnotu `true`, odešlete ZIP na vrácenou adresu pomocí krátkodobého `uploadTicket` a metody `PUT`. Pokud již existuje totožný platný ZIP téhož uživatele, použije se znovu.
3. **Vytvořte úlohu.** Předejte připravené `sourceId` a relativní cestu hlavního dokumentu (`entrypoint`) do `POST /api/v1/render-tickets`. Pro jediný převod můžete použít i [starší postup](#ジョブ作成), který spojuje kroky 1 až 3.
4. **Sledujte stav a stáhněte výsledek.** S krátkodobým `jobTicket` se pravidelně dotazujte na `GET /api/v1/jobs/{jobId}` a po dokončení stáhněte PDF a další soubory.

Definice OpenAPI pokrývají [rezervaci a vytváření úloh (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) a [nahrávání a stahování výsledků (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Ověření a rozsahy oprávnění {#認証とスコープ}

Všechny přihlašovací údaje předávejte v hlavičce HTTP `Authorization: Bearer <TOKEN>`.

- **Klíč API (`lrk_...`).** Slouží k rezervaci vstupů, vytváření úloh, práci s projekty, opětovnému vydání tokenu úlohy (`job-tickets`) a opakování SVG.
  - `render:create` umožňuje vytvářet úlohy, vytvářet, přejmenovávat a mazat projekty, ukládat revize a nastavovat jejich ochranu.
  - `render:read:own` umožňuje obnovovat krátkodobé tokeny vlastních úloh a číst projekty a historii.
  - `render:project:read` — čtení souborů, rozdílů a ZIP Source uložených revizí, zjištění využitého místa projektu a plánování čištění revizí. Při vydání klíče jej vyberte výslovně.
  - `render:project:state:read` — čtení podmínek dokumentu, přijaté revize a záznamů o kontrole PDF.
  - `render:project:state:write` — změna podmínek dokumentu, přijetí revize a záznam kontroly PDF.
  - `render:project:delete` — provedení čištění uložených revizí.
  - `render:draft:read` — čtení metadat a souborů sdíleného konceptu.
  - `render:draft:write` — otevírání, úpravy a ukládání sdílených konceptů.
  - `render:pdf:inspect` — vyžádání a čtení kontrol PDF pro úlohy, které patří danému klíči.
  - `render:fonts:prepare` — Local MCP bude stahovat a registrovat pouze soukromá písma vlastníka klíče. Bez této volby se nástroj v seznamu nezobrazí. Nástroj vyžaduje také `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Výměna klíče, aktualizace ani opětovné připojení toto oprávnění ke stávajícím klíčům nepřidá. [Změny oprávnění od v1.12.2 Stable](/cs/docs/updates/#permission-changes)
- **Krátkodobé tokeny (`uploadTicket` a `jobTicket`).** Slouží k nahrání ZIP, čtení stavu, zrušení, stažení souborů nebo odstranění úlohy. Ke zrušení nebo odstranění úlohy s obnoveným lístkem potřebuje klíč také `render:create`.

Oprávnění ke čtení nebo změně stavu dokumentu a k provedení čištění revizí vyberte při vydání klíče výslovně.

> [!WARNING]
> Klíč API, `uploadTicket` ani `jobTicket` nevkládejte do protokolů, řetězců dotazů URL ani vstupních ZIP.

Při obměně klíče API ve správě může nový klíč u stávajících úloh obnovovat tokeny, znovu získat odpověď na vytvoření se stejnou `Idempotency-Key` a opakovat extrakci SVG. Starý klíč a jeho tokeny okamžitě přestanou platit. Úlohy ve frontě mohou pokračovat, pokud má nový klíč oprávnění k vykreslování. Platí to pro obměny provedené po aktualizaci.

Samostatně vydané klíče dostanou u těchto operací `404`, i když patří ke stejnému servisnímu účtu. Kompromitovaný klíč zneplatněte. Uživatel sdílí vstupy a uložené projekty mezi svými klíči a ze sdíleného vstupu může vytvořit novou úlohu. Pokud má položka historie `detailAccess: "different_connection"`, otevřete podrobnosti připojením, kterému úloha patří.

## Koncové body API {#apiエンドポイント}

| Metoda | Cesta | Účel |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Historie úloh (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Kontrola, zda brána odpovídá. Bez ověření. HEAD nevrací tělo. |
| `GET` | `/api/v1/source-tickets` | Zjištění aktuálních limitů ZIP pomocí klíče API pro vykreslování |
| `POST` | `/api/v1/source-tickets` | Rezervace vstupu nebo opětovné použití ZIP stejného uživatele |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Nahrání a ověření vstupního ZIP |
| `GET` | `/api/v1/sources/downloads/list` | Vypíše vstupy pro jednorázové vykreslení od nejnovějších (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Získá stav, dobu platnosti a seznam souborů vstupu pro jednorázové vykreslení |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Stáhne původní ZIP vstupu pro jednorázové vykreslení |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Stáhne původní bajty souboru určeného parametrem `path` |
| `POST` | `/api/v1/render-tickets` | Vytvoření úlohy ze vstupu, opakování SVG nebo rezervace nahrávání pro jedinou úlohu |
| `POST` | `/api/v1/job-tickets/{jobId}` | Opětovné vydání `jobTicket` pro vlastní úlohu |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Získání výstupů dokončené úlohy v jednom ZIP (se vstupem při `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Přímé nahrání ZIP ve starším postupu pro jedinou úlohu |
| `GET` | `/api/v1/jobs/{jobId}` | Získání stavu a chyb úlohy |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Zrušení čekající či probíhající úlohy |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Získání PDF, protokolů, strukturovaných chyb nebo SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Získání náhledu `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Označení dokončené úlohy k odstranění |
| `GET` / `POST` | `/api/v1/projects` | Výpis nebo vytvoření uložených projektů |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Čtení podrobností a revizí, přejmenování nebo odstranění projektu (skrytí záznamu) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Získání metadat a seznamu souborů sdíleného konceptu |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Čtení textu ze zadané verze konceptu |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Otevření sdíleného konceptu |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Použití sady změn na přesně určenou verzi konceptu |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Vytvoření nebo opětovné použití náhledu PDF zadané verze |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Uložení konceptu jako neměnné revize |

### Prostředí, písma a diagnostika {#api-environment}

Výsledky označené jako `not_checked` nejsou ověřené. Při hledání balíčků se mohou zobrazit také názvy distribucí a pomocné soubory.

| Metoda | Cesta | Účel |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Zjištění prostředí pro vykreslování a limitů |
| `GET` | `/api/v1/environment/profiles` | Čtení profilů pro tvorbu dokumentů a stavu jejich ověření |
| `POST` | `/api/v1/environment/packages/check` | Kontrola, zda jsou zadané balíčky nainstalované |
| `GET` | `/api/v1/environment/packages/search` | Vyhledávání názvů balíčků |
| `GET` | `/api/v1/fonts` | Vypsat písma (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Zkontrolovat potřebná písma (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importovat balíček písem (Pouze správci, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Exportovat balíček písem (Pouze správci, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Zkontrolovat úložiště písem (Pouze správci, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Nahrát písmo (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Zobrazit podrobnosti písma (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Sdílet se všemi (jen správci) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Zakázat písmo (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Smazat písmo (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Kontrola, zda jsou zadaná písma nainstalovaná |
| `GET` | `/api/v1/environment/fonts/search` | Vyhledávání názvů písem |
| `POST` | `/api/v1/environment/requirements/check` | Porovnání požadavků dokumentu s Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Zařazení malého zkušebního dokumentu do fronty nebo čtení výsledku |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Zařazení nové úlohy s uchovaným vstupem a nastavením dokončené úlohy |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Čtení části diagnostiky |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Čtení protokolu podle posunu v bajtech nebo čísla řádku |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Čtení identifikátorů vstupů, Runtime a výstupů úlohy |
| `POST` | `/api/v1/pdf-inspections/compare` | Porovnání výsledků kontroly dvou PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Čtení nebo vyžádání kontroly zadaného PDF |

Pro podrobnosti o běhu použijte `Prefer: render-production-v1`. Pokud chcete i údaje o písmech, použijte `Prefer: render-production-v2`. Starší servery mohou nepodporovanou předvolbu ignorovat a vrátit HTTP 200. Pokud ve verzi v2 v manifestu chybí `production` nebo v porovnání PDF chybí `executionComparison`, zopakujte daný požadavek s v1.

`fontEvidence` / `fontDiff` — Názvy, vložení a podmnožiny písem v PDF se porovnávají odděleně od registrovaných verzí připnutých ke každé úloze. Nová kontrola se nespustí. Chybějící nebo neúplné záznamy se přeskočí.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Zkontrolujte vstupy, podmínky a měření jednotlivých fází. Nastavte `limit` a pro další stránku předejte `page.nextOffset` jako `offset`. (`Prefer: render-production-v5`) S oprávněním `render:pdf:inspect` můžete číst i uložená hlášení qpdf. PDF se může otevřít i při chybě kontroly struktury.
  - **Kontrola struktury PDF**
    - `passed` — V pořádku
    - `failed` — Neúspěšná
    - `requires_review` — Vyžaduje kontrolu
    - `not_checked` — Strukturu PDF se nepodařilo zkontrolovat. Před verzí 8 se chyba čtení mohla zobrazit jako neúspěšná kontrola. Vyžádejte si novou zprávu.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Zpráva uvádí až šest řádků hlášení qpdf a označuje zkrácení. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Nejprve požádejte o kontrolu obou souborů PDF a počkejte na obě zprávy. Porovnejte obě zprávy podle ID úloh a SHA-256 souborů PDF. Zvlášť zkontrolujte metadata, text a obrazy stránek. Samotný otisk nezaručuje opakovatelnost. PDF a SVG se mohou lišit.

### Revize a úložiště {#api-revisions}

| Metoda | Cesta | Účel |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Uložení připraveného vstupu jako neměnné revize |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Získání historie úloh revize |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Seznam souborů uložené revize nebo čtení textu pomocí `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Porovnání jednoho souboru ve dvou uložených revizích téhož projektu. Pokračujte pomocí `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Opětovný převod revize |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Čtení podmínek, přijetí a volitelně historie změn revizí |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Nahrazení podmínek v očekávané verzi |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Nastavení nebo zrušení přijaté revize |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Zobrazit uchování výstupů projektu](/cs/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Smazat nechráněné výsledky (`plan.cleanup`). Zkontrolujte a vysvětlete dopady. Až po potvrzení zopakujte s `planHash`. Po zrušení ochrany může platnost ihned skončit. `release-all` zruší veškerou dodatečnou ochranu. Finální verze zůstane chráněná. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Finální verze projektu](/cs/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Finální verze projektu](/cs/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Seznam nebo zápis kontrol PDF projektu |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Zjištění místa využitého projektem, odkazů na Source viditelných vlastníkovi a kvóty účtu |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Nastavení nebo zrušení výslovné ochrany uložené revize |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Plánování čištění vybraných uložených revizí |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Provedení čištění s aktuálním hashem plánu. Opakování stejného výběru a hashe do 24 hodin vrátí původní výsledek. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Zadáním parametru `planHash` zjistíte do 24 hodin po čištění, které revize byly odstraněny. Chybějící nebo prošlý výsledek vrátí `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Stažení přesného ZIP Source uložené revize |

> [!DETAILS] Uložené projekty a režimy údržby
>
> - **Náhled sdíleného konceptu.** S klíčem API, který má `render:create` a `render:draft:write`, odešlete `version`. Po získání tokenu pro vrácené `jobId` může stejný uživatel číst stav a výstupy náhledu. Tokeny sdílených náhledů nemají oprávnění ke zrušení ani smazání.
> - K stránkování slouží `cursor` a `pageSize`. Pro uložení revize odešlete v `POST .../revisions` pole `sourceId`, `entrypoint`, `displayName` a `originalFilename`. Tato operace znovu použije revizi téhož projektu bez autorského profilu, pokud se shodují `sourceId`, `entrypoint`, `engine`, `outputs` a `fontIds`. Vykreslení revize (`POST .../render`) vyžaduje `Idempotency-Key` o délce 16 až 200 znaků. Pokud vynecháte `outputs`, použijí se počáteční nastavení.
> - **Omezení během údržby**
>   - `reject-new-jobs` povoluje čtení, přejmenování a odstranění projektů, ukládání revizí a přípravu vstupů. Nové úlohy se odmítají.
>   - `read-only` — Čtení je povoleno. Změny projektů a zápis zdrojů jsou blokovány včetně dříve rezervovaných nahrávání.
>   - `lockdown` (`503 LOCKDOWN`) — Nové požadavky, prohlížení a stahování jsou zablokovány. Přenosy se přeruší. Rozpracované úlohy se vrátí do fronty a počkají, až správce obnoví provoz. I při krátkém zastavení se náhledy, kontroly PDF a testy dokumentů vrátí do fronty.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Pro čtení seznamu souborů konceptu po stránkách nastavte `pageSize` (1–50). Předávejte `nextCursor` jako `cursor`, dokud `nextCursor` nemá hodnotu `null`. Při chybě `DRAFT_VERSION_CONFLICT` zahoďte předchozí stránky a začněte znovu bez `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtrujte úlohy účtu podle stavu včetně jednorázových úloh. Náhledy konceptů se nezobrazují. Další stránka — `status=failed&cursor=<nextCursor>`.

Po automatickém úklidu zůstávají úlohy v historii až do vypršení platnosti záznamu. Když mají `status` a `detailAccess` hodnotu `expired`, podrobnosti nejsou dostupné.

**`POST /api/v1/projects`** Hlavička `Idempotency-Key` je volitelná. Pro získání ID projektu odešlete stejný název a klíč znovu do 24 hodin. Změna `displayName` vrátí `409 IDEMPOTENCY_CONFLICT`. Pokud byl projekt odstraněn, server vrátí `410 IDEMPOTENT_RESOURCE_GONE`.

## Stažení vstupu pro jednorázové vykreslení {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Hledejte podle části cesty, názvu nebo ID projektu a data vytvoření (UTC). Filtry lze kombinovat. Ponechte filtry a použijte `nextCursor` i na prázdné stránce. `nextCursor` → `cursor`.

Místo `date` zadejte dva časy v UTC. Začátek `createdFrom` se započítává, konec `createdBefore` nikoli.

`skippedFileNameCount` — Každá stránka uvádí počet zdrojů, které vyhledávání podle názvu přeskočilo kvůli chybějícímu seznamu souborů.

`retentionReason=project` — Uchovává se, dokud jej používá projekt. `retentionReason=job` — Uchovává se, dokud jej používá úloha.

`retention.state=none`, `retention.reasons=["revision"]` — Uchovává se, dokud jej používá projekt. `retention.reasons=["job"]` — Uchovává se, dokud jej používá úloha.

Použijte klíč API pro vykreslování s oprávněním `render:read:own` a ID vstupu z rezervace, ze stavu úlohy nebo z výsledku `create_source` (`source.id`) při přímém spojení přes Remote MCP. Připravený vlastní vstup způsobilý ke stažení jako jednorázový lze stáhnout po dobu jeho uchování, i bez úlohy nebo po jejím selhání. Způsobilost se zaznamená při vytvoření. Vstupy vytvořené úpravou nebo uložením projektu stahujte přes projektové API.

`create_source` přednostně použije shodný vstup, který lze stáhnout. Pokud najde pouze starší vstup neznámého původu, uloží kopii ke stažení, dovoluje-li to úložná kvóta vlastníka. Jinak vrátí starší vstup s volitelným polem `source.downloadUnavailableReason` nastaveným na `"legacy_origin"`. Jeho ID dál funguje při vykreslování, ale obě trasy pro stažení vracejí `404 SOURCE_NOT_FOUND`.

Při stažení jednoho souboru zakódujte celou jeho relativní cestu v ZIPu jako hodnotu parametru `path` v URL. Zachovejte původní zápis i velikost písmen. Obě trasy vracejí přílohu se SHA-256 v hlavičce `Content-Digest`, SHA-256 v šestnáctkové podobě v uvozovkách v `ETag` a s velikostí v bajtech v `X-Source-Download-Size`. Stažený ZIP lze znovu nahrát.

`404` znamená neznámý či nepřístupný vstup nebo chybějící soubor. `409 SOURCE_NOT_READY` znamená nedokončené nahrávání. `410` rozlišuje `SOURCE_EXPIRED`, `SOURCE_DELETED` a `SOURCE_ARCHIVE_UNAVAILABLE` (archiv chybí nebo neprošel kontrolou integrity). `429 SOURCE_DOWNLOAD_LIMIT` znamená, že vlastník nebo služba dosáhli limitu souběžných stahování. Zkuste to znovu po dokončení některého přenosu.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` vrátí v jednom ZIP výstupy dokončené úlohy a její původní vstup (`source.zip`). Je potřeba klíč API pro vykreslování, kterému úloha patří, s oprávněním `render:read:own`. `jobTicket` není potřeba. Bez `includeSource` obsahuje ZIP pouze výstupy. Zahrnuje výstupy, které jsou stále uchovávány; náhledy a protokoly mohou vypršet dříve než PDF. Všechny soubory se před zahájením přenosu zkontrolují, a pokud některý není dostupný, selže celý požadavek. Běžící úloha vrátí `409 JOB_NOT_FINISHED`, nedostupné výstupy `410 ARTIFACT_NOT_AVAILABLE`. Pokud se spojení předčasně přeruší, je ZIP neúplný. Zahoďte ho a zkuste to znovu.

`manifest.json` uvádí úlohu, engine, časy, údaje o vytvoření, velikosti souborů, otisky SHA-256 a důvody vynechání. `source.zip` zůstává beze změny.

U uložených projektů obsahuje ZIP soubor `source.zip` z revize použité pro úlohu. Stažení této revize vyžaduje také `render:project:read`. U konceptů uvádí `omitted` důvod `unsaved_draft` a postup získání souborů. Pokud je verze stále aktuální, uložte ji jako revizi a stáhněte ji.

## Vytvoření úlohy {#ジョブ作成}

### Metoda 1. Příprava opakovaně použitelného vstupu před vytvořením úlohy (doporučeno) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Rezervujte vstup.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Při opakování požadavku `POST` pro stejnou operaci se stejným platným klíčem `Idempotency-Key`**

Jiná velikost nebo jiný SHA-256 → `409 IDEMPOTENCY_CONFLICT`. U stejného požadavku závisí odpověď na stavu Source.

- Aktivní rezervace s použitelným nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Probíhá nahrávání → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP je uložen a má zaznamenanou velikost → `200` (`uploadRequired: false`)
- `ready` — ZIP chybí nebo má jinou velikost → `409 SOURCE_NOT_READY`. Proveďte novou rezervaci s novým klíčem.

2. ZIP nahrajte pouze při `uploadRequired: true`. Jeho velikost a SHA-256 musejí přesně odpovídat rezervaci. Úspěšný požadavek `PUT` vrátí HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Z připraveného `sourceId` vytvořte úlohu. Výchozí hodnotou `entrypoint` je `main.tex` a výchozí hodnotou `outputs` je `["pdf"]`. Samotné `["svg"]` nelze požadovat. Pokud volné místo klesne pod nastavené minimum, nové požadavky na úlohy vrátí `503 STORAGE_PRESSURE`. Totéž platí pro převody uložených revizí, nové náhledy konceptů a opakování samotného SVG. Rezervace ve starším postupu pro jednu úlohu kontrolují místo při odesílání. Pokud správce zapnul automatické omezení, nové požadavky na úlohy vrátí při dlouhém nedostatku prostředků `503 RESOURCE_SHORTAGE`. Přijatých úloh a opakovaných požadavků se stejným `Idempotency-Key` se to netýká.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Odpověď vynechá `uploadTicket` a `uploadUrl`, protože ZIP je již k dispozici.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metoda 2. Rezervace a přímé nahrání pro jedinou úlohu {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Odešlete ZIP na vrácenou adresu `uploadUrl` (`/api/v1/jobs/{jobId}/source`) s `uploadTicket` pomocí metody `PUT`. Úspěšná odpověď je HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Uchování vstupů a Idempotency-Key
>
> - **Osiřelé vstupy a odkazy.** Platí pozdější z původní lhůty (výchozí 1 hodina, pomocí `source_orphan_retention_minutes` lze nastavit 5 minut až 24 hodin) a případné lhůty uchování po vykreslení. Při přijetí jednorázové úlohy se zaznamená doba uchování vstupu (výchozí 7 dní). Další jednorázová úloha může lhůtu sdíleného vstupu prodloužit. Uložené revize, vstupy konceptů a starší úlohy bez nastavené doby uchování vstupu mohou umožnit opětovné použití i po uplynutí lhůty. Pokud lhůta vypršela a zanikne poslední takový odkaz, vstup přestane být dostupný a může být vyčištěn. Odkaz nevrátí nedokončené nahrávání ani odstraňovaný vstup do připraveného stavu.
> - **Význam `expiresAt`.** Pokud má `uploadRequired` hodnotu `true`, lístek ke vstupu uvádí konec rezervace pro nahrání (10 minut). U připraveného vstupu uvádí výše popsanou lhůtu. Stejnou lhůtu používají údaje pro stažení na [stránce vstupu ve webové aplikaci](/cs/docs/web/#source-downloads). Pokud odkazy umožňují vstup dál používat nebo jej nelze stáhnout, mají tyto údaje v poli `expiresAt` hodnotu `null`. Platnost MCP `sourceRef` je nejvýše 15 minut a dobu uchování neprodlužuje.
> - Možnost stažení jednorázového vstupu závisí na tom, jak vznikl. Stáhnout lze i starší vstupy s prokazatelně jednorázovým původem. Starší vstup neznámého původu může stále sloužit k vykreslení. Vstupy revizí stahujte přes projektové rozhraní.
> - **Zpracování `Idempotency-Key`.** Při opětovném použití stejného ZIP se klíč zaznamená na 24 hodin od přijetí. Opakované odeslání tuto dobu neprodlouží. V tomto období jiný obsah vrátí `409`, vypršení původního vstupu `410`, odstraněný vstup `404` a probíhající nahrávání `409`. Po 24 hodinách můžete klíč znovu použít bez čekání na pravidelné čištění. Původní vstup se tím neobnoví.

### Včasná dostupnost PDF a opakování SVG {#pdfの先行公開とsvgの再試行}

Postup pro web a CLI popisuje [Získání PDF, PNG a SVG](/cs/docs/outputs/).

- **Dřívější přístup a `stages`.** U úlohy s PDF a SVG jsou ověřené PDF a náhledy dostupné před dokončením SVG. Celkové `status` označuje výsledek sady. `stages.pdf` (s `sha256`) a `stages.svg` (s `attempt`) uvádějí stav, čas dokončení a chyby každé fáze. U starších úloh se pole zpětně neodvozují.
- **Opakování pouze SVG.** Použijte `POST /api/v1/render-tickets` s ověřením klíčem API (`jobTicket` se nepřijímá), tělem `{"retrySvgJobId":"job_..."}` a `Idempotency-Key`. Vrátí se původní `jobTicket` a zopakuje se extrakce bez nového překladu PDF či prodloužení uchování. Pokud vstup, PDF a prostředí odpovídají, je povoleno nejvýše 8 pokusů včetně prvního. Diagnostiku SVG obsahují `svg/compile.log`, `svg/errors.json` a `svg/dependencies.json`.

> [!DETAILS] Souřadnice a schéma svg/manifest.json (schemaVersion 2)
>
> SVG se ukládají jako `svg/objects/math-NNNNNN.svg` nebo `tikz-NNNNNN.svg` spolu s `Content-Type: image/svg+xml` a `Content-Disposition: attachment`. Neshoda počtu objektů nebo aktivní obsah (externí odkazy, skripty či atributy událostí) způsobí selhání celé úlohy. `svg/manifest.json` popisuje přiřazení. Nové výstupy vždy používají `schemaVersion: 2`, ale čtení verze `1` je nadále podporováno. Pokud se nic neextrahuje, `objects` je prázdné pole.
>
> - **Souřadnice (`coordinateSystem`).** `id` i `page` začínají na 1. Jednotkou je bod PDF (1/72 palce). Počátek je vlevo nahoře, osa x směřuje doprava a osa y dolů.
> - **Známá poloha (`placementStatus: "known"`)**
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
> - **Neznámá poloha (`placementStatus: "unknown"`).** Pokud SyncTeX například nerozliší více výrazů na stejném řádku, `page`, `x` a `y` se vynechají bez odhadu souřadnic. Hodnoty `width` a `height` pak měří extrahované SVG a neurčují polohu v PDF. Než umístíte objekt přes PDF, zkontrolujte `schemaVersion` a `placementStatus`.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Nahrání ZIP {#zipアップロード}

Tento koncový bod nahrává ZIP k úloze rezervované starším postupem. Pro samostatně připravený vstup použijte `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Stavy úlohy {#ジョブ状態}

| Stav | Význam | Co má klient udělat |
| --- | --- | --- |
| `reserved` / `uploading` | Rezervováno nebo probíhá nahrávání | Odeslat ZIP před vypršením |
| `queued` / `validating` / `running` | Ve frontě, ověřování nebo překlad | Mezi dotazy vyčkat |
| `succeeded` | Úspěch | Stáhnout PDF a potřebné soubory |
| `failed` / `timeout` / `rejected` | Selhání, překročení času nebo odmítnutí | Zkontrolovat chyby |
| `canceled` | Zrušeno | V případě potřeby vytvořit novou úlohu |
| `deleting` / `deleted` / `expired` | Odstraňuje se, odstraněno nebo vypršelo | V případě potřeby vytvořit novou úlohu |

### Uchování a ochrana probíhajícího stahování {#render-retention}

`retention.deadline`, `retention.reasons` — Termín a důvody uchování vstupu nebo výsledku. Odkaz má vlastní platnost. `none` = Bez termínu, `unknown` = Neznámé.

Po automatickém odstranění jednorázových výstupů lze úlohu opakovat, dokud jsou dostupné Source a historie úlohy.

Výsledky nových úloh standardně vyprší po 7 dnech u jednorázového vykreslení a po 30 dnech u vykreslení revize projektu. Lhůta začíná zveřejněním PDF, případně dokončením či poslední aktualizací úlohy. Po vypršení lhůty nelze začít stahovat, i když soubory ještě čekají na vyčištění. Platí to pro web, API, vykreslovací službu i Remote MCP. Včas zahájená stažení, načítání ZIP a čtení MCP obnovují ochranu proti smazání pouze během přenosu dat. Při dokončení nebo odpojení se ochrana uvolní. Při nestandardním přerušení přenosu vyprší 5 minut po posledním obnovení. Selhání obnovení zastaví přenos bez opětovného zpřístupnění vypršených souborů.

Každá nová úloha si při přijetí uloží nastavení uchování. Změny platí pro nové úlohy. [Finální verze projektu](/cs/docs/projects/#project-final-version) uchovává vybrané PDF a zveřejněné výstupy SVG bez časového omezení. Viz [nastavení uchování ve správě](/cs/docs/server-setup/#render-retention-controls). Samostatná ochrana zůstává i po změně finální verze. Před smazáním úlohy či projektu nebo opakováním tvorby SVG zrušte obě ochrany.

## Časté chyby {#共通エラー}

Při hlášení chyby uveďte hodnotu hlavičky odpovědi `X-Request-Id`. Ve standardní chybové odpovědi JSON má stejnou hodnotu i pole `error.requestId`. U MCP a OAuth použijte hlavičku.

Rozhraní HTTP API vracejí tuto hlavičku při úspěchu i při chybě. Přijímají ID o délce 1 až 128 znaků ASCII (písmena, číslice, `_`, `-`, `=`). Pokud ID chybí, není platné nebo odpovídá známému formátu přihlašovacích údajů, vygenerují UUID. Hodnota hlavičky se zapisuje do protokolu, proto do ní nikdy nevkládejte přihlašovací údaje ani obsah dokumentů. Veřejná brána MCP vždy přidělí nové UUID a předá ho službě Renderer při ověřených voláních přes HTTPS.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Stav HTTP | Význam | Kdy opakovat |
| --- | --- | --- |
| `400` | Neplatný vstup, hlavičky nebo obsah ZIP | Opravit data před odesláním |
| `401` / `403` | Neplatný token, vypršení nebo chybějící oprávnění | Ověřit údaje a oprávnění |
| `404` / `410` | Chybějící úloha či soubor, jiný klíč vlastníka nebo vypršelý vstup | V případě potřeby vytvořit úlohu |
| `408` | `UPLOAD_TIMEOUT` | Opakujte nahrávání |
| `409` | Nekompatibilní stav nebo konflikt `Idempotency-Key` | Zkontrolovat aktuální stav |
| `429` / `503` | Omezení četnosti, nedostatek kapacity, plná fronta nebo údržba | Před dalším pokusem vyčkat |

## Příklad s curl {#curlの例}

Tento úplný příklad pro Bash v Linuxu rezervuje vstup, nahraje `source.zip`, zkontroluje stav nejvýše 60krát v intervalu 2 sekund a uloží PDF. Spusťte jej v adresáři se ZIP. Potřebujete `curl`, `jq`, `sha256sum` a `uuidgen`. Pro vlastní server změňte `base`.

> [!DETAILS] Nahrání ZIP a stažení PDF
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

Pokud po 60 dotazech úloha ještě neskončila, zkontrolujte ji později pomocí zobrazeného `jobId`. Vyprší-li `jobTicket`, zavolejte `POST /api/v1/job-tickets/{jobId}` s klíčem API, který úlohu vytvořil. Následující příklady zahrnují rezervaci a nahrání ZIP.

## PowerShell {#powershell}

> [!DETAILS] Příklad v PowerShellu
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

> [!DETAILS] Příklad v JavaScriptu / TypeScriptu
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

> [!DETAILS] Příklad v Pythonu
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

## Další písma {#追加フォント}

Nahraná písma jsou soukromá. Jen správci mohou sdílet svá písma. Ostatní mohou číst originál přes TeX. Sdílejte jen písma s povoleným dalším šířením.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Na `POST /api/v1/fonts` odešlete soubor TTF, OTF, TTC nebo OTC do 32 MiB jako `application/octet-stream`. Limit pro `licenseText` je 64 KiB. Server zaznamená původní název `.otc` a uloží soubor jako `.ttc`. Při shodě názvů se celý import zastaví. U všech formátů se uložené názvy porovnávají bez ohledu na velikost písmen.

Název souboru v ASCII může mít nejvýše 128 bajtů včetně přípony.
Odešlete jeden řádek JSON v UTF-8, LF a bajty písma. Do Content-Length zadejte celkovou velikost.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Při vykreslení Source a uložení revize použijte `fontIds`. Úpravy a náhled konceptu přebírají výběr. MCP neumožňuje nahrát písma. Další písma vyžadují LuaLaTeX nebo XeLaTeX. Vyberte nejvýše 16 písem (64 MiB). `"fontIds": ["font_…"]`

Při opakování požadavku na uložení konceptu nezáleží na pořadí `fontIds`. Vynecháním pole převezmete písma ze základní verze, odesláním `[]` výběr zrušíte.

V jedné rodině lze použít samostatné soubory Regular a Bold. Názvy souborů a stylů musí být různé. Musí se lišit tloušťka, sklon nebo šířka. Variabilní písmo vyberte jako jediné z dané rodiny.

Pro kontrolu písem odešlete `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` nebo `{"projectId":"project_…","revisionId":"revision_…"}` na `POST /api/v1/fonts/check`. Odpověď obsahuje `items`, `candidates`, `unavailable`, `truncated`.

Přidejte `"diagnosis":{"characters":"A字"}` a získáte výsledky místní diagnostiky v `diagnosis.items` ve stejném pořadí. Vzorek může obsahovat až 32 kódových jednotek UTF-16. `not_checked` znamená neověřeno. Písma se nestahují ani nevybírají.

K požadavku `GET /api/v1/job-tickets/{jobId}/diagnostics` přidejte `Prefer: diagnostics-fonts` a získáte `diagnostics.missingFonts`.

Správci mohou na `/fonts/export` odeslat `{"fontIds":["font_…"]}` a výsledný soubor `application/octet-stream` předat na `/fonts/import` (≤ 16 písem, 32 MiB). Pro odstranění starých nahrávek odešlete `{}` na `/fonts/diagnose` a vrácený `plan` použijte v `{"repair":"…"}`.

Při uložení se kontroluje i kompatibilita zděděných písem s vybraným enginem. Každý proces může exportovat dva balíčky současně. `503 FONT_EXPORT_BUSY` znamená, že před dalším pokusem máte počkat počet sekund uvedený v `Retry-After`.

Ověřte, zda licence dovoluje použití na serveru, vložení a sdílení. Nahrávejte soubory jednotlivě bez archivu.

Pro variabilní písma použijte LuaLaTeX. Barevná písma nejsou podporována. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

V `faces[]` je `version` verze ze souboru nebo prázdný řetězec, pokud není známa. `licenseName` a `licenseText` se vracejí jen tehdy, když je lze přečíst. Písmo lze registrovat i s nenulovým `fsType`. Pokud je vložení při převodu zakázáno, diagnostika může uvést `font-embedding-restricted`.
