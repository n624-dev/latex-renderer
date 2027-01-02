---
slug: updates
category: Oma palvelin
title: Palvelimen päivittäminen ja edellisen version palauttaminen
description: Ota vakaa versio käyttöön, tarkista päivityksen tulos ja valitse palautustapa, jos päivitys epäonnistuu.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "2b1b36a24aaf"
translatedFrom: "5a02f5715f50"
---

## Käyttöoikeuksien muutokset version v1.12.2 Stable jälkeen {#permission-changes}

Kaksi valinnaista oikeutta koskee vain omien yksityisten fonttien lataamista ja rekisteröintiä. Jaetut ja muiden käyttäjien fontit eivät kuulu niihin. Molemmat ovat oletuksena pois käytöstä. Päivitys, uudelleenyhdistäminen tai avaimen vaihto ei lisää niitä automaattisesti aiempiin suostumuksiin, vanhoihin `mcp`-valtuutuksiin tai avaimiin.

- Jos käytät Remote MCP:tä tai julkista MCP:tä, muodosta yhteys uudelleen, valitse **Salli henkilökohtaisten fonttien lataus ja rekisteröinti** (`mcp:fonts:prepare`) Rendererin suostumussivulla, hyväksy ja päivitä työkaluluettelo.
- `render:fonts:prepare` — Local MCP voi noutaa ja rekisteröidä vain avaimen omistajan yksityisiä fontteja. Ilman tätä valintaa työkalu ei näy luettelossa. Tämä oikeus ei näy avaimen myöntämiseen käytettävässä verkkolomakkeessa ennen kuin työkalu on saatavilla. Työkalu vaatii myös oikeudet `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Avaimen vaihto, päivitys tai yhteyden muodostaminen uudelleen ei lisää oikeutta nykyisiin avaimiin.

Ilman oikeutta työkalu pysyy piilossa julkaisun jälkeenkin. Vain valinta tallennetaan.

Ylläpitäjät voivat tallentaa kaikki ulkoisten fonttien asetukset yhdellä hallintarajapinnan pyynnöllä. Lataukset ja tavallisten käyttäjien käyttöoikeus ovat oletusarvoisesti pois käytöstä myös nykyisillä palvelimilla. Vain Google Fonts on valittu valmiiksi. Tallennus ei käynnistä latauksia eikä automaattisia päivityksiä.

Palvelimen ylläpitäjille näytetään seuraavan automaattisen varmuuskopion aika. Vain `backup request` saa tätä varten lukuoikeuden ajastimen `latex-renderer-backup.timer` neljään ominaisuuteen (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`). Se ei voi muuttaa ajastimia, lukea muita ajastimia tai luetella töitä. Vanhoilla säännöillä aika voi puuttua.

Käynnistyksen jälkeen `latex-renderer-ingress-completion.service` tarkistaa HTTPS-palautuksen. Ainoa kirjoitusoikeuden poikkeus on `/etc/latex-renderer/installation-transaction`. Käyttäjät eivät saa uusia oikeuksia.

## Ennen päivitystä {#更新する前に}

Valitse lähteet ja tarkista jaetut fontit ja viimeisimmän päivityksen tulos [hallinnassa](/admin/fonts/). Tallennustilan käytön näet [Fontit](/app/fonts/)-sivulla.

Voit poistaa jaetun fontin käytöstä tai poistaa sen kokonaan rivin lopussa olevasta valikosta. Avaa fontin nimi nähdäksesi, miksi automaattiset päivitykset ovat poissa käytöstä. Käsin lisättyjä fontteja ei päivitetä automaattisesti.

Voit lisätä tiedostoja, vaikka lataukset olisi poistettu käytöstä. Tilin käyttömäärä sisältää varaukset. Jäljellä oleva kiintiö ei takaa vapaata levytilaa.

Ylläpitäjä sallii lataukset lähteestä. Omistaja ottaa kohteen ja tavalliset viikoittaiset päivitykset käyttöön. Turvallisuus tarkistetaan automaattisesti. Lukitut versiot ja palautuksen jälkeiset tauot säilyvät.

Jos päivitys peruttiin tallennuspaikan muutoksen vuoksi, syy näkyy tapahtumahistoriassa.

Onnistunut päivitys säilyy historiassa. Jos versio on poistettu, historiassa kerrotaan, ettei siihen voi palata.

Vanhat versiot suojataan, kunnes viimeisestä viittauksesta on kulunut 30 päivää. Palvelin varmistaa, että arkisto on luotu, tarkastettu ja julkaistu ja että varmuuskopiointi on lopettanut fonttien lukemisen. Saman arkiston varmennuksen on onnistuttava nykyisessä sukupolvessa.

Poisto ei odota lähetyksen päättymistä. Lähetysvirheistä ilmoitetaan edelleen.

Vaikka historia olisi lyhennetty, kunkin kohteen viimeisin kirjattu lykkäyksen syy ja tarkistusaika voivat näkyä. Varmuuskopioinnin nykytila ei käy ilmi. Puuttuva tieto ei osoita lykkäystä eikä poiston turvallisuutta.

Komento näyttää enintään 10 kohdetta ja kunkin kohteen 10 viimeisintä toimintoa. Vanhojen versioiden poiston kiinteä arvo ei kerro, onko poisto käytössä.

`n624-latex admin system font-updates --format text`

Valitse oma olemassa oleva kohde. Esimerkki ottaa kohteen ja tavalliset viikoittaiset päivitykset käyttöön ja poistaa tietoturvapäivitykset käytöstä. Kaikki kolme ovat oletuksena pois käytöstä. Vaihda tunnus, versio (revision) ja syy. Tarkista tiedot uudelleen ristiriitatilanteessa. Tallennus ei käynnistä päivityksiä. Vain tavalliset viikkopäivitykset voidaan suorittaa automaattisesti. Tallentamiseen tarvitaan `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Päivitettävä kohde | Päivityspaikka |
| --- | --- |
| Palvelinsovellus | **Hallinta → Ohjelmistopäivitykset** |
| TeX Liven versio tai kielituki | **Hallinta → TeX-ympäristö**. Katso [TeX-ympäristön vaihtaminen](/fi/docs/self-hosting/#tex環境の初期設定). |
| Paikallinen APT-paketti `n624-latex` | [APT-paketin päivittäminen](/fi/docs/client/#apt-版の更新) |

[≤ v1.6.9](/fi/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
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
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Tarkista, onko huolto käynnissä, ja palauta tila asentoon `normal` ennen päivityksen aloittamista.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Seuraa ohjetta [palautuspisteen tarkistaminen virheen jälkeen](/fi/docs/backups/#更新失敗後の復旧点を確認する).

## Vakaan version asentaminen {#正式版を適用する}

1. Kirjaudu omistajana ja avaa **Hallinta → Ohjelmistopäivitykset** (`/admin/updates/`).
2. Valitse **Tarkista päivitykset**. Tarkistus vain etsii uudempaa versiota. Listan päivitys voi käynnistää automaattisen päivityksen.
3. Valitse ehdotettu versio tai syötä ja tarkista tarkka versio kohdassa **Määritä versio**. Tarkista kohde, anna syy ja valitse **Lataa, tarkista ja päivitä**.
4. Seuraa vaiheita ja kulunutta aikaa, kunnes tila on **Valmistui onnistuneesti**. Toiminnon tunnus näkyy kuluneen ajan vieressä.
   - Jos sovellus on jo ajan tasalla mutta päivitysohjelma tarvitsee päivityksen, tarkista saman toiminnon tulos ja päivitysohjelman tiedot.
   - Toiminto jatkuu, vaikka suljet selaimen. Jos käynnistyksen aikana näkyy `502`, odota, että käyttöliittymä muodostaa yhteyden uudelleen. Siihen asti sivulla näkyy viimeksi vahvistettu eteneminen.
   - Jos toimintoa suorittava päivitysohjelma ei vielä tallenna vaiheita, näkyvissä ovat vain tila ja loki. TeX-ympäristön päivitysten ja palautusten eteneminen näkyy hallinnassa samalla tavalla.
   - Jos vastaus katosi, toinen omistaja tai automaattinen päivitys on voinut käynnistää näkyvän toiminnon. Tarkista nykyinen versio ja loki ennen uutta yritystä.
5. Kirjaudu toisella selaimella tai yksityisessä ikkunassa. Muunna tyypillinen asiakirja, tarkista PDF-lataus sekä sovelluksen ja päivitysohjelman versiot.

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

## Edelliseen versioon palaaminen {#前の版へ戻す}

Tässä versiossa pelkkää sovellusta ei voi palauttaa. Palauta tietokanta ja koko tallennustila päivitystä edeltävästä varmennetusta palautuspisteestä yhdessä palautuspisteen manifestissa mainitun, alkuperältään varmennetun version kanssa. [tietojen palautusohjetta](/fi/docs/backups/#データを復旧する場合)

Kentän `schema_migrations.version` suurimman arvon on vastattava kyseisen version `deploy/migrations`-hakemiston viimeisen tiedoston numeroa (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Nämä versiot tukevat TeXin allekirjoitettuja tietoturvatiedotteita. Poista mahdolliset jäljellä olevat version v1.7.2 Runtime-ohitusasetukset. Image Manager päättää mahdollisen tauon uuden tarkistuksen jälkeen. Tauko voi jatkua, kunnes tiedoteluettelo on julkaistu. Silloin se päättyy julkaisun jälkeen tai kun päivität versioon v1.8 tai uudempaan.

Vain versioon **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** palattaessa Runtime säilytetään ohitusasetuksilla ja valitsimen `--record-recovery-pause` tuloste tallennetaan palautuslokiin.

Kun v1.7.2 on käytössä, allekirjoitettujen TeX-tietoturvatiedotteiden tarkistus, käyttöönoton suojaus, automaattiset korjaukset ja uudet yritykset sekä levykuvien automaattinen tarkistus ovat pysähdyksissä. Vältä toimintoja **Tarkista uusin versio** ja **Ota muutokset käyttöön** sekä TeX-ympäristön palautusta. Nämä käsin tehtävät toiminnot voivat vaihtaa Runtimen ilman allekirjoitettua tarkistusta.

Suojaus palautuu, kun päivität versioon v1.8 tai uudempaan. Versioissa v1.7.3–v1.7.8 keskeytys voi jatkua, kunnes tiedoteluettelo julkaistaan. Uuden tarkistuksen tulos näkyy kohdassa **Hallinta → TeX-ympäristö**. Image Manager vertaa käytössä olevaa Runtimea nykyiseen allekirjoitettuun tarkistuspisteeseen. Jos tiedotteen koskemaa Runtimea ei voi vaihtaa turvallisesti, muunnokset jatkuvat ja näkyviin tulee varoitus. Automaattiset tietoturvapäivitykset yrittävät uudelleen, jos ne ovat käytössä.

TeX Runtimien koostamisessa ja suorittamisessa luotetaan worker-tiliin ja sen rootless Docker -taustaprosessiin. Myös muunnokset käyttävät samaa taustaprosessia. Jos tili tai taustaprosessi vaarantuu, myöskään Image Managerin siitä tallentamat todisteet allekirjoitetuista korjauksista eivät ole luotettavia. Image Managerin omistamaa koostajaa suunnitellaan [issuessa #553](https://github.com/n624-dev/latex-renderer/issues/553).

Katso [vanhojen versioiden siirto ja palautus](/fi/docs/reference/#旧版からの移行と特殊復旧) sekä [päivitysohjelman määritys ja säilytyskäytäntö](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
