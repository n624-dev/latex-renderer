---
slug: server-setup
category: Oma palvelin
title: Palvelimen ohjattu määritys
description: Määritä tunnistautuminen, HTTPS ja suoritusrajat valmistellulla palvelimella selaimessa tai päätteessä.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "0f36f984d45e"
translatedFrom: "8f4209d9a7de"
---

## Menetelmän valitseminen {#どの手順を使うか}

Uutta asennusta varten [valmistele palvelin](/fi/docs/self-hosting/#準備するもの) ja avaa ohjattu määritys **selaimessa**. Samalla työkalulla voit muuttaa käytössä olevan palvelimen kirjautumista ja suoritusrajoja.

- Tarkista vaadittavat paketit ja vapaa levytila ajamalla palvelimella `sudo /usr/bin/n624-latex server setup --plan`. Korjaa ilmoitetut puutteet ja toista tarkistus.
- Ensiasennuksessa on viisi vaihetta. Tarkista sen jälkeen tila yleisnäkymästä ja ota käyttöön yksi asetusryhmä kerrallaan. Valinta `--ingress` avaa verkko- ja HTTPS-asetukset suoraan. Automaattiset tarkistukset eivät pidennä istuntoa. Se päättyy 10 minuutin käyttämättömyyden jälkeen tai viimeistään 30 minuutissa.
- Jos Docker ilmoittaa suppeassa palvelinasennuksessa puuttuvista ydinmoduuleista, noudata ohjetta ja yritä uudelleen. Jos esimerkiksi `nf_tables` vaaditaan, ylläpitäjän tulee ajaa `sudo modprobe nf_tables`.

## Avaaminen selaimessa {#ブラウザで開く}

Muodosta SSH-yhteys käyttöönottoon tarkoitetulla tavallisella käyttäjätilillä ja aja seuraava komento. **Pidä pääte auki määrityksen loppuun asti.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Tarkista ensiasennuksen valmisteluvaiheet ja jatka kirjoittamalla `PREPARE`. Odota, että allekirjoitettu julkaisu on ladattu, palvelut valmisteltu ja ensimmäinen TeX-ympäristö rakennettu ja tarkistettu.
2. Etsi päätteestä kertakäyttöinen osoite. Se on voimassa **5 minuuttia**.
3. Avaa osoite palvelimella tai käytä **SSH-porttiohjausta** yhdistääksesi omalta koneeltasi samaan porttiin. Jos ilmoitettu portti on `41234`, aja seuraava komento toisessa paikallisessa päätteessä ja avaa selaimessa määritystyökalun ilmoittama osoite.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Pidä määritysosoite omana tietonasi. Älä julkaise sen porttia internetiin tai käänteisvälityspalvelimen kautta.

## Asetusten tarkistaminen ja käyttöönotto {#プレビューから適用まで}

1. **Valitse yhteys- ja kirjautumistapa.** Määritä uudessa asennuksessa HTTPS ja ensimmäinen omistaja. Anna salasanat ja OIDC-asiakassalaisuudet niille tarkoitetuissa peitetyissä kentissä.
2. **Tarkista esikatselu.** Tarkista julkinen osoite ja yhteystapa. Jos vaihdat kirjautumistapaa, valmistele omistajan tunniste uudelle menetelmälle, kun voit vielä kirjautua sisään.
3. **Ota muutokset käyttöön.** Odota palvelujen käynnistymistä tai uudelleenkäynnistymistä.
4. **Kirjaudu ja luo PDF.** [Tarkista asennus](/fi/docs/self-hosting/#導入完了の確認) toisessa selainikkunassa.

Jos otat uudessa asennuksessa käyttöön salasanat ja OIDC:n, rekisteröi omistaja ensin salasanalla ja lisää samalle tilille OIDC-arvot `issuer` ja `subject`. Suoritusrajoissa käynnistyskynnys tarkoittaa ennen työn aloittamista vapaana vaadittua muistia. Ajonaikainen raja määrittää, paljonko muistia säilö voi käyttää.

Oletuksena käytössä Accessissa ja pois käytöstä OIDC:ssä. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Hyväksyntä liittää vain varmennetun henkilöllisyyden. Pyyntö edellyttää samaa alkuperää eikä luo istuntoa.

Jos ohjattu toiminto varoittaa, että tarkastuslokiin kirjoittaminen epäonnistui, tarkista toiminnon tulos. Kirjoitusvirhe ei kumoa jo tehtyjä muutoksia.

Avaa aiemmin asennetulla erillispalvelimella **Päivitä ohjatun asennuksen hallitsemat HTTPS-asetukset** selaimen yleisnäkymästä tai päätteen valikosta. Kun erillisen Nginx-palvelun asetusten hallinta on vahvistettu, voit poistaa päivitykset käytöstä ja ottaa ne uudelleen käyttöön. Vanhan tiedoston on vastattava mallia täsmälleen. Jos hallintamerkintä puuttuu, tarvitaan ylläpitäjän kertavahvistus. Älä vahvista, jos hallitset tiedostoa itse. Valinta koskee tulevia päivityksiä. Käytössä olevat Nginx-asetukset eivät muutu.

[Admin Web](/admin/system/) — **HTTPS-asetusten hallinta**

`n624-latex admin system status --json` näyttää HTTPS-hallinnan tilan. Jos päivityspalvelu ei voi vahvistaa nykyistä tilaa, tulos on `unavailable`. Pelkkä `managed` ei salli automaattisia päivityksiä. Hallitse omaa välityspalvelinta edelleen erikseen.

- Tarkista käytäntö palvelimella — `sudo n624-latex server config ingress-policy status --format text`
- Tarkista keskeytyneen määrityksen jälkeen — `sudo n624-latex server config status`
- Vain jos määritys vaatii palautuksen — `sudo n624-latex server config recover`

Jos uudelleenlataus on kesken tai tiedot ovat ristiriidassa, keskeytä ja säilytä tiedot paikallista tarkistusta varten.

## Keskeytyneen muutoksen tarkistaminen {#中断した変更を確認する}

- Jos yhteys katkeaa muutosten käyttöönoton alkamisen jälkeen, tarkista ensin saman toiminnon tulos.
- Jos määritystyökalun prosessi päättyi, käynnistä se uudelleen samalle kohteelle ja valitse selaimessa **Recover** tai päätteessä **`RECOVER`**. Jos omistaja on jo rekisteröity, työkalu käyttää olemassa olevaa rekisteröintiä ja jatkaa vahvistukseen. Tämä asetusten palautustoimi ei palauta tietokannan aiempaa varmuuskopiota.
- Palautustiedostot voivat sisältää TLS- tai OIDC-salaisuuksia. Vältä niiden muokkaamista käsin. Ilmoita tukipyynnössä vain näytetty virhekoodi ja vaihe.

## Avaaminen päätteessä {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Avaa luokka ja valitse muutettavat asetukset. Säilytä nykyinen arvo painamalla Enter. Palaa valikkoon tarkistamaan muutokset. Automaattinen lähiverkon HTTPS valitaan verkko- ja HTTPS-asetuksissa.

Alkuasetuksissa näkyvät vaatimukset ja vapaa tila. Voit rekisteröidä agentin tai ohittaa vaiheen. Asennetulla palvelimella voit tarkistaa valmiuden ja päivityksen jälkeisen palautuksen, hallita agenttia tai valita paikallisen palautuksen. Tarkista kohde ennen kuin kirjoitat `APPLY`. Kaikkien ulkoisten avainten kumoaminen poistaa käytöstä myös hahmonnusavaimet. Näet syyt ja tulokset valitsemalla `n624-latex admin` -valikosta `tex` → `history`.

Päätteessä voit jättää valitsimen `--approval` pois komennosta `config apply`, HTTPS-välityksen muutoksista sekä lippuavainten vaihdosta ja poistosta. Tarkista suunnitelma ja hyväksy se kirjoittamalla `y`. Anna komennolle `restore apply` varmuuskopion tarkka nimi.

Jos palautus keskeytyy, valitse palautusvalikosta `RECOVER` ja vahvista kirjoittamalla `RECOVER`, vaikka luettelo ei latautuisi.

### Ei-vuorovaikutteinen määritys {#non-interactive-server-settings}

Komennoilla voi määrittää oman HTTPS:n tai Cloudflaren ensiasennuksessa ja muuttaa tunnistautumista, julkaisutapaa, rajoja tai joutokäyntiä. Tarkista skeema sekä muutokset ja vaikutukset esikatselussa. Aseta palautettu tunnus muuttujaan `approval` ja toista sama muutos.

Jätä `--reason` pois [alkuasetuksista](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`). Tässä esimerkissä muutetaan olemassa olevan palvelimen jonon enimmäispituutta.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Oletusmuoto on JSON. Käytä taulukoihin valintaa `--format text`. Paluukoodit ovat 0 onnistumiselle, 2 virheelliselle syötteelle tai hyväksynnälle, 3 tunnistautumis- tai käyttöoikeusvirheelle, 4 toimintavirheelle ja 5 palautuksen tarpeelle. Tarkista keskeytyksen jälkeen `server config status` ja käytä tarvittaessa `server config recover` -komentoa. Valmistele omistaja komennolla `server auth prepare-owner` ennen tunnistustavan vaihtoa. Anna salaisuudet vakiosyötteessä tai yksityisissä tiedostoissa. [Ensiasennus, yksityinen syöte ja JSON-määritys](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Kirjautumisen palauttaminen päätteessä {#interactive-auth-recovery}

Tarkista OIDC-tila komennolla `server auth oidc status`. Vahvista omistajan uusi kirjautuminen päätteen komennolla `server auth oidc confirm --owner-id ID` tai poista edellinen paikallinen kopio komennolla `server auth oidc discard`. Jos salaisuus vuotaa, mitätöi se heti palveluntarjoajalla. Poista tallennettu paikallinen kopio.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Käytä yksityistä root-päätettä, jonka istuntoa ei tallenneta. Poista OIDC:tä varten ensin sisältöjen, kyselyjen, otsakkeiden ja vastausten lokitus reunapalvelimilla. Palauta aiempi kirjautumiskäytäntö kirjoittamalla `POLICY` tai aiempi vahvistettu OIDC-salaisuus kirjoittamalla `RETAINED`. Syöte on piilotettu. `Ctrl+C` peruuttaa ennen hyväksyntää.

**OIDC**  Avaa luotetun julkisen sivuston `/login/recovery/` yksityisessä ikkunassa. Tarkista HTTPS-palvelimen nimi ja portti ennen kertakäyttökoodin syöttämistä. Tarkista palveluntarjoajan osoite ennen kirjautumista.

### Jonorajan muuttaminen käynnissä olevalla palvelimella {#稼働中のキュー上限を変更する}

`system config` näyttää kunkin asetuksen voimassa olevan arvon, lähteen, isännän oletuksen, yksikön ja sallitun vaihteluvälin. Jos haluat esimerkiksi rajoittaa keskeneräiset työt, sekä jonossa olevat että käynnissä olevat, 50:een, suorita nämä komennot.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Tämä komento poistaa ohituksen ja palauttaa isännän oletuksen.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Asetukset](/admin/settings/) → **Jonon enimmäispituus** → **Muokkaa**. Poista ohitus valitsemalla **Palauta isännän oletusarvo**, antamalla syy ja vahvistamalla. Ohituksen asettaminen ja poistaminen edellyttävät Admin API:n kirjoitusoikeutta. Vain omistaja voi nostaa rajaa.

Avaa hallinnan käyttäjävalikosta **Käyttö ja rajat**. Näet käytetyn tallennustilan, keskeneräiset työt, rajat ja niiden lähteet. Vain omistaja voi nostaa rajaa, myös oletusarvon palauttamisen yhteydessä. Rajan laskeminen säilyttää tiedostot ja hyväksytyt työt. Käyttäjät näkevät omat rajansa tallennustilanäkymässä tai komennolla `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Renderöinnin aloitusehdot {#start-conditions}

Ennen aloitusta Worker tarkistaa vapaan RAM-muistin, muistipaineen, levyn I/O-paineen ja vapaan tallennustilan. Jos jokin ehto ei täyty, uudet työt odottavat jonossa. Ne alkavat automaattisesti, kun kaikki ehdot täyttyvät. Käynnissä olevat työt jatkuvat. Tarkistukset eivät varaa muistia eivätkä muuta käynnissä olevan renderöinnin muistirajaa.

Paine (Linuxin PSI) on se osuus viimeisistä 10 sekunnista, jolloin kaikki aktiiviset prosessit olivat pysähdyksissä ja odottivat muistia tai levyn I/O:ta. Oletusrajat ovat muistille 10 % ja levyn I/O:lle 50 %. Anna prosenttiluku, joka on yli 0 ja enintään 100, tai ohita tarkistus arvolla `off`. Vapaan RAM-muistin tarkistus on silti voimassa.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Muistipaineen avain on `renderer_memory_psi_limit_percent`. Kun raja on korkea tai arvo on `off`, työ voi alkaa, vaikka palvelimen muisti on vähissä tai tallennustila on ylikuormittunut. Renderöinti voi silloin hidastaa muita palveluja tai muisti voi loppua. Vain Owner voi nostaa rajaa tai poistaa tarkistuksen käytöstä. Jos palvelin ei tue PSI:tä, nämä tarkistukset ohitetaan.

Myös ajoitetut varmuuskopioinnit, ajoitetut TeX-päivitykset, levykuvien automaattinen siivous ja vanhentuneiden tiedostojen lisäsiivous tarkistavat tämän kuormituksen ennen aloitusta. Varmuuskopiointi ja levykuvien käsittely eivät myöskään ala samaan aikaan. Ajoitettu varmuuskopiointi odottaa enintään 30 minuuttia. TeX-päivitykset ja levykuvien siivous odottavat enintään 24 tuntia. Sen jälkeen ne alkavat myös kuormituksen aikana, mutta TeX-päivitys ilmoittaa virheestä, jos vapaata tallennustilaa on yhä liian vähän. Tiedostojen lisäsiivous jää tunnin välein tehtävälle siivoukselle, joka suoritetaan aina. Tietoturvapäivitykset, palautus, sovelluspäivitykset ja käsin käynnistetyt tehtävät eivät odota. [Järjestelmä-sivu](/admin/system/) näyttää odottavat tehtävät ja syyt.

### Toimintatilat ja mittaritiedot {#operating-states}

Hallinnan Järjestelmä-sivun **Toimintatilat**-paneeli ja komennon `n624-latex admin system status --json` kenttä `health` näyttävät erikseen palvelut, Workerin, Dockerin, uusien töiden vastaanoton ja renderöintien aloituksen.

- Valmiustila on normaali pysähdys. Seuraava pyyntö tai työ käynnistää palvelun.
- Kun palvelimen resurssit eivät riitä, renderöinnit odottavat ja alkavat itsestään, kun resursseja on taas tarpeeksi. Tämä ei ole vika, eikä mitään palvelua tarvitse käynnistää uudelleen.
- **Ei tarkistettu** tarkoittaa, ettei ajantasaista tietoa ole. Docker tarkistetaan vain, kun Worker käyttää sitä.

Palvelin voi myös tarjota Prometheus-mittaritietoja valvontajärjestelmälle. Ne ovat oletuksena poissa käytöstä. Käyttöönoton jälkeen vain tämän palvelimen ylläpitäjät voivat lukea ne paikallisen soketin kautta. Ne eivät ole saatavilla verkkosivustolla eivätkä API:n kautta. Palvelin ei säilytä historiaa eikä lähetä mitään ulos. Asetuksen käyttöönotto käynnistää Workerin uudelleen.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Katso [toimintatilat ja mittaritiedot (englanniksi)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md): kunkin arvon merkitys, esimerkki Prometheuksen node exporterille ja rajoitukset.

### Luo Image Managerilla {#runtime-builder}

Oletuksena pois käytöstä. Valmistele koontiympäristö ennen käyttöönottoa. Nykyinen Runtime pysyy käytössä. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Säilytä aiemmat renderöintikuvat esikatselua varten {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Säästä tilaa poistamalla asetus käytöstä. Jos alkuperäinen kuva puuttuu, uusissa esikatseluissa käytetään nykyistä kuvaa ja ulkoasu voi muuttua. Tallennetut PDF-tiedostot ja valmiit esikatselut eivät muutu.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Uusien töiden rajoittaminen pitkän resurssipulan aikana {#shortage-limit}

Oletuksena palvelin ottaa töitä vastaan myös resurssipulan aikana ja jättää ne odottamaan. Voit myös määrittää, että se lakkaa ottamasta vastaan uusia töitä, kun mikään työ ei ole voinut alkaa tiettyyn määrään minuutteja peräkkäin. Anna 5–1440 minuuttia. Oletusarvo `0` poistaa rajoituksen käytöstä.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Kun rajoitus on käynnissä, uudet työt, uudet luonnosten esikatselut ja uudelleenyritykset palauttavat virheen `503 RESOURCE_SHORTAGE`. Vastaanotetut työt odottavat edelleen, ja voit yhä tarkistaa ja peruuttaa töitä sekä ladata tuloksia. Rajoitus päättyy, kun mittaus osoittaa, että työ voi alkaa, kun resursseja ei voi lukea tai kun mittausta ei ole tehty kahteen minuuttiin. Se käynnistyy uudelleen vasta, kun koko aika on kulunut uudelleen. Ylläpitotilat ovat erillisiä, eikä rajoitus koskaan muuta niitä.

[Järjestelmä-sivu](/admin/system/) näyttää, onko rajoitus käynnissä. Vain omistaja voi asettaa pidemmän ajan tai poistaa rajoituksen käytöstä. Yllä oleva 30 minuuttia on esimerkki, ei mittauksiin perustuva suositus. Seuraa sivulla kohtaa **Odotusaika** ja valitse aika, joka on pidempi kuin palvelimesi tavalliset resurssipulat.

### Tulosteiden ja syötteiden säilytys {#render-retention-controls}

**Käytä säilytysaikaa nykyisiin tietoihin** — `POST /system/retention`, `admin:jobs:write`

- **Muutettavat tiedot** — Tulokset (`outputs`) / Syötetiedostot (`sources`)
- **Kohde** — Yksi käyttäjä (`--user <user-id>`) / Kaikki käyttäjät

Hallinnassa voit ohittaa sivun tekemättä muutoksia. Vain tämän sivun lukumäärään sisältyviä määräaikoja lyhennetään. Jos tiedot muuttuvat, tarkista sama sivu uudelleen ja vahvista uusi suunnitelma.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Aseta tunnit ja pitkäaikaissäilytys käyttäjärajoissa. Vain omistaja voi pidentää historian säilytystä myös asetuksia palautettaessa.

- Seuraava siivous — Syötehistorian säilytysaika (`source_history_retention_days`), Tarkastuslokin säilytysaika (`audit_log_retention_days`).
- Uudet projektit (`project_output_mode`) — Määräaikainen `timed`, Vain lopullinen versio `final`, Valitut muunnokset `individual`, Uusin onnistunut muunnos `latest`, Kaikki onnistuneet muunnokset `all`
- Salli muunnostulosten säilytys ilman aikarajaa (`allow_project_artifact_pinning`) — Kyllä `allow`, Ei `deny`

Jos palvelimen tai käyttäjän asetukset estävät pysyvän säilytyksen, uusien projektien tulokset vanhenevat oletusasetuksesta riippumatta.

Aseta käyttäjäkohtainen raja palvelimen rajan puitteissa valinnalla `--user`. Arvo `deny` asetukselle `allow_project_artifact_pinning` estää uuden pitkäaikaissäilytyksen. Aiemmat tallenteet säilyvät. Vain omistaja voi poistaa eston.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Tarkista voimassa olevat asetukset ja esikatsele muutoksia [ylläpidon Asetukset-sivulla](/admin/settings/) tai komennolla `n624-latex admin system config preview <key> [value]`. Määritä erilliset säilytysajat kertatöiden tulosteille, projektien tulosteille ja kertatöiden syötteille. Arvot tallennetaan, kun uusi työ otetaan vastaan. Myös luonnosten esikatselujen asetukset tallennetaan, kun esikatselupyyntö otetaan vastaan. Koskee uusia hyväksyttyjä töitä. Vanhojen tallentamatonta arvoa käyttävien tietueiden siivous noudattaa palvelimen oletusasetusta. Katso [säilytys ja käynnissä olevien latausten suojaus](/fi/docs/api/#render-retention).

### Aiemmat versiot ja käsin tehdyt asennukset {#旧版-手動配置の場合}

> [!DETAILS] server-setup.mjs-tiedoston suorittaminen suoraan
>
> Jos valmistelit palvelimen ilman APT:tä käyttäen erillistä käyttäjää, Node.js:ää ja Dockeria ilman root-oikeuksia ja sijoitit tarkistetun julkaisun kansioon `/opt/latex-renderer/current`, käynnistä `server-setup.mjs` suoraan. Katso uuden isäntäkoneen valmistelu [käsinasennusohjeesta](/fi/docs/self-hosting/#現在の提供状況).
>
> | Tehtävä                                              | Käynnistysargumentti | Edellytykset                                                                         |
> | ---------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------ |
> | Nykyisen tunnistautumisen tai rajojen muutos         | `--existing`         | Omistaja on rekisteröity ja palvelut toimivat                                        |
> | Alkuasetukset ja ensimmäisen omistajan rekisteröinti | `--initial`          | Jakelu ja ympäristö on valmisteltu, eikä aiempia käyttöasetuksia tai tietokantaa ole |
> | Hallitun erillisen HTTPS:n muuttaminen               | `--ingress`          | Erillinen itsenäinen HTTPS. Siirtyminen jaetusta Nginxistä on erillinen toimenpide.  |
>
> - **Päätekäyttöliittymä**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Selainkäyttöliittymä**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Katso [ohjatun määrityksen syötteet ja palautus](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Lippujen allekirjoitusavaimet {#ticket-keys}

Vaihda avain palvelimen asetuksissa. `server setup --web` / `server setup --cui`. Varaa rajapintojen uudelleenkäynnistykseen muutama minuutti. Käynnissä olevat renderöinnit jatkuvat. Poista vanha avain normaalisti 35 minuutin kuluttua. Jos avain vuoti, omistajan pitää mitätöidä se heti kohdassa Hallinta → Järjestelmä. Sen avoimet liput lakkaavat toimimasta.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Palautus odottaa — `sudo n624-latex server config recover`

## Fonttien asetukset ja vaatimukset {#font-status}

Asennetun palvelimen päätevalikon kohta **Fonttien asetukset ja vaatimukset** kertoo, miten päivitykset tarkistetaan.

**Kirjaudu ylläpitäjänä → [Fontit](/admin/fonts/) → Ulkoisten fonttien lataaminen**

Lataukset ja tavallisten käyttäjien käyttöoikeus ovat oletusarvoisesti pois käytöstä myös nykyisillä palvelimilla. Vain Google Fonts on valittu valmiiksi. Tallennus ei käynnistä latauksia eikä automaattisia päivityksiä. Voit lisätä tiedostoja, vaikka lataukset olisi poistettu käytöstä.

Valitse lähteet, salli lataukset ja tallenna. Salli tavallisten käyttäjien lataukset erikseen.

Ylläpitäjä sallii lataukset lähteestä. Omistaja ottaa kohteen ja tavalliset viikoittaiset päivitykset käyttöön. Turvallisuus tarkistetaan automaattisesti. Lukitut versiot ja palautuksen jälkeiset tauot säilyvät.

Vanhat versiot suojataan, kunnes viimeisestä viittauksesta on kulunut 30 päivää. Palvelin varmistaa, että arkisto on luotu, tarkastettu ja julkaistu ja että varmuuskopiointi on lopettanut fonttien lukemisen. Saman arkiston varmennuksen on onnistuttava nykyisessä sukupolvessa.

Poisto ei odota lähetyksen päättymistä. Lähetysvirheistä ilmoitetaan edelleen.

Näet omat päivityskohteesi ja niiden historian tällä komennolla. Käytä omaa ylläpitoavaintasi, jolla on oikeus lukea järjestelmätietoja `admin:system:read`. Vanhojen versioiden poiston kiinteä arvo ei kerro, onko poisto käytössä.

`n624-latex admin system font-updates --format text`

## Ilmoitusten lähetys {#notification-delivery}

Lähetys on oletuksena pois käytöstä. Asennuksen jälkeen palvelimen omistaja voi valita tapahtumat kohteittain selaimessa tai päätteessä, tallentaa asetukset ja lähettää testin. Käytä HTTPS-yhteyttä ja vähintään 32 merkin HMAC-avainta tai SMTP-yhteyttä. Valitse SMTP-yhteydelle TLS heti alusta (yleensä portti 465) tai STARTTLS (yleensä portti 587).

Valitse kukin fonttitapahtuma erikseen. Henkilökohtaisten fonttien, tiedostojen, asiakirjojen ja projektien nimiä ei lähetetä.

Valitse tapahtumat. Säilytä kohde jättämällä kaikki kohdekentät tyhjiksi. Kohteen vaihtaminen tai poistaminen käytöstä tyhjentää jonon. Jos säilytät kohteen, jonosta poistetaan vain niiden tapahtumien viestit, joiden valinnan poistat.

Testi lähetetään tallennettuun kohteeseen. Ota ensin kanavan muutokset käyttöön. Tarkista tunnus ennen vahvistamista. Tunnus vaihtuu, kun korvaat kohteen, eikä se paljasta osoitetta.

Jonossa oleva testi on hyväksytty palvelimella. Tarkista perillemeno kohteesta. Jos hyväksyntä on epäselvä, tarkista toimituksen tila hallintasivun ilmoituksista ennen uutta yritystä.

Jos kanavan tallennettu kohde tai valitut tapahtumat muuttuvat tarkistuksen aikana, tallennus, käytöstä poisto tai testi peruuntuu. Avaa ilmoitusten lähetysasetukset uudelleen ja tarkista nykyiset asetukset.

Palvelin ilmoittaa ongelman alkamisesta ja ratkeamisesta ja yrittää lähetystä enintään viisi kertaa. Omistajat voivat tarkistaa virheet ja jonon pituuden, korjata asetukset ja lähettää testin.

**Webhook (JSON)**

| Kenttä | Merkitys |
| --- | --- |
| `id` | Tapahtuman tunnus |
| `kind` | Ilmoituksen tyyppi |
| `state` | Tila |
| `severity` | Vakavuus |
| `time` | Ajankohta |
| `text` | Viesti |
| `link` | Linkki ilmoituksiin |
| `backupFailure` | [Virheen syy (valinnainen)](/fi/docs/backups/). Esimerkki — `data_growth` (Tietomäärä kasvoi varmuuskopioinnin aikana) |
| `nextBackupAt` | Seuraava automaattinen varmuuskopiointi (UTC, valinnainen) |

Vain `backup_failed` tilassa `opened` voi sisältää kaksi viimeistä kenttää.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
