---
slug: outputs
category: Webb och CLI
title: Hämta PDF, PNG och SVG
description: Spara PDF-filen, hämta sidbilder och exportera formler och TikZ-bilder som SVG eller gör om extraktionen.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "3836d1d0330d"
translatedFrom: "f1ff3601a6e2"
---

## Öppna och spara en PDF {#pdf-を開く-保存する}

- **Webbapp.** Välj dokumentet i [Historik](/app/history/) och öppna `result.pdf` i fillistan på resultatsidan. Om du har begärt både PDF och SVG kan du hämta PDF-filen så snart den är klar.
- **CLI.** Hämta resultatet med det `<jobId>` som visas. Lägg till `--pdf-only` för att hämta PDF-filen utan att invänta SVG. Välj en annan `--output`-mapp om du vill behålla filer från ett annat dokument.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Hämta bilder av sidor {#ページ画像を取得する}

Om redigeraren inte kan visa PDF-filen hämtas bara den aktuella sidan som PNG.

Använd PNG-förhandsvisningarna om du behöver bilder av hela sidor. Först skapas bara sidan 1. Övriga sidor skapas på begäran. Om en sida förbereds, vänta en stund eller öppna sidan igen. Den färdiga PDF-filen går att hämta under tiden.

- **Webbapp.** Välj förhandsvisningen av önskad sida på resultatsidan.
- **CLI.** Följande kommando hämtar PNG-filer för sidorna 2 och 5. De får namn som `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG-filer har 150 DPI som standard. Ange exakt ett värde för en annan storlek: upplösning (DPI), långsida, bredd eller höjd.

- **Webbapp.** Öppna **Spara som PNG i en annan storlek** på resultatsidan, ange värdet och välj **Spara PNG**.
- **CLI.** Lägg till `--dpi` eller en av `--long-edge-px`, `--width-px`, `--height-px` tillsammans med `--preview-page`. Exemplet sparar filer som `.render/previews/dpi-300/page-2.png`.
- **HTTP-API och MCP.** Ange en av parametrarna `dpi`, `longEdgePx`, `widthPx`, `heightPx` när du begär förhandsvisningen av en sida.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Webbappen och administrationssidan visar PNG-bildens beräknade bredd och höjd. Om storleken överskrider en känd gräns inaktiveras knappen för att spara. Sänk värdet till högst det angivna maxvärdet. Om sidmåtten saknas kan du försöka spara även utan en uppskattning.

Administratören kan sänka gränserna för upplösning, sidlängd, antal pixlar och antal storlekar per sida och per jobb. Gränsen på 10 MiB per PNG-fil är fast. Du hittar aktuella gränser under `previewLimits` i jobbdetaljerna i API och CLI eller under `capabilities.connection.previewLimits` i MCP.

Standardgränserna är 1 200 DPI, 8 192 px per sida och 16 miljoner pixlar per bild. Pixelgränsen motsvarar ungefär 400 DPI för A4. En större begäran ger ett fel, aldrig en mindre bild. PDF-filen kompileras inte om. Du kan välja 8 egna storlekar per sida och totalt 200 per jobb. Misslyckade försök räknas i en timme. Välj en befintlig storlek vid `PREVIEW_VARIANT_LIMIT`.

## Spara formler och TikZ som SVG {#数式と-tikz-を-svg-で保存する}

Du kan extrahera de yttersta matematiska uttrycken och TikZ-bilder på översta nivån som separata vektorbilder. Om det inte finns några formler eller diagram att extrahera lyckas konverteringen och SVG-resultatet innehåller bara `manifest.json`.

- **Webbapp.** Öppna **Mål och utdataalternativ** före konverteringen och välj **Exportera även formler och TikZ som SVG**. Hämta SVG-filerna på resultatsidan när extraktionen är klar.
- **CLI.** Konvertera med `--svg`. SVG-filerna sparas i `.render/svg/objects/`. Motsvarande rader i den ursprungliga `.tex`-filen och koordinater i PDF-filen finns i `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Om PDF-filen är klar men SVG-extraktionen misslyckas {#pdf-はあるが-svg-が失敗した場合}

**Delvis slutförd** betyder att PDF-filen är klar och att bara SVG-extraktionen misslyckades. Spara PDF-filen och försök extrahera SVG igen utan att kompilera om dokumentet.

- **Webbapp.** Klicka på **Försök igen med endast SVG** på resultatsidan.
- **CLI.** Kör följande kommando.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Villkor och antal försök**
- Du kan göra **högst 8 försök** inklusive det första, så länge det ursprungliga underlaget och den färdiga PDF-filen finns kvar och serverns TeX-miljö är oförändrad. Nya försök förlänger inte filernas lagringstid.
- Kvarstår felet, läs diagnostiken på resultatsidan eller i `.render/svg/errors.json`.
- Om TeX-miljön ändras (`SVG_RUNTIME_CHANGED`) kan du skapa PDF och SVG i ett nytt jobb på webben. Den tidigare PDF-filen finns kvar. Om alternativet saknas, [starta en ny konvertering från originaldokumentet eller en sparad version](/sv/docs/web/#以前の文書や結果を開く).

Se även [Hämta och försök igen via HTTP-API:t](/sv/docs/api/#pdfの先行公開とsvgの再試行) och [specifikationen för utdatahantering](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
