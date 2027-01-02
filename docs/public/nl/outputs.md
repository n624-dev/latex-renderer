---
slug: outputs
category: Web en CLI
title: PDF, PNG en SVG downloaden
description: Sla de PDF op, download afbeeldingen van pagina's en exporteer formules en TikZ-tekeningen als SVG of herhaal de extractie.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "3db55524d51b"
translatedFrom: "f1ff3601a6e2"
---

## Een PDF openen en opslaan {#pdf-を開く-保存する}

- **Webapp.** Selecteer het document in [Geschiedenis](/app/history/) en open `result.pdf` in de bestandenlijst op de resultatenpagina. Heb je PDF en SVG aangevraagd, dan kun je de PDF downloaden zodra deze klaar is.
- **CLI.** Download het resultaat met de weergegeven `<jobId>`. Voeg `--pdf-only` toe om de PDF te downloaden zonder op de SVG's te wachten. Wil je de bestanden van een ander document behouden, kies dan een andere map voor `--output`.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Afbeeldingen van pagina's downloaden {#ページ画像を取得する}

Als de editor de PDF niet kan weergeven, vraagt hij alleen de huidige pagina als PNG op.

Gebruik PNG-voorbeelden wanneer je afbeeldingen van hele pagina's nodig hebt. In eerste instantie wordt alleen pagina 1 gemaakt. Andere pagina's worden op aanvraag gemaakt. Wordt een voorbeeld nog voorbereid, wacht dan even of open de pagina opnieuw. Intussen kun je de voltooide PDF downloaden.

- **Webapp.** Selecteer op de resultatenpagina het voorbeeld van de gewenste pagina.
- **CLI.** De volgende opdracht downloadt PNG's voor pagina 2 en 5. Ze worden opgeslagen onder namen zoals `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG's hebben standaard 150 DPI. Geef voor een ander formaat precies één waarde op: resolutie (DPI), lange zijde, breedte of hoogte.

- **Webapp.** Open op de resultatenpagina **Opslaan als PNG in een ander formaat**, vul de waarde in en kies **PNG opslaan**.
- **CLI.** Voeg aan `--preview-page` de optie `--dpi` of een van `--long-edge-px`, `--width-px`, `--height-px` toe. Het voorbeeld slaat bestanden op zoals `.render/previews/dpi-300/page-2.png`.
- **HTTP-API en MCP.** Geef een van de parameters `dpi`, `longEdgePx`, `widthPx`, `heightPx` op wanneer je een paginavoorbeeld opvraagt.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

De webapp en het beheerpaneel tonen de geschatte breedte en hoogte van de PNG. Als de grootte een bekende limiet overschrijdt, wordt de knop voor opslaan uitgeschakeld. Verlaag de waarde tot het getoonde maximum of minder. Als de pagina-afmetingen ontbreken, kunt u ook zonder schatting proberen op te slaan.

De beheerder kan de limieten voor resolutie, zijlengte, aantal pixels en aantal formaten per pagina en per taak verlagen. De limiet van 10 MiB per PNG-bestand staat vast. De huidige waarden staan in de taakdetails van de API en CLI onder `previewLimits` en in MCP onder `capabilities.connection.previewLimits`.

De standaardlimieten zijn 1.200 DPI, 8.192 px per zijde en 16 miljoen pixels per afbeelding. De pixellimiet komt voor A4 overeen met ongeveer 400 DPI. Een grotere aanvraag geeft een fout, nooit een kleinere afbeelding. De PDF wordt niet opnieuw gecompileerd. Per pagina zijn 8 aangepaste formaten mogelijk, tot 200 per taak. Mislukte aanvragen tellen een uur mee. Kies bij `PREVIEW_VARIANT_LIMIT` een bestaand formaat.

## Formules en TikZ opslaan als SVG {#数式と-tikz-を-svg-で保存する}

Je kunt de buitenste wiskundige uitdrukkingen en TikZ-tekeningen op het hoogste niveau als afzonderlijke vectorafbeeldingen extraheren. Als er geen formules of diagrammen zijn om te extraheren, lukt de conversie en bevat de SVG-uitvoer alleen `manifest.json`.

- **Webapp.** Open vóór de conversie **Bestemming en uitvoeropties** en selecteer **Formules en TikZ ook als SVG exporteren**. Na de extractie download je de SVG-bestanden op de resultatenpagina.
- **CLI.** Converteer met `--svg`. De SVG's worden opgeslagen in `.render/svg/objects/`. De regels in de oorspronkelijke `.tex` en de bijbehorende PDF-coördinaten staan in `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Als de PDF klaar is maar de SVG-extractie mislukt {#pdf-はあるが-svg-が失敗した場合}

**Gedeeltelijk geslaagd** betekent dat de PDF klaar is en alleen de SVG-extractie is mislukt. Sla de PDF op en probeer de extractie opnieuw zonder de PDF opnieuw te compileren.

- **Webapp.** Klik op de resultatenpagina op **Alleen SVG opnieuw proberen**.
- **CLI.** Voer de volgende opdracht uit.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Voorwaarden en maximumaantal pogingen**
- Je kunt **maximaal 8 pogingen** doen, inclusief de eerste, zolang de oorspronkelijke invoer en definitieve PDF beschikbaar zijn en de TeX-omgeving op de server niet is gewijzigd. Nieuwe pogingen verlengen de bewaartermijn van de bestanden niet.
- Blijft het probleem bestaan, raadpleeg dan de diagnostische informatie op de resultatenpagina of in `.render/svg/errors.json`.
- Als de TeX-omgeving verandert (`SVG_RUNTIME_CHANGED`), genereert u PDF en SVG in een nieuwe taak in de webapp. De vorige PDF blijft beschikbaar. Ontbreekt deze optie, [start dan een nieuwe conversie met het oorspronkelijke document of een opgeslagen revisie](/nl/docs/web/#以前の文書や結果を開く).

Zie ook [Downloaden en opnieuw proberen via de HTTP-API](/nl/docs/api/#pdfの先行公開とsvgの再試行) en de [specificatie voor het verwerken van uitvoer](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
