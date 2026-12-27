---
slug: ai-connections
category: Tekoäly ja MCP
title: Tekoäly-yhteydet (Oma palvelin)
description: Yhdistä ChatGPT tai Claude omaan Rendereriin ja hallitse käyttöoikeuksia.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "2f26f5e50287"
translatedFrom: "7c7cf1c1ca78"
---

Tämä ohje on sinulle, jos muodostat yhteyden omaan palvelimeesi julkisen yhdyskäytävän kautta. [Tekoäly-yhteydet (Tämä sivusto)](/fi/docs/mcp/)

Yhteinen yhdyskäytävä välittää pyynnöt. Asiakirjojen käsittelyyn tarvitset tilin omalla LaTeX Renderer -palvelimella, jolla tekoäly-yhteydet ovat käytössä. Asiakirjat, työt ja tulokset tallentuvat omaan Rendereriin.

## Lisää sovellus {#アプリを追加する}

Ylläpitäjän tarvitsee ottaa HTTPS-välitys tai agentti käyttöön vain kerran. Molempien taulukoiden osoite kuuluu **julkiselle yhdyskäytävälle**.

**ChatGPT** — Ota kehittäjätila käyttöön verkkoversion sovellusasetuksissa ja luo sovellus.

| Kenttä | Arvo |
| --- | --- |
| Nimi | Nimi, jota et ole aiemmin käyttänyt |
| MCP-palvelimen URL-osoite | `https://latex-mcp.n624.jp/mcp` |
| Todennus | OAuth |
| Asiakastunnus ja asiakkaan salaisuus | Jätä molemmat kentät tyhjiksi |

**Claude** — Avaa lisäosien lisäysvalikko ja valitse mukautettu yhdistin.

| Kenttä | Arvo |
| --- | --- |
| Palvelimen URL-osoite | `https://latex-mcp.n624.jp/mcp` |
| Nimi | Vapaavalintainen nimi |
| Kirjautumistapa | OAuth (tunnistetaan automaattisesti) |
| OAuth-asiakas | `Claude's OAuth client (CIMD)` |
| Lisäotsakkeet | Ei mitään |

Integraatiota ei vielä ole kummassakaan hakemistossa. Tarkista tilauksesi ja työtilan asetukset.

Kummassakin sovelluksessa yhdyskäytävä kysyy seuraavaksi **oman LaTeX Rendererisi osoitetta**, esimerkiksi `latex.example.com`. Kirjaudu LaTeX Renderer -tililläsi. Käytä yksityiselle palvelimelle yhteyskoodia.

Tarkista, kuka pyytää käyttöoikeutta ja minne selain palaa. Jos verkkotunnus on sama, se näkyy vain kerran. Älä luota pelkkään nimeen (**Sovelluksen ilmoittama nimi (ei vahvistettu)**). Valitse **Peruuta**, jos pyyntö tai paluu paikalliseen sovellukseen on odottamaton.

## Valitse yhteystapa {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Jos ylläpitäjä on määrittänyt julkisen HTTPS-yhteyden porttiin 443, kirjoita kenttään **LaTeX Rendererisi osoite** palvelimen nimi, esimerkiksi `latex.example.com`, tai liitä sivun osoite selaimesta. Valitse **Jatka**, kirjaudu Rendereriin ja hyväksy käyttöoikeudet.

### Agentti {#エージェント}

Varmista, että pääset Rendereriin esimerkiksi lähiverkon tai VPN:n kautta.

1. Yksityisellä palvelimella ylläpitäjän on rekisteröitävä ja käynnistettävä agentti, joka ottaa yhteyden yhdyskäytävään. Valitse **Palvelimeeni ei saa yhteyttä internetistä** → **Hae yhteyskoodi**.
2. Kirjaudu Rendereriin ja avaa tilivalikosta **Tekoäly-yhteydet**. Jos valinta puuttuu, lisää palvelimen osoitteen loppuun `/oauth/relay` ja avaa osoite. Syötä kahdeksan numeroa kohtaan **Yhteyskoodi** ja valitse **Jatka**. Hyväksymisaika on oletuksena viisi minuuttia hyväksymissivun avaamisesta. Sen jälkeen koodi vanhenee.
3. Tarkista sovellus ja oikeudet. Valitse **Salli käyttö** ja alkuperäisessä selaimessa **Tarkista hyväksyntä**.

### Käyttöoikeudet {#権限}

Oletukset ovat `mcp:read` ja `mcp:render`. Valitse Rendererissä erikseen, saako sovellus peruuttaa töitä tai poistaa tallennettuja projekteja ja tuloksia. Molemmat valinnat ovat oletuksena pois käytöstä. Poistaminen vaatii luku- tai renderöintioikeuden, jonka voit myöntää samalla. Lisää oikeuksia muodostamalla yhteys uudelleen. Vain sallitut työkalut näkyvät. Jos luettelo on vanha, päivitä se sovelluksessa.

- **Asiakirjojen ja tulosten katselu** (`mcp:read`) — Sovellus voi myös lukea lokeja ja asetuksia sekä ladata tiedostoja.
- **Asiakirjojen luonti, muokkaus ja muunto** (`mcp:render`) — Sovellus voi lähettää tiedostoja, poistaa yksittäisiä tiedostoja asiakirjasta ja tallentaa versioita.
- **Salli muunnosten keskeyttäminen** (`mcp:cancel`) — Sovellus voi pysäyttää jonossa olevat ja käynnissä olevat muunnokset.
- **Salli tallennettujen töiden poistaminen** (`mcp:delete`) — Sovellus voi poistaa projekteja, versioita ja tuloksia. Se voi myös muuttaa tulosten säilytysaikaa ja valita, mikä versio on lopullinen.

Tarkista yhdyskäytävässä **Palvelin**, **Tili** ja **Käyttöoikeudet**. Valitse **Vahvista yhteys**.

**Ensimmäinen viesti yhteyden tarkistamiseen**

> Voinko käyttää tällä palvelimella LuaLaTeXiä ja TikZiä? Tarkista asia ennen kuin käännät mitään.

## Liitteet ja lataukset {#添付とダウンロード}

Jos tuonti ChatGPT:stä on käytössä, liitä yksi TeX-ZIP-arkisto, 2–100 erillistä tiedostoa tai yksi tarkastettava PDF (enintään 20 MiB). PDF ja raportti ovat käytettävissä tunnin hyväksymisestä.

Rendererin oletusraja on 20 MiB ZIP-arkistoa kohti ja purettuna yhteensä 100 MiB ja enintään 500 tiedostoa.

HTTPS-yhteydellä liitteet hakee Renderer, agenttiyhteydellä yhdyskäytävä.

Clauden oma tiedostonsiirto edellyttää hakemistomerkintää, hyväksyttyä palvelinta ja sopivaa tiliä. Kun siirto on käytössä, Claude hyväksyy kerralla yhden ZIP-arkiston, 1–10 tiedostoa, joissa on sisältöä, tai yhden tarkastettavan PDF:n. Vastauksesta voi ladata enintään kymmenen tiedostoa.

Esimerkkiasetuksilla agentin kautta voi tuoda kerralla yhteensä 20 MiB ja ladata enintään 200 MiB tiedostoa kohti. Myös sovelluksen ja palvelimen rajat pätevät. Avaa suojatut PDF- ja ZIP-linkit hyväksyntään käyttämässäsi selaimessa. Älä jaa niitä. Pyydä uusi linkki vanhentuneen tilalle (oletusaika kymmenen minuuttia). Käytä suurille tiedostoille Rendererin verkkosovellusta.

## Hallitse yhteyksiä {#接続を管理する}

Avaa [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) selaimessa, jossa hyväksyit yhteyden. Muodosta yhteys sovelluksesta uudelleen luvan vanhennuttua (enintään 30 päivää).

- **Katkaise yhteys** — Katkaisee yhteyden ja säilyttää asiakirjat. Poista sitten merkintä valitsemalla **Unohda yhteys**.
- **Vaihda yhteystapaa** — Vahvista toinen tapa samassa asennuksessa samalla tilillä. Oikeuksia ei voi laajentaa eikä voimassaoloa jatkaa.
- **Kirjaudu uudelleen** — Hyväksy pyydettäessä samat HTTPS-oikeudet alkuperäisellä tilillä ja valitse **Vahvista kirjautuminen**.

Yhdyskäytävä tallentaa yhteystiedot, tilien tunnisteet, mahdolliset Rendererin ilmoittamat näyttönimet, valtuutukset ja salatut HTTPS-tunnukset. Agentin yksityinen avain pysyy palvelimellasi. Yhdyskäytävä välittää lähdetiedostot, liitteet ja tulokset tallentamatta niitä pysyvästi. Tarkista myös tekoälypalvelun tietosuojakäytäntö.

## Vianmääritys {#接続できないとき}

- **Yhteyttä Rendereriin ei voitu vahvistaa** — Tarkista julkinen HTTPS-osoite, Renderer-versio ja välitysasetukset ja yritä uudelleen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Pyydä ylläpitäjää päivittämään agentti ja Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Pyydä ylläpitäjää tarkistamaan tuontiasetukset. Jos linkki on vanhentunut, tarkista tuonnin onnistuminen ennen kuin liität samat tiedostot uudelleen.
- Jos saat virheen `invalid_client`, tarkista osoite ja rekisteröi sovellus uudelleen.
- Jos koodi ei kelpaa, aloita alusta. Jos näet tilan **Ei verkkoyhteyttä**, pyydä ylläpitäjää tarkistamaan agentti.
- Odota, jos näet ilmoituksen **Huolto käynnissä** tai `429`. Tarkista työn tila katkoksen jälkeen ennen uutta lähetystä.

## Palvelimen ylläpito {#管理者向けの操作}

`server ai` toimii myös vanhalla nimellä `server chatgpt`. Valinta `--skip` lykkää määritystä. Rekisteröi agentti komennolla `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Määritä ja käynnistä palvelu erikseen. Tarkista tila komennolla `sudo n624-latex server ai --status`.

`--stop` pysäyttää palvelun ja poistaa sen käytöstä. `--retire-key` mitätöi ensin avaimen ja sen jälkeen pysäyttää palvelun ja poistaa sen käytöstä. Vaihda avain lisäämällä rekisteröintikomentoon `--rotate-agent-key`. Kun avaimen vaihto on onnistunut, käynnistä agenttipalvelu uudelleen. Jos rekisteröit uudelleen `--retire-key`-valinnan jälkeen, suorita sen sijaan `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
