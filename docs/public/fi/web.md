---
slug: web
category: Verkkosovellus
title: Asiakirjan muuntaminen selaimessa
description: Tee PDF-tiedosto TeX-tiedostosta tai ZIP-arkistosta ja tarkastele aiempien muunnosten tuloksia.
navOrder: 12
updated: "2026-12-26"
since: "v1.0.0"
revision: "4d233feefd40"
translatedFrom: "f4b6b644efb9"
---

## PDF-tiedoston luominen selaimessa {#ブラウザでpdfへ変換}

**Hätäpysäytys** — Uudet pyynnöt, katselu ja lataukset estetään. Siirrot keskeytyvät. Käynnissä olevat työt palaavat jonoon, kunnes ylläpitäjä poistaa pysäytyksen. Lyhytkin pysäytys palauttaa esikatselut, PDF-tarkistukset ja asiakirjatestit jonoon.

1. Avaa [verkkosovellus](/app/) ja kirjaudu sisään ylläpitäjän ilmoittamalla tavalla.
2. Valitse tiedostot tai vedä ne sivulle.
   - Jos asiakirjassa on vain yksi tiedosto, valitse `.tex` suoraan.
   - Jos siinä on kuvia, lähdeluettelo tai useita `.tex`-tiedostoja (esimerkiksi `\input`-komennolla liitettyjä), valitse kaikki tiedostot kerralla tai valitse kansio kohdasta **Projektikansio**. Voit myös vetää ne sivulle tai käyttää yhtä `.zip`-arkistoa. Katso [Tuetut tiedostot ja ZIP-arkiston rakenne](/fi/docs/projects/).
   - Jos valitset vain `.tex`-tiedostoja, päätä, muunnetaanko kukin omana asiakirjanaan vai kaikki yhdessä yhtenä asiakirjana. Yhdessä muuntaminen on valmiiksi valittuna, kun mukana on `main.tex`.
   - Kansion piilotiedostoja ja tiedostotyyppejä, joita ei tueta, ei lähetetä. Sivu luettelee ne ennen muunnosta.
3. Ylimmän tason `main.tex` on pääasiakirja (aloitustiedosto). Jos sitä ei ole ja `.tex`-tiedostoja on useita, valitse pääasiakirja.
   - Ennen lähetystä selain tarkistaa, puuttuuko tiedostoja. Jos tiedosto puuttuu, näet tiedoston ja rivin, jolla siihen viitataan. Valitse **Lisää tiedosto**, niin se lisätään odotettuun polkuun. Voit myös jatkaa muunnosta ilman sitä. Tarkistus ei välttämättä tunnista makroilla muodostettuja nimiä.
4. Napsauta **Muunna PDF-muotoon**. Kun muunnos valmistuu, PDF ja sivujen esikatselut näkyvät tulossivulla.

Jos haluat käyttää muuta käännösmoottoria kuin LuaLaTeXia, valitse se kohdasta **Kohde ja tulostusasetukset → Ladontamoottori**. [Renderöintiympäristöstä](/app/environment/) näet käytettävissä olevat moottorit ja sen, onko PDF, SVG ja SVG-kuvien sijainti tarkistettu. pLaTeX ja upLaTeX tarvitsevat palvelimelle japanin kielikokoelman.

## Asiakirjan muokkaaminen selaimessa {#ブラウザーで文書を編集する}

1. Avaa asiakirja [Projekteista](/app/projects/) ja valitse **Muokkaa TeXiä**. Uusi projekti alkaa tyhjällä `main.tex`-tiedostolla. Voit myös valita mallipohjan.
2. Muutokset tallentuvat luonnokseen automaattisesti. Lisää kuvia tai lähdeluettelotiedostoja painikkeella **Liitä tiedosto**.
3. Ota **Käännä automaattisesti** käyttöön, jos haluat PDF:n päivittyvän kirjoitustaukojen aikana. Jos haluat päivityksen heti, valitse **Käännä**.
4. Voit säilyttää lähdeaineiston historiassa valitsemalla **Tallenna versio**. Valitse **Muokkaa tästä versiosta**, jos haluat jatkaa tallennetusta versiosta. Jos luonnos on jo olemassa, sovellus pyytää vahvistusta ennen korvaamista.

Lisää tiedostoja koodiruudun valikosta **⋯**. Käännöspainikkeen vieressä olevasta valikosta **⋯** voit tallentaa version ja avata asetukset. Valitse zoomaus tai PNG PDF-näkymän valikosta.

Jos käännös epäonnistuu, luonnos ja viimeisin onnistunut PDF säilyvät. Valitse tiedostonimen ja rivinumeron sisältävä virhe siirtyäksesi kyseiselle riville. Mobiililaitteella voit vaihtaa näkymien **Koodi**, **PDF** ja **Virheet** välillä. Jos PDF latautuu hitaasti, käytä näkymää **PNG (kevyt esikatselu)**.

Tilapäiset esikatselut näkyvät vain editorissa. Jos haluat säilyttää PDF:n, lataa se valitsemalla **Tallenna PDF**.

Editori käyttää UTF-8-koodausta. Avaa Shift_JIS- tai EUC-JP-tiedosto tekstieditorissa alkuperäisellä merkistökoodauksella, tarkista merkit ja tallenna kopio UTF-8-muodossa. Liitä kopio samalla nimellä ja vahvista korvaaminen.

## Kaavojen ja TikZ-kuvien tallennus SVG-muodossa {#数式や-tikz-を-svg-で取得する}

1. Avaa ennen muunnosta **Kohde ja tulostusasetukset** ja valitse **Vie myös kaavat ja TikZ SVG-muodossa**.
2. PDF-tiedoston voi ladata heti sen valmistuttua.
3. **Osittainen onnistuminen** tarkoittaa, että PDF valmistui, mutta SVG-kuvien erotus epäonnistui. Tallenna ensin PDF ja valitse tarvittaessa **Yritä vain SVG:tä uudelleen**.

Aluksi vain ensimmäisestä sivusta luodaan PNG-esikatselu. Muiden sivujen kuvat luodaan, kun avaat ne. Valmiin PDF:n voi ladata esikatselujen valmistelun aikana. Katso [PDF-, PNG- ja SVG-tiedostojen lataaminen](/fi/docs/outputs/).

## Aiempien asiakirjojen ja tulosten avaaminen {#以前の文書や結果を開く}

- **[Historia](/app/history/)** näyttää muunnosten etenemisen ja tulostiedostot. Voit palata samalle tulossivulle selaimen sulkemisen jälkeen.
- **[Projektit](/app/projects/)** näyttää tallennetut asiakirjat ja versiot. Kun haluat muuntaa aiemman lähdeaineiston uudelleen, avaa versio ja valitse **Muunna uudelleen**.
- Avaa tilivalikosta [Tallennustila](/app/storage/). Valitse poistettavat suuret tulokset. Tallenna ensin syötteet, joilla ei ole projektia.
- **[Renderöintiympäristö](/app/environment/)** näyttää palvelimen LaTeX-paketit ja fontit, ja voit tehdä niistä hakuja.

Historia päivittyy automaattisesti. PDF, esikatselu ja loki voivat vanhentua erikseen. Vanhentuneet muunnokset näkyvät historiatiedon vanhenemiseen asti. Poistetut muunnokset katoavat heti. Tarkista virhetilanteessa alkuperäinen viesti. Tallennetun version tiedosto- ja rivilinkki avaa editorin.

Avaa muunnos historiasta. Tuotantotiedot näyttävät vaiheiden kestot ja merkitsevät asiakirjan ilmoittamat tiedostot ja fontit. JSON sisältää kaikki tiedot. Vertaa saman projektin kahta PDF-tiedostoa. Metatiedot, poimittu teksti ja sivukuvat tarkistetaan erikseen. Tarkistamattomia osia ei lasketa samoiksi. Avaa poikkeavat sivut molemmissa esikatseluissa.

Omistaja näkee säilytyksen syyn ja määräajan muunnoksen ja projektin tiedoissa. Tarkista esikatselusta ennen tallennusta, kuinka moni tulos vanhenee heti.

## Lataa syöte {#source-downloads}

Kirjaudu syötteen omistajana. Avaa syötteen tiedot kertatyön tuloksesta tai siirry osoitteeseen `/app/sources/<sourceId>/`, jos tiedät tunnisteen. Sivulta näet, onko syöte saatavilla. Voit ladata alkuperäisen ZIPin tai yksittäisen tiedoston, kun syöte on säilytyksessä ja ladattavissa.

Kertatyön tuloksen **Lataa lähde ja tulokset ZIP-tiedostona** kokoaa alkuperäisen `source.zip`-tiedoston ja saatavilla olevat tulokset yhteen ZIP-tiedostoon. Tallennetun version lähde-ZIPin voit ladata projektin sivulta.

## Julkiset ja yksityiset tiedot {#公開される情報}

- **Kirjautumista vaativat sivut.** Kirjaudu verkkosovellukseen (`/app/`) tarkastellaksesi asiakirjojasi ja muunnoksiasi historiassa tai tulossivuilla. Vain ylläpitäjät ja omistajat pääsevät hallinta-alueelle (`/admin/`). Katso [Tilien ja asiakirjojen tietoturva](/fi/docs/security/).
- **Julkiset sivut.** Jos et pysty kirjautumaan, tarkista [palvelun tila](/status/) tai katso [Vianmääritys](/fi/docs/troubleshooting/). Komentorivityökalu löytyy [lataussivulta](/downloads/) ja integrointimääritykset [julkisen rajapinnan ohjeesta](/fi/docs/api/).
