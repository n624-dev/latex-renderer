---
slug: troubleshooting
category: Fehlerbehebung und Sicherheit
title: Fehlerbehebung
description: Finden Sie die Ursache von Problemen bei Anmeldung, Installation, Umwandlung und Download.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "ff5b82971f12"
translatedFrom: "ff0af188ed88"
---

## Erste Prüfungen {#確認する順序}

1. **Prüfen Sie den [Dienststatus](/status/)** auf allgemeine Störungen oder Wartungsarbeiten.
2. **Prüfen Sie den vorhandenen Auftrag.** Haben Sie die Umwandlung bereits gestartet, öffnen Sie denselben Auftrag im **Verlauf** oder führen Sie `n624-latex jobs get <jobId>` in der CLI aus.
3. **Lesen Sie Diagnose und Protokoll.** Öffnen Sie im Web die Diagnose der Ergebnisseite. In der CLI finden Sie sie in `.render/errors.json` und im ausführlichen Protokoll `.render/compile.log`. Bei Fehlern in generierten Dateien korrigieren Sie die in der Diagnose genannte Quelldatei.

Öffnen Sie [Benachrichtigungen](/admin/notifications/) im Verwaltungsmenü für offene Probleme und den Verlauf. Die Zahl gibt an, wie viele offene Meldungen ungelesen sind. Folgen Sie dem Link in der Meldung, um die Ursache zu prüfen. Wenn Sie sie für alle als gelesen markieren, bleibt das Problem offen.

Nur Eigentümer sehen Schrifthinweise. Vorübergehende Ausfälle der letzten 24 Stunden werden getrennt von bestätigten Schäden angezeigt. Lizenz- und Sicherheitsmeldungen erfordern eine Prüfung. Schäden und Kompatibilitätsänderungen erfordern eine erfolgreiche Nachprüfung. Bei automatischen Fehlern ist ein erfolgreicher neuer Versuch oder ein gezielter Eingriff nötig.

Administratoren können `n624-latex admin notifications list` ausführen oder im Menü `n624-latex admin` den Eintrag `notifications` wählen. `--all` zeigt auch den Verlauf. `n624-latex admin notifications get ID` zeigt Details. `n624-latex admin notifications seen ID --yes` markiert die Meldung für alle als gelesen. Nach Behebung schließt sie sich automatisch. Nur Eigentümer sehen Meldungen zu Sicherungen.

[Benachrichtigungsversand](/de/docs/server-setup/#notification-delivery) — Der Server meldet Beginn und Ende einer Störung und versucht den Versand bis zu fünfmal. Inhaber können Fehler und Warteschlange prüfen, die Einstellungen korrigieren und einen Test senden.

## Häufige Probleme {#代表的な問題}

### Installation und Anmeldung {#インストール-ログイン}

- **`n624-latex` wird nicht gefunden.**
  Öffnen Sie ein neues Terminal oder PowerShell-Fenster. Besteht das Problem fort, prüfen Sie den [PATH unter Linux oder macOS](/de/docs/client/#linux-macos) oder die [Installationsanleitung für Windows](/de/docs/windows/#インストール).
- **Anmeldung bei der Webanwendung nicht möglich.**
  Verwenden Sie das registrierte Konto und das vorgegebene Verfahren (Passwort, OIDC oder Cloudflare Access). Bleibt die Verbindung aus ChatGPT oder Claude hängen, siehe [Remote-MCP-Verbindung prüfen](/de/docs/mcp/#chatgptなどの接続を確認する).
- **Die CLI gibt `401` oder `403` zurück.**
  Prüfen Sie den hinterlegten Schlüssel mit `n624-latex auth status`. Lassen Sie die Administration prüfen, ob er aktiv ist und die Berechtigungen `render:create` und `render:read:own` hat. [Hinterlegen Sie den Schlüssel bei Bedarf erneut](/de/docs/cli/#認証). Prüfen Sie bei einem eigenen Server auch die [Server-URL (`LATEX_RENDER_BASE_URL`)](/de/docs/cli/#接続先サーバー).

### Hochladen und Umwandeln {#アップロード-変換}

- **Das Hauptdokument wird im ZIP nicht gefunden.**
  Standard ist `main.tex` im Stammverzeichnis. Prüfen Sie, ob der übergeordnete Ordner mitgepackt wurde, oder geben Sie den relativen Pfad des Dokuments an. Siehe [ZIP vorbereiten](/de/docs/projects/#構成).
- **Dateigröße oder Erweiterung wird abgewiesen.**
  Entfernen Sie unnötige generierte oder nicht unterstützte Dateien oder konfigurieren Sie `.latexrenderignore`. Prüfen Sie die [unterstützten Dateien und Grenzen](/de/docs/projects/#制限).
- **Die Umwandlung bleibt in der Warteschlange oder die Verbindung bricht ab.**
  Der Server kann weiterarbeiten. Öffnen Sie dieselbe Ergebnisseite oder prüfen Sie dieselbe Auftrags-ID, bevor Sie einen neuen Auftrag erstellen.
- **Pakete oder Schriftarten fehlen oder das Zeitlimit wurde erreicht.**
  Suchen Sie verfügbare Namen in der [Render-Umgebung](/app/environment/). Prüfen Sie bei einer Zeitüberschreitung komplexe Makros, große Bilder und TikZ-Grafiken nahe der letzten Protokollstelle.

### Dateien herunterladen {#成果物の取得}

- **Ein PDF ist vorhanden, aber keine SVGs.**
  Bei **Teilerfolg** speichern Sie zuerst das PDF und wählen dann **Nur SVG erneut versuchen**. Siehe [SVG-Extraktion wiederholen](/de/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **Die PNG-Vorschau wird noch vorbereitet.**
  Warten Sie kurz oder öffnen Sie dieselbe Seite erneut. Das fertige PDF lässt sich bereits herunterladen.
- **Das Ziel ist belegt oder `OUTPUT_BUSY` erscheint.**
  Schließen Sie den Betrachter, der das Ausgabe-PDF geöffnet hat, oder warten Sie, bis der Schreibvorgang im Ordner abgeschlossen ist, und laden Sie die Datei erneut herunter.
- **Ergebnis abgelaufen oder Speicherplatz erschöpft.**
  Wandeln Sie bei abgelaufenem Ergebnis die gespeicherte Revision oder lokale Dateien erneut um. Bei erschöpftem Kontingent löschen Sie nicht mehr benötigte abgeschlossene Aufträge. Ist der Datenträger des Servers voll, informieren Sie die Administration. Nicht mehr benötigte gespeicherte Revisionen können Sie außerdem [planen und entfernen](/de/docs/cli/#revision-cleanup).

## Speicher für Render-Ausgaben auf selbst betriebenen Servern {#output-storage}

Öffnen Sie in der Weboberfläche der Verwaltung **System → Status** oder führen Sie `n624-latex admin system status --json` aus. Vergleichen Sie **Konfigurierter Ausgabemodus** mit **Aktiver Ausgabemodus** und prüfen Sie dann **Ausgabeschutz**, die beiden Grenzwerte und **Letzte Ausgabeprüfung**. Falls bekannt, steht der Grund unter **Grund für Wechsel oder Fehler**. Dieselben Angaben erscheinen in der Übersicht der Einrichtung, bei `sudo n624-latex server config status` und bei `sudo /usr/bin/n624-latex server setup --plan`.

- **Im automatischen Modus wird Überwachung angezeigt.** Das Rendern kann weiterlaufen. Der Worker stoppt Aufträge, sobald er zu große Ausgaben erkennt. Bis dahin kann der Verbrauch die Grenze überschreiten. Prüfen Sie, ob der Host nutzbare Loop-Geräte oder ein vorhandenes ext4- oder XFS-Dateisystem mit durchgesetzten Projektquotas hat. Manche LXC-Gäste bieten beides nicht. Belassen Sie Docker im rootless-Betrieb und verwenden Sie den Modus, den der Host prüfen kann.
- **Ein fest gewählter Modus zeigt Nicht verfügbar oder die letzte Prüfung schlug fehl.** Lesen Sie den Fehlergrund und die Protokolle des Ausgabe- und des Worker-Dienstes. Prüfen Sie bei vorbereitetem Speicher, ob er eingehängt und beschreibbar ist und ob der Worker und die zugeordnete Container-UID den Arbeitsbereich erreichen. Reparieren Sie den gewählten Modus oder wählen Sie in der Servereinrichtung einen anderen. Der Worker wechselt nicht selbstständig von einem fest gewählten Modus.
- **ZFS, Btrfs oder externer Speicher zeigt Teilweise oder Nur Überwachung.** Prüfen Sie die gemeldeten gemeinsamen Grenzen und ob sie für die eingestellte Ausgabemenge durchgesetzt werden. Bei zu großer Zuteilung, asynchroner Projektabrechnung in ZFS oder verborgenen Quota-Daten des Container-Hosts bleibt während des Schreibens oft nur die laufende Überwachung.
- **tmpfs warnt vor Speichermangel oder ein großes Dokument schlägt fehl.** Die Vorabprüfung addiert die tmpfs-Ausgabemenge jeweils zur Speichergrenze von TeX und zur Startschwelle und vergleicht beides mit der Speichergrenze des Hosts. Mit **Automatisch (empfohlen)** werden Render-Ausgaben nicht in tmpfs abgelegt.

Führen Sie nach dem Beheben der Host-Voraussetzungen diese Befehle als root aus. Das Hilfsprogramm stoppt vor dem Worker zunächst dessen Aktivierungs-Socket und startet danach je nach eingestelltem Modus den Worker oder den Socket.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Prüfen Sie danach erneut den aktiven Modus und das Prüfergebnis. Moduswechsel und Voraussetzungen beschreibt [Speicher für Render-Ausgaben](/de/docs/self-hosting/#output-storage).

## Ein Dienst startet wegen seiner Speichergrenze neu {#service-memory-limits}

Führen Sie `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` aus und lesen Sie das Journal des Dienstes mit `journalctl -u UNIT`. Das öffentliche MCP-Gateway schreibt in einen eigenen Journal-Namensraum. Ergänzen Sie dafür `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Der Kernel hat einen Prozess der Unit beendet. Speichermangel auf dem gesamten Host kann dies auch auslösen, wenn die Unit unter `MemoryMax` liegt.
- **Das Journal zeigt `Reached heap limit` oder `JavaScript heap out of memory`.** Node.js hatte keinen freien JavaScript-Heap mehr. Dessen Größe ist durch `MemoryHigh` begrenzt. Der Prozess beendet sich selbst, daher zeigt `Result` `core-dump` oder `signal` statt `oom-kill`.
- **Der Dienst wird langsamer, ohne neu zu starten.** Sein Speicherverbrauch bleibt über `MemoryHigh` und der Kernel fordert Speicher zurück.

Vergleichen Sie bei einem OOM-Abbruch die Änderungen in `/sys/fs/cgroup/system.slice/<unit>/memory.events` mit dem Kernelprotokoll (`journalctl -k`) zum Zeitpunkt des Neustarts. Der Zähler `oom_kill` zählt Opfer beider Arten von Speichermangel. Steigt `max`, stößt die Unit an ihre harte Grenze. Wird die Cgroup neu angelegt, können die Zähler zurückgesetzt werden.

- Steht im Protokoll `Memory cgroup out of memory`, prüfen Sie, ob die Unit selbst die begrenzte Cgroup ist. Erhöhen Sie `MemoryHigh` und `MemoryMax` nur dann per Drop-in, wenn sie ihre eigene Grenze überschritten hat und der Host genügend RAM frei hat.
- Steht dort ein globales `Out of memory`, verringern Sie die Last oder erweitern Sie den RAM. Eine höhere Grenze der Unit hilft nicht.

Prüfen Sie beim öffentlichen MCP-Gateway und beim Agenten auch, ob `GATEWAY_MAX_*` oder `RENDERER_RELAY_MAX_*` erhöht wurde. Siehe [Speichergrenzen der Dienste](/de/docs/self-hosting/#service-memory-limits).

## Aufträge warten auf Serverressourcen {#resource-wait}

Ein Auftrag, der auf Serverressourcen wartet, bleibt in der Warteschlange und startet automatisch, sobald die Bedingungen erfüllt sind. Durch das Warten allein schlägt er nicht fehl. Wenn Sie ihn nicht mehr benötigen, können Sie ihn abbrechen.

Wenn der Worker ruht und keine Aufträge warten, ist ein älterer Messwert normal. Vor der nächsten Konvertierung werden die Ressourcen erneut gemessen.

Administratoren sehen die nicht erfüllten Bedingungen, die gemessenen und erforderlichen Werte sowie den Messzeitpunkt unter **Startbedingung** auf der [Seite „System“](/admin/system/) oder in `rendering.admission` aus `n624-latex admin system status --json`. Mit diesen Befehlen untersuchen Sie den Host.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Es ist wenig RAM frei.** Beenden Sie nicht benötigte Dienste oder erweitern Sie den RAM. Übersteigt der erforderliche freie RAM den RAM des Hosts, kann kein Auftrag starten. Dann erscheint eine Warnung, und Sie sollten die Einstellung überprüfen.
- **Der Druck ist hoch.** Achten Sie mit `vmstat 5` auf Sicherungen, große Kopiervorgänge und Swap-Nutzung. Klären Sie die Ursache, bevor Sie einen Grenzwert erhöhen.
- **Eine Messung schlägt fehl.** Kann PSI nicht gelesen werden, warten Aufträge bis zu 30 Sekunden und starten dann ohne diese Prüfung. Die Seite zeigt **Kein Messwert** an.

## Hilfe anfordern {#問い合わせ}

- **Serveradministration.** Geben Sie Zeitpunkt, betroffenen Vorgang, Fehlercode und falls vorhanden die Auftrags-ID (`job_...`) an.
- **Fehler melden oder Verbesserungen vorschlagen** können Sie im [öffentlichen Issue-Tracker](https://github.com/n624-dev/latex-renderer/issues). Beschreiben Sie, was Sie getan haben, die Schritte und Bedingungen zum Nachvollziehen und gegebenenfalls den Fehlercode. Entfernen Sie vertrauliche Angaben.
- **Vertrauliche Hilfe zum offiziellen ChatGPT-Plugin** erhalten Sie per E-Mail an [contact@n624.jp](mailto:contact@n624.jp). Diese Adresse gilt auch für Datenschutzfragen und Anträge auf Löschung von Verbindungsdaten. Nennen Sie in der ersten Nachricht den Vorgang und, falls vorhanden, den Fehlercode.

API-Schlüssel, Cookies, Originaldokumente, PDFs und vollständige unbearbeitete Protokolle gehören weder in öffentliche Meldungen noch in die erste E-Mail.
