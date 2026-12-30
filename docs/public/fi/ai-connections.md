---
slug: ai-connections
category: Tekoäly ja MCP
title: Tekoäly-yhteydet (Oma palvelin)
description: Yhdistä ChatGPT tai Claude omaan Rendereriin ja hallitse käyttöoikeuksia.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "0aafd33d5553"
translatedFrom: "c8b74e2519c7"
---

Tämä ohje on sinulle, jos muodostat yhteyden omaan palvelimeesi julkisen yhdyskäytävän kautta. [Tekoäly-yhteydet (Tämä sivusto)](/fi/docs/mcp/)

Yhteinen yhdyskäytävä välittää pyynnöt. Asiakirjojen käsittelyyn tarvitset tilin omalla LaTeX Renderer -palvelimella, jolla tekoäly-yhteydet ovat käytössä. Asiakirjat, työt ja tulokset tallentuvat omaan Rendereriin.

## Lisää sovellus {#アプリを追加する}

Ylläpitäjän tarvitsee ottaa HTTPS-välitys tai agentti käyttöön vain kerran. Anna HTTPS-yhteyden palvelinosoite vasta yhdyskäytävän sivulla.

**Clauden julkinen hakemisto**

Avaa `Connectors` → `Discover` ja valitse `LaTeX Renderer`. Muodosta yhteys valitsemalla `Connect` tai `Install`.

**Vaihtoehtoinen tapa Claudessa**

1. Lisää mukautettu yhdistin valitsemalla yhdistinsivulla `Add` → `Custom` → `Web`.
2. Anna nimi ja julkisen yhdyskäytävän URL-osoite `https://latex-mcp.n624.jp/mcp` ja valitse `Continue`.
3. Säilytä tunnistetut OAuth-asetukset. Valitse kohdassa `OAuth client` vaihtoehto `Use Claude’s published identity (Recommended)`. Valitse `Add` lisäämättä otsakkeita.

LaTeX Renderer ei ole vielä ChatGPT:n hakemistossa. Taulukossa ovat ChatGPT:n ja Clauden mukautetun yhdistimen manuaaliset asetukset.

| Kenttä | ChatGPT | Claude |
| --- | --- | --- |
| Ensimmäinen vaihe | Ota kehittäjätila käyttöön verkkoversion sovellusasetuksissa ja luo sovellus. | Lisää mukautettu yhdistin valitsemalla yhdistinsivulla `Add` → `Custom` → `Web`. |
| Nimi | Nimi, jota et ole aiemmin käyttänyt | Vapaavalintainen nimi |
| MCP-palvelimen URL-osoite | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Todennus | OAuth | OAuth (tunnistetaan automaattisesti) |
| Asiakastunnus ja asiakkaan salaisuus | Jätä molemmat kentät tyhjiksi | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Lisäotsakkeet | — | Ei mitään |

Tarkista tilauksesi ja työtilan asetukset.

## Valitse yhteystapa {#renderer-への接続方式を選ぶ}

Tarkista, kuka pyytää käyttöoikeutta ja minne selain palaa. Jos verkkotunnus on sama, se näkyy vain kerran. Älä luota pelkkään nimeen (**Sovelluksen ilmoittama nimi (ei vahvistettu)**). Valitse **Peruuta**, jos pyyntö tai paluu paikalliseen sovellukseen on odottamaton.

### HTTPS {#https}

Jos ylläpitäjä on määrittänyt julkisen HTTPS-yhteyden porttiin 443, kirjoita kenttään **LaTeX Rendererisi osoite** palvelimen nimi, esimerkiksi `latex.example.com`, tai liitä sivun osoite selaimesta. Valitse **Jatka**, kirjaudu Rendereriin. Tarkista oikean yläkulman tili ennen hyväksymistä.

### Agentti {#エージェント}

Varmista, että pääset Rendereriin esimerkiksi lähiverkon tai VPN:n kautta.

1. Yksityisellä palvelimella ylläpitäjän on rekisteröitävä ja käynnistettävä agentti, joka ottaa yhteyden yhdyskäytävään. Valitse **Hae yhteyskoodi**.
2. Kirjaudu Rendereriin ja avaa tilivalikosta **Tekoäly-yhteydet**. Jos valinta puuttuu, lisää palvelimen osoitteen loppuun `/oauth/relay` ja avaa osoite. Syötä kahdeksan numeroa kohtaan **Yhteyskoodi** ja valitse **Jatka**. Hyväksymisaika on oletuksena viisi minuuttia hyväksymissivun avaamisesta. Sen jälkeen koodi vanhenee.
3. Tarkista sovellus ja oikeudet. Valitse **Salli käyttö** ja alkuperäisessä selaimessa **Tarkista hyväksyntä**.

### Käyttöoikeudet {#権限}

Oletukset ovat `mcp:read` ja `mcp:render`.

- **Asiakirjojen ja tulosten katselu** (`mcp:read`) — Sovellus voi myös lukea lokeja ja asetuksia sekä ladata tiedostoja.
- **Asiakirjojen luonti, muokkaus ja muunto** (`mcp:render`) — Sovellus voi myös lisätä tiedostoja asiakirjaan ja poistaa niitä siitä.
- **Salli muunnosten keskeyttäminen** (`mcp:cancel`) — Sovellus voi pysäyttää jonossa olevat ja käynnissä olevat muunnokset.
- **Salli projektien ja muunnostulosten poistaminen** (`mcp:delete`) — Sovellus voi myös poistaa muokkausversioita, muuttaa tulosten säilytysaikaa ja valita lopullisen version.
- **Salli henkilökohtaisten fonttien lataus ja rekisteröinti** (`mcp:fonts:prepare`) — Sovellus voi vain ladata ja rekisteröidä omia fonttejasi. Jos et valitse tätä, siihen liittyvät työkalut eivät näy luettelossa. Oletuksena pois käytöstä. Tämä versio vain tallentaa valintasi. Se ei lataa eikä rekisteröi fontteja. [Käyttöoikeuksien muutokset version v1.12.2 Stable jälkeen](/fi/docs/updates/#permission-changes)

Valitse Rendererissä erikseen, saako sovellus peruuttaa töitä tai poistaa tallennettuja projekteja ja tuloksia. Molemmat valinnat ovat oletuksena pois käytöstä. Poistaminen vaatii luku- tai renderöintioikeuden, jonka voit myöntää samalla. Lisää oikeuksia muodostamalla yhteys uudelleen. Vain sallitut työkalut näkyvät. Jos luettelo on vanha, päivitä se sovelluksessa.

Kun käytät vanhempaa Rendereriä HTTPS-yhteydellä, yhdyskäytävä näyttää tyhjän peruutusvalintaruudun vain sovelluksen pyynnöstä. Poistaminen edellyttää nimenomaista pyyntöä ja aiemmin myönnettyä luku- tai hahmonnusoikeutta.

Jos sinua pyydetään valitsemaan käyttöoikeus, palaa takaisin ja valitse yksi. Kun muodostat koodiyhteyden vanhan agentin kautta, Renderer näyttää peruutuksen valintaruudun vain sovelluksen pyynnöstä. Ruutu on aluksi tyhjä. Poistamista ei voi sallia tällä tavalla.

Tarkista yhdyskäytävässä **Palvelin**, **Tili** ja **Käyttöoikeudet**. Valitse **Vahvista yhteys**.

**Ensimmäinen viesti yhteyden tarkistamiseen**

> Voinko käyttää tällä palvelimella LuaLaTeXiä ja TikZiä? Tarkista asia ennen kuin käännät mitään.

## Liitteet ja lataukset {#添付とダウンロード}

**ChatGPT** tarvitsee tuonnin tiedostojen URL-osoitteista. HTTPS-yhteydellä liitteet hakee Renderer, agenttiyhteydellä yhdyskäytävä.

Liitä yksi TeX-ZIP-arkisto, 2–100 erillistä tiedostoa tai yksi tarkastettava PDF (enintään 20 MiB). PDF ja raportti ovat käytettävissä tunnin hyväksymisestä.

[Liitetuonnin tuloksen palauttaminen](/fi/docs/mcp/#添付の取り込み結果を確認する) / [Tarkista PDF-liite ChatGPT:ssä](/fi/docs/mcp/#chatgptに添付したpdfを検査する)

**Clauden** oma tiedostonsiirto edellyttää hakemistomerkintää, hyväksyttyä palvelinta ja sopivaa tiliä. Pelkkä mukautettu yhdistin ei riitä. Ota tiedostonsiirto käyttöön Claudessa. Suora lähetys on oletuksena pois käytöstä. Se vaatii yhdyskäytävän hyväksymän profiilin, jolla on `mcp:render`.

Kun siirto on käytössä, Claude hyväksyy kerralla yhden ZIP-arkiston, 1–10 tiedostoa, joissa on sisältöä, tai yhden tarkastettavan PDF:n. Vastauksesta voi ladata enintään kymmenen tiedostoa.

Jos et voi liittää tiedostoja, lähetä ZIP-arkisto [Rendererin verkkosovelluksessa](/fi/docs/web/) tai [osissa](/fi/docs/mcp/#chunked-upload).

Rendererin oletusraja on 20 MiB ZIP-arkistoa kohti ja purettuna yhteensä 100 MiB ja enintään 500 tiedostoa.

Esimerkkiasetuksilla agentin kautta voi tuoda kerralla yhteensä 20 MiB ja ladata enintään 200 MiB tiedostoa kohti. Myös sovelluksen ja palvelimen rajat pätevät. Avaa suojatut PDF- ja ZIP-linkit hyväksyntään käyttämässäsi selaimessa. Älä jaa niitä. Pyydä uusi linkki vanhentuneen tilalle (oletusaika kymmenen minuuttia). Käytä suurille tiedostoille Rendererin verkkosovellusta.

## Hallitse yhteyksiä {#接続を管理する}

Avaa [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) selaimessa, jossa hyväksyit yhteyden. Muodosta yhteys sovelluksesta uudelleen luvan vanhennuttua (enintään 30 päivää).

- **Katkaise yhteys** — Katkaisee yhteyden ja säilyttää asiakirjat. Poista sitten merkintä valitsemalla **Unohda yhteys**.
- **Vaihda yhteystapaa** — Vahvista toinen tapa samassa asennuksessa samalla tilillä. Oikeuksia ei voi laajentaa eikä voimassaoloa jatkaa.
- **Kirjaudu uudelleen** — Hyväksy pyydettäessä samat HTTPS-oikeudet alkuperäisellä tilillä ja valitse **Vahvista kirjautuminen**.

Yhdyskäytävä tallentaa yhteystiedot, tilien tunnisteet, mahdolliset Rendererin ilmoittamat näyttönimet, valtuutukset ja salatut HTTPS-tunnukset. Agentin yksityinen avain pysyy palvelimellasi. Yhdyskäytävä välittää lähdetiedostot, liitteet ja tulokset tallentamatta niitä pysyvästi. Tarkista myös tekoälypalvelun tietosuojakäytäntö.

## Vianmääritys {#接続できないとき}

- Jos HTTPS-kirjautumisen jälkeen avautuu samanaikaisesti kaksi samanlaista vahvistussivua, vahvista yhteys vain toisella sivulla.
- **Yhteyttä Rendereriin ei voitu vahvistaa** — Tarkista julkinen HTTPS-osoite, Renderer-versio ja välitysasetukset ja yritä uudelleen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Pyydä ylläpitäjää päivittämään agentti ja Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Tuonti on poissa käytöstä. Pyydä ylläpitäjää ottamaan se käyttöön. [ChatGPT:n liitteet](/fi/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Tarkista, onko tiedoston alkuperä sallittu. [ChatGPT:n liitteet](/fi/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Jos linkki on vanhentunut, tarkista tuonnin onnistuminen ennen kuin liität samat tiedostot uudelleen. [Liitetuonnin tuloksen palauttaminen](/fi/docs/mcp/#添付の取り込み結果を確認する)
- Jos saat virheen `gateway_busy`, odota `retryAfterSeconds` sekuntia. Jos vastausta ei tule, tarkista tulos ennen kuin toistat kirjoituksen.
- `SVG_NOT_RETRYABLE` — Yritä SVG:n luontia uudelleen vain, jos PDF onnistui ja SVG epäonnistui.
- `RETENTION_CONFLICT` — Tarkista tallennustapa ja voimassa olevat suojaukset. Vain suojaamattoman tuloksen voi kiinnittää yksilöllisessä tilassa. Poista vain olemassa oleva suojaus. Muuta vanhenemisaikaa vain, jos tulos on saatavilla, suojaamaton eikä enää käytössä.
- Jos saat virheen `invalid_client`, tarkista osoite ja rekisteröi sovellus uudelleen.
- Jos koodi ei kelpaa, aloita alusta. Jos näet tilan **Ei verkkoyhteyttä**, pyydä ylläpitäjää tarkistamaan agentti.
- Odota, jos näet ilmoituksen **Huolto käynnissä** tai `429`. Tarkista työn tila katkoksen jälkeen ennen uutta lähetystä.

## Palvelimen ylläpito {#管理者向けの操作}

- [Rendererin yhdistäminen julkiseen yhdyskäytävään](/fi/docs/self-hosting/#ai-relay)
- [ChatGPT:n liitteet](/fi/docs/self-hosting/#chatgpt-attachments)
- [Oman julkisen yhdyskäytävän ylläpito](/fi/docs/self-hosting/#public-mcp-gateway)
