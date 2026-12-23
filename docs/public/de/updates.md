---
slug: updates
category: Selbsthosting
title: Server aktualisieren oder zur vorherigen Version zurückkehren
description: Installieren Sie eine stabile Version, prüfen Sie das Ergebnis und wählen Sie bei Fehlern einen Wiederherstellungsweg.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Vor der Aktualisierung {#更新する前に}

| Änderung | Zuständiger Bereich |
| --- | --- |
| Serveranwendung | **Verwaltung → Updates** |
| TeX-Live-Version oder Sprachen | **Verwaltung → TeX-Umgebung**. Siehe [TeX-Umgebung ändern](/de/docs/self-hosting/#tex環境の初期設定). |
| Lokales APT-Paket `n624-latex` | [APT-Paket aktualisieren](/de/docs/client/#apt-版の更新) |

[≤ v1.6.9](/de/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Erstellen und prüfen Sie ein verschlüsseltes Backup](/de/docs/backups/#手動で作成する).
2. Wählen Sie einen Zeitpunkt mit wenigen aktiven Umwandlungsaufträgen.
3. Belassen Sie den Wartungsmodus auf `normal`. Der Updater stoppt und startet die erforderlichen Dienste und führt eine Testumwandlung durch.

## Vor dem Upgrade (v1.7.4–v1.7.8) {#update-preflight}

1. Installieren Sie [`n624-latex`](/de/docs/client/#debian-ubuntu-の-apt-パッケージ) aus dem signierten APT-Repository. Die Paketinstallation allein ändert nichts am Server. [Server vorbereiten](/de/docs/self-hosting/#準備するもの)
2. Führen Sie erst `sudo /usr/bin/n624-latex server update-preflight` und danach `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` aus. Ersetzen Sie `VERSION` durch die veröffentlichte Zielversion.
3. Sobald der Updater aktiv ist, installieren Sie dieselbe [`VERSION`](#正式版を適用する) der Anwendung. Bis Sie die automatische Installation wieder einschalten, bleibt **Nur prüfen und benachrichtigen** ausgewählt.

Die Vorabprüfung registriert separat installierte Werkzeuge automatisch, wenn die ausführbare Node.js-Datei und das gesamte Corepack-Paket mit den vorgesehenen offiziellen Archiven übereinstimmen. Bei anderen unterstützten Versionen oder ohne Internetzugang [registrieren Sie die geprüften Werkzeuge manuell](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) und wiederholen Sie die Vorabprüfung. Kann die Vorabprüfung die benötigte Version von GitHub CLI nicht wiederverwenden, braucht der Server zum Herunterladen Zugriff auf GitHub Releases.

## Ältere Versionen

Prüfen Sie nach jedem Schritt die aktive Updater-Version.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopie sichern · v1.7.2](/de/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [Schritte oben](#update-preflight)

## Wenn das Update anhält {#更新が失敗した場合}

Ermitteln Sie Vorgangs-ID und fehlgeschlagene Phase im Detailprotokoll.

- Die Meldung `Release vX has no latex-renderer-server-X.tar.gz asset` auf der alten Update-Seite weist auf die nötige Vorabprüfung hin. Nach einem Installationsversuch muss die Update-Suche einmal erfolgreich sein.
- `Update preflight paused.` Bei einer Unterbrechung schließen Sie laufende Arbeiten oder die erforderliche Wiederherstellung ab und wiederholen die Prüfung. Reparieren oder installieren Sie beanstandete Werkzeuge aus vertrauenswürdigen Paketen neu.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Prüfen Sie, ob eine Wartung läuft, und wechseln Sie vor dem Start der Aktualisierung zurück zu `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Folgen Sie der Anleitung zum [Prüfen des Wiederherstellungspunkts nach einem Fehler](/de/docs/backups/#更新失敗後の復旧点を確認する).

## Stabile Version installieren {#正式版を適用する}

1. Melden Sie sich als Eigentümer an und öffnen Sie **Verwaltung → Updates** (`/admin/updates/`).
2. Geben Sie bei jedem Update die genaue Zielversion ein und wählen Sie **Nach Updates suchen**. Geben Sie die Version unmittelbar vor der Installation erneut ein und prüfen Sie sie im Dialog.
3. Wählen Sie **Laden, prüfen und aktualisieren**, geben Sie einen Änderungsgrund an und wählen Sie **Aktualisierung starten**.
4. Notieren Sie die **Vorgangs-ID** und prüfen Sie, ob der Status den erfolgreichen Abschluss anzeigt.
   - Ist die Anwendung bereits aktuell, aber der Updater muss aktualisiert werden, prüfen Sie das Ergebnis desselben Vorgangs und die Updater-Details.
   - Der Vorgang läuft auch nach dem Schließen des Browsers weiter. Erscheint beim Neustart `502`, warten Sie auf die erneute Verbindung der Oberfläche.
5. Melden Sie sich in einem anderen Browser oder privaten Fenster an. Wandeln Sie ein repräsentatives Dokument um, prüfen Sie den PDF-Download sowie die Anwendungs- und Updater-Versionen.

## Benachrichtigungen und automatische Updates {#通知と自動更新}

In der Update-Richtlinie wählen Sie zwischen Prüfen und Benachrichtigen (Standard) und automatischem Anwenden nach der Prüfung.

- Die automatische Installation gilt nur für stabile Versionen.
- Zum Testen eines Release Candidates in einer eigenen Testumgebung geben Sie dessen veröffentlichtes Tag im Format `vX.Y.Z-rc.N` an.

## Zur vorherigen Version zurückkehren {#前の版へ戻す}

Bei dieser Version lässt sich die Anwendung allein nicht zurücksetzen. Stellen Sie Datenbank und gesamten Speicher aus dem geprüften Wiederherstellungspunkt vor dem Update zusammen mit der im Manifest des Wiederherstellungspunkts angegebenen attestierten Version wieder her. [Datenwiederherstellung](/de/docs/backups/#データを復旧する場合)

Der Höchstwert von `schema_migrations.version` muss der Nummer der letzten Datei in `deploy/migrations` dieser Version entsprechen (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Diese Versionen unterstützen signierte TeX-Sicherheitshinweise. Entfernen Sie etwaige verbliebene Runtime-Überschreibungen für v1.7.2. Der Image Manager hebt eine bestehende Pause nach erneuter Prüfung auf. Solange kein Katalog mit Sicherheitshinweisen veröffentlicht ist, kann die Pause bestehen bleiben. Sie endet dann nach der Veröffentlichung oder nach der Aktualisierung auf v1.8 oder neuer.

Nur bei der Rückkehr zu **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** müssen Sie die Runtime mit Überschreibungen beibehalten und die Ausgabe von `--record-recovery-pause` im Wiederherstellungsprotokoll speichern.

Siehe [Migration und Wiederherstellung älterer Versionen](/de/docs/reference/#旧版からの移行と特殊復旧) und die [Updater-Spezifikation und Aufbewahrungsrichtlinie](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
