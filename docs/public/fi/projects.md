---
slug: projects
category: Projektit
title: TeX- ja ZIP-tiedostojen valmisteleminen
description: Valitse lähetettävät tiedostot, tarkista rajoitukset ja määritä mallipohjat ja lähdeluettelot kullekin moottorille.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "88dc9e939b35"
translatedFrom: "e33ba17897df"
---

## Projektin rakenne {#構成}

- **Yhden tiedoston asiakirja.** Lähetä `.tex` suoraan verkkosovelluksessa tai aja komentorivillä `n624-latex main.tex`.
- **Kuvia, lähdeluettelon tai useita lähdetiedostoja sisältävä asiakirja.** Säilytä suhteelliset polut. Valitse verkkosovelluksessa tiedostot kerralla tai koko kansio. Voit myös koota tiedostot **yhteen ZIP-tiedostoon**. Komentorivillä voit antaa kansion suoraan.
- **ZIP-tiedoston luominen.** Valitse pakattavaksi kansion sisältö, esimerkiksi `main.tex` ja `images/`. Jos pakkaat myös niiden yläkansion, anna muunnoksessa aloitustiedoston poluksi esimerkiksi `project/main.tex`.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Aloitustiedosto ja suhteelliset polut**
Oletusarvoinen pääasiakirja on projektin juuressa oleva `main.tex`. Vaikka valitsisit alikansion `.tex`-tiedoston, esimerkiksi `docs/main.tex`, **käännöksen työhakemisto on aina projektin juuri**. Jos haluat sisällyttää tiedostosta `docs/main.tex` samassa kansiossa sijaitsevan tiedoston `body.tex`, kirjoita `\input{docs/body.tex}`. Jos kirjoitat `\input{body.tex}`, kääntäjä etsii tiedostoa `body.tex` projektin juuresta.

## Pieni japaninkielinen esimerkki {#日本語の最小例}

Oletusmoottori on **LuaLaTeX**. Kokeile japaninkielistä asiakirjaa tallentamalla seuraava sisältö UTF-8-koodauksella tiedostoon `main.tex`.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Hae saatavilla olevia paketteja ja fontteja [käännösympäristöstä](/app/environment/). Luettelo muodostetaan palvelimen säilöstä käyttöönoton yhteydessä. Myös etä-MCP käyttää sitä hauissa. Jos paketti puuttuu, lähetä ylläpitäjälle asiaa koskeva ilmoitus tiedostosta `compile.log`.

- **Paketit ja luokat** — `\documentclass{article}`, `\usepackage{tikz}`
- **Fontit** — `Harano Aji`

## Mallipohjat ja lähdeluettelot moottoreittain {#エンジン別のテンプレートと書誌}

Aloita UTF-8-muotoisesta `main.tex`-tiedostosta. Editori tarjoaa tyhjään asiakirjaan mallipohjat `article` ja `report`. Kun valitset moottoriksi pLaTeXin tai upLaTeXin, tarjolla on myös japaninkielinen mallipohja `jsarticle`. Yllä näkyvä LuaLaTeX-luokka `ltjsarticle` edellyttää ympäristöä, jossa on japanin kokoelma.

| Moottori | Esimerkki asiakirjaluokasta | Esimerkki fonttiasetuksista | Perinteinen BibTeX-lähdeluettelo | Biber-lähdeluettelo ja `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` tai `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Japanin ajoympäristön fonttikartat | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Japanin ajoympäristön fonttikartat | pBibTeX, `jplain` | Biber |

pLaTeX ja upLaTeX edellyttävät japanin kokoelmaa. `fontspec` toimii LuaLaTeXin ja XeLaTeXin kanssa. Taulukon esimerkit testataan UTF-8-muodossa. Jos haluat muokata Shift_JIS- tai EUC-JP-tiedostoja editorissa, katso ohje [UTF-8-kopion valmistelusta](/fi/docs/web/#ブラウザーで文書を編集する).

Lähdeluettelon käsittelytapa määritetään asiakirjassa. Perinteinen lähdeluettelo käyttää komentoja `\bibliographystyle{plain}` (japaninkielisissä esimerkeissä `jplain`) ja `\bibliography{references}`. Jos käytät Biberiä, lisää johdanto-osaan `\usepackage[backend=biber]{biblatex}` ja `\addbibresource{references.bib}` sekä tekstiin `\printbibliography`. Molemmissa tarvitaan `\cite{sample}` ja `.bib`-tiedosto, jossa on vastaava tietue. Taulukon yhdistelmät ovat edustavia esimerkkejä, joista renderöijän levykuvan CI tarkistaa viittausten ja lähdeluettelon ratkeamisen.

## Tallennetut projektit ja versiot {#保存projectと改訂}

Tarkista tallennetun version valikosta fonttien tiedostonimet, versiot ja tunnisteet ennen uutta muunnosta. Avaa lisäfontit muunnoshistoriassa tai fonttien tarkistuksessa. Jos sama rekisteröinti on luettavissa, näet myös fonttiperheen ja tyylin. Vahvistamattomia versioita ei korvata nykyisillä.

Verkkosovelluksessa (`/app/`) muunnetut asiakirjat tallennetaan projekteihin.

- **Versioiden automaattinen tallennus.** Jokainen uusi sisällön, pääasiakirjan, moottorin ja tulostusmuotojen yhdistelmä tallentuu projektin versioksi. Aiemmat versiot säilyvät historiassa. Myös fonttivalinnan tai laatimisprofiilin muutos luo uuden version.
- **Aiemman version muuntaminen.** Valitse **Muunna uudelleen**, niin käännös käyttää tallennettua asiakirjaa ja moottoria. Jos vaihdat tässä tulostusmuotoa, tulos lisätään saman version muunnoshistoriaan.
- **Jakaminen ja poistaminen.** Verkkosovellus, komentorivityökalu, HTTP API ja MCP käyttävät samoja käyttäjäkohtaisia projekteja ja versioita. Projektin poistaminen piilottaa sen tietueen. Aiemmat syötteet ja tulokset siivotaan säilytysaikojen mukaisesti. Jos tarvitset heti täydellisen poiston, ota yhteys ylläpitäjään. Aktiivisten versioiden käyttämät syötteet lasketaan käyttäjän tallennuskiintiöön. Katso [jakaminen ja säilytys](/fi/docs/reference/#保存プロジェクトの共有-保持). Poiston jälkeen et voi ladata versioiden lähdetiedostoja ZIP-paketteina. Tallenna tarvittavat paketit ensin.

Versiovalikosta (…) näet muunnokset ja voit valita lopullisen version. Projektin poisto poistaa myös luonnoksen. Uusimman version ZIP ei sisällä tallentamattomia muutoksia.

**[Tallennustila ja versioiden siivous](/app/storage/)**

Valitse tarvittaessa projekti ja poista vanhoja versioita. Versiot poistuvat heti ja pysyvästi. Tila vapautuu säilytysajan ja varmuuskopiosuojauksen päätyttyä.

### Muuta tulosten säilytysasetuksia {#project-output-retention}

**Poista suojaamattomat tulokset** — Vahvista 15 minuutin kuluessa. Vain tällä sivulla poistettaviksi merkityt tulokset poistuvat heti käytöstä. Tilaa voi vapautua myöhemmin siivouksen yhteydessä. Jokaisella sivulla näkyy määräaika muutosten käyttöönotolle. Kunkin tuloksen säilytysaika näkyy erikseen.

Valinta **Seuraavalle sivulle poistamatta** jättää tämän sivun ennalleen. Poistopainike näyttää vain tältä sivulta poistettavien tulosten määrän. Vahvistuksen jälkeen näet, montako tulosta poistettiin. Jos sivuja on lisää, valitse **Tarkista loput ehdokkaat**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` asettaa uusien töiden säilytysajan. `inherit` palauttaa nykyisen oletuksen. Tarkista `plan.job` ennen yksittäisen työn muuttamista kentällä `target`. Lyhennetty aika voi päättyä heti.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Tila koskee uusia töitä. Aiempi suojaus jatkuu poistoon asti. Lopullinen versio säilyy kaikissa tiloissa. Virhe tai osittainen onnistuminen ei korvaa viimeisintä onnistunutta tulosta. Vain suojatut tulokset varmuuskopioidaan. Lokeilla ja esikatseluilla on omat määräaikansa.

- `timed` — Määräaikainen
- `final` — Vain lopullinen versio (oletus)
- `latest` — Saman käytännön mukaisista onnistuneista töistä säilytetään viimeksi vastaanotettu. Aiemmin vastaanotetun työn alkuperäinen määräaika säilyy, vaikka työ päättyisi myöhemmin. `immediate=true` — Kun uudempi työ onnistuu, edellinen tulos siirtyy poistojonoon, ellei se ole lopullinen versio tai sillä ole PDF-arviointia.
- `all` — Kaikki onnistuneet
- `individual` — Ota `individual` käyttöön ennen toimintoa `pin`. Toiminto `release` toimii kaikissa tiloissa.

Jos ylläpitäjä estää uusien tulosten pitkäaikaissäilytyksen, nykyinen tila näkyy edelleen. Voit vaihtaa tilaan `timed` tai `final` ja lopettaa aiempien tulosten pitkäaikaissäilytyksen.

Jos palvelimen tai käyttäjän asetukset estävät pysyvän säilytyksen, uusien projektien tulokset vanhenevat oletusasetuksesta riippumatta. Ilman aikarajaa tallennetut tulokset säilyvät.

Tarkista ja selitä vaikutukset. Toista vasta vahvistuksen jälkeen käyttäen arvoa `planHash`. Suojauksen poisto voi vanhentaa tulokset heti. `release-all` poistaa kaikki lisäsuojaukset. Lopullinen versio pysyy suojattuna.

`{"change":"release-all"}` — Tarkista kaikkien sivujen summat kohdasta `plan.releaseAll` ennen projektin poistamista. Näet töiden määrän (`count`), tavumäärän (`bytes`) ja heti vanhenevien töiden määrän (`expireNow`). Tila ei muutu. Jos luettelo muuttuu, avaa esikatselu uudelleen.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Projektin lopullinen versio {#project-final-version}

Projektin omistaja voi merkitä tietyn tallennetun version päättyneen työn lopulliseksi, jos julkaistu PDF on yhä voimassa. PDF ja julkaistut SVG-tulosteet säilyvät ilman määräaikaa, kunnes valinta poistetaan. Erillinen suojaus säilyy, kun vaihdat lopullista versiota. Poista molemmat suojaukset ennen työn tai projektin poistamista tai SVG:n luomista uudelleen.

Valitse verkkosovelluksen projektisivulla muunnoshistoriasta **Merkitse lopulliseksi** tai poista valinta painikkeella **Poista lopullinen valinta**. Ilman muuta suojausta alkuperäinen määräaika tulee taas voimaan. Vanhentuneet tiedostot voidaan poistaa heti. MCP:ssä valinta luetaan työkalulla `get_project_final_version` ja muutetaan työkalulla `update_project_final_version`. Muutokset suoran Remote MCP:n ja julkisen MCP:n kautta vaativat oikeuden `mcp:delete`. Tekoälyasiakkaan on selitettävä vaikutus ja saatava vahvistuksesi ennen valinnan vaihtamista tai poistamista.

Lue `selectionRevision` komennolla [`projects final`](/fi/docs/cli/#project-final-version). Anna arvo komennolle `projects mark-final` valinnan vaihtamiseksi tai komennolle [`projects unmark-final`](/fi/docs/cli/#project-final-version) sen poistamiseksi. Merkittäessä tunnisteen voi jättää pois vain, jos valintaa ei ole koskaan muutettu.

Omistaja voi myös käyttää `GET`- ja `PATCH`-pyyntöjä osoitteessa `/api/v1/projects/{projectId}/final-version` API-avaimella tai osoitteessa `/app/api/v1/projects/{id}/final-version` selainistunnolla. API-avaimelta vaaditaan lukemiseen oikeus `render:project:state:read` ja muutoksiin oikeus `render:project:state:write`. Verkkosovellus vaatii selainistunnon PATCH-pyynnöissä oman alkuperänsä `Origin`-otsakkeessa ja CSRF-tunnisteen `X-CSRF-Token`-otsakkeessa. Anna PATCH-pyynnössä luettu arvo kentässä `expectedSelectionRevision` (`null`, jos valintaa ei ole muutettu) sekä `target`, joka sisältää kentät `revisionId` ja `jobId`. Poista valinta arvolla `target: null`. Lue valinta uudelleen, jos saat virheen `409 FINAL_VERSION_CHANGED`.

### Jaettujen projektien töiden käyttöoikeudet {#共有-project-の-job-アクセス}

Taulukko koskee tavallisia töitä, jotka liittyvät tallennettuun versioon. Projektin omistajan historiassa näkyvät kaikilla neljällä tavalla luodut työt. MCP- ja HTTP-historiassa `detailAccess: "different_connection"` tarkoittaa, ettei työn tietoja voi avata nykyisellä yhteydellä. Muiden käyttäjien töihin ja projekteihin ei ole pääsyä. Myös merkinnällä `available` varustetun työn käsittely edellyttää toiminnon käyttöoikeutta ja siihen soveltuvaa työn tilaa.

| Käyttötapa     | Version historia               | Työn tila                                                                                   | Tulostiedostot                          | Olemassa olevien töiden toiminnot                                                                                                                                              |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Verkkosovellus | Kirjautunut projektin omistaja | Kaikki käyttäjän omat työt                                                                  | Kaikki käyttäjän omat työt              | Käyttäjä voi peruuttaa tai poistaa omia töitään. Uusi yritys edellyttää työn aktiivista renderöintitunnistetta, tarvittaessa Remote MCP:n sisäistä identiteettiä.              |
| Remote MCP     | `mcp:read`                     | `mcp:read` ja käyttäjälle varattu Remote MCP -palvelutili                                   | Samat ehdot kuin työn tilan lukemisessa | Sama palvelutili sekä `mcp:cancel` peruuttamiseen, `mcp:delete` poistamiseen tai `mcp:render` uuteen yritykseen.                                                               |
| Local MCP      | `render:read:own`              | Työn tunniste, joka on uusittu työn alkuperäisen avaimen vaihtoketjuun kuuluvalla avaimella | Samat ehdot kuin työn tilan lukemisessa | Sama avainten vaihtoketju. Peruutus ja poisto edellyttävät uusittua työn tunnistetta, uusi yritys `render:create`-oikeutta.                                                    |
| HTTP API       | `render:read:own`              | Kyseiselle työlle voimassa oleva tunniste                                                   | Samat ehdot kuin työn tilan lukemisessa | Peruutus ja poisto edellyttävät voimassa olevaa työn tunnistetta. Uusi yritys edellyttää `render:create`-oikeutta ja työn alkuperäisen avaimen vaihtoketjuun kuuluvaa avainta. |

Peruminen tai poistaminen uusitulla lipulla vaatii avaimelta myös oikeuden `render:create`.

Työn tunnisteen uusiminen HTTP:n kautta edellyttää `render:read:own`-oikeutta ja työn alkuperäisen avaimen vaihtoketjuun kuuluvaa avainta. Työtä luotaessa tunniste voidaan myöntää `render:create`-oikeudella. Kun API-avain vaihdetaan tavalliseen tapaan vaihtojen seurannan käyttöönoton jälkeen, aktiivinen seuraaja-avain perii pääsyn omien oikeuksiensa rajoissa. Vanha avain ja sillä myönnetyt tunnisteet lakkaavat toimimasta. Saman palvelutilin erikseen myönnetyillä avaimilla voi lukuoikeudella tarkastella jaettua historiaa ja luontioikeudella luoda uusia töitä jaetuista versioista. Olemassa olevien töiden toiminnot kuuluvat alkuperäiseen vaihtoketjuun. Pelkkä avaimen mitätöinti ei siirrä pääsyä. Käyttöoikeudet eivät myöskään siirry ennen seurannan käyttöönottoa tehdyissä avainten vaihdoissa.

Työn tilaa ja tulostiedostojen säilytysaikaa koskevat rajoitukset ovat edelleen voimassa. Luonnosten esikatseluilla on omat lukusääntönsä.

### Muokkaaminen selaimessa {#ブラウザーで編集する}

Avaa tallennettu projekti ja valitse **Muokkaa TeXiä**. Muutokset tallentuvat luonnokseen. Käännös alkaa kirjoitustauon jälkeen, ja onnistunut käännös päivittää PDF:n. Jos esikatselu epäonnistuu, voit katsoa viimeistä käytettävissä olevaa PDF:ää sekä sen luonnosversiota.

Uusi projekti avautuu tyhjään `main.tex`-tiedostoon. Kun pääasiakirja on vielä tyhjä, voit aloittaa mallipohjasta. Jatka tallennetusta versiosta valitsemalla **Muokkaa tästä versiosta**. Jos luonnos on jo olemassa, vahvista sen korvaaminen.

Jos haluat kääntää vain tarvittaessa, poista **Käännä automaattisesti** käytöstä ja valitse **Käännä**. Valitse **⋯** → **Tallenna versio** → **Tallennetun version tulosteet** ja tallenna luonnos asetuksineen valitsemalla **Tallenna versio**. Jos tarvitset SVG-tiedostoja, avaa tallennettu versio ja valitse **Muunna uudelleen**.
Editori näyttää käännöksen tilan ja esikatselun muokkauksen aikana.

## Lähetyksestä pois jätettävät tiedostot {#送信から除外されるもの}

- **Automaattisesti pois jätettävät tiedostot.** Komentorivityökalu ohittaa `.git`, `node_modules`, `.n624-latex.json`- ja `.render`-kohteet sekä LaTeX-aputiedostot, kuten `.aux`. Se hylkää symboliset linkit.
- **Tiedostot, joita ei tueta.** Jos lähetät kansion, joka sisältää muita kuin sallittuja tiedostopäätteitä, työkalu näyttää polun ja pysähtyy. Jos haluat säilyttää projektissa esimerkiksi tiedoston `README.md` mutta jättää sen lähettämättä, lisää projektin juuressa olevaan tiedostoon `.latexrenderignore` rivi `README.md`. Palvelin tarkistaa samat tiedostopäätesäännöt ZIP-tiedostosta.
- **Tuetut tiedostopäätteet** (kirjainkoolla ei ole merkitystä)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst`-tiedostot ovat BibTeXin lähdeluettelotyylejä. Ne voivat sijaita myös alikansioissa. Jos oman tyylisi tiedostopääte puuttuu luettelosta, kysy ylläpitäjältä ennen sen vaihtamista.

## Rajoitukset {#制限}

- **Tiedostomäärä.** Enintään 500.
- Polussa voi olla enintään 10 osaa tiedostonimi mukaan lukien. Kussakin nimessä saa olla enintään 200 merkkiä ja 255 UTF-8-tavua. Nimeä uudelleen polut, jotka eroavat vain kirjainkoon tai Unicode-normalisoinnin osalta.
- **Oletuskoot.** ZIP-tiedosto 20 MiB, purettu sisältö yhteensä 100 MiB ja yksittäinen tiedosto 20 MiB.
- **Aloitustiedosto.** Syötteen sisäinen suhteellinen polku `.tex`-tiedostoon. Oletuksena käytetään juuressa olevaa tiedostoa `main.tex`.
- **Suojaus.** TeXin komentotulkkiyhteys (myös `\write18`), ulkoisten komentojen suorittaminen ja ulkoiset verkkoyhteydet on poistettu käytöstä. Toimintoja, jotka käynnistävät ulkoisia ohjelmia, ei voi käyttää.
- **Resurssit.** Ylläpitäjä määrittää aikarajat, käyttäjän tallennustilan ja tulosten säilytysajan.
