---
slug: outputs
category: Web og CLI
title: Hent PDF, PNG og SVG
description: Gem PDF-filen, hent sidebilleder, og eksportér formler og TikZ-figurer til SVG eller gentag udtrækket.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "83b2f82b94c0"
translatedFrom: "f1ff3601a6e2"
---

## Åbn og gem en PDF {#pdf-を開く-保存する}

- **Webapp.** Vælg dokumentet i [Historik](/app/history/), og åbn `result.pdf` i fillisten på resultatsiden. Hvis du har anmodet om PDF og SVG, kan du hente PDF-filen, så snart den er klar.
- **CLI.** Hent resultatet med det viste `<jobId>`. Tilføj `--pdf-only` for at hente PDF-filen uden at vente på SVG. Vælg en anden `--output`-mappe, hvis du vil bevare filerne fra et andet dokument.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Hent billeder af sider {#ページ画像を取得する}

Hvis editoren ikke kan vise PDF-filen, henter den kun den aktuelle side som PNG.

Brug PNG-forhåndsvisninger, når du har brug for billeder af hele sider. I første omgang oprettes kun side 1. De øvrige oprettes på anmodning. Hvis en side er under klargøring, kan du vente lidt eller åbne siden igen. Du kan hente den færdige PDF i mellemtiden.

- **Webapp.** Vælg forhåndsvisningen af den ønskede side på resultatsiden.
- **CLI.** Følgende kommando henter PNG-filer for side 2 og 5. De gemmes med navne som `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG-filer har som standard 150 DPI. Angiv præcis én værdi for at få en anden størrelse: opløsning (DPI), lang side, bredde eller højde.

- **Webapp.** Åbn **Gem som PNG i en anden størrelse** på resultatsiden, indtast værdien, og vælg **Gem PNG**.
- **CLI.** Føj `--dpi` eller en af `--long-edge-px`, `--width-px`, `--height-px` til `--preview-page`. Eksemplet gemmer filer som `.render/previews/dpi-300/page-2.png`.
- **HTTP-API og MCP.** Angiv en af parametrene `dpi`, `longEdgePx`, `widthPx`, `heightPx`, når du anmoder om en forhåndsvisning af en side.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Webappen og administrationssiden viser PNG-billedets beregnede bredde og højde. Hvis størrelsen overskrider en kendt grænse, deaktiveres knappen til at gemme. Sænk værdien til den viste maksimumværdi eller derunder. Hvis sidemålene mangler, kan du prøve at gemme uden en beregning.

Administratoren kan sænke grænserne for opløsning, sidelængde, antal pixel og antal størrelser pr. side og pr. job. Grænsen på 10 MiB pr. PNG-fil er fast. Se de aktuelle grænser under `previewLimits` i joboplysningerne i API og CLI eller under `capabilities.connection.previewLimits` i MCP.

Standardgrænserne er 1.200 DPI, 8.192 px pr. side og 16 millioner pixel pr. billede. Pixelgrænsen svarer til ca. 400 DPI for A4. En større anmodning giver en fejl, aldrig et mindre billede. PDF-filen kompileres ikke igen. Du kan vælge 8 ekstra størrelser pr. side og i alt 200 pr. job. Mislykkede forsøg tæller med i en time. Vælg en eksisterende størrelse ved `PREVIEW_VARIANT_LIMIT`.

## Gem formler og TikZ som SVG {#数式と-tikz-を-svg-で保存する}

Du kan udtrække de yderste matematiske udtryk og TikZ-figurer på øverste niveau som selvstændige vektorbilleder. Hvis der ikke er formler eller diagrammer at udtrække, lykkes konverteringen, og SVG-outputtet indeholder kun `manifest.json`.

- **Webapp.** Åbn **Destination og outputindstillinger** før konvertering, og vælg **Eksportér også formler og TikZ som SVG**. Hent SVG-filerne fra resultatsiden, når udtrækket er færdigt.
- **CLI.** Konvertér med `--svg`. SVG-filerne gemmes i `.render/svg/objects/`. De tilhørende linjer i den oprindelige `.tex`-fil og koordinaterne i PDF-filen findes i `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Når PDF-filen er klar, men SVG-udtrækket mislykkes {#pdf-はあるが-svg-が失敗した場合}

**Delvis gennemført** betyder, at PDF-filen er færdig, og at kun SVG-udtrækket mislykkedes. Gem PDF-filen, og prøv udtrækket igen uden at genkompilere dokumentet.

- **Webapp.** Klik på **Prøv kun SVG igen** på resultatsiden.
- **CLI.** Kør følgende kommando.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Betingelser og antal forsøg**
- Du har **højst 8 forsøg** inklusive det første, så længe det oprindelige input og den færdige PDF er tilgængelige, og serverens TeX-miljø ikke er ændret. Nye forsøg forlænger ikke filernes opbevaringstid.
- Hvis problemet fortsætter, se diagnostikken på resultatsiden eller i `.render/svg/errors.json`.
- Hvis TeX-miljøet ændres (`SVG_RUNTIME_CHANGED`), kan du oprette PDF og SVG i et nyt job på nettet. Den tidligere PDF er stadig tilgængelig. Hvis muligheden mangler, skal du [starte en ny konvertering fra det oprindelige dokument eller en gemt version](/da/docs/web/#以前の文書や結果を開く).

Se også [Hent og prøv igen via HTTP-API'et](/da/docs/api/#pdfの先行公開とsvgの再試行) og [specifikationen for behandling af output](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
