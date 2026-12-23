---
slug: updates
category: Oma palvelin
title: Palvelimen päivittäminen ja edellisen version palauttaminen
description: Ota vakaa versio käyttöön, tarkista päivityksen tulos ja valitse palautustapa, jos päivitys epäonnistuu.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Ennen päivitystä {#更新する前に}

| Päivitettävä kohde | Päivityspaikka |
| --- | --- |
| Palvelinsovellus | **Hallinta → Päivitykset** |
| TeX Liven versio tai kielituki | **Hallinta → TeX-ympäristö**. Katso [TeX-ympäristön vaihtaminen](/fi/docs/self-hosting/#tex環境の初期設定). |
| Paikallinen APT-paketti `n624-latex` | [APT-paketin päivittäminen](/fi/docs/client/#apt-版の更新) |

[≤ v1.6.9](/fi/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Luo ja tarkista salattu varmuuskopio](/fi/docs/backups/#手動で作成する).
2. Valitse ajankohta, jolloin aktiivisia muunnostöitä on vähän.
3. Jätä huoltotilan asetukseksi `normal`. Päivitysohjelma pysäyttää ja käynnistää tarvittavat palvelut sekä suorittaa koemuunnoksen.

## Ennen päivitystä (v1.7.4–v1.7.8) {#update-preflight}

1. Asenna [`n624-latex`](/fi/docs/client/#debian-ubuntu-の-apt-パッケージ) allekirjoitetusta APT-pakettilähteestä. Pelkkä paketin asennus ei muuta palvelinta. [Palvelimen valmistelu](/fi/docs/self-hosting/#準備するもの)
2. Suorita `sudo /usr/bin/n624-latex server update-preflight` ja sitten `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Korvaa `VERSION` haluamallasi julkaistulla versionumerolla.
3. Kun Updater on käytössä, asenna sovellukseen sama [`VERSION`](#正式版を適用する). **Vain tarkistus ja ilmoitus** pysyy valittuna, kunnes otat automaattisen asennuksen uudelleen käyttöön.

Ennakkotarkistus rekisteröi erikseen asennetut työkalut automaattisesti, jos Node.js-ohjelmatiedosto ja koko Corepack-paketti vastaavat määritettyjen virallisten arkistojen sisältöä. Jos käytät muita tuettuja versioita tai palvelimella ei ole verkkoyhteyttä, [rekisteröi varmennetut työkalut käsin](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) ja suorita tarkistus uudelleen. Jos ennakkotarkistus ei voi käyttää valmiiksi asennettua GitHub CLI:n versiota, palvelin tarvitsee pääsyn GitHub Releases -palveluun vaaditun version lataamista varten.

## Vanhemmat versiot

Tarkista Updaterin aktiivinen versio joka vaiheessa.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Tallenna kopio · v1.7.2](/fi/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [yllä olevat vaiheet](#update-preflight)

## Jos päivitys keskeytyy {#更新が失敗した場合}

Tarkista toiminnon tunnus ja virheeseen päättynyt vaihe yksityiskohtaisesta lokista.

- Vanhan sivun ilmoitus `Release vX has no latex-renderer-server-X.tar.gz asset` tarkoittaa, että ennakkotarkistus tarvitaan. Jos yritit asentaa version, varmista ensin, että päivitysten haku onnistuu.
- `Update preflight paused.` Jos tarkistus keskeytyy, suorita keskeneräiset työt tai vaadittu palautus loppuun ja toista tarkistus. Korjaa ilmoitettu työkalu tai asenna se uudelleen luotettavasta paketista ja yritä uudelleen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Tarkista, onko huolto käynnissä, ja palauta tila asentoon `normal` ennen päivityksen aloittamista.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Seuraa ohjetta [palautuspisteen tarkistaminen virheen jälkeen](/fi/docs/backups/#更新失敗後の復旧点を確認する).

## Vakaan version asentaminen {#正式版を適用する}

1. Kirjaudu omistajana ja avaa **Hallinta → Päivitykset** (`/admin/updates/`).
2. Anna jokaisella päivityskerralla tarkka kohdeversio ja valitse **Tarkista päivitykset**. Syötä versio uudelleen juuri ennen asennusta ja tarkista se valintaikkunasta.
3. Valitse **Lataa, tarkista ja päivitä**, anna muutoksen syy ja valitse **Aloita päivitys**.
4. Kirjaa muistiin **toiminnon tunnus** ja tarkista tilasta, että toiminto onnistui.
   - Jos sovellus on jo ajan tasalla mutta päivitysohjelma tarvitsee päivityksen, tarkista saman toiminnon tulos ja päivitysohjelman tiedot.
   - Toiminto jatkuu, vaikka suljet selaimen. Jos käynnistyksen aikana näkyy `502`, odota, että käyttöliittymä muodostaa yhteyden uudelleen.
5. Kirjaudu toisella selaimella tai yksityisessä ikkunassa. Muunna tyypillinen asiakirja, tarkista PDF-lataus sekä sovelluksen ja päivitysohjelman versiot.

## Ilmoitukset ja automaattiset päivitykset {#通知と自動更新}

Voit valita päivityskäytännöksi tarkistuksen ja ilmoituksen (oletus) tai päivityksen automaattisen asennuksen tarkistuksen jälkeen.

- Automaattinen asennus koskee vain vakaita julkaisuja.
- Jos haluat kokeilla julkaisuehdokasta erillisessä testiympäristössä, määritä julkaistu tunniste muodossa `vX.Y.Z-rc.N`.

## Edelliseen versioon palaaminen {#前の版へ戻す}

Tässä versiossa pelkkää sovellusta ei voi palauttaa. Palauta tietokanta ja koko tallennustila päivitystä edeltävästä varmennetusta palautuspisteestä yhdessä palautuspisteen manifestissa mainitun, alkuperältään varmennetun version kanssa. [tietojen palautusohjetta](/fi/docs/backups/#データを復旧する場合)

Kentän `schema_migrations.version` suurimman arvon on vastattava kyseisen version `deploy/migrations`-hakemiston viimeisen tiedoston numeroa (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Nämä versiot tukevat TeXin allekirjoitettuja tietoturvatiedotteita. Poista mahdolliset jäljellä olevat version v1.7.2 Runtime-ohitusasetukset. Image Manager päättää mahdollisen tauon uuden tarkistuksen jälkeen. Tauko voi jatkua, kunnes tiedoteluettelo on julkaistu. Silloin se päättyy julkaisun jälkeen tai kun päivität versioon v1.8 tai uudempaan.

Vain versioon **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** palattaessa Runtime säilytetään ohitusasetuksilla ja valitsimen `--record-recovery-pause` tuloste tallennetaan palautuslokiin.

Katso [vanhojen versioiden siirto ja palautus](/fi/docs/reference/#旧版からの移行と特殊復旧) sekä [päivitysohjelman määritys ja säilytyskäytäntö](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
