---
slug: web
category: Webanwendung
title: Dokumente im Browser umwandeln
description: Erstellen Sie aus einer TeX- oder ZIP-Datei ein PDF und rufen Sie frühere Ergebnisse ab.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "d51ac5094b6e"
translatedFrom: "7088d0fc72bc"
---

## Ein PDF im Browser erstellen {#ブラウザでpdfへ変換}

**Notstopp** — Neue Anfragen, Ansichten und Downloads sind gesperrt. Übertragungen stoppen. Laufende Aufträge kehren in die Warteschlange zurück, bis ein Administrator den Stopp aufhebt. Auch bei einem kurzen Stopp kommen Vorschauen, PDF-Prüfungen und Dokumenttests zurück in die Warteschlange.

1. Öffnen Sie die [Webanwendung](/app/) und melden Sie sich mit dem von der Administration angegebenen Verfahren an.
2. Wählen Sie die Dateien aus oder ziehen Sie sie auf die Seite.
   - Besteht das Dokument aus einer einzigen Datei, wählen Sie die `.tex` direkt aus.
   - Enthält es Bilder, Literaturdatenbanken oder mehrere `.tex` (etwa über `\input`), wählen Sie alle Dateien zusammen aus oder den Ordner unter **Projektordner**. Beides können Sie auch auf die Seite ziehen oder als eine `.zip` auswählen. Siehe [Unterstützte Dateien und ZIP-Struktur](/de/docs/projects/).
   - Wählen Sie nur `.tex`-Dateien aus, legen Sie fest, ob jede als eigenständiges Dokument oder alle zusammen als ein Dokument umgewandelt werden. Ist `main.tex` darunter, ist die gemeinsame Umwandlung vorausgewählt.
   - Ausgeblendete Dateien und nicht unterstützte Dateitypen in einem Ordner werden nicht gesendet. Die Seite führt sie vor der Umwandlung auf.
3. Eine `main.tex` auf der obersten Ebene ist das Hauptdokument (der Einstiegspunkt). Fehlt sie und gibt es mehrere `.tex`, wählen Sie das Hauptdokument aus.
   - Vor dem Hochladen prüft der Browser, ob Dateien fehlen. Bei einer fehlenden Datei zeigt er an, in welcher Datei und Zeile auf sie verwiesen wird. Mit **Datei hinzufügen** legen Sie sie unter dem erwarteten Pfad ab. Sie können auch ohne sie konvertieren. Durch Makros erzeugte Dateinamen können der Prüfung entgehen.
4. Klicken Sie auf **In PDF umwandeln**. Nach Abschluss erscheinen das PDF und die Seitenvorschauen auf der Ergebnisseite.

Wählen Sie einen Ordner oder eine ZIP-Datei und dann **Ohne Konvertierung hochladen**. So speichern Sie eine temporäre Source ohne Projekt oder Auftrag. Der Verlauf lässt sich nach Status filtern.

Aufträge mit unbekanntem Status zählen zum Limit von drei Aufträgen. Wenn Dokumente warten, wählen Sie nach dem Wiederverbinden **Erneut senden**. Der Browser prüft den Status angenommener Aufträge weiter.

Wenn Sie auf dem Smartphone mehrere Dokumente einzeln konvertieren, öffnen Sie in der Zeile der fehlgeschlagenen Konvertierung **Weitere Aktionen** und wählen Sie **Korrigierte Dateien wählen**.

Um einen anderen Satzmotor als LuaLaTeX zu verwenden, wählen Sie ihn unter **Ziel und Ausgabeoptionen → Engine**. Die [Render-Umgebung](/app/environment/) zeigt verfügbare Motoren und die Prüfergebnisse für PDF und SVG. pLaTeX und upLaTeX erfordern die japanische Sammlung auf dem Server.

**Schriften prüfen** Öffnen Sie die hochgeladene Quelle oder das Menü einer gespeicherten Revision. Die Prüfung verwendet die gewählte Engine und Schriftauswahl. Sie lädt keine Schriften herunter und ersetzt keine. Speichern Sie Änderungen als neue Revision. **Beispieltext (optional)** Bis zu 32 Zeichen. Manche Zeichen wie Emojis zählen doppelt. Die Registrierung allein bestätigt weder das Laden noch die Formung der Zeichen oder die Einbettung ins PDF. Prüfen Sie Protokoll und PDF.

**[Schriftarten](/app/fonts/)** Prüfen Sie den Speicherverbrauch. Wählen Sie einen Namen, um Schnitte, Aufnahmedatum und Lizenz zu sehen. Prüfen Sie vor der Freigabe für jeden Schnitt die Einschränkungen für das Einbetten.

Öffnen Sie in der [Schriftverwaltung](/admin/fonts/) eine Zeile der automatischen Updates. Sie sehen den Verlauf der von Ihnen hinzugefügten freigegebenen Schrift. Ihre übrigen Updateverläufe stehen unter der Liste. Schriften, die regulären Benutzern gehören, werden nicht wöchentlich aktualisiert.

**Wenn das Löschen verschoben wurde** Der Server hat die alte Version behalten. Vor dem nächsten Löschversuch prüft er erneut, ob das Löschen sicher ist.

Wählen Sie eine erlaubte Quelle. Suchen Sie bei Google Fonts und Fontsource nach Namen. Wählen Sie bei Fontsource eine Teilmenge aus. Die neueste Version wird im Format WOFF2 verwendet. Geben Sie bei GitHub Releases `owner/repository` ein und wählen Sie eine Datei aus. Die neueste stabile Version ist vorausgewählt. Für das Hochladen von Dateien gilt eine eigene Berechtigung.

Alle Stile und verbundenen Familien werden zusammen hinzugefügt. Schriften in den Konvertierungsoptionen oder beim Speichern einer Revision im Editor auswählen. Erfordert LuaLaTeX oder XeLaTeX. Variable Schriften nur mit LuaLaTeX. Wählen Sie bis zu 16 Gruppen. Alle Schriftschnitte zusammen dürfen höchstens 64 Dateien und 64 MiB umfassen. Revision speichern, um die Schriften in der nächsten Vorschau zu verwenden. Bestehende Jobs behalten diese Version. Deaktivieren sperrt neue Konvertierungen. Verwendete Versionen lassen sich erst löschen, wenn kein Job und keine Revision mehr darauf verweist. Nach dem Löschen eines Projekts verhindern seine Versionen das Löschen der Schriftart nicht mehr.

Prüfen Sie vor der erneuten Konvertierung die Dateinamen und Versionen der festgelegten Schriften im Ergebnis oder im Verlaufsmenü. Das ursprüngliche PDF bleibt unverändert. Aktuelle Versionen ersetzen keine ungeprüften Versionen. Die Umwandlungsdetails zeigen auch Schriftfamilie und Stil an, sofern verfügbar. Die im PDF verwendeten Schriften stehen in den Erstellungsdetails.

Hochgeladene Schriften sind privat. Nur Administratoren können eigene Schriften freigeben. Andere Nutzer können das Original über TeX lesen. Geben Sie nur Schriften frei, deren Weitergabe erlaubt ist.

Prüfen Sie vor der Freigabe die Bedingungen jeder Datei. Ein angezeigtes Verbot sperrt die Aktion nicht. Die Administration muss entscheiden, ob die Freigabe zulässig ist.

## Dokumente im Browser bearbeiten {#ブラウザーで文書を編集する}

1. Öffnen Sie ein Dokument unter [Projekte](/app/projects/) und wählen Sie **TeX bearbeiten**. Ein neues Projekt beginnt mit einer leeren `main.tex`. Sie können auch eine Vorlage wählen.
2. Änderungen werden automatisch im Entwurf gespeichert. Mit **Datei anhängen** fügen Sie Bilder oder Literaturdatenbanken hinzu.
3. Aktivieren Sie **Automatisch kompilieren**, um das PDF nach einer Schreibpause zu aktualisieren. Für eine sofortige Aktualisierung klicken Sie auf **Kompilieren**.
4. Klicken Sie auf **Version speichern**, um die Quellen im Verlauf zu behalten. Mit **Ab dieser Revision bearbeiten** können Sie eine gespeicherte Fassung weiterbearbeiten. Ist bereits ein Entwurf vorhanden, müssen Sie das Ersetzen bestätigen.

Unter **⋯** im Codebereich können Sie Dateien hinzufügen. Im Menü **⋯** neben der Kompilierschaltfläche finden Sie die Einstellungen und können eine Revision speichern. Das PDF-Anzeigemenü bietet Zoom und PNG.

Schlägt die Kompilierung fehl, bleiben der Entwurf und das letzte erfolgreiche PDF erhalten. Wählen Sie einen Fehler mit Dateiname und Zeilennummer, um zur betreffenden Zeile zu springen. Auf Mobilgeräten wechseln Sie zwischen **Code**, **PDF** und **Fehler**. Lädt das PDF langsam, verwenden Sie **PNG (ressourcenschonende Vorschau)**.

Temporäre Vorschauen erscheinen nur im Editor. Möchten Sie ein PDF behalten, laden Sie es mit **PDF speichern** herunter.

Der Editor verwendet UTF-8. Öffnen Sie Shift_JIS- oder EUC-JP-Dateien in einem Texteditor mit ihrer ursprünglichen Kodierung, prüfen Sie die Darstellung und speichern Sie eine Kopie als UTF-8. Hängen Sie die Kopie unter demselben Namen an und bestätigen Sie das Ersetzen.

## Formeln und TikZ-Grafiken als SVG ausgeben {#数式や-tikz-を-svg-で取得する}

1. Öffnen Sie vor der Umwandlung **Ziel und Ausgabeoptionen** und aktivieren Sie **Formeln und TikZ auch als SVG exportieren**.
2. Sie können das PDF herunterladen, sobald es fertig ist.
3. Bei **Teilerfolg** ist das PDF fertig, die SVG-Extraktion ist jedoch fehlgeschlagen. Speichern Sie zuerst das PDF und klicken Sie bei Bedarf auf **Nur SVG erneut versuchen**.

Zunächst wird nur die PNG-Vorschau der ersten Seite erzeugt. Weitere Seiten entstehen beim Öffnen. Sie können das fertige PDF herunterladen, während Vorschauen vorbereitet werden. Siehe [PDF, PNG und SVG abrufen](/de/docs/outputs/).

## Frühere Dokumente und Ergebnisse öffnen {#以前の文書や結果を開く}

Die Uhrzeiten richten sich nach der Zeitzone Ihres Browsers. Bei einer Zeitumstellung zeigt ① oder ② neben der Uhrzeit, welche Angabe unter der Überschrift gilt.

- Im **[Verlauf](/app/history/)** sehen Sie den Fortschritt und die erzeugten Dateien. Auch nach dem Schließen des Browsers können Sie dieselbe Ergebnisseite wieder aufrufen.
- Unter **[Projekte](/app/projects/)** finden Sie gespeicherte Dokumente und Revisionen. Zum Umwandeln früherer Quellen öffnen Sie die Revision und klicken auf **Erneut umwandeln**.
- Öffnen Sie [Speicherplatz](/app/storage/) im Kontomenü. Die größten Ergebnisse stehen oben. Sie können auch die neuesten oder ältesten zuerst anzeigen und dann auswählen, welche Sie löschen möchten. Sichern Sie vorher Eingaben ohne Projekt.
- In der **[Render-Umgebung](/app/environment/)** können Sie nach LaTeX-Paketen und Schriftarten auf dem Server suchen. Bei einer Warnung zum Bestand stammen die Treffer aus einer ungeprüften Liste. Die Paketsuche kann auch Namen von Distributionen und Hilfsdateien finden.

Der Verlauf aktualisiert sich automatisch. PDF, Vorschau und Protokoll können getrennt ablaufen. Abgelaufene Konvertierungen bleiben bis zum Ende der Aufbewahrungsfrist im Verlauf. Gelöschte Einträge verschwinden sofort. Prüfen Sie bei Fehlern die Originalmeldung. Bei gespeicherten Versionen führt der Link mit Datei und Zeile zum Editor.

Öffnen Sie eine Konvertierung im Verlauf. Die Erstellungsdetails zeigen die Dauer der Schritte und kennzeichnen Dateien und Schriften aus dem Dokument. Die JSON-Datei enthält alle Einträge. Vergleichen Sie zwei PDFs desselben Projekts. Metadaten, extrahierter Text und Seitenbilder werden getrennt geprüft. Ungeprüft bedeutet keine bestätigte Übereinstimmung. Öffnen Sie abweichende Seiten in beiden Vorschauen.

Schriftnamen, Einbettung und Teilmengen im PDF werden getrennt von den pro Auftrag festgelegten registrierten Schriftversionen verglichen. Es startet keine neue Prüfung. Fehlende oder unvollständige Einträge werden übersprungen.

Eigentümer sehen Grund und Frist der Aufbewahrung in den Konvertierungs- und Projektdetails. Wählen Sie vor dem Speichern **Änderungen prüfen**. Vergleichen Sie die bisherige und die neue Frist des betroffenen Ergebnisses. Falls Ergebnisse sofort ablaufen, wird ihre Anzahl angezeigt.

Öffnen Sie für neue Konvertierungen das Projekt oder für ein einzelnes ungeschütztes Ergebnis dessen Details. Geben Sie unter **Aufbewahrung (Stunden)** eine ganze Zahl im erlaubten Bereich ein oder wählen Sie **Dauer übernehmen**. Einzelne Ergebnisse übernehmen die Projektdauer. Endfassungen und separat aufbewahrte Ergebnisse lassen sich in der Speicherübersicht nicht löschen.

Nach Ablauf des Ergebnisses können Sie die Konvertierung im Verlauf wiederholen, wenn die ursprüngliche Eingabe und der Auftrag noch verfügbar sind und Sie weiterhin zur Konvertierung berechtigt sind.

## Quelle herunterladen {#source-downloads}

**Speicherplatz → Eingabedateien** — Suchen Sie nach einem Teil des Dateipfads, Projektname oder ID und Erstellungsdatum (Zeitzone des Geräts). Die Filter lassen sich kombinieren. Die Suche umfasst auch mit Projekten verknüpfte Eingaben, die separat heruntergeladen werden können.

Jede Seite zeigt, wie viele Quellen die Dateinamensuche wegen fehlender Dateilisten übersprungen hat.

Melden Sie sich als Eigentümer der Quelle an. Öffnen Sie die Quelldetails im Ergebnis eines einmaligen Auftrags oder rufen Sie `/app/sources/<sourceId>/` mit einer bekannten Quellen-ID auf. Die Seite zeigt, ob die Quelle verfügbar ist. Solange sie zum Download berechtigt und noch gespeichert ist, können Sie das Original-ZIP oder eine einzelne Datei herunterladen.

Die Quelldetails zeigen Ihre Konvertierungen dieser Quelle mit der neuesten zuerst. Quelle und Ergebnisse haben eigene Ablauffristen. Wählen Sie nach Datum und Engine eine Konvertierung aus. Öffnen Sie sie oder speichern Sie die verfügbaren PDF- und SVG-Dateien oder das gemeinsame ZIP-Archiv. Ältere Konvertierungen finden Sie auf der nächsten Seite.

**Quelle und Ergebnisse als ZIP herunterladen** im Ergebnis eines einmaligen Auftrags fasst die ursprüngliche `source.zip` und die verfügbaren Ausgaben in einem ZIP zusammen. Das Quell-ZIP einer gespeicherten Revision laden Sie auf der Projektseite herunter.

Bei gespeicherten Projekten enthält das ZIP die `source.zip` der für den Auftrag verwendeten Revision.

## Öffentliche und private Informationen {#公開される情報}

- **Seiten mit Anmeldung.** Melden Sie sich bei der Webanwendung (`/app/`) an, um Ihre Dokumente und Umwandlungen im Verlauf oder auf der Ergebnisseite anzusehen. Nur Administrierende und Eigentümer haben Zugriff auf die Verwaltung (`/admin/`). Siehe [Sicherheit von Konten und Dokumenten](/de/docs/security/).
- **Öffentliche Seiten.** Bei Anmeldeproblemen helfen der [Dienststatus](/status/) und die [Fehlerbehebung](/de/docs/troubleshooting/). Die CLI steht unter [Downloads](/downloads/) bereit, die Integrationsspezifikationen finden Sie unter [Öffentliche API](/de/docs/api/).
