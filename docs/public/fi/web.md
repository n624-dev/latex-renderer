---
slug: web
category: Verkkosovellus
title: Asiakirjan muuntaminen selaimessa
description: Tee PDF-tiedosto TeX-tiedostosta tai ZIP-arkistosta ja tarkastele aiempien muunnosten tuloksia.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "1e67bf1ed060"
translatedFrom: "7088d0fc72bc"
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

Valitse kansio tai ZIP ja paina **Lähetä muuntamatta**. Tilapäinen Source tallentuu ilman projektia tai työtä. Voit suodattaa historiaa tilan mukaan.

Kolmen työn rajaan lasketaan myös työt, joiden tilaa ei tiedetä. Jos asiakirjoja on odottamassa, valitse yhteyden palattua **Lähetä uudelleen**. Selain jatkaa hyväksyttyjen töiden tilan tarkistamista.

Kun muunnat puhelimella useita asiakirjoja erikseen, avaa epäonnistuneen muunnoksen riviltä **Lisää toimia** ja valitse **Valitse korjatut tiedostot**.

Jos haluat käyttää muuta käännösmoottoria kuin LuaLaTeXia, valitse se kohdasta **Kohde ja tulostusasetukset → Ladontamoottori**. [Renderöintiympäristöstä](/app/environment/) näet käytettävissä olevat moottorit ja sen, onko PDF ja SVG tarkistettu. pLaTeX ja upLaTeX tarvitsevat palvelimelle japanin kielikokoelman.

**Tarkista fontit** Avaa ladattu lähde tai tallennetun version valikko. Tarkistus käyttää valittua moottoria ja fontteja. Se ei lataa eikä korvaa fontteja. Tallenna muutokset uutena versiona. **Näyteteksti (valinnainen)** Käytä enintään 32 merkkiä. Jotkin merkit, kuten emojit, lasketaan kahdeksi. Pelkkä rekisteröinti ei vahvista latausta, merkkien muotoilua tai upotusta PDF-tiedostoon. Tarkista loki ja PDF.

**[Fontit](/app/fonts/)** Tarkista tallennustilan käyttö. Näet leikkaukset, lisäyspäivän ja lisenssin valitsemalla nimen. Tarkista kunkin leikkauksen upotusrajoitukset ennen jakamista.

Avaa [fonttien hallinnassa](/admin/fonts/) automaattisten päivitysten rivi, niin näet lisäämäsi jaetun fontin historian. Muut päivityshistoriasi näkyvät luettelon alla. Tavallisten käyttäjien omistamia fontteja ei päivitetä viikoittain.

**Jos poistamista lykättiin** Palvelin säilytti vanhan version ja tarkistaa ennen seuraavaa poistoyritystä, onko poistaminen turvallista.

Valitse sallittu lähde. Hae nimellä Google Fontsista ja Fontsourcesta. Valitse Fontsourcessa osajoukko. Käytössä on uusin versio WOFF2-muodossa. Kirjoita GitHub Releases -hakuun `owner/repository` ja valitse tiedosto. Uusin vakaa julkaisu on valittu oletuksena. Tiedostojen lähettämiseen on erillinen lupa.

Kaikki tyylit ja toisiinsa liittyvät perheet lisätään yhdessä. Valitse fontit muunnosasetuksissa tai tallentaessasi versiota editorissa. Vaatii LuaLaTeXin tai XeLaTeXin. Muuttuvat fontit vaativat LuaLaTeXin. Valitse enintään 16 ryhmää. Kaikki tyylit yhteensä saavat sisältää enintään 64 tiedostoa ja viedä 64 MiB. Tallenna versio, niin fontit näkyvät seuraavassa esikatselussa. Nykyiset työt säilyttävät version. Käytöstä poisto estää uudet muunnokset. Työn tai tallennetun version käyttämää fonttia ei voi poistaa. Kun poistat projektin, sen versiot eivät enää estä fontin poistamista.

Tarkista kiinnitettyjen fonttien tiedostonimet ja versiot tuloksesta tai historiavalikosta ennen uutta muunnosta. Alkuperäinen PDF säilyy ennallaan. Vahvistamattomia versioita ei korvata nykyisillä versioilla. Muunnoksen tiedoissa näkyvät myös fonttiperhe ja tyyli, jos ne ovat saatavilla. PDF-tiedostossa käytetyt fontit näkyvät tuotantotiedoissa.

Ladatut fontit ovat yksityisiä. Vain ylläpitäjät voivat jakaa omia fonttejaan. Muut voivat lukea alkuperäisen tiedoston TeXillä. Jaa vain, jos edelleenjakelu on sallittu.

Tarkista kunkin tiedoston ehdot ennen jakamista. Näytetty kielto ei estä toimintoa. Ylläpitäjän on ratkaistava, onko jakaminen sallittu.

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

Ajat näkyvät selaimen aikavyöhykkeellä. Jos aikaero muuttuu, vertaa ajan vieressä olevaa merkkiä ① tai ② otsikon alla oleviin tietoihin.

- **[Historia](/app/history/)** näyttää muunnosten etenemisen ja tulostiedostot. Voit palata samalle tulossivulle selaimen sulkemisen jälkeen.
- **[Projektit](/app/projects/)** näyttää tallennetut asiakirjat ja versiot. Kun haluat muuntaa aiemman lähdeaineiston uudelleen, avaa versio ja valitse **Muunna uudelleen**.
- Avaa tilivalikosta [Tallennustila](/app/storage/). Suurimmat tulokset näkyvät ensin. Voit myös näyttää uusimmat tai vanhimmat ensin ja valita sitten poistettavat tulokset. Tallenna ensin syötteet, joilla ei ole projektia.
- **[Renderöintiympäristö](/app/environment/)** näyttää palvelimen LaTeX-paketit ja fontit, ja voit tehdä niistä hakuja. Jos näet luetteloa koskevan varoituksen, hakutulokset ovat peräisin tarkistamattomasta luettelosta. Pakettihaku voi löytää myös jakeluiden nimiä ja aputiedostoja.

Historia päivittyy automaattisesti. PDF, esikatselu ja loki voivat vanhentua erikseen. Vanhentuneet muunnokset näkyvät historiatiedon vanhenemiseen asti. Poistetut muunnokset katoavat heti. Tarkista virhetilanteessa alkuperäinen viesti. Tallennetun version tiedosto- ja rivilinkki avaa editorin.

Avaa muunnos historiasta. Tuotantotiedot näyttävät vaiheiden kestot ja merkitsevät asiakirjan ilmoittamat tiedostot ja fontit. JSON sisältää kaikki tiedot. Vertaa saman projektin kahta PDF-tiedostoa. Metatiedot, poimittu teksti ja sivukuvat tarkistetaan erikseen. Tarkistamattomia osia ei lasketa samoiksi. Avaa poikkeavat sivut molemmissa esikatseluissa.

PDF:n fonttien nimiä, upotusta ja osajoukkoja verrataan erillään kuhunkin työhön kiinnitetyistä rekisteröidyistä versioista. Uutta tarkistusta ei aloiteta. Puuttuvat tai vajaat tiedot ohitetaan.

Omistaja näkee säilytyksen syyn ja määräajan muunnoksen ja projektin tiedoissa. Valitse **Tarkista muutokset** ennen tallennusta. Vertaa tuloksen nykyistä ja uutta määräaikaa. Jos tuloksia vanhenee heti, niiden määrä näytetään.

Avaa projekti uusia muunnoksia varten tai yksittäisen suojaamattoman tuloksen tiedot. Kirjoita kenttään **Säilytysaika (tuntia)** sallittu kokonaisluku tai valitse **Peri säilytysaika**. Tulos perii projektin säilytysajan. Tallennustilasivulla ei voi poistaa lopullisia versioita eikä erikseen säilytettyjä tuloksia.

Kun tulos on vanhentunut, voit yrittää muunnosta uudelleen historiasta, jos alkuperäinen syöte ja työ ovat edelleen saatavilla ja sinulla on yhä oikeus muuntaa tiedostoja.

## Lataa syöte {#source-downloads}

**Tallennustila → Syötetiedostot** — Hae tiedostopolun osan, projektin nimen tai tunnuksen ja luontipäivän (laitteen aikavyöhyke) perusteella. Voit yhdistää suodattimia. Haku sisältää myös projektiin liitetyt syötteet, jotka voi ladata erikseen.

Jokaisella sivulla näkyy, kuinka monta lähdettä tiedostonimihaku ohitti puuttuvan tiedostoluettelon vuoksi.

Kirjaudu syötteen omistajana. Avaa syötteen tiedot kertatyön tuloksesta tai siirry osoitteeseen `/app/sources/<sourceId>/`, jos tiedät tunnisteen. Sivulta näet, onko syöte saatavilla. Voit ladata alkuperäisen ZIPin tai yksittäisen tiedoston, kun syöte on säilytyksessä ja ladattavissa.

Syötteen tiedoissa näet omat muunnoksesi tästä syötteestä uusimmasta alkaen. Syötteellä ja tuloksilla on erilliset vanhenemisajat. Valitse muunnos päivämäärän ja moottorin perusteella. Avaa muunnos tai tallenna saatavilla olevat PDF- ja SVG-tiedostot tai yhteinen ZIP-paketti. Vanhemmat muunnokset ovat seuraavalla sivulla.

Kertatyön tuloksen **Lataa lähde ja tulokset ZIP-tiedostona** kokoaa alkuperäisen `source.zip`-tiedoston ja saatavilla olevat tulokset yhteen ZIP-tiedostoon. Tallennetun version lähde-ZIPin voit ladata projektin sivulta.

Tallennetuissa projekteissa ZIP sisältää työssä käytetyn version `source.zip`-tiedoston.

## Julkiset ja yksityiset tiedot {#公開される情報}

- **Kirjautumista vaativat sivut.** Kirjaudu verkkosovellukseen (`/app/`) tarkastellaksesi asiakirjojasi ja muunnoksiasi historiassa tai tulossivuilla. Vain ylläpitäjät ja omistajat pääsevät hallinta-alueelle (`/admin/`). Katso [Tilien ja asiakirjojen tietoturva](/fi/docs/security/).
- **Julkiset sivut.** Jos et pysty kirjautumaan, tarkista [palvelun tila](/status/) tai katso [Vianmääritys](/fi/docs/troubleshooting/). Komentorivityökalu löytyy [lataussivulta](/downloads/) ja integrointimääritykset [julkisen rajapinnan ohjeesta](/fi/docs/api/).
