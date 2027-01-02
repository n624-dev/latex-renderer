---
slug: server-setup
category: Selbsthosting
title: Einrichtungsassistent für den Server
description: Konfigurieren Sie Anmeldung, HTTPS und Ausführungsgrenzen auf einem vorbereiteten Server im Browser oder Terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "9002004667a3"
translatedFrom: "8f4209d9a7de"
---

## Verfahren auswählen {#どの手順を使うか}

Für eine Neuinstallation [bereiten Sie den Server vor](/de/docs/self-hosting/#準備するもの) und öffnen den Assistenten in einem **Browser**. Bei einer bestehenden Installation können Sie mit demselben Assistenten Anmeldung und Ausführungsgrenzen ändern.

- Führen Sie `sudo /usr/bin/n624-latex server setup --plan` auf dem Server aus, um die benötigten Pakete und den freien Speicher zu prüfen. Beheben Sie gemeldete Probleme und wiederholen Sie die Prüfung.
- Die Ersteinrichtung umfasst fünf Schritte. Prüfen Sie danach den Status in der Übersicht und wenden Sie jeweils eine Gruppe von Einstellungen an. Mit `--ingress` öffnen Sie Netzwerk und HTTPS direkt. Automatische Prüfungen verlängern die Sitzung nicht. Sie endet nach 10 Minuten ohne Eingabe oder nach insgesamt 30 Minuten.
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

Standardmäßig für Access aktiviert und für OIDC deaktiviert. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Nur die geprüfte Identität wird bei Genehmigung verknüpft. Die Anfrage erfordert denselben Ursprung und erstellt keine Sitzung.

Wenn der Assistent meldet, dass er nicht ins Auditprotokoll schreiben konnte, prüfen Sie das Ergebnis des Vorgangs. Eine bereits angewendete Änderung bleibt wirksam.

Öffnen Sie auf einem bestehenden Standalone-Server **Vom Assistenten verwaltete HTTPS-Konfiguration aktualisieren** in der Browserübersicht oder im Terminalmenü. Für eine nachweislich verwaltete, dedizierte Nginx-Konfiguration können Sie Updates aus- und wieder einschalten. Eine ältere Datei ohne Verwaltungseintrag erfordert eine exakte Übereinstimmung und eine einmalige Bestätigung durch den Administrator. Bestätigen Sie nur, wenn Sie die Datei nicht selbst verwalten. Die Einstellung gilt für künftige Updates. Die aktive Nginx-Konfiguration bleibt unverändert.

[Admin Web](/admin/system/) — **HTTPS-Konfiguration verwalten**

`n624-latex admin system status --json` zeigt den Status der HTTPS-Verwaltung. Kann der Update-Dienst den aktuellen Stand nicht prüfen, erscheint `unavailable`. `managed` allein erlaubt keine automatischen Updates. Verwalten Sie eigene Proxys weiterhin separat.

- Richtlinie auf dem Server prüfen — `sudo n624-latex server config ingress-policy status --format text`
- Nach abgebrochener Einrichtung prüfen — `sudo n624-latex server config status`
- Nur bei nötiger Wiederherstellung der Einrichtung — `sudo n624-latex server config recover`

Bei ausstehendem Neuladen oder widersprüchlichen Einträgen halten Sie an und bewahren Sie die Daten zur lokalen Prüfung auf.

## Unterbrochene Änderungen prüfen {#中断した変更を確認する}

- Bricht die Verbindung nach Beginn der Anwendung ab, prüfen Sie zuerst das Ergebnis desselben Vorgangs.
- Wurde der Assistent beendet, starten Sie ihn für dasselbe Ziel erneut und wählen im Web **Recover** oder im Terminal **`RECOVER`**. Ist ein Eigentümer bereits registriert, verwendet der Assistent den Eintrag und fährt bis zur Bestätigung fort. Diese Konfigurationswiederherstellung spielt keine frühere Datenbanksicherung ein.
- Wiederherstellungsdateien können TLS- oder OIDC-Geheimnisse enthalten. Bearbeiten Sie sie nicht manuell. Geben Sie bei Hilfeanfragen nur den angezeigten Fehlercode und die Phase an.

## Im Terminal öffnen {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Öffnen Sie eine Kategorie und wählen Sie die Einstellungen aus, die Sie ändern möchten. Mit der Eingabetaste behalten Sie einen Wert bei. Kehren Sie zur Überprüfung der Änderungen zum Menü zurück. Automatisches LAN-HTTPS finden Sie in der Kategorie für Netzwerk und HTTPS.

Die Ersteinrichtung zeigt Voraussetzungen und freien Speicher. Sie können den Agenten registrieren oder diesen Schritt überspringen. Auf installierten Servern können Sie Status und Wiederherstellung nach Updates prüfen, den Agenten verwalten oder die lokale Wiederherstellung wählen. Prüfen Sie vor `APPLY` das Ziel. Der Widerruf aller externen Schlüssel deaktiviert auch Render-Schlüssel. Gründe und Ergebnisse finden Sie in `n624-latex admin` unter `tex` → `history`.

Im Terminal können Sie bei `config apply`, Änderungen am HTTPS-Relay und beim Wechseln oder Entfernen von Ticketschlüsseln `--approval` weglassen. Prüfen Sie den Plan und bestätigen Sie mit `y`. Geben Sie bei `restore apply` den genauen Sicherungsnamen ein.

Nach einer Unterbrechung wählen Sie im Wiederherstellungsmenü `RECOVER` und geben zur Bestätigung `RECOVER` ein. Das geht auch ohne Archivliste.

### Nicht interaktive Einrichtung {#non-interactive-server-settings}

Verwenden Sie die Befehle für die Ersteinrichtung mit eigenem HTTPS oder Cloudflare und für Änderungen an Anmeldung, Veröffentlichung, Grenzwerten und Leerlauf. Prüfen Sie das Schema sowie Änderungen und Auswirkungen in der Vorschau. Setzen Sie `approval` auf die zurückgegebene ID und wiederholen Sie dieselbe Änderung.

Lassen Sie bei der [Ersteinrichtung](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`) die Option `--reason` weg. Dieses Beispiel ändert das Warteschlangenlimit auf einem bestehenden Server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Standard ist JSON. Für Tabellen verwenden Sie `--format text`. Die Exitcodes sind 0 für Erfolg, 2 für ungültige Eingaben oder Freigabe, 3 für Authentifizierung oder Berechtigung, 4 für einen Fehler und 5 für erforderliche Wiederherstellung. Prüfen Sie nach einer Unterbrechung `server config status` und nutzen Sie bei Bedarf `server config recover`. Bereiten Sie den Eigentümer vor einem Anmeldewechsel mit `server auth prepare-owner` vor. Geben Sie Geheimnisse über die Standardeingabe oder private Dateien ein. [Ersteinrichtung, private Eingaben und JSON-Referenz](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Anmeldung interaktiv wiederherstellen {#interactive-auth-recovery}

Mit `server auth oidc status` prüfen Sie den OIDC-Status. Im Terminal bestätigt `server auth oidc confirm --owner-id ID` eine neue Anmeldung des Inhabers. Mit `server auth oidc discard` löschen Sie die vorherige lokale Kopie. Widerrufen Sie ein offengelegtes Geheimnis sofort beim Anbieter. Löschen Sie die gespeicherte lokale Kopie.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Verwenden Sie ein privates Root-Terminal ohne Aufzeichnung. Schalten Sie für OIDC vorab die Protokollierung von Inhalten, Abfrageparametern, Headern und Antworten am Netzrand aus. Geben Sie `POLICY` für die vorherige Anmelderichtlinie oder `RETAINED` für das bestätigte vorherige OIDC-Geheimnis ein. Die Eingabe bleibt verborgen. Vor der Freigabe bricht `Ctrl+C` ab.

**OIDC**  Öffnen Sie `/login/recovery/` auf der vertrauenswürdigen öffentlichen Website in einem privaten Fenster. Prüfen Sie HTTPS-Host und Port vor Eingabe des Einmalcodes und die Anbieteradresse vor der Anmeldung.

### Warteschlangengrenze im laufenden Betrieb ändern {#稼働中のキュー上限を変更する}

`system config` zeigt zu jeder Einstellung den wirksamen Wert, die Quelle, den Host-Standard, die Einheit und den zulässigen Bereich. Um zum Beispiel alle nicht abgeschlossenen Aufträge, wartende und laufende, auf 50 zu begrenzen, führen Sie diese Befehle aus.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Mit diesem Befehl heben Sie die Überschreibung auf und stellen den Host-Standard wieder her.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Einstellungen](/admin/settings/) → **Maximale Warteschlangenlänge** → **Bearbeiten**. Zum Aufheben wählen Sie **Host-Standardwert wiederherstellen**, geben einen Grund ein und bestätigen. Setzen und Aufheben erfordern Schreibzugriff auf die Admin-API. Nur Eigentümer dürfen eine Grenze erhöhen.

Öffnen Sie unter Verwaltung → Benutzer den Eintrag **Nutzung und Limits**. Dort sehen Sie den belegten Speicher, offene Aufträge, die Limits und ihre Herkunft. Nur Eigentümer dürfen Limits erhöhen, auch durch Zurücksetzen. Beim Senken bleiben Dateien und angenommene Aufträge erhalten. Die eigenen Limits stehen unter Speicher und in `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Bedingungen für den Start eines Renderings {#start-conditions}

Vor dem Start prüft der Worker freien RAM, Speicherdruck, Druck auf die Datenträger-E/A und freien Speicherplatz. Solange eine Bedingung nicht erfüllt ist, bleiben neue Aufträge in der Warteschlange. Sie starten automatisch, sobald alle Bedingungen erfüllt sind. Laufende Aufträge werden fortgesetzt. Die Prüfungen reservieren keinen Arbeitsspeicher und ändern nicht das Speicherlimit eines laufenden Renderings.

Druck (PSI unter Linux) ist der Anteil der letzten 10 Sekunden, in dem alle aktiven Prozesse stillstanden, weil sie auf Arbeitsspeicher oder Datenträger-E/A warteten. Die Standardgrenzwerte sind 10 % für Arbeitsspeicher und 50 % für Datenträger-E/A. Geben Sie einen Prozentwert über 0 und bis 100 ein oder `off`, um die jeweilige Prüfung auszulassen. Die Prüfung des freien RAM gilt weiterhin.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Der Schlüssel für den Speicherdruck ist `renderer_memory_psi_limit_percent`. Bei einem hohen Grenzwert oder `off` kann Arbeit starten, obwohl dem Host Arbeitsspeicher fehlt oder sein Datenspeicher überlastet ist. Das Rendern kann dann andere Dienste verlangsamen oder den Arbeitsspeicher erschöpfen. Nur ein Owner kann einen Grenzwert erhöhen oder eine Prüfung abschalten. Auf Hosts ohne PSI entfallen diese Prüfungen.

Auch geplante Backups, geplante TeX-Aktualisierungen, die automatische Image-Bereinigung und zusätzliche Bereinigungen abgelaufener Dateien prüfen diese Last vor dem Start. Ein Backup und Image-Arbeiten starten außerdem möglichst nicht gleichzeitig. Ein geplantes Backup wartet bis zu 30 Minuten. TeX-Aktualisierungen und die Image-Bereinigung warten bis zu 24 Stunden. Danach starten sie auch unter Last. Ist dann noch zu wenig Speicherplatz frei, meldet die TeX-Aktualisierung stattdessen einen Fehler. Zusätzliche Dateibereinigungen übernimmt die stündliche Bereinigung, die immer läuft. Sicherheitsaktualisierungen, Wiederherstellung, Anwendungsaktualisierungen und manuell gestartete Aufgaben warten nicht. Die [Systemseite](/admin/system/) zeigt wartende Aufgaben und die Gründe.

### Betriebszustände und Metriken {#operating-states}

Der Bereich **Betriebszustände** auf der Systemseite der Verwaltung und `health` in `n624-latex admin system status --json` zeigen die Dienste, den Worker, Docker, die Annahme neuer Aufträge und den Start von Renderings getrennt an.

- Bereitschaft ist ein normaler Stopp. Die nächste Anfrage oder der nächste Auftrag startet den Dienst.
- Solange dem Host Ressourcen fehlen, warten Renderings und starten von selbst, sobald wieder genug vorhanden ist. Das ist keine Störung, und kein Dienst muss neu gestartet werden.
- **Nicht geprüft** bedeutet, dass keine aktuellen Angaben vorliegen. Docker wird nur geprüft, wenn der Worker es verwendet.

Für ein Überwachungssystem kann der Server auch Prometheus-Metriken bereitstellen. Sie sind standardmäßig ausgeschaltet. Nach dem Einschalten können nur Administratoren dieses Hosts sie über einen lokalen Socket lesen. Über die Website oder die API sind sie nicht verfügbar. Der Server speichert keinen Verlauf und sendet nichts nach außen. Beim Anwenden der Einstellung wird der Worker neu gestartet.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Die Bedeutung der Werte, ein Beispiel für den Prometheus Node Exporter und die Grenzen beschreibt [Betriebszustände und Metriken (Englisch)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md).

### Mit Image Manager erstellen {#runtime-builder}

Standardmäßig deaktiviert. Bereiten Sie vor dem Aktivieren den Builder vor. Die aktive Runtime bleibt erhalten. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Ältere Render-Images für Vorschauen behalten {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Deaktivieren spart Speicherplatz. Fehlt das ursprüngliche Image, wird das aktuelle verwendet. Neue Vorschauen können dann anders aussehen. Gespeicherte PDFs und vorhandene Vorschauen bleiben unverändert.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Neue Aufträge bei langem Ressourcenmangel begrenzen {#shortage-limit}

Standardmäßig nimmt der Server auch bei einem Ressourcenmangel Aufträge an und lässt sie warten. Er kann stattdessen keine neuen Aufträge mehr annehmen, sobald eine festgelegte Anzahl von Minuten in Folge kein Auftrag starten konnte. Geben Sie 5 bis 1440 Minuten an. Der Standardwert `0` schaltet dies aus.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Solange die Begrenzung aktiv ist, geben neue Aufträge, neue Entwurfsvorschauen und Wiederholungen `503 RESOURCE_SHORTAGE` zurück. Angenommene Aufträge warten weiter. Sie können Aufträge weiterhin prüfen und abbrechen und Ergebnisse herunterladen. Die Begrenzung endet, wenn eine Messung zeigt, dass Arbeit starten kann, wenn die Ressourcen nicht lesbar sind oder wenn zwei Minuten lang keine Messung vorliegt. Sie wird erst nach Ablauf der gesamten Zeit wieder aktiv. Wartungsmodi sind davon unabhängig und werden durch die Begrenzung nie geändert.

Die [Seite „System“](/admin/system/) zeigt, ob die Begrenzung aktiv ist. Nur ein Eigentümer kann eine längere Zeit festlegen oder die Begrenzung ausschalten. Die 30 Minuten oben sind ein Beispiel und keine gemessene Empfehlung. Beobachten Sie auf dieser Seite die **Wartezeit** und wählen Sie eine Zeit, die länger ist als die üblichen Engpässe auf Ihrem Host.

### Aufbewahrung von Render-Ergebnissen und Quellen {#render-retention-controls}

**Aufbewahrung auf vorhandene Daten anwenden** — `POST /system/retention`, `admin:jobs:write`

- **Zu ändernde Daten** — Umwandlungsergebnisse (`outputs`) / Eingabedateien (`sources`)
- **Gilt für** — Einen Benutzer (`--user <user-id>`) / Alle Benutzer

In der Verwaltung können Sie eine Seite unverändert überspringen. Nur die gezählten Fristen auf dieser Seite werden verkürzt. Wenn sich die Daten ändern, prüfen Sie dieselbe Seite erneut und bestätigen Sie den neuen Plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Legen Sie Stunden und Langzeitspeicherung in den Benutzerlimits fest. Nur der Eigentümer darf die Frist für den Verlauf verlängern, auch beim Zurücksetzen.

- Nächste Bereinigung — Aufbewahrung des Eingabeverlaufs (`source_history_retention_days`), Aufbewahrung des Prüfprotokolls (`audit_log_retention_days`).
- Neue Projekte (`project_output_mode`) — Befristet `timed`, Nur Endfassung `final`, Ausgewählte Konvertierungen `individual`, Letzte erfolgreiche Konvertierung `latest`, Alle erfolgreichen Konvertierungen `all`
- Unbefristetes Speichern von Ergebnissen erlauben (`allow_project_artifact_pinning`) — Ja `allow`, Nein `deny`

Ist unbefristetes Speichern für den Server oder das Konto gesperrt, laufen Ergebnisse neuer Projekte unabhängig von der Voreinstellung ab.

Mit `--user` legen Sie ein Benutzerlimit innerhalb des Serverlimits fest. Der Wert `deny` für `allow_project_artifact_pinning` sperrt neue Langzeitspeicherungen. Bestehende bleiben erhalten. Nur ein Eigentümer kann die Sperre aufheben.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Unter [Einstellungen in der Administration](/admin/settings/) können Sie die geltenden Einstellungen und eine Vorschau der Änderungen einsehen. Auf der Kommandozeile geht das mit `n624-latex admin system config preview <key> [value]`. Stellen Sie die Aufbewahrung für einmalige Ergebnisse, Projektergebnisse und einmalige Quellen getrennt ein. Neue Aufträge übernehmen die Einstellungen bei der Annahme. Auch Entwurfsvorschauen speichern die Einstellungen bei der Annahme. Gilt für neu angenommene Aufträge. Für ältere Einträge ohne gespeicherten Wert verwendet die Bereinigung den Standardwert des Hosts. Siehe [Aufbewahrung und Schutz laufender Downloads](/de/docs/api/#render-retention).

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

## Signaturschlüssel für Tickets {#ticket-keys}

Rotieren Sie den Schlüssel in der Servereinrichtung. `server setup --web` / `server setup --cui`. Der API-Neustart dauert einige Minuten. Laufende Renderaufträge werden fortgesetzt. Entfernen Sie den alten Schlüssel im Normalfall nach 35 Minuten. Bei einem Leck muss der Eigentümer ihn sofort unter Verwaltung → System sperren. Seine offenen Tickets werden ungültig.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Wiederherstellung ausstehend — `sudo n624-latex server config recover`

## Schriftarten und Voraussetzungen {#font-status}

Auf einem eingerichteten Server finden Sie unter **Schriftarten und Voraussetzungen** im Terminalmenü Hinweise zur Prüfung.

**Als Administrator anmelden → [Schriftarten](/admin/fonts/) → Externe Schriftarten**

Downloads und der Zugriff für normale Benutzer sind auch auf bestehenden Servern standardmäßig deaktiviert. Nur Google Fonts ist vorausgewählt. Das Speichern startet weder Downloads noch automatische Updates. Auch bei deaktivierten Downloads können Sie Dateien hinzufügen.

Wählen Sie die Quellen aus, erlauben Sie Downloads und speichern Sie die Einstellungen. Erlauben Sie Downloads für normale Benutzer separat.

Ein Administrator erlaubt Downloads von der Quelle. Der Eigentümer aktiviert das Ziel und die wöchentlichen normalen Updates. Die Sicherheitsprüfung läuft automatisch. Festgelegte Versionen und Pausen nach der Wiederherstellung bleiben erhalten.

Alte Versionen bleiben geschützt, bis 30 Tage ohne Verweise vergangen sind. Der Server prüft, ob das Archiv erstellt, geprüft und bereitgestellt wurde und der Sicherungsprozess die Schriftarten vollständig gelesen hat. Dasselbe Archiv muss in der aktuellen Generation erfolgreich verifiziert worden sein.

Die Entfernung wartet nicht auf das Ende des Uploads. Bei Uploadfehlern erhalten Sie weiterhin eine Benachrichtigung.

Mit diesem Befehl sehen Sie Ihre eigenen Updateziele und deren Verlauf. Ihr eigener Administratorschlüssel benötigt Leserechte für Systeminformationen `admin:system:read`. Der feste Wert für das Entfernen alter Versionen gibt keine Auskunft über den laufenden Betrieb.

`n624-latex admin system font-updates --format text`

## Benachrichtigungsversand {#notification-delivery}

Der Versand ist standardmäßig deaktiviert. Nach der Installation kann der Serverinhaber im Browser oder Terminal Ereignisse je Ziel auswählen, speichern und einen Test senden. Verwenden Sie HTTPS mit einem HMAC-Schlüssel von mindestens 32 Zeichen oder SMTP. Wählen Sie für SMTP TLS ab Verbindungsbeginn (meist Port 465) oder STARTTLS (meist Port 587).

Wählen Sie jedes Schriftereignis einzeln aus. Namen persönlicher Schriften, Dateien, Dokumente und Projekte werden nicht gesendet.

Ereignisse auswählen. Alle Zielfelder leer lassen, um das Ziel zu behalten. Ändern oder Deaktivieren löscht wartende Nachrichten. Bleibt das Ziel gleich, werden nur wartende Nachrichten zu abgewählten Ereignissen gelöscht.

Tests gehen an das gespeicherte Ziel. Übernehmen Sie zuerst die Änderungen für diesen Kanal. Prüfen Sie vor der Bestätigung die ID. Sie ändert sich beim Ersetzen des Ziels und verrät keine Adresse.

Ein Test in der Warteschlange wurde vom Server angenommen. Prüfen Sie den Eingang am Ziel. Ist die Annahme unklar, prüfen Sie vor einem neuen Versuch den Zustellstatus unter Benachrichtigungen in Admin Web.

Ändern sich während der Prüfung das gespeicherte Ziel oder die Ereignisse dieses Kanals, bricht der Assistent das Speichern, Deaktivieren oder Testen ab. Öffnen Sie den Benachrichtigungsversand erneut und prüfen Sie die aktuellen Einstellungen.

Der Server meldet Beginn und Ende einer Störung und versucht den Versand bis zu fünfmal. Inhaber können Fehler und Warteschlange prüfen, die Einstellungen korrigieren und einen Test senden.

**Webhook (JSON)**

| Feld | Bedeutung |
| --- | --- |
| `id` | Ereignis-ID |
| `kind` | Benachrichtigungstyp |
| `state` | Status |
| `severity` | Schweregrad |
| `time` | Zeitpunkt |
| `text` | Nachricht |
| `link` | Link zu Benachrichtigungen |
| `backupFailure` | [Fehlergrund (optional)](/de/docs/backups/). Beispiel — `data_growth` (Die Datenmenge nahm während der Sicherung zu) |
| `nextBackupAt` | Nächste automatische Sicherung (UTC, optional) |

Die letzten beiden Felder sind nur bei `backup_failed` im Status `opened` möglich.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
