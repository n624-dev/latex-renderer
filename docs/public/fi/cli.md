---
slug: cli
category: Komentorivityökalu
title: Asiakirjojen muuntaminen ja tulosten lataaminen komentoriviltä
description: Käännä TeX-tiedostoja päätteessä ja lataa PDF:t, lokit ja esikatselukuvat.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "f4a33f75bcd4"
translatedFrom: "97c9b3fde5e1"
---

Aja tiedoston `main.tex` sisältävässä kansiossa `n624-latex main.tex`, niin PDF tallentuu samaan kansioon. [Asenna komentorivityökalu](/fi/docs/client/) ja määritä yhteys ennen ensimmäistä käyttökertaa.

Saat ohjeet päätteen kielellä komennolla `n624-latex render --help` tai `n624-latex admin --help`. Käytä palvelimella komentoa `sudo n624-latex server config --help --format text`. Palvelinasetusten oletustuloste on JSON. Lisää skripteissä asiakirja- ja hallintakomentoihin `--json`.

Suorita päätteessä `n624-latex` ilman argumentteja tai käytä komentoa `n624-latex menu` (`latex-render menu`). Valitse numero. Esc palaa edelliseen valikkoon. Ctrl+C tai syötteen loppuminen sulkee valikon. Yhteys vaihtuu vain tämän istunnon ajaksi. Hylkää poistaminen tai korvaaminen painamalla Enter. Valikko ei avaudu, jos käytät valintaa `--json` tai ohjaat syötteen tai tulosteen muualle.

Päätteessä voit jättää tunnuksen pois komennoista `n624-latex jobs download` ja `n624-latex admin api-keys rotate`. Siirrä merkkiä `>` nuolinäppäimillä ja paina Enter tai anna numero. Tarkista nimi ennen poistamista tai vaihtamista.

Ylläpidon komentorivillä `api-keys get` näyttää kaikki avaimet, `revoke` myös vanhentuneet avaimet, joita ei ole mitätöity, ja `rotate` vain aktiiviset avaimet. Jos sekä luettelo että tiedot palauttavat koodin 403, tarkista syöttämäsi tunnus ennen muutoksen vahvistamista. Tarkista nimi, sähköposti ja tunnistautumispalvelu ennen kirjautumispyynnön hyväksymistä. Jos hakijaa ei voi tunnistaa, pyyntöä ei voi hyväksyä. Tarkista myös liitettävän tilin nimi ja sähköposti.

Ennen hyväksymistä tai hylkäämistä CLI vertaa valitun pyynnön tietoja luetteloon. Tarkista kirjautumispalvelu ja tunnus siinä. Tarkista, luodaanko uusi tili vai liitetäänkö kirjautuminen nykyiseen tiliin. Tarkista rooli ja hyväksy kirjoittamalla pieni y.

Valitse luettelosta Project, versio, Job tai Source. **Näytä lisää** avaa seuraavan sivun. Suodata tilin työt tilan mukaan. Mukana ovat myös kertaluonteiset työt. Luonnosten esikatselut jäävät pois. Näet tiedostot valitsemalla kohdan Source. Viimeksi valittu tai luotu kohde näkyy ensimmäisenä, kunnes vaihdat yhteyttä.

Voit lisätä puuttuvat tiedostot valikossa tai jatkaa. Jos tiedosto puuttuu, `--check-files` keskeyttää muunnoksen ennen lähetystä. Toista `--add-file` jokaiselle ilmoitetulle polulle. Vain lähetettävä kopio muuttuu.

Tarkista poistaminen tai integraatiot asennusvalikossa ennen vahvistusta. Yhteydet, avaimet ja taidot säilyvät oletusarvoisesti.

Kun muutat luonnosta tai vaatimuksia, valikko näyttää nykyisen version ja käyttää sitä. Jos versiot ovat ristiriidassa, vertaa kopioita ja yhdistä ne ennen uutta yritystä. Tarkista käännöksen tai koekäännöksen tila ja lataa tulokset tai katso virhe. Valitse siivottavat versiot ja tarkista, mitä poistetaan ja mitä säilytetään.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Tunnistautuminen {#認証}

Avaa asetukset selaimessa ja tallenna API-avain.

```sh
n624-latex setup --gui
```

Jos et voi avata selainta esimerkiksi SSH-istunnossa, anna avain **vakiosyötteestä**, jotta se ei näy komennon argumenteissa. Aja Bashissa tai Zsh:ssa ensimmäinen rivi, liitä avain, paina Enter ja aja sitten seuraavat rivit.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Windowsissa voit käyttää myös [asennusohjelman peitettyä syöttökenttää](/fi/docs/windows/#インストール).

Ensimmäinen komento tarkistaa, onko avain tallennettu. Toinen poistaa sen.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` näyttää käytössä olevan palvelimen osoitteen ja tunnistetiedon lähteen: tallennetun profiilin nimen, ympäristömuuttujan `LATEX_RENDER_API_KEY` tai tiedon siitä, ettei tunnistetta ole. Valitsin `--json` näyttää kentät `origin` ja `credentialSource`.

- Jos et ole valinnut yhteyttä erikseen, `LATEX_RENDER_API_KEY` ohittaa tallennetun avaimen.
- `logout` poistaa valitun profiilin ja näyttää vanhan tunnistetiedoston polun, jos tiedosto on vielä tallessa (JSON: `legacyCredentialPath`). Kun komento onnistuu, `removed` on aina true. Kentät `profileRemoved` ja `legacyRemoved` kertovat, mitä poistettiin.
- `n624-latex auth logout --remove-legacy` poistaa myös tiedoston, vaikka profiilia ei olisi. Muut profiilit säilyttävät kopionsa. Paikallinen MCP-palvelin tarkistaa tunnistetiedot jokaisella kutsulla. Käynnissä olevat toiminnot voivat valmistua. Poista tarvittaessa ympäristömuuttuja käytöstä tai mitätöi avain palvelimella erikseen.

### Palvelimen valitseminen {#接続先サーバー}

Komennolla **`n624-latex connection`** hallitset yhteyksiä päätteen valikosta.

1. Lisää yhteys antamalla nimi, palvelimesi HTTPS-osoite ja kyseisen palvelimen myöntämä API-avain. Avain ei näy sitä kirjoitettaessa.
2. Jos yhteyksiä on useita, aseta eniten käyttämäsi oletukseksi.

`n624-latex main.tex` käyttää oletusyhteyttä. Komennolla `n624-latex --profile work main.tex` valitset toisen yhteyden yhtä komentoa varten. Local MCP:tä varten aseta sen käynnistysympäristöön `LATEX_RENDER_PROFILE=work`.

Jos haluat käyttää vanhemman version tallentamaa avainta, valitse **Import saved key** ja vahvista palvelin, johon avain kuuluu. Automatisoinnissa käytä komentoa `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Tallennettua avainta käytetään vain vahvistetun palvelimen kanssa.

Jos haluat rekisteröidä palvelimen ilman kysymyksiä, anna avain vakiosyötteestä.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

CI-ympäristössä voit asettaa yhdessä muuttujat `LATEX_RENDER_BASE_URL` ja `LATEX_RENDER_API_KEY`. Jos valitset yhteyden erikseen, käytetään sen tallennettua avainta.

## Asetukset ja diagnostiikka {#セットアップと診断}

Avaa yhteyden ja integraatioiden asetukset komennolla `n624-latex setup`. Jos yhteys epäonnistuu, tarkista ensin tila seuraavilla komennoilla. Jos `n624-latex` ei löydy, katso [asennus ja PATH](/fi/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` tarkistaa asennuksen ja tunnistetiedot tekemättä muutoksia. Se ei näytä API-avaimen arvoa. Jos ongelmia löytyy, paluuarvo on `2`.

| Asennustapa | Päivitys ja korjaus |
| --- | --- |
| APT | [Päivitä APT:llä](/fi/docs/client/#apt-版の更新) tai [asenna uudelleen](/fi/docs/client/#状態確認と修復) vaurioituneet paketit. [Rekisteröi paikallinen MCP käsin](/fi/docs/mcp/#local-mcpの登録). |
| Homebrew | [Päivitä Homebrew’lla](/fi/docs/client/#homebrew-版の更新) tai [asenna uudelleen](/fi/docs/client/#状態確認と修復) vaurioituneet paketit. Määritä tekoälyintegraatiot komennolla `n624-latex setup`. |
| Ladattava asennusohjelma | [Päivitä asetuksista](/fi/docs/client/#配布インストーラー版の更新). Korjaa hallitut integraatiot ja käynnistimet komennolla `n624-latex setup repair`. |

Poista asennus [asennustavan mukaisella ohjeella](/fi/docs/client/#アンインストール). Asetuskäyttöliittymä toimii paikallisesti ja sulkeutuu, kun komentorivityökalu päättyy.

## Muuntaminen {#レンダリング}

### TeX-tiedoston muuntaminen suoraan {#tex-ファイルを直接変換する}

Anna projektikansion `.tex`-tiedosto PDF:n luomista varten. Voit viitata kuviin, lähdeluetteloihin ja paikallisiin `.sty`-tiedostoihin suhteellisilla poluilla.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Jos jätät valitsimen `-o` pois, PDF tallennetaan komennon suorituskansioon samalla kantanimellä, esimerkiksi `main.pdf`.
- Jos LaTeX-käännös epäonnistuu, näet tunnistetun tiedoston, rivin ja työn tunnuksen siltä osin kuin ne ovat saatavilla. Viimeisin onnistuneesti tallennettu PDF säilyy, jos käännös tai lataus epäonnistuu.

#### LaTeX-moottorin valitseminen {#latex-のエンジンを選ぶ}

Jos haluat käyttää XeLaTeXiä, kirjoita moottorin nimi ennen tiedostoa.

```sh
n624-latex xelatex main.tex
```

Jos et määritä moottoria, komentorivityökalu etsii asiakirjan alusta direktiiviä `% !TeX program = xelatex` tai
`% !TEX TS-program = xelatex`. Jos kumpaakaan ei ole, se lukee tiedoston
`.n624-latex.json` projektin juuresta. Voit jakaa tiedoston
Gitissä, jotta muutkin koneet käyttävät samaa moottoria.

```json
{"engine":"xelatex"}
```

Jos moottoria ei ole määritetty missään, käytetään LuaLaTeXiä. pLaTeX ja upLaTeX edellyttävät,
että palvelimen suoritusympäristö sisältää japanin kielen kokoelman.

| Moottori | Tarkista asiakirjaa siirrettäessä |
| --- | --- |
| LuaLaTeX | Tarkista asetukset, jos asiakirja käyttää pakettia `fontspec` tai LuaTeX-ja:ta. |
| pdfLaTeX | Ei tue pakettia `fontspec`. Käytä pdfLaTeXille tarkoitettuja fonttiasetuksia. |
| XeLaTeX | Tukee pakettia `fontspec`. Tarkista, onko asiakirjassa vain LuaTeXissä toimivia paketteja. |
| pLaTeX / upLaTeX | Käytä moottorin kanssa yhteensopivaa japaninkielistä asiakirjaluokkaa. Jos käytät upLaTeXissä luokkaa `jsarticle`, anna luokkavalitsin `uplatex`. |

Lähdeluettelon käsittely riippuu asiakirjan paketeista ja asetuksista. Sisällytä `.bib`-tiedostot ja omat `.bst`-tiedostot. BibTeX-asiakirjat käyttävät pLaTeXissä pBibTeXiä ja upLaTeXissä upBibTeXiä. Katso [käännösympäristöstä](/app/environment/) PDF:n ja SVG:n tarkistukset.

### ZIP-tiedoston muuntaminen tai usean tulosteen pyytäminen {#zip-複数の出力を指定する}

Käytä alikomentoa `render` ZIP-tiedoston muuntamiseen tai kaikkien tulosten, myös lokien, esikatselujen ja SVG-tiedostojen, lataamiseen.

Käytä valitsinta `--engine xelatex` komennon `render` tai `projects save` kanssa. Oletus on LuaLaTeX. `projects render` käyttää tallennettua moottoria nykyisessä ympäristössä. `jobs get` näyttää arvon `runtimeDigest` ja muutoksen jälkeen myös arvon `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Esimerkkejä**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Oletuspolku on nykyinen kansio, ja asetuksen `--entrypoint` oletusarvo on `main.tex`. Komentorivityökalu valmistelee enintään 500 tiedoston syötteen ja odottaa työn päättymistä. Aloitustiedosto voi olla suhteellinen polku `.tex`-tiedostoon. Palvelin tarkistaa polun turvallisuuden ja tiedoston olemassaolon.
- Valitsin `--svg` tallentaa myös uloimmat matemaattiset lausekkeet ja ylätason TikZ-kaaviot erillisiksi SVG-tiedostoiksi. Jos poimittavia kaavoja tai kaavioita ei ole, muunnos onnistuu ja SVG-tuloksena syntyy vain `manifest.json`.

### Saman syötteen käyttäminen usealle asiakirjalle {#同じ入力から複数の文書を作る-source-の再利用}

Jos kansiossa tai ZIP-tiedostossa on useita pääasiakirjoja, lähetä aineisto vain kerran komennolla `source upload` ja käytä sen tunnusta uudelleen. Käytä jokaiselle työlle eri tuloskansiota (`--output`).

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Voit myös tarkistaa, milloin lähetetty aineisto vanhenee, katsoa sen tiedostot ja tallentaa alkuperäisen ZIP-tiedoston tai yksittäisen tiedoston. Jos samanniminen tiedosto on jo olemassa, komento pysähtyy korvaamatta sitä. Käytä tallennetun projektin versiolle komentoa `projects source`.

Hae tiedostopolun osan, projektin nimen tai tunnuksen ja luontipäivän (UTC) perusteella. Voit yhdistää suodattimia. Säilytä suodattimet ja käytä `nextCursor`-arvoa myös tyhjällä sivulla.

Anna kaksi UTC-aikaa arvon `--date` sijaan. Alkuaika `--created-from` sisältyy väliin, loppuaika `--created-before` ei.

`skippedFileNameCount` — Jokaisella sivulla näkyy, kuinka monta lähdettä tiedostonimihaku ohitti puuttuvan tiedostoluettelon vuoksi.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Kohteen siivous, pois jätettävät tiedostot ja päällekkäiset lähetykset
>
> - Käytä tuloksille omaa hakemistoa. Asiakas tarkistaa kohteen ennen tiedostojen tai työn lähettämistä ja uudelleen tallennuksen yhteydessä. Se kopioi muiden tiedostojen sisällön ja korvaa koko hakemiston. Inode-numerot vaihtuvat, joten käynnistä tiedostojen seuranta uudelleen. Tiedostoja, joilla on useita kovia linkkejä, ei hyväksytä. POSIX-järjestelmissä uusien hakemistojen käyttöoikeudet ovat 0700. Asiakas palauttaa tiedostojen aikaleimat, jos tiedostojärjestelmä tukee sitä, mutta niiden tarkkuus voi heikentyä.
> - **Aiemmat tulokset.** Kun lataat saman työn tulokset uudelleen, paikalliset tiedostot säilyvät, vaikka palvelin ei enää luettelisi niitä. Jos onnistuneen työn kaikkien tulosten säilytysaika on päättynyt, komento palauttaa lopetuskoodin `1` ja jättää tiedostot ennalleen. Toisen työn yhteydessä poistetaan vain ne aiemmassa `job.json`-tiedostossa luetellut luodut tiedostot, jotka puuttuvat uudesta tuloksesta.
> - **Kohteen tarkistus.** Symbolisia linkkejä sisältäviä polkuja ei sallita. POSIX-järjestelmissä tarkistetaan myös omistaja sekä ryhmän ja muiden käyttäjien kirjoitusoikeudet. Windowsissa POSIX-oikeusbittejä ei tarkisteta.
> - **Tuloskansion jättäminen pois.** Jos `--output` osoittaa projektin alikansioon, juuri tämä kansio jätetään pois seuraavasta ZIP-tiedostosta. Samankaltaisesti nimetyt kansiot otetaan mukaan. Projektin juurta ei voi käyttää tuloskansiona.
> - **Päällekkäiset lähetykset.** Jos palvelimella on saman omistajan kelvollinen ZIP samalla SHA-256-tiivisteellä, se palauttaa arvon `uploadRequired: false` ja ohittaa siirron. Vain sama omistaja voi käyttää syötteen tunnusta myöhemmissä töissä.

## Tallennetut projektit ja versiot {#保存projectと改訂}

Hallitse ja käännä palvelimelle tallennettuja projekteja ja versioita komentorivillä. Verkko, API, MCP ja saman käyttäjän muut avaimet käyttävät samoja projekteja. Tilapäiset toimet `render` ja `source upload` eivät vaadi projektin tallentamista.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Jos vastausta ei tule, toista `projects create` 24 tunnin kuluessa samalla nimellä ja avaimella (`--idempotency-key`). Jos jätät avaimen pois, CLI luo sen ja näyttää sen yhteysvirheen sattuessa.
- **`save`** valmistelee kansion tai ZIP-tiedoston syötteeksi ja tallentaa projektiin muuttumattoman version. Valitsimella `--svg` version alkuperäiset tulostusmuodot ovat PDF ja SVG.
- **`render`** luo työn tallennetusta versiosta. Vain `--svg` ohittaa tallennetut tulostusasetukset. Jos lähetyksen vastaus katoaa, toista komento 24 tunnin kuluessa samoilla valitsimilla ja virheessä näkyvällä `--idempotency-key`-arvolla. Käytä uutta avainta, kun haluat uuden työn.
- **`list`, `get` ja `jobs`** hyväksyvät valitsimen `--cursor` seuraavan sivun hakemiseen.
- **`delete`** piilottaa projektin luettelosta. Olemassa olevia töitä ei poisteta heti. Poiston jälkeen et voi ladata versioiden lähdetiedostoja ZIP-paketteina. Tallenna tarvittavat paketit ensin.

### Jaettu luonnos {#cli-draft}

Käytä komennon `show` versiota. Lataa UTF-8-teksti uuteen tiedostoon, muokkaa sitä ja lähetä luonnoksen polut ja paikalliset tiedostot pareittain. Käytä palautettua versiota esikatseluun tai tallennukseen. Jos versiot ovat ristiriidassa, lataa erillinen kopio ja yhdistä muutokset ensin.

`draft show` — Lue luonnoksen tiedostoluettelo sivuittain asettamalla `--page-size` (1–50). Anna `nextCursor` parametrin `--cursor` arvoksi, kunnes `nextCursor` on `null`. Jos saat virheen `DRAFT_VERSION_CONFLICT`, hylkää aiemmat sivut ja aloita alusta ilman parametria `--cursor`.

`draft put` — Enintään 100 tiedostoa kerralla, 1 MiB tiedostoa kohti ja yhteensä 4 MiB.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Asiakirjan vaatimukset {#cli-requirements}

Anna komennolle `edit` koko `conditions.entries`-taulukko ja versio (0 jos puuttuu). Anna komennolle `check` ympäristön tarkistuspyyntö.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Ympäristön ominaisuudet, paketit ja fontit {#cli-renderer}

Merkintä `not_checked` tarkoittaa, ettei tulosta ole tarkistettu. Pakettihaku voi löytää myös jakeluiden nimiä ja aputiedostoja.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Muuta tulosten säilytysasetuksia {#project-output-retention}

`cleanup` — Poista suojaamattomat tulokset. Vahvista kukin sivu 15 minuutin kuluessa. Suojatut tulokset säilyvät. Muut poistuvat käytöstä heti. Tilaa vapautuu siivouksen yhteydessä.

`hours` asettaa uusien töiden säilytysajan. `inherit` palauttaa nykyisen oletuksen. Tarkista `plan.job` ennen yksittäisen työn muuttamista kentällä `target`. Lyhennetty aika voi päättyä heti.

[Näytä projektin tulosten säilytysasetukset](/fi/docs/projects/#project-output-retention). Tarkista ja selitä vaikutukset. Toista vasta vahvistuksen jälkeen käyttäen arvoa `--plan-hash`. Suojauksen poisto voi vanhentaa tulokset heti. `release-all` poistaa kaikki lisäsuojaukset. Lopullinen versio pysyy suojattuna. Ota `individual` käyttöön ennen toimintoa `pin`. Toiminto `release` toimii kaikissa tiloissa.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Projektin lopullinen versio {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Projektin lopullinen versio](/fi/docs/projects/#project-final-version)

### Tarkista tallennustila ja siivoa versioita {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

Päätteessä voit jättää valitsimen `--plan-hash` pois komennoista `cleanup` ja `set-retention`. Tarkista uusi suunnitelma ja ota se käyttöön kirjoittamalla y. Anna valitsimen `--plan-hash` kanssa projektin ja kaikkien kohteiden tunnukset. Valitse valikosta tässä istunnossa pyydetty siivous. Muulloin tarvitaan alkuperäinen `planHash`.

- **`storage`** näyttää lähteiden, tulosten ja varausten koon, kutakin lähdettä käyttävät versiot, luonnokset ja työt sekä tilisi rajan. Todellista levynkäyttöä ei mitata.
- **`plan-cleanup`** vain tarkistaa valitut versiot eikä poista mitään. Version voi poistaa, jos sen `reasons` on tyhjä. `estimatedSourceBytes` on tila, joka voidaan vapauttaa myöhemmin. `sharedSourceBytes` jää käyttöön, koska muut versiot, luonnokset tai työt käyttävät samoja lähteitä.
- **Säilytettävät versiot.** Uusinta ja käyttöön otettua versiota, `protect`-komennolla suojattuja versioita, versioita, joilla on kirjattu PDF-tarkistus, luonnoksen lähtöversiota ja työhistoriaan yhä liittyviä versioita ei voi poistaa.
- **`cleanup`** tarvitsee samat versiot kuin suunnitelma ja sen `planHash`-arvon. Jos viittaukset tai suojaus ovat muuttuneet, mitään ei poisteta ja syyt näytetään. Tila vapautuu, kun säilytysaika ja varmuuskopioinnin suojaus päättyvät. `cleanup-status` näyttää tuloksen 24 tunnin ajan.
- **Oikeudet.** Tarkistus ja suunnittelu vaativat oikeuden `render:project:read`, `cleanup` oikeuden `render:project:delete` ja suojauksen muutos oikeuden `render:create`.

## Töiden käsitteleminen {#ジョブ操作}

Jobs-valikossa voit tarkastella tuotantotietoja. Kun vertailet PDF-tiedostoja, jätä SHA-256-kenttä tyhjäksi, jos haluat lukea arvon manifestista. Komento vaatii molemmat tiivisteet.

`jobs list` vaatii oikeuden `render:read:own`. Hae seuraava sivu valinnalla `--cursor <nextCursor>`. Aseta `--page-size` välille 1–100 (oletus 50).

Automaattisen siivouksen jälkeen työt näkyvät historiassa, kunnes merkinnän säilytysaika päättyy. Kun kenttien `status` ja `detailAccess` arvo on `expired`, tietoja ei voi avata.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Tarkista syötteet, ehdot ja vaiheiden mittaukset. Määritä `--limit` ja anna seuraavalla sivulla `page.nextOffset` parametrin `--offset` arvoksi. Oikeudella `render:pdf:inspect` voit lukea myös tallennetut qpdf-viestit. PDF voi avautua, vaikka rakenteen tarkistus epäonnistuisi. Suorita komennon `projects render` tai `jobs retry` jälkeen `jobs manifest <jobId>` samalla yhteydellä ja saamallasi työn tunnuksella. `fontEvidence.pinned` näyttää kiinnitetyt versiot ja tunnukset. Jos palvelin palauttaa tiedot työn hyväksymisen yhteydessä, ne näkyvät automaattisesti päätteen virhevirrassa tai valikon tuloksessa ilman lisäpyyntöä. Valinta ei osoita, että fontteja käytetään PDF-tiedostossa.
  - **PDF-rakenteen tarkistus**
    - `passed` — Hyväksytty
    - `failed` — Hylätty
    - `requires_review` — Tarkistettava
    - `not_checked` — PDF-rakennetta ei voitu tarkistaa. Ennen versiota 8 lukuvirhe saattoi näkyä hylättynä tarkistuksena. Pyydä uusi raportti.
- `jobs compare` (`render:pdf:inspect`) — Pyydä ensin kummankin PDF-tiedoston tarkistus ja odota molempia raportteja. Vertaa raportteja työn tunnuksen ja PDF-tiedoston SHA-256-tiivisteen avulla. Tarkista metatiedot, teksti ja sivukuvat erikseen. Pelkkä tiiviste ei takaa toistettavuutta. PDF ja SVG voivat erota toisistaan.
  PDF:n fonttien nimiä, upotusta ja osajoukkoja verrataan erillään kuhunkin työhön kiinnitetyistä rekisteröidyistä versioista. Uutta tarkistusta ei aloiteta. Puuttuvat tai vajaat tiedot ohitetaan.

- **Lataaminen ja odottaminen.** Nämä komennot uusivat lyhytikäisen tunnisteen API-avaimella. `jobs download` odottaa työn päättymistä ennen tallennettujen tulosten korvaamista. Jos odotus epäonnistuu tai keskeytyy, aiempi tulosjoukko säilyy. `delete` koskee vain päättyneitä töitä.
- **Aineiston tallentaminen tulosten mukana.** `jobs download --include-source` tallentaa alkuperäisen aineiston ZIP-tiedoston nimellä `<sourceId>.zip` tulosten yhteyteen. Jos aineisto ei ole saatavilla, komento kertoo syyn eikä tallenna mitään.
- **`--bundle`** — Tallenna alkuperäinen lähde ja tulokset yhteen ZIP-tiedostoon. `manifest.json` kertoo työn, moottorin, ajat, tuotantotiedot, tiedostokoot, SHA-256-tiivisteet ja puuttuvien tiedostojen syyt. `source.zip` säilyy ennallaan.
  Tallennetuissa projekteissa ZIP sisältää työssä käytetyn version `source.zip`-tiedoston. Version lataaminen vaatii myös oikeuden `render:project:read`. Luonnoksille `omitted` kertoo syyn `unsaved_draft` ja tiedostojen palautusohjeet. Jos versio on edelleen ajan tasalla, tallenna se versioksi ja lataa se.
- **Koko työn uusiminen.** `jobs retry` lisää jonoon uuden työn, jossa on päättyneen työn syöte, päätiedosto, moottori ja tulosmuodot. Syötteen on oltava yhä tallessa, ja työn voimassa olevalla renderöintiavaimella (myös vaihdon jälkeen käyttöön otetulla avaimella) on oltava oikeus `render:create`. Kun toistat saman työn tunnuksen ja `--idempotency-key`-arvon 24 tunnin kuluessa, saat saman uuden työn. Avaimessa on 16–200 ASCII-kirjainta, numeroa tai merkkiä `.`, `_`, `:` tai `-`, ja se alkaa kirjaimella tai numerolla. Jos jätät avaimen pois, CLI luo sen ja näyttää sen virheessä, jos lähetystä ei voi vahvistaa. Valitsimella `--json` tulos sisältää kentät `jobId`, `retryOfJobId` ja nykyisen tilan `status`. Paluuarvo `0` tarkoittaa hyväksyntää tai onnistunutta toistoa, `1` CLI- tai API-virhettä ja `130` Ctrl+C-keskeytystä lähetyksen aikana. Tarkista valmistuminen komennolla `jobs get` ja uudella tunnuksella.
- **Toiminnon aikaraja.** Lähetyksellä, renderöinnillä ja latauksella on yhteinen 30 minuutin aikaraja. Palvelin voi jatkaa hyväksytyn työn käsittelyä sen jälkeen. Jatka samalla työn tunnuksella komennolla `jobs get` tai `jobs download`.
- **Lisää PNG-esikatseluja.** Aluksi luodaan vain ensimmäinen sivu. Tavallinen lataus noutaa valmiit PNG:t. Esimerkiksi `--preview-page 2 5` luo pyydetyt sivut, tarkistaa niiden koon ja SHA-256-tiivisteen ja tallentaa ne. Tämä ei käännä PDF:ää uudelleen eikä pidennä säilytysaikaa.
- **PDF ensin ja SVG:n uudelleenyritys.** Kun työ tuottaa PDF:n ja SVG:t, saat PDF:n odottamatta SVG-tiedostoja komennolla `--pdf-only`. Jos vain SVG-vaihe epäonnistuu, PDF säilyy ja tulos on osittainen. `retry-svg` yrittää vain SVG-tiedostojen muodostusta uudelleen. Yrityksiä sallitaan ensimmäinen mukaan lukien kahdeksan, eivätkä ne pidennä säilytysaikaa. Jos suoritusympäristö on muuttunut, luo uusi työ. Katso [PDF:n noutaminen ja SVG:n uudelleenyritys](/fi/docs/api/#pdfの先行公開とsvgの再試行).
- **Verkkovirheiden uudelleenyritykset.** Tilapäisen tilakyselyvirheen jälkeen työkalu yrittää uudelleen. Tunnistautumis- ja käyttöoikeusvirheet palautetaan heti. Jos työkalu lakkaa odottamasta, palvelin voi jatkaa työtä. Tarkista sama `<jobId>` ennen kuin luot uuden työn. Katso [komentorivityökalun odotus ja uudelleenyritykset](/fi/docs/reference/#cliの待機と再試行).

## Tulostiedostot {#成果物}

Jos haluat ladata PDF:n ensin, valita PNG-sivuja tai yrittää SVG-vaihetta uudelleen, katso [PDF-, PNG- ja SVG-tiedostojen noutaminen](/fi/docs/outputs/).

| Polku | Sisältö |
| --- | --- |
| `.render/result.pdf` | Onnistuneesti luotu PDF |
| `.render/compile.log` | LaTeX-käännöksen loki |
| `.render/errors.json` | Kaikkien ajokertojen virheet ja varoitukset. Aiemmat varoitukset lasketaan erikseen. |
| `.render/job.json` | Työn lopullinen tila |
| `.render/previews/page-N.png` | Enintään 100 sivun esikatselut |
| `.render/svg/manifest.json` | SVG-tiedostojen, lähdekohtien ja PDF-koordinaattien vastaavuudet |
| `.render/svg/objects/*.svg` | Erillinen SVG kustakin matemaattisesta lausekkeesta tai TikZ-kaaviosta |

## JSON-tuloste {#json出力}

Lisää komentoon `--json`, jos haluat vakiotulosteeseen yhden JSON-objektin ilman edistymisviestejä. Objekti käyttää samaa `client-core`-tulosta kuin tavallinen näyttö eikä sisällä API-avaimia tai lyhytikäisiä tunnisteita.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Katso onnistumisten ja virheiden skeemat sekä paluuarvot kohdasta [komentorivityökalun JSON-muoto](/fi/docs/reference/#cliのjson形式).

## Lisäfontit {#追加フォント}

Ladatut fontit ovat yksityisiä. Vain ylläpitäjät voivat jakaa omia fonttejaan. Muut voivat lukea alkuperäisen tiedoston TeXillä. Jaa vain, jos edelleenjakelu on sallittu.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Valitse tunnuksella. Voit toistaa valinnan. Lisäfontit vaativat LuaLaTeXin tai XeLaTeXin. Valitse enintään 16 fonttia (64 MiB).

Saman perheen Regular ja Bold voivat olla eri tiedostoissa. Käytä eri tiedosto- ja tyylinimiä. Vahvuuden, kallistuksen tai leveyden on erottava. Valitse muuttuva fontti perheensä ainoaksi fontiksi.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Listaa fontit ja tarkastele tietoja
- `render:fonts:write` — Lataa fontteja, poista käytöstä ja poista
- `render:fonts:share` — Jaa kaikille (vain ylläpitäjät)

- Tarkista tarvittavat fontit (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Lähteen tai version tarkistus ilman muutoksia — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Anna valitsimen `--diagnosis` kanssa yksi 1–32 UTF-16-koodiyksikön näyte. Vain erilliset merkit tarkistetaan, jos suoritusympäristössä tunnistetaan yksi kirjasinleikkaus. Tarkistamattomiakin merkkejä saatetaan tukea.
  - `tex_environment` — Pyydä ylläpitäjää tarkistamaan TeX-paketit ja kielituki ja yritä uudelleen.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Vain ylläpitäjille (`render:fonts:write` + `render:fonts:share`)
  - Vie fonttipaketti — `fonts export pack.bin <id> [ids...]`
  - Tuo fonttipaketti — `fonts import pack.bin`
  - Tarkista fonttivarasto — `fonts diagnose` → `plan`
  - Poista vanhentuneet lataukset — `fonts diagnose --repair <plan>`

Tarkista, että lisenssi sallii palvelinkäytön, upottamisen ja jakamisen. Lähetä yksi tiedosto kerrallaan ilman arkistoa.

Käytä muuttuviin fontteihin LuaLaTeXia. Värifontteja ei tueta. `fonts show <id>` → `engines`.

## Tarkastusloki {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` näyttää virheet, myös hylkäykset ja aikakatkaisut. JSON säilyttää jokaisen tapahtuman ja lisää kentän `outcome`.

Kun omistajan avaimella voi lukea sekä valvontalokia että järjestelmän tilaa, tekstituloste voi kertoa tietomäärän kasvaneen epäonnistuneen varmuuskopioinnin aikana.
