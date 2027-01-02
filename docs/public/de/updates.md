---
slug: updates
category: Selbsthosting
title: Server aktualisieren oder zur vorherigen Version zurückkehren
description: Installieren Sie eine stabile Version, prüfen Sie das Ergebnis und wählen Sie bei Fehlern einen Wiederherstellungsweg.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "e33390d57588"
translatedFrom: "5a02f5715f50"
---

## Geänderte Berechtigungen seit v1.12.2 Stable {#permission-changes}

Zwei optionale Berechtigungen gelten nur für den Download und die Registrierung eigener privater Schriften. Freigegebene und fremde Schriften sind ausgeschlossen. Beide sind standardmäßig aus. Updates, erneute Verbindungen und Schlüsselwechsel erweitern bestehende Zustimmungen, alte `mcp`-Freigaben und Schlüssel nicht automatisch.

- Für Remote MCP und öffentliches MCP erneut verbinden, auf der Zustimmungsseite von Renderer **Persönliche Schriftarten herunterladen und registrieren** (`mcp:fonts:prepare`) auswählen, bestätigen und die Werkzeugliste aktualisieren.
- `render:fonts:prepare` — Local MCP darf nur private Schriften des Schlüsselinhabers abrufen und registrieren. Ohne Auswahl bleibt das Werkzeug in der Liste ausgeblendet. Bis das Werkzeug verfügbar ist, wird diese Berechtigung im Webformular zur Schlüsselausgabe nicht angezeigt. Zusätzlich sind `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` erforderlich. Durch Schlüsselwechsel, Updates oder erneutes Verbinden erhalten bestehende Schlüssel diese Berechtigung nicht.

Ohne Auswahl bleibt das Werkzeug auch nach der Freigabe verborgen. Nur die Auswahl wird gespeichert.

Über die Verwaltungs-API können Sie alle Einstellungen für externe Schriften auf einmal speichern. Downloads und der Zugriff für normale Benutzer sind auch auf bestehenden Servern standardmäßig deaktiviert. Nur Google Fonts ist vorausgewählt. Das Speichern startet weder Downloads noch automatische Updates.

Für die Serververwaltung darf nur `backup request` vier Eigenschaften von `latex-renderer-backup.timer` lesen (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`), um den nächsten automatischen Sicherungstermin anzuzeigen. Timer ändern, andere Timer abfragen und Jobs auflisten ist ausgeschlossen. Bei älteren Richtlinien kann der Termin fehlen.

Für `latex-renderer-ingress-completion.service` zur Prüfung der HTTPS-Wiederherstellung nach dem Start ist `/etc/latex-renderer/installation-transaction` die einzige Schreibausnahme. Benutzer erhalten keine zusätzlichen Rechte.

## Vor der Aktualisierung {#更新する前に}

Wählen Sie in der [Verwaltung](/admin/fonts/) die Quellen und prüfen Sie die gemeinsamen Schriften und das letzte Update. Ihren Speicherverbrauch finden Sie unter [Schriften](/app/fonts/).

Öffnen Sie das Menü am Zeilenende, um eine freigegebene Schrift zu deaktivieren oder zu löschen. Klappen Sie den Schriftnamen auf, um zu sehen, warum automatische Updates deaktiviert sind. Manuell hinzugefügte Schriften sind davon ausgenommen.

Auch bei deaktivierten Downloads können Sie Dateien hinzufügen. Der Speicherverbrauch des Kontos umfasst Reservierungen. Das Restkontingent garantiert keinen freien Speicherplatz.

Ein Administrator erlaubt Downloads von der Quelle. Der Eigentümer aktiviert das Ziel und die wöchentlichen normalen Updates. Die Sicherheitsprüfung läuft automatisch. Festgelegte Versionen und Pausen nach der Wiederherstellung bleiben erhalten.

Wurde eine Aktualisierung wegen eines geänderten Speicherorts abgebrochen, erscheint dieser Grund im Verlauf.

Das erfolgreiche Update bleibt im Verlauf. Wurde die Version entfernt, zeigt der Verlauf an, dass Sie nicht zu ihr zurückkehren können.

Alte Versionen bleiben geschützt, bis 30 Tage ohne Verweise vergangen sind. Der Server prüft, ob das Archiv erstellt, geprüft und bereitgestellt wurde und der Sicherungsprozess die Schriftarten vollständig gelesen hat. Dasselbe Archiv muss in der aktuellen Generation erfolgreich verifiziert worden sein.

Die Entfernung wartet nicht auf das Ende des Uploads. Bei Uploadfehlern erhalten Sie weiterhin eine Benachrichtigung.

Auch bei gekürztem Verlauf sehen Sie pro Ziel den letzten erfassten Grund für einen Aufschub und die Prüfzeit. Der aktuelle Sicherungsstatus bleibt offen. Fehlt der Eintrag, ist weder ein Aufschub noch die Sicherheit des Entfernens belegt.

Der Befehl zeigt bis zu 10 Ziele und je Ziel die letzten 10 Vorgänge. Der feste Wert für das Entfernen alter Versionen gibt keine Auskunft über den laufenden Betrieb.

`n624-latex admin system font-updates --format text`

Nur eigene vorhandene Ziele sind zulässig. Das Beispiel aktiviert das Ziel und die wöchentlichen normalen Updates und deaktiviert Sicherheitsupdates. Alle drei Optionen sind anfangs aus. ID, Revision und Grund ersetzen. Bei Konflikten erneut prüfen. Speichern startet keine Updates. Nur reguläre wöchentliche Updates können automatisch laufen. Zum Speichern benötigen Sie `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Änderung | Zuständiger Bereich |
| --- | --- |
| Serveranwendung | **Verwaltung → Softwareupdates** |
| TeX-Live-Version oder Sprachen | **Verwaltung → TeX-Umgebung**. Siehe [TeX-Umgebung ändern](/de/docs/self-hosting/#tex環境の初期設定). |
| Lokales APT-Paket `n624-latex` | [APT-Paket aktualisieren](/de/docs/client/#apt-版の更新) |

[≤ v1.6.9](/de/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Erstellen und prüfen Sie ein verschlüsseltes Backup](/de/docs/backups/#手動で作成する).
2. Wählen Sie einen Zeitpunkt mit wenigen aktiven Umwandlungsaufträgen.
3. Belassen Sie den Wartungsmodus auf `normal`. Der Updater stoppt und startet die erforderlichen Dienste und führt eine Testumwandlung durch.

## Vor dem Upgrade (v1.7.4–v1.7.8) {#update-preflight}

1. Installieren Sie [`n624-latex`](/de/docs/client/#debian-ubuntu-の-apt-パッケージ) aus dem signierten APT-Repository. Die Paketinstallation allein ändert nichts am Server. [Server vorbereiten](/de/docs/self-hosting/#準備するもの)
2. Führen Sie erst `sudo /usr/bin/n624-latex server update-preflight` und danach `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` aus. Ersetzen Sie `VERSION` durch die veröffentlichte Zielversion.
3. Sobald der Updater aktiv ist, installieren Sie dieselbe [`VERSION`](#正式版を適用する) der Anwendung. Die Vorprüfung pausiert zuvor aktivierte automatische Updates, bis Anwendung und Updater erfolgreich aktualisiert sind. Wenn Sie die Richtlinie speichern oder ein manuelles Rollback durchführen, entfällt die automatische Wiederaufnahme.

Die Vorabprüfung registriert separat installierte Werkzeuge automatisch, wenn die ausführbare Node.js-Datei und das gesamte Corepack-Paket mit den vorgesehenen offiziellen Archiven übereinstimmen. Bei anderen unterstützten Versionen oder ohne Internetzugang [registrieren Sie die geprüften Werkzeuge manuell](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) und wiederholen Sie die Vorabprüfung. Kann die Vorabprüfung die benötigte Version von GitHub CLI nicht wiederverwenden, braucht der Server zum Herunterladen Zugriff auf GitHub Releases.

## Ältere Versionen {#旧版からの更新}

Prüfen Sie nach jedem Schritt die aktive Updater-Version.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopie sichern, v1.7.2](/de/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [Schritte oben](#update-preflight)

## Wenn das Update anhält {#更新が失敗した場合}

Die Seite zeigt **Fehlgeschlagener Schritt** oder **Letzter bestätigter Schritt**, die Ursache, die aktuelle Version und die nächsten Möglichkeiten. Unter **Ausführliches Protokoll** können Sie Vorgangs-ID, technischen Fehler und Protokoll ansehen und kopieren.

- Die Meldung `Release vX has no latex-renderer-server-X.tar.gz asset` auf der alten Update-Seite weist auf die nötige Vorabprüfung hin. Nach einem Installationsversuch muss die Update-Suche einmal erfolgreich sein.
- `Update preflight paused.` Bei einer Unterbrechung schließen Sie laufende Arbeiten oder die erforderliche Wiederherstellung ab und wiederholen die Prüfung. Reparieren oder installieren Sie beanstandete Werkzeuge aus vertrauenswürdigen Paketen neu.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Prüfen Sie, ob eine Wartung läuft, und wechseln Sie vor dem Start der Aktualisierung zurück zu `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Folgen Sie der Anleitung zum [Prüfen des Wiederherstellungspunkts nach einem Fehler](/de/docs/backups/#更新失敗後の復旧点を確認する).

## Stabile Version installieren {#正式版を適用する}

1. Melden Sie sich als Eigentümer an und öffnen Sie **Verwaltung → Softwareupdates** (`/admin/updates/`).
2. Wählen Sie **Nach Updates suchen**. Die Prüfung sucht nur nach einer neueren Version. Das Neuladen der Liste kann ein automatisches Update starten.
3. Wählen Sie die angebotene Version oder geben Sie über **Version angeben** die genaue Version ein und prüfen Sie sie. Kontrollieren Sie das Ziel, nennen Sie den Grund und wählen Sie **Laden, prüfen und aktualisieren**.
4. Verfolgen Sie die Schritte und die verstrichene Zeit, bis der Status **Erfolgreich abgeschlossen** lautet. Die Vorgangs-ID steht neben der verstrichenen Zeit.
   - Ist die Anwendung bereits aktuell, aber der Updater muss aktualisiert werden, prüfen Sie das Ergebnis desselben Vorgangs und die Updater-Details.
   - Der Vorgang läuft auch nach dem Schließen des Browsers weiter. Erscheint beim Neustart `502`, warten Sie auf die erneute Verbindung der Oberfläche. Bis zur erneuten Verbindung zeigt die Seite den zuletzt bestätigten Stand.
   - Wenn der ausführende Updater noch keine Schritte aufzeichnet, erscheinen nur Status und Protokoll. Aktualisierungen und Rücksetzungen der TeX-Umgebung in der Verwaltung zeigen ihren Fortschritt auf dieselbe Weise.
   - Falls die Antwort ausblieb, hat möglicherweise ein anderer Eigentümer oder die automatische Aktualisierung den angezeigten Vorgang gestartet. Prüfen Sie vor einem weiteren Versuch die aktuelle Version und das Protokoll.
5. Melden Sie sich in einem anderen Browser oder privaten Fenster an. Wandeln Sie ein repräsentatives Dokument um, prüfen Sie den PDF-Download sowie die Anwendungs- und Updater-Versionen.

Mit `n624-latex admin update status --json` sehen Sie unter `toolchain.node` die vom laufenden Updater verwendete Node.js-Version und die unterstützten Hauptversionen. `toolchain.corepack` enthält die installierte Corepack-Version oder `null`, wenn sie sich nicht ermitteln lässt.

### Eigenständige Reverse-Proxys bei der Aktualisierung von v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Der Updater der Anwendung lässt installierte Proxy-Regeln unverändert. Die aktualisierte Renderer-API leitet Anfragen zu Umgebung, PDF-Vergleich und einmaligem Source-Download, die Proxys von v1.7.2 noch an Port 3100 senden, an das eigenständige Gateway weiter. Auf diesem Weg sind pro Client-Adresse 120 Anfragen pro Minute mit einem Burst von 20 erlaubt. Danach folgt HTTP `429`.

Bei Proxy-Regeln bis einschließlich v1.10.x leitet die Renderer-API auch Schriftanfragen weiter. Behalten Sie bei Uploads `Content-Length` bei.

Meldet das Dashboard oder die Systemseite der Admin-Oberfläche, `n624-latex admin system status` oder der Systemstatus der Admin-API **die Reverse-Proxy-Konfiguration ist veraltet**, aktualisieren Sie die Regeln. Wird der Zugang vom Setup verwaltet, auch bei Akebi LAN HTTPS, führen Sie `sudo /usr/bin/n624-latex server setup --web --ingress` erneut aus und übernehmen Sie die geprüften Einstellungen.

Verwalten Sie Nginx, Caddy oder Apache selbst, übernehmen Sie die passenden Regeln aus dem Beispiel in `deploy/reverse-proxy/` der neuen Version, prüfen Sie die Konfiguration und laden Sie den Proxy neu. Die neuen Regeln senden `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` und `/api/v1/sources/downloads/*` direkt an `127.0.0.1:3105`. Behalten Sie Hostname, TLS-Einstellungen und Zugriffskontrollen bei.

## Benachrichtigungen und automatische Updates {#通知と自動更新}

In der Update-Richtlinie wählen Sie zwischen Prüfen und Benachrichtigen (Standard) und automatischem Anwenden nach der Prüfung.

- Die automatische Installation gilt nur für stabile Versionen.
- Beim Start eines automatischen Updates wartet der zugehörige systemd-Dienst auf dessen Ende. Er meldet Erfolg, wenn Anwendung und Updater umgestellt sind, und einen Fehler, wenn das Update anhält oder fehlschlägt.
- Zum Testen eines Release Candidates in einer eigenen Testumgebung geben Sie dessen veröffentlichtes Tag im Format `vX.Y.Z-rc.N` an.

## Zur vorherigen Version zurückkehren {#前の版へ戻す}

Bei dieser Version lässt sich die Anwendung allein nicht zurücksetzen. Stellen Sie Datenbank und gesamten Speicher aus dem geprüften Wiederherstellungspunkt vor dem Update zusammen mit der im Manifest des Wiederherstellungspunkts angegebenen attestierten Version wieder her. [Datenwiederherstellung](/de/docs/backups/#データを復旧する場合)

Der Höchstwert von `schema_migrations.version` muss der Nummer der letzten Datei in `deploy/migrations` dieser Version entsprechen (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Diese Versionen unterstützen signierte TeX-Sicherheitshinweise. Entfernen Sie etwaige verbliebene Runtime-Überschreibungen für v1.7.2. Der Image Manager hebt eine bestehende Pause nach erneuter Prüfung auf. Solange kein Katalog mit Sicherheitshinweisen veröffentlicht ist, kann die Pause bestehen bleiben. Sie endet dann nach der Veröffentlichung oder nach der Aktualisierung auf v1.8 oder neuer.

Nur bei der Rückkehr zu **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** müssen Sie die Runtime mit Überschreibungen beibehalten und die Ausgabe von `--record-recovery-pause` im Wiederherstellungsprotokoll speichern.

Solange v1.7.2 aktiv ist, sind die Prüfung signierter TeX-Sicherheitshinweise, der Schutz beim Aktivieren, automatische Korrekturen und Wiederholungen sowie die automatische Image-Prüfung ausgesetzt. Vermeiden Sie **Neueste Version suchen**, **Änderungen anwenden** und das Zurücksetzen der TeX-Umgebung. Diese manuellen Vorgänge können die Runtime ohne signierte Prüfung ersetzen.

Um den Schutz wiederherzustellen, aktualisieren Sie auf v1.8 oder neuer. Unter v1.7.3–v1.7.8 kann die Aussetzung andauern, bis ein Katalog mit Sicherheitshinweisen veröffentlicht ist. Das Ergebnis der erneuten Prüfung steht unter **Verwaltung → TeX-Umgebung**. Der Image Manager vergleicht die aktive Runtime mit dem aktuellen signierten Prüfpunkt. Kann er eine betroffene Runtime nicht sicher ersetzen, läuft die Umwandlung weiter und eine Warnung erscheint. Sind automatische Sicherheitsupdates aktiviert, werden sie erneut versucht.

Beim Erstellen und Ausführen von TeX-Runtimes wird dem Worker-Konto und seinem rootless Docker-Daemon vertraut. Auch die Umwandlung nutzt diesen Daemon. Sind Konto oder Daemon kompromittiert, sind deshalb auch die Nachweise über signierte Korrekturen unzuverlässig, die der Image Manager daraus erfasst hat. Ein vom Manager verwalteter Builder ist in [Issue #553](https://github.com/n624-dev/latex-renderer/issues/553) geplant.

Siehe [Migration und Wiederherstellung älterer Versionen](/de/docs/reference/#旧版からの移行と特殊復旧) und die [Updater-Spezifikation und Aufbewahrungsrichtlinie](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
