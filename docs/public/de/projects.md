---
slug: projects
category: Projekte
title: TeX- und ZIP-Dateien vorbereiten
description: Wählen Sie die zu sendenden Dateien, prüfen Sie die Grenzen und richten Sie Vorlagen und Literaturverzeichnisse für jeden Satzmotor ein.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "f14f873f1451"
translatedFrom: "e33ba17897df"
---

## Projektstruktur {#構成}

- **Dokument aus einer Datei.** Laden Sie die `.tex` direkt in der Webanwendung hoch oder führen Sie `n624-latex main.tex` in der CLI aus.
- **Dokument mit Bildern, Literaturdatenbank oder mehreren Quelldateien.** Behalten Sie die relativen Pfade bei. In der Webanwendung wählen Sie die Dateien zusammen oder einen ganzen Ordner aus. Sie können auch alles in **eine ZIP-Datei** packen. In der CLI können Sie direkt einen Ordner angeben.
- **ZIP erstellen.** Wählen Sie zum Komprimieren den Ordnerinhalt wie `main.tex` und `images/` aus. Packen Sie den übergeordneten Ordner mit ein, müssen Sie beim Umwandeln einen Einstiegspfad wie `project/main.tex` angeben.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Einstiegspunkt und relative Pfade**
Standardmäßig ist `main.tex` im Projektstamm das Hauptdokument. Auch bei einer `.tex` in einem Unterordner, etwa `docs/main.tex`, **bleibt der Projektstamm das Arbeitsverzeichnis der Kompilierung**. Möchten Sie aus `docs/main.tex` die Datei `body.tex` im selben Ordner einbinden, schreiben Sie `\input{docs/body.tex}`. Bei `\input{body.tex}` sucht der Compiler `body.tex` im Projektstamm.

## Japanisches Minimalbeispiel {#日本語の最小例}

Der Standard-Satzmotor ist **LuaLaTeX**. Speichern Sie für ein japanisches Testdokument den folgenden Inhalt als `main.tex` in UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

In der [Render-Umgebung](/app/environment/) können Sie verfügbare Pakete und Schriftarten suchen. Die Liste entsteht bei der Bereitstellung aus dem Servercontainer und wird auch für Suchanfragen über Remote MCP verwendet. Fehlt ein Paket, senden Sie der Administration die zugehörige Meldung aus `compile.log`.

- **Pakete und Klassen** — `\documentclass{article}`, `\usepackage{tikz}`
- **Schriftarten** — `Harano Aji`

## Vorlagen und Literaturverzeichnisse nach Satzmotor {#エンジン別のテンプレートと書誌}

Beginnen Sie mit `main.tex` in UTF-8. Für ein leeres Dokument bietet der Editor die Vorlagen `article` und `report` an. Wenn Sie pLaTeX oder upLaTeX wählen, steht auch die japanische Vorlage `jsarticle` zur Verfügung. Die oben gezeigte LuaLaTeX-Klasse `ltjsarticle` benötigt eine Umgebung mit der japanischen Sammlung.

| Satzmotor | Beispiel für die Dokumentklasse | Beispiel für die Schrifteinrichtung | Klassisches BibTeX-Literaturverzeichnis | Biber-Literaturverzeichnis mit `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` oder `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Schriftzuordnungen der japanischen Laufzeitumgebung | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Schriftzuordnungen der japanischen Laufzeitumgebung | pBibTeX, `jplain` | Biber |

pLaTeX und upLaTeX benötigen die japanische Sammlung. `fontspec` funktioniert mit LuaLaTeX und XeLaTeX. Die Beispiele in der Tabelle werden in UTF-8 geprüft. Wenn Sie Dateien in Shift_JIS oder EUC-JP im Editor bearbeiten möchten, lesen Sie, [wie Sie eine UTF-8-Kopie vorbereiten](/de/docs/web/#ブラウザーで文書を編集する).

Das Dokument legt fest, wie das Literaturverzeichnis verarbeitet wird. Ein klassisches Literaturverzeichnis verwendet `\bibliographystyle{plain}` (in den japanischen Beispielen `jplain`) und `\bibliography{references}`. Für Biber setzen Sie `\usepackage[backend=biber]{biblatex}` und `\addbibresource{references.bib}` in die Präambel und `\printbibliography` in den Text. In beiden Fällen brauchen Sie `\cite{sample}` und eine `.bib`-Datei mit dem passenden Eintrag. Die Kombinationen in der Tabelle sind die repräsentativen Beispiele, bei denen die CI des Renderer-Images aufgelöste Zitate und Literaturverzeichnisse prüft.

## Gespeicherte Projekte und Revisionen {#保存projectと改訂}

Prüfen Sie vor der erneuten Konvertierung im Revisionsmenü die gespeicherten Dateinamen, Versionen und IDs der Schriftarten. Klappen Sie die zusätzlichen Schriftarten im Konvertierungsverlauf oder in der Schriftprüfung auf. Ist derselbe Eintrag zugänglich, sehen Sie auch Familie und Stil. Unbestätigte Versionen werden nicht durch aktuelle ersetzt.

In der Webanwendung (`/app/`) umgewandelte Dokumente werden in Projekten gespeichert.

- **Automatische Revisionen.** Jede neue Kombination aus Inhalt, Hauptdokument, Satzmotor und Ausgabeformaten wird als Projektrevision gespeichert. Frühere Revisionen bleiben im Verlauf. Auch eine andere Schriftauswahl oder ein anderes Autorenprofil erzeugt eine neue Revision.
- **Frühere Revision umwandeln.** Klicken Sie auf **Erneut umwandeln**, um das gespeicherte Dokument und den gespeicherten Satzmotor zu verwenden. Ändern Sie hier die Ausgabeformate, erscheint das Ergebnis im Umwandlungsverlauf derselben Revision.
- **Freigabe und Löschung.** Webanwendung, CLI, HTTP-API und MCP teilen die Projekte und Revisionen eines Benutzers. Das Löschen eines Projekts blendet seinen Eintrag aus. Vorhandene Eingaben und Ausgaben werden gemäß der Aufbewahrungsfrist bereinigt. Für eine sofortige vollständige Löschung wenden Sie sich an die Administration. Von aktiven Revisionen referenzierte Quellen zählen zum Benutzerkontingent. Siehe [Gemeinsame Nutzung und Aufbewahrung](/de/docs/reference/#保存プロジェクトの共有-保持). Nach dem Löschen sind die Quell-ZIPs der Versionen nicht mehr verfügbar. Benötigte ZIPs vorher speichern.

Im Revisionsmenü (…) finden Sie Konvertierungen und wählen die Endfassung. Beim Löschen des Projekts geht der Entwurf verloren. Die ZIP der neuesten Revision enthält keine ungespeicherten Änderungen.

**[Speicher und Revisionen verwalten](/app/storage/)**

Bei Bedarf ein Projekt wählen und alte Revisionen löschen. Revisionen verschwinden sofort und endgültig. Speicher wird nach Ablauf der Fristen und des Sicherungsschutzes frei.

### Aufbewahrung der Ergebnisse ändern {#project-output-retention}

**Ungeschützte Ergebnisse löschen** — Bestätigen Sie innerhalb von 15 Minuten. Nur die auf dieser Seite zum Löschen markierten Ergebnisse sind sofort nicht mehr verfügbar. Die Bereinigung kann später Speicherplatz freigeben. Jede Seite zeigt, bis wann Sie die Änderungen anwenden können. Die Aufbewahrungsfrist jedes Ergebnisses wird separat angezeigt.

Mit **Nächste Seite ohne Löschen** bleibt diese Seite unverändert. Die Schaltfläche zum Löschen zeigt nur die Anzahl der zu löschenden Ergebnisse auf dieser Seite. Nach der Bestätigung sehen Sie, wie viele gelöscht wurden. Gibt es eine weitere Seite, wählen Sie **Übrige Löschkandidaten prüfen**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` legt die Dauer für neue Aufträge fest. `inherit` stellt den aktuellen Standard wieder her. Prüfen Sie bei `target` zuerst `plan.job`. Eine kürzere Frist kann den Auftrag sofort ablaufen lassen.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Der Modus gilt für neue Aufträge. Bestehender Schutz bleibt bis zur Freigabe erhalten. Die Endfassung bleibt in jedem Modus. Fehler und Teilerfolge ersetzen den letzten Erfolg nicht. Nur aufbewahrte Ergebnisse kommen ins Backup. Protokolle und Vorschauen laufen getrennt ab.

- `timed` — Befristet
- `final` — Nur Endfassung (Standard)
- `latest` — Von den erfolgreichen Aufträgen unter derselben Regel bleibt der zuletzt angenommene erhalten. Endet ein älterer Auftrag später, gilt seine ursprüngliche Frist. `immediate=true` — Bei einem neueren Erfolg wird das vorige Ergebnis zur Löschung vorgemerkt, außer bei einer Endfassung oder einer PDF-Prüfung.
- `all` — Alle Erfolge
- `individual` — Aktivieren Sie vor `pin` den Modus `individual`. `release` funktioniert in jedem Modus.

Wenn die Administration die langfristige Aufbewahrung neuer Ergebnisse sperrt, bleibt der aktuelle Modus sichtbar. Sie können zu `timed` oder `final` wechseln und bestehende Aufbewahrungen aufheben.

Ist unbefristetes Speichern für den Server oder das Konto gesperrt, laufen Ergebnisse neuer Projekte unabhängig von der Voreinstellung ab. Bereits unbefristet gespeicherte Ergebnisse bleiben erhalten.

Auswirkungen prüfen und erklären. Erst nach Bestätigung mit `planHash` wiederholen. Bei Freigabe können Ergebnisse sofort ablaufen. `release-all` hebt alle zusätzlichen Schutzregeln auf. Die Endfassung bleibt geschützt.

`{"change":"release-all"}` — Prüfen Sie vor dem Löschen des Projekts die Summen aller Seiten in `plan.releaseAll`. Sie sehen die Aufträge (`count`), die Bytes (`bytes`) und die sofort ablaufenden Aufträge (`expireNow`). Der Modus bleibt gleich. Bei Änderungen rufen Sie die Vorschau erneut auf.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Endfassung eines Projekts {#project-final-version}

Der Projektinhaber kann einen abgeschlossenen Auftrag einer bestimmten gespeicherten Revision als Endfassung markieren. Dazu muss seine veröffentlichte PDF-Datei noch verfügbar sein. Solange der Auftrag ausgewählt ist, bleiben die PDF-Datei und veröffentlichte SVG-Ausgaben ohne Ablauffrist erhalten. Separate Speicherungen bleiben beim Wechsel der Endfassung bestehen. Heben Sie beide Schutzarten vor dem Löschen eines Auftrags oder Projekts oder einem erneuten SVG-Versuch auf.

Wählen Sie auf der Projektseite der Web-App im Umwandlungsverlauf **Als Endfassung festlegen** oder zum Entfernen **Endfassung aufheben**. Ohne weiteren Schutz gilt die ursprüngliche Frist. Abgelaufene Dateien können sofort gelöscht werden. In MCP lesen Sie die Auswahl mit `get_project_final_version` und ändern sie mit `update_project_final_version`. Änderungen über direktes Remote MCP und öffentliches MCP erfordern `mcp:delete`. Ein KI-Client muss die Folgen erklären und Ihre Bestätigung einholen, bevor er die Auswahl ersetzt oder aufhebt.

Lesen Sie mit [`projects final`](/de/docs/cli/#project-final-version) den aktuellen Wert von `selectionRevision`. Übergeben Sie diesen Wert beim Ändern an `projects mark-final` und beim Aufheben an [`projects unmark-final`](/de/docs/cli/#project-final-version). Nur wenn die Auswahl noch nie geändert wurde, können Sie das Token beim Markieren weglassen.

Dem Projektinhaber stehen auch `GET` und `PATCH` zur Verfügung: mit API-Schlüssel unter `/api/v1/projects/{projectId}/final-version` oder mit Browsersitzung unter `/app/api/v1/projects/{id}/final-version`. Der API-Schlüssel benötigt zum Lesen `render:project:state:read` und zum Ändern `render:project:state:write`. Bei PATCH über die Browsersitzung verlangt die Webanwendung ihre eigene Origin im Header `Origin` und das CSRF-Token im Header `X-CSRF-Token`. Senden Sie bei PATCH den gelesenen Wert als `expectedSelectionRevision` (`null`, wenn noch nie eine Endfassung ausgewählt wurde) und die IDs als `target` mit `revisionId` und `jobId`. Zum Aufheben setzen Sie `target` auf `null`. Lesen Sie nach `409 FINAL_VERSION_CHANGED` die aktuelle Auswahl erneut.

### Zugriff auf Aufträge in gemeinsam genutzten Projekten {#共有-project-の-job-アクセス}

Die Tabelle gilt für reguläre Aufträge einer gespeicherten Revision. Der Projektinhaber sieht im Verlauf die Aufträge aus allen vier Zugriffswegen. Im Verlauf von MCP und HTTP kennzeichnet `detailAccess: "different_connection"` einen Auftrag, dessen Details über die aktuelle Verbindung nicht abrufbar sind. Aufträge und Projekte anderer Benutzer sind nicht zugänglich. Auch bei `available` gelten die erforderliche Berechtigung und der für die Aktion zulässige Auftragsstatus.

| Zugriffsweg | Revisionsverlauf            | Auftragsstatus                                                                                                             | Ausgabedateien                      | Aktionen für bestehende Aufträge                                                                                                                                                                 |
| ----------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web         | Angemeldeter Projektinhaber | Alle eigenen Aufträge des Benutzers                                                                                        | Alle eigenen Aufträge des Benutzers | Eigene Aufträge können abgebrochen oder gelöscht werden. Eine Wiederholung erfordert die aktiven Zugangsdaten zum Rendern des Auftrags, gegebenenfalls die interne Remote-MCP-Identität.         |
| Remote MCP  | `mcp:read`                  | `mcp:read` und das dedizierte Remote-MCP-Dienstkonto des Benutzers                                                         | Wie beim Status                     | Dasselbe Dienstkonto mit `mcp:cancel` zum Abbrechen, `mcp:delete` zum Löschen oder `mcp:render` zum Wiederholen.                                                                                 |
| Local MCP   | `render:read:own`           | Auftragstoken, das mit einem Schlüssel aus derselben Rotationskette wie der ursprüngliche Auftragsschlüssel erneuert wurde | Wie beim Status                     | Dieselbe Rotationskette. Abbruch und Löschung erfordern ein erneuertes Auftragstoken, eine Wiederholung erfordert `render:create`.                                                               |
| HTTP-API    | `render:read:own`           | Gültiges Token für den betreffenden Auftrag                                                                                | Wie beim Status                     | Abbruch und Löschung erfordern ein gültiges Auftragstoken. Eine Wiederholung erfordert `render:create` und einen Schlüssel aus derselben Rotationskette wie der ursprüngliche Auftragsschlüssel. |

Zum Abbrechen oder Löschen mit einem erneuerten Ticket braucht der Schlüssel auch `render:create`.

Für die Erneuerung des Tokens über HTTP sind `render:read:own` und ein Schlüssel aus der Rotationskette des ursprünglichen Auftragsschlüssels erforderlich. Beim Erstellen eines Auftrags kann mit `render:create` ein Token ausgestellt werden. Bei einer regulären API-Schlüsselrotation nach Einführung der Rotationserfassung übernimmt der aktive Nachfolgeschlüssel den Zugriff im Rahmen seiner Berechtigungen. Der alte Schlüssel und seine Token werden ungültig. Unabhängig ausgestellte Schlüssel desselben Dienstkontos können mit Leseberechtigung den gemeinsamen Verlauf einsehen und mit Erstellungsberechtigung neue Aufträge aus gemeinsamen Revisionen erstellen. Aktionen für bestehende Aufträge bleiben der ursprünglichen Rotationskette vorbehalten. Ein Widerruf allein überträgt keinen Zugriff. Bei Rotationen vor Einführung der Erfassung werden ebenfalls keine Rechte vererbt.

Auftragsstatus und Aufbewahrungsfrist der Ausgabedateien gelten weiterhin. Für Entwurfsvorschauen gelten eigene Leseregeln.

### Im Browser bearbeiten {#ブラウザーで編集する}

Öffnen Sie ein gespeichertes Projekt und wählen Sie **TeX bearbeiten**. Änderungen werden im Entwurf gespeichert. Nach einer Schreibpause beginnt die Kompilierung. Bei Erfolg wird das PDF aktualisiert. Scheitert die Vorschau, können Sie das letzte verfügbare PDF und die zugehörige Entwurfsversion einsehen.

Neue Projekte beginnen mit einer leeren `main.tex`. Solange das Hauptdokument leer ist, können Sie mit einer Vorlage beginnen. Mit **Ab dieser Revision bearbeiten** setzen Sie eine gespeicherte Fassung fort. Gibt es bereits einen Entwurf, bestätigen Sie vorab dessen Ersetzung.

Zum Kompilieren auf Anforderung deaktivieren Sie **Automatisch kompilieren** und klicken auf **Kompilieren**. Wählen Sie **⋯** → **Version speichern** → **Ausgaben der gespeicherten Version** und klicken Sie auf **Version speichern**, um Entwurf und Einstellungen zu behalten. Benötigen Sie SVG, öffnen Sie die gespeicherte Revision und klicken auf **Erneut umwandeln**.
Der Editor zeigt beim Arbeiten den Kompilierungsstatus und die Vorschau an.

## Vom Hochladen ausgeschlossene Dateien {#送信から除外されるもの}

- **Automatische Ausschlüsse.** Die CLI überspringt `.git`, `node_modules`, `.n624-latex.json`, `.render` und LaTeX-Hilfsdateien wie `.aux`. Symbolische Links werden abgewiesen.
- **Nicht unterstützte Dateien.** Enthält ein zu sendender Ordner nicht unterstützte Erweiterungen, zeigt die CLI den Pfad an und bricht ab. Um eine Datei wie `README.md` im Projekt zu behalten, aber vom Hochladen auszunehmen, ergänzen Sie `.latexrenderignore` im Projektstamm um eine Zeile mit `README.md`. Der Server prüft dieselben Regeln für die Erweiterungen im ZIP.
- **Zulässige Erweiterungen** (Groß- und Kleinschreibung ist unerheblich)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst` sind BibTeX-Literaturstile und können in Unterordnern liegen. Hat ein eigener Stil eine nicht aufgeführte Erweiterung, fragen Sie die Administration, bevor Sie sie ändern.

## Grenzen {#制限}

- **Dateianzahl.** Höchstens 500.
- Ein Pfad darf einschließlich Datei 10 Teile haben. Je Name gelten höchstens 200 Zeichen und 255 UTF-8-Bytes. Benennen Sie Pfade um, die sich nur in Großschreibung oder Unicode-Normalisierung unterscheiden.
- **Standardgrößen.** 20 MiB für das ZIP, 100 MiB insgesamt nach dem Entpacken und 20 MiB pro Datei.
- **Einstiegspunkt.** Relativer Pfad zu einer `.tex` innerhalb der Quellen. Standard ist `main.tex` im Projektstamm.
- **Sicherheit.** Shell-Zugriff aus TeX (einschließlich `\write18`), externe Befehle und externe Netzwerkverbindungen sind deaktiviert. Paketfunktionen, die externe Programme starten, sind nicht verfügbar.
- **Ressourcen.** Die Administration legt Zeitgrenzen, Speicherplatz pro Benutzer und Aufbewahrung der Ergebnisse fest.
