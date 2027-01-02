---
slug: api
category: API
title: Julkinen API
description: Lähetä ZIP HTTP:n kautta, seuraa muunnosta ja lataa PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "2d028f47b9a3"
translatedFrom: "ce91cc588729"
---

## Työnkulku {#利用の流れ}

Tarvitset käännösrajapinnan API-avaimen (`lrk_...`) ja [tuetun ZIP-tiedoston](/fi/docs/projects/#構成). Kokeile koko työnkulkua [curl-esimerkillä](#curlの例).

1. **Varaa syöte.** Laske ZIP-tiedoston koko tavuina ja sen SHA-256-tiiviste. Varaa tiedostokokonaisuus (Source) pyynnöllä `POST /api/v1/source-tickets`.
2. **Lähetä ZIP.** Vain jos `uploadRequired` on `true`, lähetä ZIP palautettuun osoitteeseen lyhytikäisen tunnisteen `uploadTicket` avulla käyttäen menetelmää `PUT`. Saman käyttäjän identtinen ja kelvollinen ZIP käytetään uudelleen, jos se on jo palvelimella.
3. **Luo työ.** Anna valmis `sourceId` ja pääasiakirjan suhteellinen polku (`entrypoint`) pyynnössä `POST /api/v1/render-tickets`. Voit myös käyttää yksittäiselle muunnokselle [aiempaa työnkulkua](#ジョブ作成), jossa vaiheet 1–3 on yhdistetty.
4. **Tarkista tila ja lataa tulokset.** Kysele tila säännöllisesti lyhytikäisellä tunnisteella `jobTicket` osoitteesta `GET /api/v1/jobs/{jobId}` ja nouda työn päätteeksi PDF ja muut tiedostot.

OpenAPI-määritykset kattavat [varaukset ja töiden luomisen (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) sekä [syötteiden lähettämisen ja tulosten lataamisen (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Tunnistautuminen ja käyttöoikeudet {#認証とスコープ}

Lähetä kaikki tunnistetiedot HTTP-otsakkeessa `Authorization: Bearer <TOKEN>`.

- **API-avain (`lrk_...`).** Avaimella varataan syötteitä, luodaan töitä, käsitellään projekteja, myönnetään töille uusia tunnisteita (`job-tickets`) ja yritetään SVG-vaihetta uudelleen.
  - `render:create` sallii töiden luomisen, projektien luomisen, nimeämisen ja poistamisen sekä versioiden tallentamisen ja suojaamisen.
  - `render:read:own` sallii omien töiden lyhytikäisten tunnisteiden uusimisen sekä projektien ja historian lukemisen.
  - `render:project:read` — Lue tallennettujen versioiden tiedostoja, eroja ja Source-ZIP-tiedostoja, tarkista projektin tallennustilan käyttö ja suunnittele versioiden siivous. Valitse oikeus erikseen avainta myönnettäessä.
  - `render:project:state:read` — Lue asiakirjan ehdot, hyväksytty versio ja PDF-tarkastusten merkinnät.
  - `render:project:state:write` — Muuta asiakirjan ehtoja, hyväksy versio ja kirjaa PDF-tarkastus.
  - `render:project:delete` — Suorita tallennettujen versioiden siivous.
  - `render:draft:read` — Lue jaetun luonnoksen metatiedot ja tiedostot.
  - `render:draft:write` — Avaa, muokkaa ja tallenna jaettuja luonnoksia.
  - `render:pdf:inspect` — Pyydä ja lue avaimen omistamien töiden PDF-tarkistuksia.
  - `render:fonts:prepare` — Local MCP voi noutaa ja rekisteröidä vain avaimen omistajan yksityisiä fontteja. Ilman tätä valintaa työkalu ei näy luettelossa. Työkalu vaatii myös oikeudet `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Avaimen vaihto, päivitys tai yhteyden muodostaminen uudelleen ei lisää oikeutta nykyisiin avaimiin. [Käyttöoikeuksien muutokset version v1.12.2 Stable jälkeen](/fi/docs/updates/#permission-changes)
- **Lyhytikäiset tunnisteet (`uploadTicket` ja `jobTicket`).** Niillä lähetetään ZIP, tarkistetaan tila, perutaan työ, ladataan tiedostoja tai poistetaan työ. Peruminen tai poistaminen uusitulla lipulla vaatii avaimelta myös oikeuden `render:create`.

Valitse asiakirjan tilan lukemisen ja muuttamisen sekä versioiden siivouksen oikeudet erikseen avainta myönnettäessä.

> [!WARNING]
> Pidä API-avain, `uploadTicket` ja `jobTicket` poissa lokeista, URL-osoitteiden kyselymerkkijonoista ja syöte-ZIP-tiedostoista.

Kun API-avain vaihdetaan hallinnassa, uusi avain voi uusia olemassa olevien töiden tunnisteet, hakea luontivastauksen uudelleen samalla `Idempotency-Key`-arvolla ja yrittää SVG-poimintaa uudelleen. Vanha avain ja sen tunnisteet lakkaavat toimimasta heti. Jonossa olevat työt voivat jatkua, jos uudella avaimella on renderöintioikeus. Tämä koskee päivityksen jälkeen tehtyjä avainten vaihtoja.

Erikseen myönnetyt avaimet saavat näissä toiminnoissa vastauksen `404`, vaikka ne kuuluisivat samaan palvelutiliin. Mitätöi vaarantunut avain. Käyttäjän syötteet ja tallennetut projektit ovat yhteisiä kaikille hänen avaimilleen, ja yhteisestä syötteestä voi luoda uuden työn. Jos historian kohdassa on `detailAccess: "different_connection"`, avaa tiedot sillä yhteydellä, joka omistaa työn.

## API:n päätepisteet {#apiエンドポイント}

| Menetelmä | Polku | Tarkoitus |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Työhistoria (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Tarkista, vastaako yhdyskäytävä. Ei vaadi todennusta. HEAD ei palauta sisältöä. |
| `GET` | `/api/v1/source-tickets` | Lue nykyiset ZIP-rajat renderöintiin tarkoitetulla API-avaimella |
| `POST` | `/api/v1/source-tickets` | Varaa syöte tai käytä uudelleen saman käyttäjän ZIP-tiedostoa |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Lähetä ja tarkista syöte-ZIP |
| `GET` | `/api/v1/sources/downloads/list` | Luettele kertatöiden lähteet uusimmasta alkaen (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Hae kertatyön lähteen tila, vanhenemisaika ja tiedostoluettelo |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Lataa kertatyön alkuperäinen ZIP-paketti |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Lataa parametrin `path` osoittaman tiedoston alkuperäiset tavut |
| `POST` | `/api/v1/render-tickets` | Luo työ syötteestä, yritä SVG-vaihetta uudelleen tai varaa lähetys yksittäiselle työlle |
| `POST` | `/api/v1/job-tickets/{jobId}` | Myönnä omalle työlle uusi `jobTicket` |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Hae päättyneen työn tulokset yhtenä ZIP-tiedostona (syöte mukaan: `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Lähetä ZIP suoraan aiemmassa yksittäisen työn työnkulussa |
| `GET` | `/api/v1/jobs/{jobId}` | Hae työn tila ja virheet |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Peru jonossa tai käynnissä oleva työ |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Hae PDF, lokit, rakenteiset virheet tai SVG:t |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Hae esikatselu `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Merkitse päättynyt työ poistettavaksi |
| `GET` / `POST` | `/api/v1/projects` | Luettele tai luo tallennettuja projekteja |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Hae tiedot ja versiot, nimeä projekti uudelleen tai poista se (piilottaa tietueen) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Hae jaetun luonnoksen metatiedot ja tiedostoluettelo |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Lue tekstiä annetusta luonnosversiosta |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Avaa jaettu luonnos |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Tee joukko muutoksia täsmälleen annettuun luonnosversioon |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Luo annetun version PDF-esikatselu tai käytä valmista uudelleen |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Tallenna luonnos muuttumattomaksi versioksi |

### Ympäristö, fontit ja diagnostiikka {#api-environment}

Merkintä `not_checked` tarkoittaa, ettei tulosta ole tarkistettu. Pakettihaku voi löytää myös jakeluiden nimiä ja aputiedostoja.

| Menetelmä | Polku | Tarkoitus |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Lue renderöintiympäristön tiedot ja rajat |
| `GET` | `/api/v1/environment/profiles` | Lue kirjoitusprofiilit ja niiden tarkistuksen tila |
| `POST` | `/api/v1/environment/packages/check` | Tarkista, onko annetut paketit asennettu |
| `GET` | `/api/v1/environment/packages/search` | Hae pakettien nimiä |
| `GET` | `/api/v1/fonts` | Listaa fontit (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Tarkista tarvittavat fontit (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Tuo fonttipaketti (Vain ylläpitäjille, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Vie fonttipaketti (Vain ylläpitäjille, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Tarkista fonttivarasto (Vain ylläpitäjille, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Lataa fontti palvelimelle (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Näytä fontin tiedot (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Jaa kaikille (vain ylläpitäjät) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Poista fontti käytöstä (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Poista fontti (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Tarkista, onko annetut fontit asennettu |
| `GET` | `/api/v1/environment/fonts/search` | Hae fonttien nimiä |
| `POST` | `/api/v1/environment/requirements/check` | Vertaa asiakirjan vaatimuksia Runtimeen |
| `POST` | `/api/v1/environment/requirements/probe` | Lisää pieni koeasiakirja jonoon tai lue sen tulos |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Lisää jonoon uusi työ, joka käyttää päättyneen työn säilytettyä syötettä ja asetuksia |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Lue osa diagnostiikasta |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Lue lokia tavusijainnin tai rivinumeron mukaan |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Lue työn syötteiden, Runtimen ja tulosten tunnisteet |
| `POST` | `/api/v1/pdf-inspections/compare` | Vertaa kahden PDF:n tarkistustuloksia |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Lue tai pyydä annetun PDF:n tarkistus |

Saat suoritustiedot otsakkeella `Prefer: render-production-v1`. Jos tarvitset myös fonttitiedot, käytä otsaketta `Prefer: render-production-v2`. Vanha palvelin voi ohittaa tuntemattoman asetuksen ja palauttaa HTTP 200 -vastauksen. Jos v2-vastauksen manifestista puuttuu `production` tai PDF-vertailusta `executionComparison`, lähetä kyseinen pyyntö uudelleen versiolla v1.

`fontEvidence` / `fontDiff` — PDF:n fonttien nimiä, upotusta ja osajoukkoja verrataan erillään kuhunkin työhön kiinnitetyistä rekisteröidyistä versioista. Uutta tarkistusta ei aloiteta. Puuttuvat tai vajaat tiedot ohitetaan.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Tarkista syötteet, ehdot ja vaiheiden mittaukset. Määritä `limit` ja anna seuraavalla sivulla `page.nextOffset` parametrin `offset` arvoksi. (`Prefer: render-production-v5`) Oikeudella `render:pdf:inspect` voit lukea myös tallennetut qpdf-viestit. PDF voi avautua, vaikka rakenteen tarkistus epäonnistuisi.
  - **PDF-rakenteen tarkistus**
    - `passed` — Hyväksytty
    - `failed` — Hylätty
    - `requires_review` — Tarkistettava
    - `not_checked` — PDF-rakennetta ei voitu tarkistaa. Ennen versiota 8 lukuvirhe saattoi näkyä hylättynä tarkistuksena. Pyydä uusi raportti.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Raportissa näkyy enintään kuusi riviä qpdf-viestejä. Lyhennykset on merkitty. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Pyydä ensin kummankin PDF-tiedoston tarkistus ja odota molempia raportteja. Vertaa raportteja työn tunnuksen ja PDF-tiedoston SHA-256-tiivisteen avulla. Tarkista metatiedot, teksti ja sivukuvat erikseen. Pelkkä tiiviste ei takaa toistettavuutta. PDF ja SVG voivat erota toisistaan.

### Versiot ja tallennustila {#api-revisions}

| Menetelmä | Polku | Tarkoitus |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Tallenna valmis syöte muuttumattomaksi versioksi |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Hae version työhistoria |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Luettele tallennetun version tiedostot tai lue tekstiä antamalla `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Vertaa yhtä tiedostoa saman projektin kahden tallennetun version välillä. Jatka arvolla `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Muunna versio uudelleen |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Lue ehdot, hyväksyntä ja halutessasi versioiden muutoshistoria |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Korvaa ehdot odotetussa versiossa |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Aseta tai poista hyväksytty versio |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Näytä projektin tulosten säilytysasetukset](/fi/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Poista suojaamattomat tulokset (`plan.cleanup`). Tarkista ja selitä vaikutukset. Toista vasta vahvistuksen jälkeen käyttäen arvoa `planHash`. Suojauksen poisto voi vanhentaa tulokset heti. `release-all` poistaa kaikki lisäsuojaukset. Lopullinen versio pysyy suojattuna. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Projektin lopullinen versio](/fi/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Projektin lopullinen versio](/fi/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Luettele tai kirjaa projektin PDF-tarkastuksia |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Lue projektin tallennustila, omistajalle näkyvät Source-viittaukset ja tilin kiintiö |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Aseta tai poista tallennetun version erillinen suojaus |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Suunnittele valittujen tallennettujen versioiden siivous |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Suorita siivous nykyisen suunnitelman tiivisteellä. Sama valinta ja tiiviste palauttavat alkuperäisen tuloksen 24 tunnin ajan. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Anna `planHash` kyselyparametrina, niin näet 24 tunnin ajan siivouksesta, mitkä versiot poistettiin. Puuttuva tai vanhentunut tulos palauttaa `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Lataa täsmälleen tallennettu Source-ZIP |

> [!DETAILS] Tallennetut projektit ja huoltotilat
>
> - **Jaetun luonnoksen esikatselu.** Lähetä `version` API-avaimella, jolla on oikeudet `render:create` ja `render:draft:write`. Kun palautetun `jobId`-arvon tunniste haetaan, sama käyttäjä voi lukea esikatselun tilan ja tulokset. Jaettujen esikatselujen tunnisteilla ei voi peruuttaa eikä poistaa.
> - Sivuta luettelot parametreilla `cursor` ja `pageSize`. Tallenna versio lähettämällä `sourceId`, `entrypoint`, `displayName` ja `originalFilename` pyyntöön `POST .../revisions`. Toiminto käyttää uudelleen saman projektin versiota, jolla ei ole laatimisprofiilia, jos `sourceId`, `entrypoint`, `engine`, `outputs` ja `fontIds` täsmäävät. Version muunnos (`POST .../render`) vaatii 16–200 merkin pituisen `Idempotency-Key`-arvon. Jos `outputs` jätetään pois, käytetään alkuperäisiä asetuksia.
> - **Huoltotilan rajoitukset**
>   - `reject-new-jobs` sallii projektien tarkastelun, uudelleennimeämisen ja poistamisen, versioiden tallentamisen ja syötteiden valmistelun. Uudet työt hylätään.
>   - `read-only` — Lukeminen on sallittu. Projektien muutokset ja lähdetiedostojen kirjoitus estetään, myös aiemmin varatut siirrot.
>   - `lockdown` (`503 LOCKDOWN`) — Uudet pyynnöt, katselu ja lataukset estetään. Siirrot keskeytyvät. Käynnissä olevat työt palaavat jonoon, kunnes ylläpitäjä poistaa pysäytyksen. Lyhytkin pysäytys palauttaa esikatselut, PDF-tarkistukset ja asiakirjatestit jonoon.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Lue luonnoksen tiedostoluettelo sivuittain asettamalla `pageSize` (1–50). Anna `nextCursor` parametrin `cursor` arvoksi, kunnes `nextCursor` on `null`. Jos saat virheen `DRAFT_VERSION_CONFLICT`, hylkää aiemmat sivut ja aloita alusta ilman parametria `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Suodata tilin työt tilan mukaan. Mukana ovat myös kertaluonteiset työt. Luonnosten esikatselut jäävät pois. Seuraava sivu — `status=failed&cursor=<nextCursor>`.

Automaattisen siivouksen jälkeen työt näkyvät historiassa, kunnes merkinnän säilytysaika päättyy. Kun kenttien `status` ja `detailAccess` arvo on `expired`, tietoja ei voi avata.

**`POST /api/v1/projects`** Otsake `Idempotency-Key` on valinnainen. Saat projektin tunnuksen lähettämällä saman nimen ja avaimen uudelleen 24 tunnin kuluessa. Jos muutat arvoa `displayName`, palvelin palauttaa `409 IDEMPOTENCY_CONFLICT`. Jos projekti on poistettu, se palauttaa `410 IDEMPOTENT_RESOURCE_GONE`.

## Kertatyön syötteen lataaminen {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Hae tiedostopolun osan, projektin nimen tai tunnuksen ja luontipäivän (UTC) perusteella. Voit yhdistää suodattimia. Säilytä suodattimet ja käytä `nextCursor`-arvoa myös tyhjällä sivulla. `nextCursor` → `cursor`.

Anna kaksi UTC-aikaa arvon `date` sijaan. Alkuaika `createdFrom` sisältyy väliin, loppuaika `createdBefore` ei.

`skippedFileNameCount` — Jokaisella sivulla näkyy, kuinka monta lähdettä tiedostonimihaku ohitti puuttuvan tiedostoluettelon vuoksi.

`retentionReason=project` — Säilytetään niin kauan kuin projekti käyttää lähdettä. `retentionReason=job` — Säilytetään niin kauan kuin työ käyttää lähdettä.

`retention.state=none`, `retention.reasons=["revision"]` — Säilytetään niin kauan kuin projekti käyttää lähdettä. `retention.reasons=["job"]` — Säilytetään niin kauan kuin työ käyttää lähdettä.

Käytä renderöinnin API-avainta, jolla on oikeus `render:read:own`. Syötteen tunnuksen saat varauksesta, työn tilasta tai suoran Remote MCP -yhteyden `create_source`-tuloksesta (`source.id`). Voit ladata omistamasi valmiin syötteen, joka täyttää kertatyön latausehdot, niin kauan kuin syöte on tallessa. Lataaminen onnistuu myös ilman työtä tai epäonnistuneen työn jälkeen. Latauskelpoisuus tallennetaan luonnin yhteydessä. Projektia muokattaessa tai tallennettaessa syntyneet syötteet ladataan projektien API:n kautta.

`create_source` käyttää ensisijaisesti vastaavaa ladattavaa syötettä. Jos ainoa vastaava syöte on vanha ja sen alkuperää ei tunneta, työkalu tallentaa ladattavan kopion, mikäli omistajan tallennuskiintiö riittää. Muussa tapauksessa se palauttaa vanhan syötteen ja asettaa valinnaisen kentän `source.downloadUnavailableReason` arvoksi `"legacy_origin"`. Tunnus toimii yhä renderöinnissä, mutta molemmat latausreitit palauttavat `404 SOURCE_NOT_FOUND`.

Kun lataat yhden tiedoston, URL-koodaa ZIP-paketin sisäinen täydellinen suhteellinen polku kyselyparametrin `path` arvoksi. Säilytä alkuperäinen kirjoitusasu ja kirjainkoko. Molemmat reitit palauttavat liitteen, jonka SHA-256 on `Content-Digest`-otsakkeessa, lainausmerkeissä oleva heksadesimaalinen SHA-256 `ETag`-otsakkeessa ja koko tavuina `X-Source-Download-Size`-otsakkeessa. ZIP-paketin voi lähettää uudelleen.

`404` tarkoittaa tuntematonta tai käyttöoikeuksien ulkopuolella olevaa syötettä tai puuttuvaa tiedostoa. `409 SOURCE_NOT_READY` tarkoittaa keskeneräistä lähetystä. `410` erottaa tapaukset `SOURCE_EXPIRED`, `SOURCE_DELETED` ja `SOURCE_ARCHIVE_UNAVAILABLE` (arkisto puuttuu tai eheystarkistus epäonnistui). `429 SOURCE_DOWNLOAD_LIMIT` tarkoittaa, että omistajan tai palvelun samanaikaisten latausten raja on täynnä. Yritä uudelleen, kun jokin siirto päättyy.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` palauttaa päättyneen työn tulokset ja alkuperäisen syötteen (`source.zip`) yhdessä ZIP-tiedostossa. Tarvitset työn omistavan renderöinnin API-avaimen, jolla on `render:read:own`-oikeus. `jobTicket`-arvoa ei tarvita. Ilman `includeSource`-parametria ZIP sisältää vain tulokset. Mukana ovat vielä säilytettävät tulokset; esikatselut ja lokit voivat vanhentua ennen PDF-tiedostoa. Kaikki tiedostot tarkistetaan ennen siirron alkua, ja koko pyyntö epäonnistuu, jos yksikin niistä ei ole saatavilla. Käynnissä oleva työ palauttaa `409 JOB_NOT_FINISHED` ja puuttuvat tulokset `410 ARTIFACT_NOT_AVAILABLE`. Jos yhteys katkeaa kesken, ZIP on vajaa. Hylkää se ja yritä uudelleen.

`manifest.json` kertoo työn, moottorin, ajat, tuotantotiedot, tiedostokoot, SHA-256-tiivisteet ja puuttuvien tiedostojen syyt. `source.zip` säilyy ennallaan.

Tallennetuissa projekteissa ZIP sisältää työssä käytetyn version `source.zip`-tiedoston. Version lataaminen vaatii myös oikeuden `render:project:read`. Luonnoksille `omitted` kertoo syyn `unsaved_draft` ja tiedostojen palautusohjeet. Jos versio on edelleen ajan tasalla, tallenna se versioksi ja lataa se.

## Työn luominen {#ジョブ作成}

### Tapa 1. Valmistele uudelleenkäytettävä syöte ennen työn luomista (suositus) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Varaa syöte.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Kun toistat saman toiminnon `POST`-pyynnön samalla voimassa olevalla `Idempotency-Key`-avaimella**

Koko tai SHA-256 on muuttunut → `409 IDEMPOTENCY_CONFLICT`. Jos pyyntö on sama, vastaus riippuu Source-kohteen tilasta.

- Varaus on voimassa ja nonce on käytettävissä → `200` (`uploadRequired: true`, `uploadTicket`)
- Lähetys on käynnissä → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-tiedosto löytyy ja sen koko vastaa kirjattua kokoa → `200` (`uploadRequired: false`)
- `ready` — ZIP-tiedosto puuttuu tai sen koko poikkeaa kirjatusta → `409 SOURCE_NOT_READY`. Tee uusi varaus uudella avaimella.

2. Lähetä ZIP vain, kun `uploadRequired: true`. Sen koon ja SHA-256-tiivisteen on vastattava varausta täsmälleen. Onnistunut `PUT`-pyyntö palauttaa tilakoodin HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Luo työ valmiin `sourceId`-arvon avulla. Asetuksen `entrypoint` oletus on `main.tex` ja asetuksen `outputs` oletus on `["pdf"]`. Pelkkää tulostetta `["svg"]` ei voi pyytää. Jos vapaa tila alittaa asetetun rajan, uudet työpyynnöt palauttavat vastauksen `503 STORAGE_PRESSURE`. Sama koskee tallennettujen versioiden muunnoksia, uusia luonnosten esikatseluja ja pelkän SVG:n uusintayrityksiä. Vanhan yhden työn menettelyn varaukset tarkistavat tilan lähetyksen yhteydessä. Jos ylläpitäjä on ottanut automaattisen rajoituksen käyttöön, uudet työpyynnöt palauttavat pitkän resurssipulan aikana virheen `503 RESOURCE_SHORTAGE`. Rajoitus ei koske vastaanotettuja töitä eikä samalla `Idempotency-Key`-arvolla toistettuja pyyntöjä.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Vastauksesta puuttuvat `uploadTicket` ja `uploadUrl`, koska ZIP on jo käytettävissä.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Tapa 2. Varaa lähetys ja lähetä ZIP suoraan yhdelle työlle {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Lähetä ZIP palautettuun `uploadUrl`-osoitteeseen (`/api/v1/jobs/{jobId}/source`) käyttäen tunnistetta `uploadTicket` ja menetelmää `PUT`. Onnistuneen vastauksen HTTP-tila on `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Syötteiden säilytys ja Idempotency-Key
>
> - **Viittaamattomat syötteet ja viittaukset.** Voimassa on alkuperäisestä määräajasta (oletuksena 1 tunti, säädettävissä 5 minuutista 24 tuntiin asetuksella `source_orphan_retention_minutes`) ja mahdollisesta renderöintiin liittyvästä säilytyksen määräajasta myöhempi. Kun kertaluonteinen työ otetaan vastaan, sen syötteen säilytysaika tallennetaan (oletuksena 7 päivää). Myöhempi kertaluonteinen työ voi siirtää jaetun syötteen määräaikaa. Tallennetut versiot, luonnosten syötteet ja vanhat työt ilman syötteen säilytyskäytäntöä voivat pitää syötteen käytettävissä tämän jälkeenkin. Jos määräaika on jo umpeutunut viimeisen tällaisen viittauksen poistuessa, syöte ei ole enää käytettävissä ja voidaan siivota. Viittaus ei palauta keskeneräistä tai poistettavana olevaa syötettä valmiiksi.
> - **Kentän `expiresAt` merkitys.** Kun `uploadRequired` on `true`, syötelippu kertoo lähetysvarauksen määräajan (10 minuuttia). Valmiin syötteen lippu ilmoittaa edellä kuvatun voimassa olevan määräajan. [Verkkosovelluksen syötesivun](/fi/docs/web/#source-downloads) lataustiedoissa käytetään samaa määräaikaa. Niissä `expiresAt` on `null`, jos viittaukset pitävät syötteen uudelleenkäytettävissä tai syötettä ei voi ladata. MCP:n `sourceRef` on voimassa enintään 15 minuuttia eikä pidennä säilytystä.
> - Syötteen luontitapa määrää, voiko sen ladata kertatyön syötteenä. Myös vanhat syötteet voi ladata, jos niiden kertakäyttöalkuperä on pystytty varmistamaan. Vanhaa syötettä, jonka alkuperää ei tunneta, voi yhä olla mahdollista käyttää renderöinnissä. Projektiversion syötteet ladataan projektien API-reiteiltä.
> - **Kentän `Idempotency-Key` käsittely.** Kun sama ZIP käytetään uudelleen, avain rekisteröidään 24 tunniksi hyväksynnästä. Pyynnön toistaminen ei pidennä aikaa. Voimassaoloaikana eri sisältö palauttaa `409`, vanhentunut alkuperäinen syöte `410`, poistettu syöte `404` ja keskeneräinen lähetys `409`. Voit käyttää avainta uudelleen 24 tunnin kuluttua odottamatta ajastettua siivousta. Alkuperäinen syöte ei tällöin palaudu.

### PDF:n lataaminen ennen SVG-tiedostoja ja SVG-vaiheen uudelleenyritys {#pdfの先行公開とsvgの再試行}

Katso verkon ja komentorivin käyttöohjeet kohdasta [PDF-, PNG- ja SVG-tiedostojen noutaminen](/fi/docs/outputs/).

- **Varhainen saatavuus ja `stages`.** PDF- ja SVG-työssä voit noutaa tarkistetun PDF:n ja esikatselut ennen SVG-vaiheen päättymistä. Koko työn `status` kertoo kokonaistuloksen. `stages.pdf` (sekä `sha256`) ja `stages.svg` (sekä `attempt`) kertovat kummankin vaiheen tilan, päättymisajan ja virheet. Arvoja ei päätellä vanhoille töille.
- **Vain SVG-vaiheen uudelleenyritys.** Käytä pyyntöä `POST /api/v1/render-tickets` API-avaimella (tunnistetta `jobTicket` ei hyväksytä). Anna rungoksi `{"retrySvgJobId":"job_..."}` ja lisää `Idempotency-Key`. Vastaus sisältää alkuperäisen `jobTicket`-arvon. Muodostus toistetaan kääntämättä PDF:ää uudelleen ja pidentämättä säilytysaikaa. Jos syöte, PDF ja suoritusympäristö vastaavat alkuperäisiä, yrityksiä sallitaan yhteensä kahdeksan ensimmäinen mukaan lukien. SVG-diagnostiikka on kohteissa `svg/compile.log`, `svg/errors.json` ja `svg/dependencies.json`.

> [!DETAILS] Tiedoston svg/manifest.json koordinaatit ja skeema (schemaVersion 2)
>
> SVG:t tallennetaan nimillä `svg/objects/math-NNNNNN.svg` tai `tikz-NNNNNN.svg` työkalujen `Content-Type: image/svg+xml` ja `Content-Disposition: attachment` avulla. Jos objektimäärä poikkeaa odotetusta tai sisällössä on aktiivisia elementtejä (ulkoisia viitteitä, komentosarjoja tai tapahtumamääritteitä), koko työ epäonnistuu. `svg/manifest.json` kertoo vastaavuudet. Uudet tulokset käyttävät aina versiota `schemaVersion: 2`. Version `1` lukua tuetaan edelleen. Jos mitään ei poimita, `objects` on tyhjä taulukko.
>
> - **Koordinaatit (`coordinateSystem`).** `id` ja `page` alkavat arvosta 1. Yksikkö on PDF-piste (1/72 tuumaa). Origo on vasemmassa yläkulmassa, x kasvaa oikealle ja y alaspäin.
> - **Tunnettu sijainti (`placementStatus: "known"`)**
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
> - **Tuntematon sijainti (`placementStatus: "unknown"`).** Jos SyncTeX ei pysty erottamaan esimerkiksi samalla rivillä olevia lausekkeita, `page`, `x` ja `y` jätetään pois koordinaattien arvaamisen sijaan. Tällöin `width` ja `height` kuvaavat muodostetun SVG:n kokoa, eivät sen sijaintia PDF:ssä. Tarkista `schemaVersion` ja `placementStatus` ennen objektin sijoittamista PDF:n päälle.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## ZIP-tiedoston lähettäminen {#zipアップロード}

Tässä päätepisteessä lähetetään ZIP aiemmalla työnkululla varattuun työhön. Käytä erikseen valmistellulle syötteelle päätepistettä `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Työn tilat {#ジョブ状態}

| Tila | Merkitys | Asiakkaan toimenpide |
| --- | --- | --- |
| `reserved` / `uploading` | Varattu tai lähetys käynnissä | Lähetä ZIP ennen varauksen vanhenemista |
| `queued` / `validating` / `running` | Jonossa, tarkistettavana tai käännettävänä | Odota tilakyselyjen välillä |
| `succeeded` | Onnistunut | Lataa PDF ja tarvittavat tiedostot |
| `failed` / `timeout` / `rejected` | Epäonnistunut, aikakatkaisu tai hylätty | Tarkista virheet |
| `canceled` | Peruttu | Luo tarvittaessa uusi työ |
| `deleting` / `deleted` / `expired` | Poistettavana, poistettu tai vanhentunut | Luo tarvittaessa uusi työ |

### Säilytys ja käynnissä olevien latausten suojaus {#render-retention}

`retention.deadline`, `retention.reasons` — Syötteen tai tuloksen säilytysaika ja syyt. Linkillä on oma voimassaoloaika. `none` = Ei määräaikaa, `unknown` = Tuntematon.

Kun kertaluonteiset tulokset on poistettu automaattisesti, voit suorittaa työn uudelleen, jos Source ja työhistoria ovat yhä käytettävissä.

Uusien töiden tulokset vanhenevat oletuksena 7 päivässä kertaluonteisissa töissä ja 30 päivässä projektiversioita luotaessa. Aika lasketaan PDF:n julkaisusta tai työn päättymisestä tai viimeisimmästä päivityksestä. Vanhentumisen jälkeen uusia latauksia ei voi aloittaa, vaikka tiedostoja ei olisi vielä siivottu. Tämä koskee verkkoa, API:a, käännöspalvelua ja etä-MCP:tä. Ajoissa alkaneet lataukset, ZIP-noudot ja MCP-lukuoperaatiot uusivat poiston estävää varausta vain tiedonsiirron aikana. Varaus vapautuu siirron valmistuttua tai yhteyden sulkeutuessa. Poikkeavasti katkenneen siirron varaus vanhenee viiden minuutin kuluttua viimeisestä uusimisesta. Jos uusiminen epäonnistuu, siirto keskeytetään. Vanhentuneita tiedostoja ei aktivoida uudelleen.

Uuden työn säilytysasetukset tallennetaan, kun työ otetaan vastaan. Muutokset koskevat uusia töitä. [Projektin lopullisen version](/fi/docs/projects/#project-final-version) valittu PDF ja julkaistut SVG-tulosteet säilyvät ilman määräaikaa. Katso [ylläpidon säilytysasetukset](/fi/docs/server-setup/#render-retention-controls). Erillinen suojaus säilyy, kun vaihdat lopullista versiota. Poista molemmat suojaukset ennen työn tai projektin poistamista tai SVG:n luomista uudelleen.

## Yleisimmät virheet {#共通エラー}

Liitä virheilmoitukseen vastauksen `X-Request-Id`-otsakkeen arvo. JSON-muotoisissa vakiovirheissä sama arvo on kentässä `error.requestId`. Käytä MCP- ja OAuth-vastauksissa otsaketta.

HTTP-rajapinnat palauttavat otsakkeen sekä onnistuneissa vastauksissa että virhetilanteissa. Tunnisteessa saa olla 1–128 ASCII-merkkiä (kirjaimet, numerot, `_`, `-`, `=`). Jos tunniste puuttuu, on virheellinen tai vastaa tunnettua kirjautumistietojen muotoa, rajapinta luo UUID-tunnisteen. Otsake kirjataan lokiin, joten älä koskaan lisää siihen kirjautumistietoja tai asiakirjan sisältöä. Julkinen MCP-yhdyskäytävä luo aina uuden UUID-tunnisteen ja välittää sen Renderer-palvelulle todennetuissa HTTPS-kutsuissa.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-tila | Merkitys | Milloin kannattaa yrittää uudelleen |
| --- | --- | --- |
| `400` | Virheellinen syöte, otsaketiedot tai ZIP-sisältö | Korjaa tiedot ennen lähettämistä |
| `401` / `403` | Tunniste ei kelpaa, on vanhentunut tai sen oikeudet eivät riitä | Tarkista tunnistetiedot ja käyttöoikeudet |
| `404` / `410` | Työtä tai tiedostoa ei löydy, se kuuluu toiselle avaimelle tai syöte on vanhentunut | Luo tarvittaessa uusi työ |
| `408` | `UPLOAD_TIMEOUT` | Yritä lähettää tiedosto uudelleen |
| `409` | Ristiriitainen tila tai `Idempotency-Key`-ristiriita | Tarkista nykyinen tila |
| `429` / `503` | Liikaa pyyntöjä, kapasiteetti lopussa, jono täynnä tai huolto käynnissä | Odota ennen uutta yritystä |

## curl-esimerkki {#curlの例}

Tämä Linuxin Bash-esimerkki tekee varauksen, lähettää tiedoston `source.zip`, kyselee tilaa kahden sekunnin välein enintään 60 kertaa ja tallentaa PDF:n. Aja se ZIP-tiedoston kansiossa. Tarvitset työkalut `curl`, `jq`, `sha256sum` ja `uuidgen`. Jos käytät omaa palvelinta, vaihda `base`.

> [!DETAILS] ZIP-tiedoston lähettäminen ja PDF:n lataaminen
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

Jos työ on kesken 60 kyselyn jälkeen, käytä näytettyä tunnusta `jobId` saman työn kyselyyn myöhemmin. Jos `jobTicket` vanhenee, kutsu päätepistettä `POST /api/v1/job-tickets/{jobId}` työn luoneella API-avaimella. Seuraavissa esimerkeissä tehdään varaus ja lähetetään ZIP.

## PowerShell {#powershell}

> [!DETAILS] PowerShell-esimerkki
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

> [!DETAILS] JavaScript- ja TypeScript-esimerkki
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

> [!DETAILS] Python-esimerkki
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

## Lisäfontit {#追加フォント}

Ladatut fontit ovat yksityisiä. Vain ylläpitäjät voivat jakaa omia fonttejaan. Muut voivat lukea alkuperäisen tiedoston TeXillä. Jaa vain, jos edelleenjakelu on sallittu.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Lähetä enintään 32 MiB kokoinen TTF-, OTF-, TTC- tai OTC-tiedosto osoitteeseen `POST /api/v1/fonts` muodossa `application/octet-stream`. Kentän `licenseText` raja on 64 KiB. Palvelin kirjaa alkuperäisen `.otc`-nimen ja tallentaa tiedoston muodossa `.ttc`. Nimiristiriita keskeyttää koko tuonnin. Tallennettuja tiedostonimiä verrataan kirjainkoosta riippumatta kaikissa tiedostomuodoissa.

Käytä ASCII-tiedostonimeä, jonka pituus on enintään 128 tavua tiedostopääte mukaan lukien.
Lähetä yksi UTF-8-koodattu JSON-rivi, LF ja fontin tavut. Anna kokonaiskoko Content-Length-otsakkeessa.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Käytä `fontIds`-kenttää, kun renderöit Source-aineiston tai tallennat version. Muokkaukset ja luonnoksen esikatselu perivät valinnan. MCP ei tue fonttien lataamista palvelimelle. Lisäfontit vaativat LuaLaTeXin tai XeLaTeXin. Valitse enintään 16 fonttia (64 MiB). `"fontIds": ["font_…"]`

Kun yrität tallentaa luonnoksen uudelleen, `fontIds`-kentän järjestyksellä ei ole väliä. Jätä kenttä pois, jos haluat periä fontit, tai tyhjennä valinta lähettämällä `[]`.

Saman perheen Regular ja Bold voivat olla eri tiedostoissa. Käytä eri tiedosto- ja tyylinimiä. Vahvuuden, kallistuksen tai leveyden on erottava. Valitse muuttuva fontti perheensä ainoaksi fontiksi.

Tarkista fontit lähettämällä `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` tai `{"projectId":"project_…","revisionId":"revision_…"}` osoitteeseen `POST /api/v1/fonts/check`. Vastaus sisältää kentät `items`, `candidates`, `unavailable`, `truncated`.

Lisää `"diagnosis":{"characters":"A字"}`, niin saat paikallisen tarkistuksen tulokset kentässä `diagnosis.items` samassa järjestyksessä. Tekstinäytteessä voi olla enintään 32 UTF-16-koodiyksikköä. `not_checked` tarkoittaa, että tietoa ei ole vahvistettu. Fontteja ei ladata eikä valita.

Saat kentän `diagnostics.missingFonts` lisäämällä pyyntöön `GET /api/v1/job-tickets/{jobId}/diagnostics` otsakkeen `Prefer: diagnostics-fonts`.

Ylläpitäjät voivat lähettää `{"fontIds":["font_…"]}` osoitteeseen `/fonts/export` ja lähettää saamansa `application/octet-stream`-tiedoston osoitteeseen `/fonts/import` (≤ 16 fonttia, 32 MiB). Poista vanhentuneet lataukset lähettämällä `{}` osoitteeseen `/fonts/diagnose` ja käyttämällä palautettua arvoa `plan` pyynnössä `{"repair":"…"}`.

Tallennus tarkistaa myös perittyjen fonttien yhteensopivuuden valitun moottorin kanssa. Kukin prosessi voi viedä kaksi pakettia kerrallaan. `503 FONT_EXPORT_BUSY` tarkoittaa, että ennen uutta yritystä on odotettava `Retry-After`-otsikon ilmoittama sekuntimäärä.

Tarkista, että lisenssi sallii palvelinkäytön, upottamisen ja jakamisen. Lähetä yksi tiedosto kerrallaan ilman arkistoa.

Käytä muuttuviin fontteihin LuaLaTeXia. Värifontteja ei tueta. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

Kohdassa `faces[]` kenttä `version` sisältää tiedoston version tai tyhjän merkkijonon, jos versio on tuntematon. `licenseName` ja `licenseText` näkyvät vain, jos ne voidaan lukea. Fontin voi rekisteröidä, vaikka `fsType` ei ole nolla. Jos upotus estetään muunnoksen aikana, diagnostiikassa voi näkyä `font-embedding-restricted`.
