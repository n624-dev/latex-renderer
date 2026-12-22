---
slug: updates
category: Selbsthosting
title: Server aktualisieren oder zur vorherigen Version zurückkehren
description: Installieren Sie eine stabile Version, prüfen Sie das Ergebnis und wählen Sie bei Fehlern einen Wiederherstellungsweg.
navOrder: 68
updated: "2026-12-22"
since: "v1.3.6"
---

## Vor der Aktualisierung {#更新する前に}

| Änderung | Zuständiger Bereich |
| --- | --- |
| Serveranwendung | **Verwaltung → Updates** |
| TeX-Live-Version oder Sprachen | **Verwaltung → TeX-Umgebung**. Siehe [TeX-Umgebung ändern](/de/docs/self-hosting/#tex環境の初期設定). |
| Lokales APT-Paket `n624-latex` | [APT-Paket aktualisieren](/de/docs/client/#apt-版の更新) |

Prüfen Sie vor dem Start diese drei Punkte.

1. [Erstellen und prüfen Sie ein verschlüsseltes Backup](/de/docs/backups/#手動で作成する).
2. Wählen Sie einen Zeitpunkt mit wenigen aktiven Umwandlungsaufträgen.
3. Belassen Sie den Wartungsmodus auf `normal`. Der Updater stoppt und startet die erforderlichen Dienste und führt eine Testumwandlung durch.

## Vor dem Upgrade (v1.7.4–v1.7.8) {#update-preflight}

1. Installieren Sie [`n624-latex`](/de/docs/client/#debian-ubuntu-の-apt-パッケージ) aus dem signierten APT-Repository. Die Paketinstallation allein ändert nichts am Server. [Server vorbereiten](/de/docs/self-hosting/#準備するもの)
2. Führen Sie erst `sudo /usr/bin/n624-latex server update-preflight` und danach `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` aus. Ersetzen Sie `VERSION` durch die veröffentlichte Zielversion.
3. Warten Sie, bis der Updater aktiv ist, und installieren Sie dann die Serverversion. Bis Sie die automatische Installation wieder einschalten, bleibt **Nur prüfen und benachrichtigen** ausgewählt.

Bis einschließlich v1.7.2 installieren Sie zuerst v1.7.3 und warten auf die Aktivierung des Updaters. Unter v1.7.3 wählen Sie gezielt v1.7.4 aus, installieren sie und warten vor der Vorabprüfung erneut auf den Updater.

Die Meldung `Release vX has no latex-renderer-server-X.tar.gz asset` auf der alten Update-Seite weist auf die nötige Vorabprüfung hin. Nach einem Installationsversuch muss die Update-Suche einmal erfolgreich sein.

Bei einer Unterbrechung schließen Sie laufende Arbeiten oder die erforderliche Wiederherstellung ab und wiederholen die Prüfung. Reparieren oder installieren Sie beanstandete Werkzeuge aus vertrauenswürdigen Paketen neu.

## Stabile Version installieren {#正式版を適用する}

1. Melden Sie sich als Eigentümer an und öffnen Sie **Verwaltung → Updates** (`/admin/updates/`).
2. Lassen Sie das Versionsfeld leer und klicken Sie auf **Nach Updates suchen**, um die aktuelle und die verfügbare stabile Version zu sehen.
3. Wählen Sie **Laden, prüfen und aktualisieren**, geben Sie einen Änderungsgrund an und wählen Sie **Aktualisierung starten**.
4. Notieren Sie die **Vorgangs-ID** und prüfen Sie, ob der Status den erfolgreichen Abschluss anzeigt.
   - Ist die Anwendung bereits aktuell, aber der Updater muss aktualisiert werden, prüfen Sie das Ergebnis desselben Vorgangs und die Updater-Details.
   - Der Vorgang läuft auch nach dem Schließen des Browsers weiter. Erscheint beim Neustart `502`, warten Sie auf die erneute Verbindung der Oberfläche.
5. Melden Sie sich in einem anderen Browser oder privaten Fenster an. Wandeln Sie ein repräsentatives Dokument um, prüfen Sie den PDF-Download sowie die Anwendungs- und Updater-Versionen.

## Benachrichtigungen und automatische Updates {#通知と自動更新}

In der Update-Richtlinie wählen Sie zwischen Prüfen und Benachrichtigen (Standard) und automatischem Anwenden nach der Prüfung.

- Die automatische Installation gilt nur für stabile Versionen.
- Zum Testen eines Release Candidates in einer eigenen Testumgebung geben Sie dessen veröffentlichtes Tag im Format `vX.Y.Z-rc.N` an.

## Wenn die Aktualisierung fehlschlägt {#更新が失敗した場合}

Ermitteln Sie Vorgangs-ID und fehlgeschlagene Phase im Detailprotokoll. Prüfen Sie Anwendungs- und Updater-Versionen, Anmeldung, Umwandlung und ob der Wiederherstellungspunkt geprüft werden muss. Die Versionsnummer allein reicht nicht aus.

- **`UPDATE_MAINTENANCE_ACTIVE`.** Prüfen Sie, ob eine Wartung läuft, und wechseln Sie vor dem Start der Aktualisierung zurück zu `normal`.
- **`RECOVERY_REVIEW_REQUIRED`.** Folgen Sie der Anleitung zum [Prüfen des Wiederherstellungspunkts nach einem Fehler](/de/docs/backups/#更新失敗後の復旧点を確認する).

## Zur vorherigen Version zurückkehren {#前の版へ戻す}

Für die Rückkehr zu v1.7.4 muss `/usr/local/bin/gh` eine unterstützte, reguläre ausführbare Datei im Besitz von root sein.

- **Genügt ein Zurücksetzen der Anwendung**, prüfen Sie das Ziel unter **Verwaltung → Updates** und wählen Sie, falls verfügbar, **Auf vorherige Version zurücksetzen**. Testen Sie anschließend Anmeldung und PDF-Umwandlung.
- **Bei einer inkompatiblen Datenbankänderung** müssen Datenbank und Speicher aus demselben Wiederherstellungspunkt zurückgespielt werden. Folgen Sie der [Datenwiederherstellung](/de/docs/backups/#データを復旧する場合).

Siehe [Migration und Wiederherstellung älterer Versionen](/de/docs/reference/#旧版からの移行と特殊復旧) und die [Updater-Spezifikation und Aufbewahrungsrichtlinie](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
