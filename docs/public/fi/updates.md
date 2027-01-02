---
slug: updates
category: Oma palvelin
title: Palvelimen päivittäminen ja edellisen version palauttaminen
description: Ota vakaa versio käyttöön, tarkista päivityksen tulos ja valitse palautustapa, jos päivitys epäonnistuu.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "13a38908674f"
translatedFrom: "e1c0e639383b"
---

## Käyttöoikeuksien muutokset version v1.12.2 Stable jälkeen {#permission-changes}

Päivitykset, yhteyden muodostaminen uudelleen ja avainten vaihto eivät lisää nykyisten yhteyksien, API-avainten tai vanhojen `mcp`-hyväksyntöjen oikeuksia.

Voit lisätä fontteja vain omaan käyttöön. Lataaminen vaatii ylläpitäjän luvan ja oman valintasi. Molemmat oikeudet ovat oletuksena pois käytöstä.

- Jos käytät Remote MCP:tä tai julkista MCP:tä, muodosta yhteys uudelleen, valitse **Salli henkilökohtaisten fonttien lataus ja rekisteröinti** (`mcp:fonts:prepare`) Rendererin suostumussivulla, hyväksy ja päivitä työkaluluettelo.
- Uusi Local MCP -muunnosavain — **Etsi ja lisää omia fontteja** (`render:fonts:prepare`) + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`

Ylläpitäjät näkevät seuraavan automaattisen varmuuskopioinnin ajan. Vanhoilla asetuksilla se ei ehkä näy.

[Fonttien asetukset ja vaatimukset](/fi/docs/server-setup/#font-status)

## Ennen päivitystä {#更新する前に}

| Päivitettävä kohde | Päivityspaikka |
| --- | --- |
| Palvelinsovellus | **Hallinta → Ohjelmistopäivitykset** |
| TeX Liven versio tai kielituki | **Hallinta → TeX-ympäristö**. Katso [TeX-ympäristön vaihtaminen](/fi/docs/self-hosting/#tex環境の初期設定). |
| Paikallinen APT-paketti `n624-latex` | [APT-paketin päivittäminen](/fi/docs/client/#apt-版の更新) |

[Päivitys versiosta v1.6.9 tai vanhemmasta](/fi/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)

1. [Luo ja tarkista salattu varmuuskopio](/fi/docs/backups/#手動で作成する).
2. Valitse ajankohta, jolloin aktiivisia muunnostöitä on vähän.
3. Jätä huoltotilan asetukseksi `normal`. Päivitysohjelma pysäyttää ja käynnistää tarvittavat palvelut sekä suorittaa koemuunnoksen.

## Ennen päivitystä (v1.7.4–v1.7.8) {#update-preflight}

1. Asenna [`n624-latex`](/fi/docs/client/#debian-ubuntu-の-apt-パッケージ) allekirjoitetusta APT-pakettilähteestä. Pelkkä paketin asennus ei muuta palvelinta. [Palvelimen valmistelu](/fi/docs/self-hosting/#準備するもの)
2. Suorita `sudo /usr/bin/n624-latex server update-preflight` ja sitten `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Korvaa `VERSION` haluamallasi julkaistulla versionumerolla.
3. Kun Updater on käytössä, asenna sovellukseen sama [`VERSION`](#正式版を適用する). Esitarkistus keskeyttää käytössä olevat automaattiset päivitykset, kunnes sekä sovellus että Updater on päivitetty onnistuneesti. Käytännön tallentaminen tai manuaalinen palautus peruuttaa automaattisen jatkamisen.

Ennakkotarkistus rekisteröi erikseen asennetut työkalut automaattisesti, jos Node.js-ohjelmatiedosto ja koko Corepack-paketti vastaavat määritettyjen virallisten arkistojen sisältöä. Jos käytät muita tuettuja versioita tai palvelimella ei ole verkkoyhteyttä, [rekisteröi varmennetut työkalut käsin](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) ja suorita tarkistus uudelleen. Jos ennakkotarkistus ei voi käyttää valmiiksi asennettua GitHub CLI:n versiota, palvelin tarvitsee pääsyn GitHub Releases -palveluun vaaditun version lataamista varten.

## Vanhemmat versiot {#旧版からの更新}

Tarkista Updaterin aktiivinen versio joka vaiheessa.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Tallenna kopio, v1.7.2](/fi/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [yllä olevat vaiheet](#update-preflight)

## Jos päivitys keskeytyy {#更新が失敗した場合}

Sivulla näkyy **Epäonnistunut vaihe** tai **Viimeksi vahvistettu vaihe**, syy, nykyinen versio ja seuraavat vaihtoehdot. Toiminnon tunnuksen, teknisen virheen ja lokin voit katsoa ja kopioida kohdasta **Yksityiskohtainen loki**.

- Vanhan sivun ilmoitus `Release vX has no latex-renderer-server-X.tar.gz asset` tarkoittaa, että ennakkotarkistus tarvitaan. Jos yritit asentaa version, varmista ensin, että päivitysten haku onnistuu.
- `Update preflight paused.` Jos tarkistus keskeytyy, suorita keskeneräiset työt tai vaadittu palautus loppuun ja toista tarkistus. Korjaa ilmoitettu työkalu tai asenna se uudelleen luotettavasta paketista ja yritä uudelleen.
- Jos päivitysohjelman vaihto keskeytyi, suorita tämä palautuskomento ennen uutta yritystä.

  ```sh
  sudo /usr/bin/n624-latex server updater-bootstrap recover
  ```

- **`UPDATE_MAINTENANCE_ACTIVE`.** Tarkista, onko huolto käynnissä, ja palauta tila asentoon `normal` ennen päivityksen aloittamista.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Seuraa ohjetta [palautuspisteen tarkistaminen virheen jälkeen](/fi/docs/backups/#更新失敗後の復旧点を確認する).

## Vakaan version asentaminen {#正式版を適用する}

1. Kirjaudu omistajana ja avaa **Hallinta → Ohjelmistopäivitykset** (`/admin/updates/`).
2. Valitse **Tarkista päivitykset**. Tarkistus vain etsii uudempaa versiota. Listan päivitys voi käynnistää automaattisen päivityksen.
3. Valitse ehdotettu versio tai syötä ja tarkista tarkka versio kohdassa **Määritä versio**. Tarkista kohde, anna syy ja valitse **Lataa, tarkista ja päivitä**.
4. Seuraa vaiheita ja kulunutta aikaa, kunnes tila on **Valmistui onnistuneesti**.
   - Jos sovellus on jo ajan tasalla mutta päivitysohjelma tarvitsee päivityksen, tarkista saman toiminnon tulos ja päivitysohjelman tiedot.
   - Toiminto jatkuu, vaikka suljet selaimen. Jos käynnistyksen aikana näkyy `502`, odota, että käyttöliittymä muodostaa yhteyden uudelleen. Siihen asti sivulla näkyy viimeksi vahvistettu eteneminen.
   - Jos toimintoa suorittava päivitysohjelma ei vielä tallenna vaiheita, näkyvissä ovat vain tila ja loki. TeX-ympäristön päivitysten ja palautusten eteneminen näkyy hallinnassa samalla tavalla.
   - Jos vastaus katosi, toinen omistaja tai automaattinen päivitys on voinut käynnistää näkyvän toiminnon. Tarkista nykyinen versio ja loki ennen uutta yritystä.
5. Kirjaudu toisella selaimella tai yksityisessä ikkunassa. Muunna tyypillinen asiakirja, tarkista PDF-lataus sekä sovelluksen ja päivitysohjelman versiot.

Jos **Node.js, Corepack** kertoo aiempien versioiden palautuksesta, tarkista lueteltujen palvelujen lokit palvelimelta ilmoitetun ajankohdan ympäriltä. Tarkista nykyisen päivitysehdokkaan yhteensopivuus erikseen.

Komento `n624-latex admin update status --json` näyttää kohdassa `toolchain.node` käynnissä olevan Updaterin käyttämän Node.js-version ja tuetut pääversiot. `toolchain.corepack` näyttää asennetun Corepack-version tai arvon `null`, jos versiota ei voi selvittää.

### Erilliset käänteiset välityspalvelimet päivitettäessä versiosta v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Sovelluksen Updater ei muuta asennettuja välityssääntöjä. Päivitetty Renderer API välittää erilliselle yhdyskäytävälle ne ympäristöä, PDF-vertailua ja Sourcen kertalatausta koskevat pyynnöt, jotka version v1.7.2 välityspalvelimet lähettävät yhä porttiin 3100. Reitti sallii asiakasosoitetta kohti 120 pyyntöä minuutissa ja 20 pyynnön purskeen, minkä jälkeen vastaus on HTTP `429`.

Versioon v1.10.x asti käytetyillä välityssäännöillä Renderer API välittää myös fonttipyynnöt. Säilytä `Content-Length` tiedostoja lähetettäessä.

Jos hallinnan yleisnäkymä tai järjestelmäsivu, `n624-latex admin system status` tai Admin API:n järjestelmän tila ilmoittaa, että **käänteisen välityspalvelimen määritys on vanhentunut**, päivitä säännöt. Jos määritystyökalu hallitsee yhteyksiä, myös Akebi LAN HTTPS:ää käytettäessä, suorita `sudo /usr/bin/n624-latex server setup --web --ingress` uudelleen ja ota tarkistetut asetukset käyttöön.

Jos hallitset Nginxiä, Caddya tai Apachea itse, lisää vastaavat säännöt uuden julkaisun esimerkistä hakemistossa `deploy/reverse-proxy/`, tarkista asetukset ja lataa välityspalvelin uudelleen. Uudet säännöt ohjaavat polut `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` ja `/api/v1/sources/downloads/*` suoraan osoitteeseen `127.0.0.1:3105`. Säilytä isäntänimi, TLS-asetukset ja pääsynhallinta.

## Ilmoitukset ja automaattiset päivitykset {#通知と自動更新}

Voit valita päivityskäytännöksi tarkistuksen ja ilmoituksen (oletus) tai päivityksen automaattisen asennuksen tarkistuksen jälkeen.

- Automaattinen asennus koskee vain vakaita julkaisuja.
- Kun automaattinen päivitys alkaa, sen systemd-palvelu odottaa päivityksen päättymistä. Palvelu onnistuu, kun sekä sovellus että Updater ovat vaihtuneet, ja kirjaa virheen, jos päivitys pysähtyy tai epäonnistuu.
- Jos haluat kokeilla julkaisuehdokasta erillisessä testiympäristössä, määritä julkaistu tunniste muodossa `vX.Y.Z-rc.N`.

## Fonttien asetukset ja vaatimukset {#font-updates}

Valitse lähteet ja tarkista jaetut fontit ja viimeisimmän päivityksen tulos [hallinnassa](/admin/fonts/). Tallennustilan käytön näet [Fontit](/app/fonts/)-sivulla.

Viikkopäivitykset koskevat vain ylläpitäjien ja palvelimen omistajien fontteja. Ylläpitäjä sallii lataukset lähteestä. Omistaja ottaa kohteen ja tavalliset viikoittaiset päivitykset käyttöön. Turvallisuus tarkistetaan automaattisesti. Lukitut versiot ja palautuksen jälkeiset tauot säilyvät.

Vanhan version saa poistaa vasta, kun siihen ei ole ollut viittauksia 30 päivään yhtäjaksoisesti ja palvelin on vahvistanut nykyisen asennuksen varmuuskopion luonnin ja tarkistuksen.

Poisto ei odota lähetyksen päättymistä. Lähetysvirheistä ilmoitetaan edelleen.

Tarkista omat päivityskohteesi ja historia (`admin:system:read`).

```sh
n624-latex admin system font-updates --format text
```

Ota käyttöön vain viikoittaiset päivitykset. Vaihda tunnus, versionumero ja syy. Tallentaminen ei käynnistä päivitystä (`admin:system:write`).

```sh
n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes
```

## Edelliseen versioon palaaminen {#前の版へ戻す}

Tässä versiossa pelkkää sovellusta ei voi palauttaa. Palauta tietokanta ja koko tallennustila päivitystä edeltävästä varmennetusta palautuspisteestä yhdessä palautuspisteen manifestissa mainitun, alkuperältään varmennetun version kanssa. [tietojen palautusohjetta](/fi/docs/backups/#データを復旧する場合)

Kentän `schema_migrations.version` suurimman arvon on vastattava kyseisen version `deploy/migrations`-hakemiston viimeisen tiedoston numeroa (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Nämä versiot tukevat TeXin allekirjoitettuja tietoturvatiedotteita. Poista mahdolliset jäljellä olevat version v1.7.2 Runtime-ohitusasetukset. Image Manager päättää mahdollisen tauon uuden tarkistuksen jälkeen. Tauko voi jatkua, kunnes tiedoteluettelo on julkaistu. Silloin se päättyy julkaisun jälkeen tai kun päivität versioon v1.8 tai uudempaan.

Vain versioon **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** palattaessa Runtime säilytetään ohitusasetuksilla ja valitsimen `--record-recovery-pause` tuloste tallennetaan palautuslokiin.

Kun v1.7.2 on käytössä, allekirjoitettujen TeX-tietoturvatiedotteiden tarkistus, käyttöönoton suojaus, automaattiset korjaukset ja uudet yritykset sekä levykuvien automaattinen tarkistus ovat pysähdyksissä. Vältä toimintoja **Tarkista uusin versio** ja **Ota muutokset käyttöön** sekä TeX-ympäristön palautusta. Nämä käsin tehtävät toiminnot voivat vaihtaa Runtimen ilman allekirjoitettua tarkistusta.

Suojaus palautuu, kun päivität versioon v1.8 tai uudempaan. Versioissa v1.7.3–v1.7.8 keskeytys voi jatkua, kunnes tiedoteluettelo julkaistaan. Uuden tarkistuksen tulos näkyy kohdassa **Hallinta → TeX-ympäristö**. Image Manager vertaa käytössä olevaa Runtimea nykyiseen allekirjoitettuun tarkistuspisteeseen. Jos tiedotteen koskemaa Runtimea ei voi vaihtaa turvallisesti, muunnokset jatkuvat ja näkyviin tulee varoitus. Automaattiset tietoturvapäivitykset yrittävät uudelleen, jos ne ovat käytössä.

TeX Runtimien koostamisessa ja suorittamisessa luotetaan worker-tiliin ja sen rootless Docker -taustaprosessiin. Myös muunnokset käyttävät samaa taustaprosessia. Jos tili tai taustaprosessi vaarantuu, myöskään Image Managerin siitä tallentamat todisteet allekirjoitetuista korjauksista eivät ole luotettavia. Image Managerin omistamaa koostajaa suunnitellaan [issuessa #553](https://github.com/n624-dev/latex-renderer/issues/553).

Katso [vanhojen versioiden siirto ja palautus](/fi/docs/reference/#旧版からの移行と特殊復旧) sekä [päivitysohjelman määritys ja säilytyskäytäntö](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
