---
slug: outputs
category: Aplikacja internetowa i CLI
title: Pobieranie PDF, PNG i SVG
description: Zapisz PDF, pobierz obrazy stron i wyeksportuj lub ponownie wyodrębnij wzory i rysunki TikZ jako SVG.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "effad90472f4"
translatedFrom: "f1ff3601a6e2"
---

## Otwieranie i zapisywanie PDF {#pdf-を開く-保存する}

- **Aplikacja internetowa.** Wybierz dokument w [historii](/app/history/) i otwórz `result.pdf` na liście plików na stronie wyników. Jeśli wybrano PDF i SVG, PDF można pobrać, gdy tylko będzie gotowy.
- **CLI.** Pobierz wynik, używając wyświetlonego `<jobId>`. Dodaj `--pdf-only`, aby pobrać PDF bez czekania na SVG. Jeśli chcesz zachować pliki innego dokumentu, wybierz osobny katalog za pomocą `--output`.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Pobieranie obrazów stron {#ページ画像を取得する}

Jeśli edytor nie może wyświetlić PDF, pobiera tylko bieżącą stronę w formacie PNG.

Aby uzyskać obraz całej strony, korzystaj z podglądów PNG. Początkowo powstaje tylko strona 1. Pozostałe są generowane na żądanie. Jeśli podgląd jest w przygotowaniu, poczekaj chwilę lub otwórz stronę ponownie. W tym czasie można pobrać gotowy PDF.

- **Aplikacja internetowa.** Na stronie wyników wybierz podgląd odpowiedniej strony.
- **CLI.** Poniższe polecenie pobiera PNG stron 2 i 5. Pliki są zapisywane pod nazwami w rodzaju `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

Obrazy PNG mają domyślnie 150 DPI. Aby uzyskać inny rozmiar, podaj dokładnie jedną wartość: rozdzielczość (DPI), dłuższy bok, szerokość lub wysokość.

- **Aplikacja internetowa.** Na stronie wyników otwórz **Zapisz jako PNG w innym rozmiarze**, wpisz wartość i wybierz **Zapisz PNG**.
- **CLI.** Do `--preview-page` dodaj `--dpi` albo jedną z opcji `--long-edge-px`, `--width-px`, `--height-px`. Przykład zapisuje pliki takie jak `.render/previews/dpi-300/page-2.png`.
- **HTTP API i MCP.** Pobierając podgląd strony, podaj jeden z parametrów `dpi`, `longEdgePx`, `widthPx`, `heightPx`.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Aplikacja internetowa i panel administracyjny pokazują szacowaną szerokość i wysokość obrazu PNG. Po przekroczeniu znanego limitu przycisk zapisu jest nieaktywny. Zmniejsz wartość do podanego maksimum lub poniżej. Jeśli brakuje wymiarów strony, możesz spróbować zapisać obraz bez oszacowania jego wymiarów.

Administrator może obniżyć limity rozdzielczości, długości boku, liczby pikseli i liczby rozmiarów na stronę oraz na zadanie. Limit 10 MiB na plik PNG jest stały. Bieżące limity podaje pole `previewLimits` w szczegółach zadania w API i CLI oraz pole `capabilities.connection.previewLimits` w MCP.

Domyślne limity to 1200 DPI, 8192 px na bok i 16 milionów pikseli na obraz. Limit pikseli odpowiada około 400 DPI dla A4. Większe żądanie zwraca błąd, nigdy mniejszy obraz. PDF nie jest ponownie kompilowany. Można wybrać 8 dodatkowych rozmiarów na stronę, łącznie 200 na zadanie. Nieudane próby liczą się przez godzinę. Przy błędzie `PREVIEW_VARIANT_LIMIT` wybierz istniejący rozmiar.

## Zapisywanie wzorów i TikZ jako SVG {#数式と-tikz-を-svg-で保存する}

Zewnętrzne wyrażenia matematyczne i rysunki TikZ najwyższego poziomu można wyodrębnić jako odrębne obrazy wektorowe. Jeśli nie ma wzorów ani diagramów do wyodrębnienia, konwersja kończy się powodzeniem, a wynik SVG zawiera tylko `manifest.json`.

- **Aplikacja internetowa.** Przed konwersją otwórz **Miejsce zapisu i opcje wyjściowe** i wybierz **Eksportuj też wzory i TikZ jako SVG**. Po zakończeniu wyodrębniania pobierz pliki SVG ze strony wyników.
- **CLI.** Przekonwertuj dokument z opcją `--svg`. Pliki SVG zapisywane są w `.render/svg/objects/`. Mapowanie wierszy źródłowego pliku `.tex` na współrzędne w PDF znajdziesz w `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Gdy PDF jest gotowy, ale wyodrębnianie SVG nie powiodło się {#pdf-はあるが-svg-が失敗した場合}

**Częściowy sukces** oznacza, że PDF jest gotowy, a nie powiodło się tylko wyodrębnianie SVG. Zapisz PDF i ponów wyodrębnianie bez jego rekompilacji.

- **Aplikacja internetowa.** Kliknij **Ponów tylko SVG** na stronie wyników.
- **CLI.** Wykonaj poniższe polecenie.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Warunki i limit prób**
- Można wykonać **do 8 prób**, łącznie z pierwszą, dopóki dostępne są pierwotne źródła i ostateczny PDF, a środowisko TeX na serwerze nie uległo zmianie. Ponowienia nie wydłużają okresu przechowywania.
- Jeśli problem się utrzymuje, zajrzyj do diagnostyki na stronie wyników lub w `.render/svg/errors.json`.
- Jeśli środowisko TeX się zmieniło (`SVG_RUNTIME_CHANGED`), utwórz PDF i SVG w nowym zadaniu w aplikacji internetowej. Poprzedni PDF pozostaje dostępny. Jeśli nie ma tej opcji, [rozpocznij nową konwersję z oryginalnego dokumentu lub zapisanej rewizji](/pl/docs/web/#以前の文書や結果を開く).

Zobacz też [Pobieranie i ponawianie przez API HTTP](/pl/docs/api/#pdfの先行公開とsvgの再試行) oraz [specyfikację przetwarzania plików wyjściowych](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
