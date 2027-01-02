---
slug: outputs
category: Web und CLI
title: PDF, PNG und SVG abrufen
description: Speichern Sie das PDF, laden Sie Seitenbilder herunter und exportieren Sie Formeln und TikZ-Grafiken als SVG oder wiederholen Sie deren Extraktion.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "fa663cf76392"
translatedFrom: "f1ff3601a6e2"
---

## PDF öffnen und speichern {#pdf-を開く-保存する}

- **Webanwendung.** Wählen Sie das Dokument im [Verlauf](/app/history/) und öffnen Sie `result.pdf` in der Dateiliste der Ergebnisseite. Haben Sie PDF und SVG angefordert, können Sie das PDF herunterladen, sobald es fertig ist.
- **CLI.** Laden Sie die Ergebnisse mit der angezeigten `<jobId>` herunter. Mit `--pdf-only` laden Sie das PDF herunter, ohne auf die SVGs zu warten. Möchten Sie die Dateien eines anderen Dokuments behalten, wählen Sie mit `--output` einen anderen Ordner.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Seitenbilder abrufen {#ページ画像を取得する}

Kann der Editor das PDF nicht anzeigen, fordert er nur die aktuelle Seite als PNG an.

Für Bilder ganzer Seiten verwenden Sie die PNG-Vorschauen. Zunächst wird nur Seite 1 erzeugt. Weitere Seiten entstehen auf Anfrage. Bei laufender Vorbereitung warten Sie kurz oder öffnen Sie die Seite erneut. Das fertige PDF können Sie schon währenddessen herunterladen.

- **Webanwendung.** Wählen Sie in den Ergebnissen die Vorschau der gewünschten Seite.
- **CLI.** Dieser Befehl lädt die PNGs der Seiten 2 und 5 herunter. Die Dateinamen haben die Form `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNGs haben standardmäßig 150 DPI. Für eine andere Größe geben Sie genau einen Wert an: Auflösung (DPI), lange Seite, Breite oder Höhe.

- **Webanwendung.** Öffnen Sie auf der Ergebnisseite **Als PNG in anderer Größe speichern**, geben Sie den Wert ein und klicken Sie auf **PNG speichern**.
- **CLI.** Ergänzen Sie `--preview-page` um `--dpi` oder eine der Optionen `--long-edge-px`, `--width-px`, `--height-px`. Das Beispiel speichert Dateien wie `.render/previews/dpi-300/page-2.png`.
- **HTTP-API und MCP.** Geben Sie beim Abrufen einer Seitenvorschau einen der Parameter `dpi`, `longEdgePx`, `widthPx`, `heightPx` an.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Web-App und Verwaltung zeigen die voraussichtliche Breite und Höhe des PNG an. Bei Überschreitung einer bekannten Grenze ist das Speichern deaktiviert. Geben Sie höchstens den angezeigten Maximalwert ein. Fehlen die Seitenmaße, können Sie auch ohne Schätzung versuchen, das Bild zu speichern.

Die Administration kann die Grenzwerte für Auflösung, Seitenlänge, Pixelzahl und die Anzahl der Größen pro Seite und pro Auftrag senken. Die Obergrenze von 10 MiB pro PNG-Datei ist fest vorgegeben. Die aktuellen Werte stehen in den Auftragsdetails von API und CLI unter `previewLimits` und in MCP unter `capabilities.connection.previewLimits`.

Standardmäßig gelten 1.200 DPI, 8.192 px pro Seite und 16 Millionen Pixel pro Bild als Obergrenzen. Bei A4 entspricht die Pixelgrenze etwa 400 DPI. Größere Anfragen führen zu einem Fehler, nie zu einem kleineren Bild. Das PDF wird nicht neu kompiliert. Pro Seite sind 8 zusätzliche Größen möglich, pro Auftrag insgesamt 200. Fehlversuche zählen eine Stunde lang. Wählen Sie bei `PREVIEW_VARIANT_LIMIT` eine vorhandene Größe.

## Formeln und TikZ als SVG speichern {#数式と-tikz-を-svg-で保存する}

Äußerste mathematische Ausdrücke und TikZ-Grafiken der obersten Ebene lassen sich als einzelne Vektorgrafiken extrahieren. Sind keine Formeln oder Diagramme zu extrahieren, gelingt die Konvertierung und die SVG-Ausgabe enthält nur `manifest.json`.

- **Webanwendung.** Öffnen Sie vor der Umwandlung **Ziel und Ausgabeoptionen** und aktivieren Sie **Formeln und TikZ auch als SVG exportieren**. Laden Sie nach Abschluss der Extraktion die SVG-Dateien von der Ergebnisseite herunter.
- **CLI.** Wandeln Sie das Dokument mit `--svg` um. Die SVGs liegen in `.render/svg/objects/`. Die Zuordnung der Zeilen in der ursprünglichen `.tex` zu den Koordinaten im PDF steht in `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Wenn das PDF fertig ist, aber die SVG-Extraktion fehlschlägt {#pdf-はあるが-svg-が失敗した場合}

**Teilerfolg** bedeutet, dass das PDF fertig ist und nur die SVG-Extraktion fehlgeschlagen ist. Speichern Sie das PDF und wiederholen Sie die Extraktion ohne Neukompilierung.

- **Webanwendung.** Klicken Sie in den Ergebnissen auf **Nur SVG erneut versuchen**.
- **CLI.** Führen Sie diesen Befehl aus.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Voraussetzungen und Höchstzahl der Versuche**
- Solange die ursprünglichen Quellen und das fertige PDF vorliegen und die TeX-Umgebung des Servers unverändert ist, sind **höchstens 8 Versuche** einschließlich des ersten möglich. Wiederholungen verlängern die Aufbewahrung der Dateien nicht.
- Besteht das Problem fort, prüfen Sie die Diagnose auf der Ergebnisseite oder in `.render/svg/errors.json`.
- Wenn sich die TeX-Umgebung ändert (`SVG_RUNTIME_CHANGED`), erzeugen Sie PDF und SVG in einem neuen Auftrag im Web. Das bisherige PDF bleibt verfügbar. Fehlt die Option, [starten Sie die Umwandlung aus dem Originaldokument oder einer gespeicherten Revision neu](/de/docs/web/#以前の文書や結果を開く).

Siehe auch [Herunterladen und Wiederholen mit der HTTP-API](/de/docs/api/#pdfの先行公開とsvgの再試行) und die [Spezifikation zur Ausgabeverarbeitung](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
