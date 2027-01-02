---
slug: outputs
category: Verkkosovellus ja CLI
title: PDF-, PNG- ja SVG-tiedostojen lataaminen
description: Tallenna PDF, lataa sivuja kuvina ja vie kaavat ja TikZ-kuvat SVG-muodossa tai yritä niiden erotusta uudelleen.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "03bc2a4cba27"
translatedFrom: "f1ff3601a6e2"
---

## PDF:n avaaminen ja tallentaminen {#pdf-を開く-保存する}

- **Verkkosovellus.** Valitse asiakirja [Historiasta](/app/history/) ja avaa tulossivun tiedostoluettelosta `result.pdf`. Jos pyysit PDF- ja SVG-tiedostoja, PDF:n voi ladata heti sen valmistuttua.
- **CLI.** Lataa tulos näkyvällä tunnisteella `<jobId>`. Lisää `--pdf-only` ladataksesi PDF:n odottamatta SVG-tiedostoja. Jos haluat säilyttää toisen asiakirjan tiedostot, valitse eri `--output`-kansio.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Sivujen lataaminen kuvina {#ページ画像を取得する}

Jos editori ei voi näyttää PDF-tiedostoa, se hakee vain nykyisen sivun PNG-kuvana.

Käytä PNG-esikatseluja, kun tarvitset kokonaisista sivuista kuvia. Aluksi luodaan vain sivu 1. Muut sivut luodaan pyynnöstä. Jos esikatselua valmistellaan, odota hetki tai avaa sama sivu uudelleen. Voit samalla ladata valmiin PDF:n.

- **Verkkosovellus.** Valitse tulossivulta haluamasi sivun esikatselu.
- **CLI.** Seuraava komento lataa sivut 2 ja 5 PNG-tiedostoina. Tiedostot saavat nimet kuten `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG-kuvien oletustarkkuus on 150 DPI. Jos tarvitset muun koon, anna täsmälleen yksi arvo: tarkkuus (DPI), pitkä sivu, leveys tai korkeus.

- **Verkkosovellus.** Avaa tulossivulla **Tallenna PNG-kuvana eri koossa**, anna arvo ja valitse **Tallenna PNG**.
- **CLI.** Lisää valitsimen `--preview-page` rinnalle `--dpi` tai jokin valitsimista `--long-edge-px`, `--width-px`, `--height-px`. Esimerkki tallentaa tiedostoja kuten `.render/previews/dpi-300/page-2.png`.
- **HTTP-API ja MCP.** Anna sivun esikatselua pyytäessäsi yksi parametreista `dpi`, `longEdgePx`, `widthPx`, `heightPx`.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Verkkosovellus ja hallintanäkymä näyttävät PNG-kuvan arvioidun leveyden ja korkeuden. Jos koko ylittää tunnetun rajan, tallennuspainike poistuu käytöstä. Pienennä arvo näytettyyn enimmäisarvoon tai sen alle. Jos sivun mitat puuttuvat, voit yrittää tallentaa kuvan ilman arviota.

Ylläpitäjä voi pienentää tarkkuuden, sivun pituuden ja pikselimäärän enimmäisarvoja sekä sivu- ja työkohtaista kokovaihtoehtojen määrää. PNG-tiedoston kokoraja on kiinteä 10 MiB. Nykyiset rajat näkyvät API:n ja CLI:n työn tietojen kohdassa `previewLimits` ja MCP:n kohdassa `capabilities.connection.previewLimits`.

Oletusrajat ovat 1 200 DPI, 8 192 px sivua kohti ja 16 miljoonaa kuvapistettä kuvaa kohti. Kuvapisteraja vastaa A4-koossa noin 400 DPI:tä. Suurempi pyyntö palauttaa virheen, ei koskaan pienempää kuvaa. PDF:ää ei käännetä uudelleen. Voit valita 8 lisäkokoa sivua kohti, yhteensä 200 työtä kohti. Epäonnistuneet pyynnöt lasketaan mukaan tunnin ajan. Jos saat virheen `PREVIEW_VARIANT_LIMIT`, valitse aiemmin käytetty koko.

## Kaavojen ja TikZ-kuvien tallennus SVG-muodossa {#数式と-tikz-を-svg-で保存する}

Uloimmat matemaattiset lausekkeet ja ylimmän tason TikZ-kuvat voidaan erottaa omiksi vektorikuvikseen. Jos poimittavia kaavoja tai kaavioita ei ole, muunnos onnistuu ja SVG-tuloksena syntyy vain `manifest.json`.

- **Verkkosovellus.** Avaa ennen muunnosta **Kohde ja tulostusasetukset** ja valitse **Vie myös kaavat ja TikZ SVG-muodossa**. Lataa SVG-tiedostot tulossivulta erotuksen valmistuttua.
- **CLI.** Muunna valitsimella `--svg`. SVG-tiedostot tallennetaan kansioon `.render/svg/objects/`. Alkuperäisen `.tex`-tiedoston rivit ja vastaavat PDF-koordinaatit löytyvät tiedostosta `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## PDF valmistui, mutta SVG-kuvien erotus epäonnistui {#pdf-はあるが-svg-が失敗した場合}

**Osittainen onnistuminen** tarkoittaa, että PDF on valmis ja vain SVG-kuvien erotus epäonnistui. Tallenna PDF ja yritä erotusta uudelleen kääntämättä asiakirjaa uudelleen.

- **Verkkosovellus.** Valitse tulossivulla **Yritä vain SVG:tä uudelleen**.
- **CLI.** Suorita seuraava komento.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Ehdot ja yritysten määrä**
- Yrityksiä saa olla **enintään 8**, ensimmäinen mukaan lukien, jos alkuperäinen lähdeaineisto ja valmis PDF ovat saatavilla eikä palvelimen TeX-ympäristö ole muuttunut. Uusi yritys ei pidennä tiedostojen säilytysaikaa.
- Jos ongelma jatkuu, lue diagnostiikka tulossivulta tai tiedostosta `.render/svg/errors.json`.
- Jos TeX-ympäristö muuttuu (`SVG_RUNTIME_CHANGED`), luo PDF ja SVG uudessa työssä verkkosovelluksessa. Aiempi PDF on yhä saatavilla. Jos vaihtoehto puuttuu, [aloita uusi muunnos alkuperäisestä asiakirjasta tai tallennetusta versiosta](/fi/docs/web/#以前の文書や結果を開く).

Katso myös [Lataaminen ja uusintayritys HTTP-rajapinnalla](/fi/docs/api/#pdfの先行公開とsvgの再試行) ja [tulostiedostojen käsittelymääritys](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
