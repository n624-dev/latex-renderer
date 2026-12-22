---
slug: server-setup
category: Selbsthosting
title: Einrichtungsassistent für den Server
description: Konfigurieren Sie Anmeldung, HTTPS und Ausführungsgrenzen auf einem vorbereiteten Server im Browser oder Terminal.
navOrder: 64
updated: "2026-12-22"
since: "v1.4.0"
---

## Verfahren auswählen {#どの手順を使うか}

Für eine Neuinstallation [bereiten Sie den Server vor](/de/docs/self-hosting/#準備するもの) und öffnen den Assistenten in einem **Browser**. Bei einer bestehenden Installation können Sie mit demselben Assistenten Anmeldung und Ausführungsgrenzen ändern.

- Führen Sie `sudo /usr/bin/n624-latex server setup --plan` auf dem Server aus, um die benötigten Pakete und den freien Speicher zu prüfen. Beheben Sie gemeldete Probleme und wiederholen Sie die Prüfung.
- Bei einer bestehenden Installation mit dediziertem HTTPS oder HTTPS im LAN (Akebi) ergänzen Sie den Startbefehl um `--ingress`.
- Meldet Docker auf einem minimalen Host fehlende Kernelmodule, befolgen Sie die Hinweise und versuchen Sie es erneut. Wird beispielsweise `nf_tables` benötigt, führt eine Person mit administrativen Rechten `sudo modprobe nf_tables` aus.

## Im Browser öffnen {#ブラウザで開く}

Verbinden Sie sich per SSH mit dem unprivilegierten Bereitstellungskonto und führen Sie Folgendes aus. **Lassen Sie das Terminal bis zum Abschluss der Einrichtung geöffnet.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Prüfen Sie bei der Ersteinrichtung die Vorbereitungsschritte und geben Sie zum Fortfahren `PREPARE` ein. Warten Sie auf den Download der signierten Version, die Vorbereitung der Dienste sowie den Aufbau und die Prüfung der ersten TeX-Umgebung.
2. Suchen Sie im Terminal die einmal verwendbare URL. Sie ist **5 Minuten** gültig.
3. Öffnen Sie sie auf dem Server oder verwenden Sie eine **SSH-Portweiterleitung**, um von Ihrem Rechner auf denselben Port zuzugreifen. Wird der Port `41234` angezeigt, führen Sie Folgendes in einem zweiten lokalen Terminal aus und öffnen Sie die vom Assistenten angezeigte URL im Browser.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Geben Sie die Einrichtungs-URL nicht weiter und veröffentlichen Sie den Port weder im Internet noch über einen Reverse-Proxy.

## Konfiguration prüfen und anwenden {#プレビューから適用まで}

1. **Zugang und Anmeldeverfahren wählen.** Richten Sie bei einer Neuinstallation HTTPS und den ersten Eigentümer ein. Geben Sie Passwörter und OIDC-Clientgeheimnisse in die dafür vorgesehenen verdeckten Felder ein.
2. **Vorschau prüfen.** Kontrollieren Sie die öffentliche URL und das Anmeldeverfahren. Bereiten Sie bei einem Wechsel die Eigentümeridentität für das neue Verfahren vor, solange die bestehende Anmeldung funktioniert.
3. **Änderungen anwenden.** Warten Sie, bis die Dienste gestartet oder neu gestartet wurden.
4. **Anmelden und PDF erstellen.** [Prüfen Sie die Installation](/de/docs/self-hosting/#導入完了の確認) in einem anderen Browserfenster.

Aktivieren Sie bei einer Neuinstallation Passwörter und OIDC, registrieren Sie zuerst den Eigentümer per Passwort und ergänzen beim selben Konto die OIDC-Werte `issuer` und `subject`. Bei den Ausführungsgrenzen bezeichnet die Startschwelle den vor Auftragsbeginn benötigten freien RAM, das Laufzeitlimit den für den Container nutzbaren RAM.

## Unterbrochene Änderungen prüfen {#中断した変更を確認する}

- Bricht die Verbindung nach Beginn der Anwendung ab, prüfen Sie zuerst das Ergebnis desselben Vorgangs.
- Wurde der Assistent beendet, starten Sie ihn für dasselbe Ziel erneut und wählen im Web **Recover** oder im Terminal **`RECOVER`**. Ist ein Eigentümer bereits registriert, verwendet der Assistent den Eintrag und fährt bis zur Bestätigung fort. Diese Konfigurationswiederherstellung spielt keine frühere Datenbanksicherung ein.
- Wiederherstellungsdateien können TLS- oder OIDC-Geheimnisse enthalten. Bearbeiten Sie sie nicht manuell. Geben Sie bei Hilfeanfragen nur den angezeigten Fehlercode und die Phase an.

## Im Terminal öffnen {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Öffnen Sie eine Kategorie und wählen Sie die Einstellungen aus, die Sie ändern möchten. Mit der Eingabetaste behalten Sie einen Wert bei. Kehren Sie zur Überprüfung der Änderungen zum Menü zurück. Automatisches LAN-HTTPS finden Sie in der Kategorie für Netzwerk und HTTPS.

### Nicht interaktive Einrichtung {#non-interactive-server-settings}

Verwenden Sie die Befehle für die Ersteinrichtung mit eigenem HTTPS oder Cloudflare und für Änderungen an Anmeldung, Veröffentlichung, Grenzwerten und Leerlauf. Prüfen Sie das Schema sowie Änderungen und Auswirkungen in der Vorschau. Setzen Sie `approval` auf die zurückgegebene ID und wiederholen Sie dieselbe Änderung.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --set runtime.maxQueueLength=70
sudo n624-latex server config apply --approval "$approval" --set runtime.maxQueueLength=70
```

Die Ausgabe erfolgt als JSON. Die Exitcodes sind 0 für Erfolg, 2 für ungültige Eingaben oder Freigabe, 3 für Authentifizierung oder Berechtigung, 4 für einen Fehler und 5 für erforderliche Wiederherstellung. Prüfen Sie nach einer Unterbrechung `server config status` und nutzen Sie bei Bedarf `server config recover`. Bereiten Sie den Eigentümer vor einem Anmeldewechsel mit `server auth prepare-owner` vor. Geben Sie Geheimnisse über die Standardeingabe oder private Dateien ein. [Ersteinrichtung, private Eingaben und JSON-Referenz](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Aufbewahrung von Render-Ergebnissen und Quellen {#render-retention-controls}

Unter [System in der Administration](/admin/system/) können Sie die geltenden Einstellungen und eine Vorschau der Änderungen einsehen. Auf der Kommandozeile geht das mit `n624-latex admin system config preview <key> [value]`. Stellen Sie die Aufbewahrung für einmalige Ergebnisse, Projektergebnisse und einmalige Quellen getrennt ein. Neue Aufträge übernehmen die Einstellungen bei der Annahme. Auch Entwurfsvorschauen speichern die Einstellungen bei der Annahme. Die Änderungsvorschau in der Administration meldet 0 betroffene bestehende Einträge, einschließlich Entwurfsvorschauen und Auftragsverlauf. Für ältere Einträge ohne gespeicherten Wert verwendet die Bereinigung den Standardwert des Hosts. Siehe [Aufbewahrung und Schutz laufender Downloads](/de/docs/api/#render-retention).

### Ältere Versionen und manuelle Installationen {#旧版-手動配置の場合}

> [!DETAILS] server-setup.mjs direkt ausführen
>
> Haben Sie den Server ohne APT mit eigenem Dienstkonto, Node.js und Rootless Docker vorbereitet und eine geprüfte Version in `/opt/latex-renderer/current` abgelegt, können Sie `server-setup.mjs` direkt aufrufen. Zum Vorbereiten eines neuen Hosts siehe [Manuelle Installation](/de/docs/self-hosting/#現在の提供状況).
>
> | Aufgabe                                       | Startargument | Voraussetzungen                                                                                              |
> | --------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
> | Bestehende Anmeldung oder Grenzen ändern      | `--existing`  | Eigentümer registriert, Dienste betriebsbereit                                                               |
> | Einrichten und ersten Eigentümer registrieren | `--initial`   | Distribution und Umgebung vorbereitet, keine Betriebskonfiguration oder bestehende Datenbank                 |
> | Verwaltetes dediziertes HTTPS ändern          | `--ingress`   | Dediziertes HTTPS im Standalone-Profil. Der Wechsel von gemeinsam genutztem Nginx ist ein separater Vorgang. |
>
> - **Terminaloberfläche**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Browseroberfläche**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Siehe [Spezifikation für Eingaben und Wiederherstellung des Assistenten](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).
