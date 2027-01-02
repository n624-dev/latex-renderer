---
slug: troubleshooting
category: Vianmääritys ja tietoturva
title: Vianmääritys
description: Selvitä kirjautumisessa, asennuksessa, muunnoksessa ja latauksessa ilmenevien ongelmien syy.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "2e09b13b2021"
translatedFrom: "ff0af188ed88"
---

## Ensimmäiset tarkistukset {#確認する順序}

1. **Tarkista [palvelun tila](/status/).** Selvitä, onko palvelussa yleinen häiriö tai huolto.
2. **Tarkista nykyinen työ.** Jos käynnistit jo muunnoksen, avaa sama työ kohdasta **Historia** tai aja komentorivillä `n624-latex jobs get <jobId>`.
3. **Tarkista diagnostiikkatiedot ja loki.** Avaa verkkosovelluksen tulossivun diagnostiikka. Tarkista komentoriviltä `.render/errors.json` ja yksityiskohtainen loki `.render/compile.log`. Jos virhe on luodussa tiedostossa, korjaa diagnostiikassa mainittu lähdetiedosto.

Avaa hallintavalikosta [Ilmoitukset](/admin/notifications/), niin näet avoimet ongelmat ja historian. Luku kertoo lukemattomien avoimien ilmoitusten määrän. Tutki ongelmaa ilmoituksen linkistä. Ilmoituksen merkitseminen luetuksi kaikille ei sulje ongelmaa.

Vain omistajat näkevät fontti-ilmoitukset. Viimeisten 24 tunnin tilapäiset virheet erotetaan vahvistetuista vaurioista. Käyttöoikeus ja tietoturva edellyttävät arviointia. Vauriot ja yhteensopivuusmuutokset vaativat onnistuneen uusintatarkistuksen. Automaattisen toiminnon epäonnistuessa tarvitaan onnistunut uusi yritys tai erillinen toimi.

Ylläpitäjät voivat suorittaa komennon `n624-latex admin notifications list` tai valita kohdan `notifications` valikosta `n624-latex admin`. Lisää `--all` nähdäksesi historian. `n624-latex admin notifications get ID` näyttää tiedot. `n624-latex admin notifications seen ID --yes` merkitsee ilmoituksen luetuksi kaikille. Ilmoitus sulkeutuu ongelman ratkettua. Vain omistajat näkevät varmuuskopioilmoitukset.

[Ilmoitusten lähetys](/fi/docs/server-setup/#notification-delivery) — Palvelin ilmoittaa ongelman alkamisesta ja ratkeamisesta ja yrittää lähetystä enintään viisi kertaa. Omistajat voivat tarkistaa virheet ja jonon pituuden, korjata asetukset ja lähettää testin.

## Yleisiä ongelmia {#代表的な問題}

### Asennus ja kirjautuminen {#インストール-ログイン}

- **Komentoa `n624-latex` ei löydy.**
  Avaa uusi pääte- tai PowerShell-ikkuna. Jos ongelma jatkuu, katso [PATH-muuttuja Linuxissa ja macOS:ssä](/fi/docs/client/#linux-macos) tai [Windowsin asennusohje](/fi/docs/windows/#インストール).
- **Verkkosovellukseen kirjautuminen epäonnistuu.**
  Käytä rekisteröityä tiliä ja ylläpitäjän ilmoittamaa menetelmää (salasana, OIDC tai Cloudflare Access). Jos yhteys ChatGPT:stä tai Claudesta pysähtyy, katso [etä-MCP-yhteyden tarkistaminen](/fi/docs/mcp/#chatgptなどの接続を確認する).
- **Komentorivityökalu palauttaa virheen `401` tai `403`.**
  Tarkista tallennettu avain komennolla `n624-latex auth status`. Pyydä ylläpitäjää varmistamaan, että avain on aktiivinen ja sillä on oikeudet `render:create` ja `render:read:own`. Tarvittaessa [tallenna avain uudelleen](/fi/docs/cli/#認証). Tarkista omalla palvelimella myös [palvelimen osoite (`LATEX_RENDER_BASE_URL`)](/fi/docs/cli/#接続先サーバー).

### Lähetys ja muunnos {#アップロード-変換}

- **ZIP-tiedoston pääasiakirjaa ei löydy.**
  Oletusaloitustiedosto on juuressa sijaitseva `main.tex`. Tarkista, pakkasitko mukaan yläkansion, tai anna asiakirjan suhteellinen polku. Katso [ZIP-tiedoston valmistelu](/fi/docs/projects/#構成).
- **Palvelu hylkää tiedoston koon tai päätteen vuoksi.**
  Poista tarpeettomat luodut tiedostot ja tiedostot, joita ei tueta, tai määritä `.latexrenderignore`. Tarkista [tuetut tiedostot ja rajoitukset](/fi/docs/projects/#制限).
- **Muunnos jää jonoon tai yhteys katkeaa.**
  Palvelin saattaa edelleen käsitellä työtä. Avaa sama tulossivu uudelleen tai tarkista saman työn tunnus ennen uuden työn luomista.
- **Paketteja tai fontteja puuttuu tai käännöksen aikaraja ylittyy.**
  Etsi saatavilla olevat nimet [käännösympäristöstä](/app/environment/). Jos aikaraja ylittyy, tarkista raskaat makrot, suuret kuvat ja TikZ-kaaviot kohdasta, johon loki päättyy.

### Tiedostojen lataaminen {#成果物の取得}

- **PDF on saatavilla, mutta SVG puuttuu.**
  Jos tilana on **Osittainen onnistuminen**, tallenna ensin PDF ja valitse **Yritä vain SVG:tä uudelleen**. Katso [SVG-tiedostojen muodostaminen uudelleen](/fi/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **PNG-esikatselua valmistellaan edelleen.**
  Odota hetki tai avaa sama sivu uudelleen. Voit ladata lopullisen PDF:n heti.
- **Kohde on käytössä tai näet virheen `OUTPUT_BUSY`.**
  Sulje tulos-PDF:ää käyttävä katseluohjelma tai odota, että samaan kansioon kirjoittava prosessi valmistuu. Yritä sitten latausta uudelleen.
- **Tulos on vanhentunut tai tallennustila on lopussa.**
  Muunna vanhentunut tulos uudelleen tallennetusta versiosta tai paikallisista tiedostoista. Jos kiintiösi on täynnä, poista tarpeettomia valmiita töitä. Jos palvelimen levy on täynnä, ota yhteys ylläpitäjään. Voit myös [suunnitella tallennettujen versioiden siivouksen ja poistaa tarpeettomat](/fi/docs/cli/#revision-cleanup).

## Renderöintitulosten tallennustila omalla palvelimella {#output-storage}

Avaa hallinnassa **Järjestelmä → Tila** tai suorita `n624-latex admin system status --json`. Vertaa kohtia **Määritetty tulostila** ja **Käytössä oleva tulostila** ja tarkista sitten **Tuloksen suojaus**, molemmat rajat ja **Viimeisin tuloksen tarkistus**. Jos syy tiedetään, se näkyy kohdassa **Varatilan tai virheen syy**. Samat tiedot näkyvät määrityksen yhteenvedossa sekä komennoilla `sudo n624-latex server config status` ja `sudo /usr/bin/n624-latex server setup --plan`.

- **Automaattinen tila näyttää arvon Valvonta.** Renderöinti voi jatkua. Worker pysäyttää työn havaittuaan rajan ylityksen, mutta käyttö voi ehtiä ylittää rajan ennen sitä. Tarkista, onko isännässä käytettäviä loop-laitteita tai ext4- tai XFS-tiedostojärjestelmä, jossa projektikiintiöt ovat voimassa. Joissakin LXC-vieraissa ei ole kumpaakaan. Pidä Docker rootless-tilassa ja käytä tilaa, jonka isäntä pystyy tarkistamaan.
- **Erikseen valittu tila näyttää arvon Ei käytettävissä tai viimeisin tarkistus epäonnistui.** Lue syy sekä tulostepalvelun ja workerin lokit. Tarkista valmiiksi tehdystä tallennustilasta, että se on liitetty ja kirjoitettavissa ja että worker ja säilön vastaava UID pääsevät työalueelle. Korjaa valittu tila tai valitse toinen palvelimen määrityksessä. Worker ei itse vaihda erikseen valittua tilaa.
- **ZFS, Btrfs tai ulkoinen tallennustila näyttää arvon Osittainen tai Vain valvonta.** Tarkista ilmoitetut yhteiset rajat ja se, ovatko ne voimassa asetetulle tulosmäärälle. Liian suuri varaus, ZFS:n viiveellä tapahtuva projektilaskenta tai säilöisännän piilottamat kiintiötiedot voivat jättää valvonnan ainoaksi tarkistukseksi kirjoituksen aikana.
- **tmpfs varoittaa muistista tai suuri asiakirja epäonnistuu.** Ennakkotarkistus lisää tmpfs-tulosvarauksen TeXin muistirajaan ja käynnistyskynnykseen ja vertaa kumpaakin isännän muistirajaan. Kun valitset **Automaattinen (suositus)**, tuloksia ei tallenneta tmpfs:ään.

Kun isännän edellytykset ovat kunnossa, suorita nämä komennot root-käyttäjänä. Apuohjelma pysäyttää käynnistyssocketin ennen workeria ja käynnistää sitten asetetun tilan mukaan workerin tai sen socketin.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Tarkista käytössä oleva tila ja tulos uudelleen. Tilan vaihto ja edellytykset kuvataan kohdassa [Renderöintitulosten tallennustila](/fi/docs/self-hosting/#output-storage).

## Palvelu käynnistyy uudelleen muistirajan vuoksi {#service-memory-limits}

Suorita `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` ja lue palvelun loki komennolla `journalctl -u UNIT`. Julkinen MCP-yhdyskäytävä kirjoittaa omaan lokin nimiavaruuteensa, joten lisää sille `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Ydin lopetti yksikön prosessin. Koko isännän muistin loppuminen voi aiheuttaa tämän, vaikka yksikkö olisi rajan `MemoryMax` alapuolella.
- **Lokissa on `Reached heap limit` tai `JavaScript heap out of memory`.** Node.js:n JavaScript-keko loppui. Sen kokoa rajoittaa `MemoryHigh`. Prosessi pysähtyy itse, joten `Result` näyttää arvon `core-dump` tai `signal` eikä arvoa `oom-kill`.
- **Palvelu hidastuu mutta ei käynnisty uudelleen.** Sen muistinkäyttö pysyy rajan `MemoryHigh` yläpuolella, ja ydin vapauttaa siltä muistia.

Jos prosessi lopetettiin muistin loppumisen vuoksi, vertaa tiedoston `/sys/fs/cgroup/system.slice/<unit>/memory.events` muutoksia ytimen lokiin (`journalctl -k`) uudelleenkäynnistyksen ajalta. Laskuri `oom_kill` sisältää kummankin tyyppiset tapaukset. Arvon `max` kasvu kertoo yksikön ehdottoman rajan paineesta. Laskurit voivat nollautua, kun cgroup luodaan uudelleen.

- Jos lokissa on `Memory cgroup out of memory`, tarkista, että rajoitettu cgroup on yksikkö itse. Nosta arvoja `MemoryHigh` ja `MemoryMax` drop-in-tiedostolla vain, jos yksikkö ylitti oman rajansa ja isännässä on vapaata muistia.
- Jos lokissa on koko isäntää koskeva `Out of memory`, vähennä kuormaa tai lisää muistia. Yksikön rajan nostaminen ei auta.

Tarkista julkisesta MCP-yhdyskäytävästä ja agentista myös, onko arvoja `GATEWAY_MAX_*` tai `RENDERER_RELAY_MAX_*` nostettu. Katso [Palvelujen muistirajat](/fi/docs/self-hosting/#service-memory-limits).

## Työt odottavat palvelimen resursseja {#resource-wait}

Palvelimen resursseja odottava työ pysyy jonossa ja alkaa automaattisesti, kun ehdot täyttyvät. Pelkkä odottaminen ei saa sitä epäonnistumaan. Voit peruuttaa sen, jos et enää tarvitse sitä.

Kun Worker on lepotilassa eikä töitä ole jonossa, on normaalia, että edellisestä mittauksesta on aikaa. Resurssit mitataan uudelleen ennen seuraavaa muunnosta.

Ylläpitäjät näkevät täyttymättömät ehdot, mitatut ja vaaditut arvot sekä mittausajan [Järjestelmä-sivun](/admin/system/) kohdasta **Aloitusehto** tai komennon `n624-latex admin system status --json` kentästä `rendering.admission`. Tutki palvelinta näillä komennoilla.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Vapaata RAM-muistia on vähän.** Pysäytä tarpeettomat palvelut tai lisää RAM-muistia. Jos vaadittu vapaa RAM ylittää palvelimen RAM-muistin, mikään työ ei voi alkaa. Tällöin näkyy varoitus, ja asetus kannattaa tarkistaa.
- **Paine on korkea.** Etsi varmuuskopiointeja, suuria kopiointeja ja swapin käyttöä komennolla `vmstat 5`. Selvitä syy ennen rajan nostamista.
- **Mittaus epäonnistuu.** Jos PSI:tä ei voi lukea, työt odottavat enintään 30 sekuntia ja alkavat sitten ilman kyseistä tarkistusta. Sivulla näkyy **Ei mittaustietoa**.

## Avun pyytäminen {#問い合わせ}

- **Palvelimen ylläpitäjä.** Kerro ongelman ajankohta, keskeytynyt toiminto, virhekoodi ja työn tunnus (`job_...`), jos se on tiedossa.
- **Ilmoita virheestä tai ehdota parannusta** [julkisessa ongelmaluettelossa](https://github.com/n624-dev/latex-renderer/issues). Kerro, mitä olit tekemässä, miten ja millä edellytyksillä ongelma toistuu ja mikä virhekoodi mahdollisesti näkyi. Poista arkaluonteiset tiedot.
- **Yksityistä apua viralliseen ChatGPT-liitännäiseen** saat osoitteesta [contact@n624.jp](mailto:contact@n624.jp). Käytä samaa osoitetta tietosuojakysymyksiin ja yhteystietojen poistopyyntöihin. Kerro ensimmäisessä viestissä toiminto ja mahdollinen virhekoodi.

Älä liitä julkisiin ilmoituksiin tai ensimmäiseen sähköpostiin API-avaimia, evästeitä, alkuperäisiä asiakirjoja, PDF-tiedostoja tai kokonaisia muokkaamattomia lokeja.
