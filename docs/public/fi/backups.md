---
slug: backups
category: Oma palvelin
title: Varmuuskopioiden luominen, tarkistaminen ja palauttaminen
description: Vertaile ajastettuja varmuuskopioita ja päivitysten palautuspisteitä, tarkista arkisto ja palauta tiedot.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "24f93054744b"
translatedFrom: "264d62cac203"
---

## Varmuuskopion sisältö {#何が保存されるか}

Ajastetut varmuuskopiot sisältävät pitkäaikaissäilytyksessä olevat alkuperäiset PDF- ja SVG-tiedostot. Poistetut tiedostot säilyvät aiemmissa varmuuskopioissa niiden voimassaolon päättymiseen asti.

| Tyyppi | Sisältö | Käyttötarkoitus |
| --- | --- | --- |
| **Ajastettu varmuuskopio** | SQLite-tietokanta ja aktiivisten versioiden, luonnosten ja käynnissä olevien esikatselujen käyttämät syöte-ZIP-tiedostot, projekteissa pysyvästi säilytettävät PDF- ja SVG-tiedostot | Tietokannan, projektien ja muokattavien asiakirjojen suojaaminen |
| **Päivityksen palautuspiste** | SQLite juuri ennen päivitystä, sovelluksen koko tallennustila ja aiemmat versiotiedot | Virheiden selvittäminen ja aiemman tilan palauttaminen |
| **Erillinen isäntäkoneen asetusten kopio** | Tiedostot kuten `/etc/latex-renderer/`, yksityiset avaimet, TLS-varmenteet ja Akebin tila | Isäntäkoneen rakentaminen uudelleen vian jälkeen |

- Palautuksen esikatselussa `finalFiles` laskee kunkin tiedoston vain kerran.
- Kun olet palauttanut ajastetun varmuuskopion, avaa projekti editorissa luodaksesi esikatselun uudelleen. Väliaikaisten töiden tuloksia ja työvälimuisteja ei varmuuskopioida.
- Suojaa asetukset, varmenteet ja salauksen purkuavain (age-identiteetti) erikseen. **Säilytä salatut varmuuskopiot ja purkuavain eri turvallisissa paikoissa, jotta yksittäinen vahinko ei tuhoa molempia.**

## Varmuuskopion luominen käsin {#手動で作成する}

1. Kirjaudu omistajana ja avaa **[Hallinta → Varmuuskopiot](/admin/backups/)**.
2. Valitse **Luo varmuuskopio** ja vahvista. Tarkista aika ja koko kohdasta **Uusin varmuuskopio**.
3. Palvelin tarkistaa oletuksena jokaisen uuden varmuuskopion automaattisesti, jos sillä on salauksen purkuavain. Jos haluat tarkistaa uudelleen, valitse **Tarkista uusin varmuuskopio**. Katso tarkistusaika kohdasta **Viimeisin onnistunut tarkistus**. Tarkista luontiaika osion **Tallennetut varmuuskopiot** riviltä, jonka tila on **Tarkistettu**.
4. Tarkista poistettavien kopioiden päivämäärät kohdasta **Seuraava siivous**. Tarkista ennen rajojen tallentamista päivämäärät kohdista **Poistettavat varmuuskopiot** ja **Säilytettävät varmuuskopiot**.

### Luominen ja tarkistaminen komentoriviltä {#コマンドで作成-検証する}

Määritä asiakasohjelmaan omistajan Admin API -avain ja pyydä sitten varmuuskopiota.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Hallintasivu ja pääte näyttävät systemd:n ajastamat seuraavan varmuuskopioinnin, tarkistuksen ja järjestelmän siivouksen ajankohdat. [Käyttöoikeuksien muutokset version v1.12.2 Stable jälkeen](/fi/docs/updates/#permission-changes)

Omistajat näkevät syyn varmuuskopiosivulla ja avoimissa ilmoituksissa. Virhe näkyy seuraavan ajon odotuksen ja suorituksen ajan. Se poistuu onnistuneen ajon jälkeen. Seuraava automaattinen aloitusaika näkyy vain, jos se tiedetään.

| Kenttä | Merkitys |
| --- | --- |
| `insufficient_space` | Vapaata tilaa ei ollut riittävästi. |
| `timeout` | Varmuuskopioinnin aikaraja ylittyi. |
| `mismatch` | Vertailussa havaittiin ero. |
| `key` | Varmuuskopion avaimessa oli ongelma. |
| `conflict` | Toinen toiminto häiritsi varmuuskopiointia. |
| `data_growth` | Tietomäärä kasvoi varmuuskopioinnin aikana. |
| `other` | Varmuuskopiointi epäonnistui muusta syystä. |

Voit tarkistaa uudelleen komennolla `n624-latex admin backup verify`. Tarkista komennolla `n624-latex admin backup status` tiedostonimi ja ajankohta kohdasta `latestVerification`. Palvelin tallentaa kopion hakemistoon `BACKUP_DIRECTORY`, joka on oletuksena `/var/lib/latex-renderer/backups`. Jos vanhassa asiakasohjelmassa ei ole komentoa `backup`, käytä yllä mainittua hallintasivua.

Valitse palvelimen määrityksen osiossa **Kapasiteetti ja määräajat** ajankohdaksi joka päivä klo 02:15 (oletus), 12 tunnin välein klo 02:15 ja 14:15 tai joka sunnuntai klo 02:15. Ajat ovat palvelimen aikavyöhykkeellä.

Ensiasennuksessa määritystyökalu voi luoda ensimmäisen varmuuskopion ja ehdottaa säilytysrajoja sen koon ja vapaan levytilan perusteella. Siivous otetaan käyttöön, kun tarkistat ja vahvistat rajat ja poistoluettelon. Voit myös viimeistellä asennuksen ja palata tähän myöhemmin. Ei-vuorovaikutteisessa asennuksessa käytä komentoa [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` näyttää aikataulun, ehdotetut rajat ja nykyisen paikallisen säilytyssuunnitelman. Kun annat valitsimet `--max-age-days`, `--max-generations` ja `--max-total-bytes` yhdessä, näet etukäteen poistoluettelon ja varoitukset. Käytä sitten komentoa `backup retention set` samoilla rajoilla, anna saatu `previewToken` valitsimella `--preview-token` ja lisää `--reason` ja `--yes`. Myös aiemmat käytännöt odottavat päivityksen jälkeen tätä vahvistusta. Vahvistus siivoaa heti ja jatkossa jokaisen onnistuneen varmuuskopion jälkeen. Uusin arkisto ja uusin palautustestattu arkisto on suojattu. Muualle lähetetyt kopiot noudattavat omaa säilytyskäytäntöään.

Jos haluat jättää tilaa muille tehtäville, avaa palvelimen määrityksessä **Kapasiteetti ja määräajat** → **Edistyneet asetukset** ja anna varmuuskopioinnin työalueen ja kohteen varaukset tavuina. Kummankin oletus on `0`, ja ne lisätään arvioituun tilantarpeeseen. Jos molemmat sijaitsevat samassa tiedostojärjestelmässä, tarkistus laskee arviot yhteen ja käyttää suurempaa varausta. Asetukset vaikuttavat seuraavasta varmuuskopiosta alkaen. Vastaavat komennon `sudo n624-latex server config` asetukset ovat [palvelimen asetusten viiteohjeessa](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Tarkistus toisella isäntäkoneella {#別のホストで検証する}

1. Kopioi `.tar.age`-arkisto tarkistukseen käytettävälle Linux-koneelle. Tarvitset GNU `tar`- ja `age`-työkalut, tuetun Node.js-version (24 tai 26) ominaisuudella `node:sqlite` sekä purkuavaimen. Pidä pitkäaikaissäilytyksessä arkisto ja avain erillään.
2. [Lataa, tarkista ja pura](/fi/docs/self-hosting/#v1-6-9をダウンロードして検証) sen palvelinversion jakelupaketti, joka loi kopion. Muuta `asset=` vastaamaan arvoa `version=`. Anna kyseinen versio ensimmäisessä `version=`-arvossa, aseta `release_dir` osoittamaan purettuun kansioon ja aja jakelun komentosarja.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Kun näkyviin tulee `restore_test.completed`, tarkistus on valmistunut. Testi tarkistaa SQLiten eheyden ja väliaikaistilaan puretut syöte-ZIP-tiedostot. Uusissa varmuuskopioissa `application.version` ja `application.commit` kertovat, millä versiolla kopio luotiin. Jos vanhassa kopiossa on `application: null`, tarkista silloinen versio omista muistiinpanoistasi. Myös muualla säilytetyn kopion voi tarkistaa noutamalla sen tallennuspaikastaan.

- `projectFinalArtifactCount` — projekteissa pysyvästi säilytettävät PDF- ja SVG-tiedostot

## v1.7.2 Tallenna kopio {#save-172}

Kun olet päivittänyt versioon v1.7.3, kopioi version v1.7.2 tarkistettu palautuspiste automaattisen siivouksen ulkopuolelle ennen jatkamista. Oletuksena säilytetään kaksi pistettä. Korvaa `POINT_ID` kohteen `release.version = 1.7.2` tunnuksella.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Palautuspisteen tarkistaminen virheen jälkeen {#更新失敗後の復旧点を確認する}

Jos epäonnistuneen päivityksen jälkeen näkyy `RECOVERY_REVIEW_REQUIRED`, tarkista palautuspisteen tila ylläpitäjän oikeuksin.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Tilan tarkistaminen vanhemmissa versioissa
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Ennen ennakkotarkistusta)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Vertaa pisteen tunnusta (`POINT_ID`), sovelluksen ja päivitysohjelman versioita, tietokantamallia ja käynnissä olevia palveluja. Jos joudut palauttamaan tietoja, kopioi ensin arkisto ja nykyiset asetukset toiseen paikkaan.
2. Suorita `acknowledge` vasta, kun olet selvittänyt tilanteen ja varmistanut, että tietoja ei tarvitse palauttaa ja pisteen suojauksen voi poistaa.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Ennen ennakkotarkistusta)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` päättää tarkistuksen ja jatkaa palvelujen toimintaa, jos tarvittavat ehdot täyttyvät. Jos palautat tietoja, jätä piste suojatuksi ja jatka seuraavaan kohtaan.

## Tietojen palauttaminen {#データを復旧する場合}

**Palauta varmuuskopio**

`sudo n624-latex server setup --cui`

Käytä vain luotettavasta sijainnista peräisin olevaa paikallista arkistoa. Salauksen purkaminen `age`-ohjelmalla ja eheyden tarkistus eivät todista, kuka arkiston loi.

Korvaa tietokannan, tilit, työt ja syötteet. Myöhemmät muutokset ja kopion ulkopuoliset tiedostot menetetään. Anna palvelimella saman version paikallisen varmuuskopion nimi. Tarkista `lostOrChanged` ja korvaa `ID` kentän `approval` arvolla. Suorita keskeytyksen jälkeen `recover`. Tarkista käyttöoikeudet ennen lukituksen poistoa.

`server restore` palauttaa tarkistetut rekisteröidyt fontit hakemistoon `storage/fonts/` samasta varmuuskopiosta kuin tietokannan. Jos vanhassa varmuuskopiossa ei ole fontteja, esikatselussa näkyy `restoreFonts: false` ja nykyiset fontit säilyvät.

Jos tuloksessa näkyy `fontsourcePaused: true`, ensimmäisen tarkistuksen tietoja voi puuttua. Vain Fontsource-lataukset ja -päivitykset keskeytetään. Voit edelleen käyttää palautettuja fontteja ja asiakirjoja.

Varmuuskopioinnin jälkeen luotuja tietueita voi puuttua. Jos tiedostoversiosta ei ole säilynyt tietuetta, seuraava tarkastuksen läpäisevä lataus lasketaan ensimmäiseksi. Kaikkien säilyneiden tiivisteiden on edelleen täsmättävä.

Avaa hallinnassa [Fontit](/admin/fonts/) ja tarkista tallennetut tiedostot tai suorita `n624-latex admin system preview-fontsource`. Vahvista kerran samassa käyttöliittymässä, kun tarkistus onnistuu. Käytä komentorivillä komentoa `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` ja saamaasi tunnistetta. Poikkeama estää vahvistuksen.

`BACKUP_INPUT_UNAVAILABLE` — Työ peruttiin, koska sen syöte puuttui varmuuskopiosta.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Kopioinnin jälkeiset muutokset menetetään. Tässä versiossa pelkkää sovellusta ei voi palauttaa. Harjoittele tietojen palauttamista testikoneella ennen tuotantopalautusta.

1. **Valitse kohde ja säilytä nykytila.** Selvitä palautettava kopio ja sen tietokantamallia vastaava sovellusversio. Tallenna nykyinen tietokanta, tallennustila ja asetukset erikseen ennen tuotantoon tehtäviä muutoksia.
2. **Pysäytä palvelut.** Käytä yhteistä hallintalukkoa ja pysäytä kaikki tietokantaan tai tallennustilaan kirjoittavat palvelut ja ajastimet. Näin päivitys tai siivous ei muuta tietoja samaan aikaan.
3. **Pura ja tarkista.** Pura salaus ja arkisto tyhjään yksityiseen kansioon ja tarkista eheys. Jos käytät päivityksen palautuspistettä, vertaa myös rootin hallitsemaa tiedostoa `summary.json` arkiston sisäiseen manifestiin.
4. **Palauta yhden ajankohdan tiedot.** SQLiten sekä syötteiden ja tulosten tallennustilan on oltava **samasta palautuspisteestä**. Jos käytät ajastettua kopiota, sijoita kukin syöte-ZIP palautetun tietokannan ilmoittamaan tarkistettuun `storage_key`-sijaintiin. Käytä vastaavia versioita, asetustiedostoja, omistajia ja käyttöoikeuksia. Palauta jokainen luettelon `projectFinalArtifacts` tiedosto tallennustilan juuresta alkavaan tarkistettuun polkuun `storagePath`.
5. **Palauta rekisteröidyt fontit.** Palauta jokainen `manifest.fonts`-luettelon fontti tarkistettuun `storagePath`-polkuun suhteessa tallennustilan juurihakemistoon. Aseta sama omistaja ja samat käyttöoikeudet kuin muille tallennustilan tiedostoille. Jos vanha varmuuskopio ei sisällä fontteja, jätä `storage/fonts/` ennalleen.
6. **Käynnistä ja tarkista.** Testaa kirjautuminen, tallennetun projektin muunnos, tulosten lataus ja uuden varmuuskopion luonti. Jos tarkastuslokin vienti pysähtyy kohdistimen sijaintieroon, seuraa [tarkastuslokin palautusohjetta](/fi/docs/reference/#監査ログの復旧).

Katso [käyttövarmuuskopioiden muoto ja tarkistukset](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) sekä [päivitysten palautuspisteiden rakenne](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Lippujen allekirjoitusavaimet {#ticket-keys}

Palautus säilyttää kohdepalvelimen avaimet ja tietokantojen myöhäisemmän mitätöinnin päättymisajan.
