---
slug: backups
category: Selbsthosting
title: Backups erstellen, prüfen und wiederherstellen
description: Unterscheiden Sie regelmäßige Backups von Update-Wiederherstellungspunkten, prüfen Sie ein Archiv und stellen Sie Daten wieder her.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "bf7d77cb63c3"
translatedFrom: "225ea26d73c0"
---

## Gesicherte Inhalte {#何が保存されるか}

Geplante Sicherungen enthalten langfristig gespeicherte PDF- und SVG-Originale. Gelöschte Dateien bleiben bis zum Ablauf in bestehenden Sicherungen.

| Art | Inhalt | Zweck |
| --- | --- | --- |
| **Regelmäßiges Backup** | SQLite-Datenbank und Eingabe-ZIPs, die von aktiven Revisionen, Entwürfen und laufenden Vorschauen referenziert werden, dauerhaft gespeicherte PDF- und SVG-Dateien der Projekte | Datenbank, Projekte und Dokumente in Bearbeitung sichern |
| **Update-Wiederherstellungspunkt** | SQLite unmittelbar vor dem Update, gesamter Anwendungsspeicher und frühere Versionsinformationen | Fehler untersuchen und den vorherigen Zustand wiederherstellen |
| **Separate Sicherung der Hostkonfiguration** | Dateien wie `/etc/latex-renderer/`, private Schlüssel, TLS-Zertifikate und Akebi-Zustand | Host nach einem Ausfall wiederherstellen |

- In der Vorschau der Wiederherstellung zählt `finalFiles` jede Datei nur einmal.
- Öffnen Sie ein Projekt nach dem Zurückspielen eines regelmäßigen Backups im Editor, um seine Vorschau neu zu erzeugen. Ausgaben temporärer Aufträge und Arbeits-Caches sind nicht enthalten.
- Sichern Sie Konfiguration, Zertifikate und Entschlüsselungsschlüssel (age-Identität) separat. **Bewahren Sie verschlüsselte Backups und Schlüssel an verschiedenen sicheren Orten auf, damit sie nicht durch denselben Vorfall verloren gehen.**

## Backup manuell erstellen {#手動で作成する}

1. Melden Sie sich als Eigentümer an und öffnen Sie **[Verwaltung → Backups](/admin/backups/)**.
2. Wählen Sie **Backup erstellen** und bestätigen Sie. Prüfen Sie unter **Neuestes Backup** Zeitpunkt und Größe.
3. Wenn der Entschlüsselungsschlüssel auf dem Server liegt, prüft dieser standardmäßig jedes neue Backup automatisch. Zur erneuten Prüfung wählen Sie **Neuestes Backup prüfen**. Unter **Letzte erfolgreiche Prüfung** steht der Zeitpunkt der Prüfung. Prüfen Sie unter **Gespeicherte Sicherungen** das Erstellungsdatum der Zeile mit dem Status **Geprüft**.
4. Unter **Nächste Bereinigung** sehen Sie das Datum der zu löschenden Backups. Prüfen Sie vor dem Speichern neuer Grenzwerte die Daten unter **Diese Sicherungen werden gelöscht** und **Diese Sicherungen bleiben**.

### Über die Kommandozeile erstellen und prüfen {#コマンドで作成-検証する}

Richten Sie auf Ihrem Client den Admin-API-Schlüssel eines Eigentümers ein und fordern Sie dann das Backup an.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Die Verwaltungsseite und das Terminal zeigen die von systemd geplanten Zeiten für die nächste Sicherung, Prüfung und Systembereinigung. [Geänderte Berechtigungen seit v1.12.2 Stable](/de/docs/updates/#permission-changes)

Eigentümer sehen den Grund auf der Sicherungsseite und in offenen Benachrichtigungen. Der letzte Fehler bleibt beim Warten und während der nächsten Sicherung sichtbar. Nach Erfolg verschwindet er. Der nächste automatische Start erscheint nur, wenn er bekannt ist.

| Feld | Bedeutung |
| --- | --- |
| `insufficient_space` | Es war zu wenig Speicherplatz frei. |
| `timeout` | Die Zeit für die Sicherung ist abgelaufen. |
| `mismatch` | Der Vergleich ergab eine Abweichung. |
| `key` | Es gab ein Problem mit dem Sicherungsschlüssel. |
| `conflict` | Die Sicherung stand mit einem anderen Vorgang in Konflikt. |
| `data_growth` | Die Datenmenge nahm während der Sicherung zu. |
| `other` | Die Sicherung ist aus einem anderen Grund fehlgeschlagen. |

Zur erneuten Prüfung führen Sie `n624-latex admin backup verify` aus. Prüfen Sie mit `n624-latex admin backup status` Dateiname und Zeitpunkt in `latestVerification`. Der Server speichert das Backup in `BACKUP_DIRECTORY`, standardmäßig `/var/lib/latex-renderer/backups`. Bei älteren Clients ohne den Befehl `backup` verwenden Sie die oben genannte Verwaltungsseite.

Im Abschnitt **Kapazität und Fristen** der Servereinrichtung wählen Sie täglich um 02:15 (Standard), alle 12 Stunden um 02:15 und 14:15 oder wöchentlich sonntags um 02:15. Alle Zeiten gelten in der Zeitzone des Servers.

Bei der Erstinstallation kann der Assistent das erste Backup erstellen und aus dessen Größe und dem freien Speicherplatz Aufbewahrungsgrenzen vorschlagen. Prüfen und bestätigen Sie die Grenzen und die Löschliste, um die Bereinigung zu aktivieren. Sie können die Einrichtung auch abschließen und den Schritt später nachholen. Bei nicht interaktiver Installation verwenden Sie [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` zeigt den eingestellten Zeitplan, vorgeschlagene Grenzen und den aktuellen lokalen Aufbewahrungsplan. Geben Sie `--max-age-days`, `--max-generations` und `--max-total-bytes` zusammen an, um Löschliste und Warnungen vorab zu sehen. Führen Sie nach der Prüfung `backup retention set` mit denselben Grenzen, dem zurückgegebenen `previewToken` als `--preview-token`, `--reason` und `--yes` aus. Nach einem Upgrade warten auch bestehende Richtlinien vor dem Löschen auf diese Bestätigung. Mit der Bestätigung wird sofort und danach nach jedem erfolgreichen Backup bereinigt. Das neueste Archiv und das neueste Archiv mit erfolgreicher Wiederherstellungsprüfung bleiben geschützt. Hochgeladene Kopien folgen ihrer eigenen Aufbewahrungsrichtlinie.

Um Speicherplatz für andere Aufgaben freizuhalten, öffnen Sie in der Servereinrichtung **Kapazität und Fristen** → **Fortgeschrittene Einstellungen** und legen die Reserven für Arbeitsbereich und Ziel der Backups in Byte fest. Beide sind standardmäßig `0` und werden zum geschätzten Platzbedarf addiert. Liegen beide Orte auf demselben Dateisystem, addiert die Prüfung beide Schätzungen und verwendet die größere Reserve. Die Einstellungen gelten ab dem nächsten Backup. Die passenden Einstellungen für `sudo n624-latex server config` finden Sie in der [Referenz zur Serverkonfiguration](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Auf einem anderen Host prüfen {#別のホストで検証する}

1. Kopieren Sie die Datei `.tar.age` auf einen Linux-Prüfhost. Sie benötigen GNU `tar`, `age`, eine unterstützte Node.js-Version (24 oder 26) mit `node:sqlite` und den Entschlüsselungsschlüssel. Bewahren Sie das Archiv und den Schlüssel langfristig getrennt auf.
2. [Laden Sie die Serverdistribution in der Version herunter, mit der das Backup erstellt wurde, prüfen Sie sie und entpacken Sie sie](/de/docs/self-hosting/#v1-6-9をダウンロードして検証). Passen Sie `asset=` an `version=` an. Tragen Sie die Version in die erste `version=` ein, setzen Sie `release_dir` auf den entpackten Ordner und führen Sie das Skript der Distribution aus.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Die Meldung `restore_test.completed` bestätigt die erfolgreiche Prüfung. Der Test prüft die Konsistenz von SQLite und der in einem temporären Bereich entpackten Eingabe-ZIPs. Bei neueren Backups nennen `application.version` und `application.commit` die Version, mit der das Backup erstellt wurde. Bei älteren Backups mit `application: null` entnehmen Sie die damals verwendete Version Ihren Aufzeichnungen. Eine externe Sicherung können Sie prüfen, indem Sie das Archiv vom Sicherungsort abrufen.

- `projectFinalArtifactCount` — dauerhaft gespeicherte PDF- und SVG-Dateien der Projekte

## v1.7.2 Kopie sichern {#save-172}

Kopieren Sie nach dem ersten Update auf v1.7.3 den geprüften Wiederherstellungspunkt für v1.7.2 vor dem nächsten Schritt aus dem automatisch bereinigten Verzeichnis. Standardmäßig bleiben zwei Punkte erhalten. Ersetzen Sie `POINT_ID` durch die ID für `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Wiederherstellungspunkt nach einem Fehler prüfen {#更新失敗後の復旧点を確認する}

Erscheint nach einem fehlgeschlagenen Update `RECOVERY_REVIEW_REQUIRED`, prüfen Sie mit administrativen Rechten den Zustand des Wiederherstellungspunkts.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Zustand bei älteren Versionen abfragen
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Vor der Vorabprüfung)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Gleichen Sie Punkt-ID (`POINT_ID`), Anwendungs- und Updater-Versionen, Datenbankschema und laufende Dienste ab. Ist eine Datenwiederherstellung nötig, sichern Sie zunächst das Archiv und die aktuelle Konfiguration an anderer Stelle.
2. Führen Sie `acknowledge` erst aus, wenn die Untersuchung ergeben hat, dass keine Daten wiederhergestellt werden müssen und Sie den Schutz des Punkts aufheben können.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Vor der Vorabprüfung)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` beendet die Prüfung und nimmt die Dienste bei erfüllten Voraussetzungen wieder in Betrieb. Möchten Sie Daten wiederherstellen, lassen Sie den Punkt geschützt und fahren Sie wie folgt fort.

## Daten wiederherstellen {#データを復旧する場合}

**Sicherung wiederherstellen**

`sudo n624-latex server setup --cui`

Verwenden Sie nur ein lokales Archiv von einem vertrauenswürdigen Speicherort. Die Entschlüsselung mit `age` und die Integritätsprüfung belegen nicht, wer das Archiv erstellt hat.

Ersetzt Datenbank, Konten, Aufträge und Eingaben. Spätere Änderungen und nicht gesicherte Dateien gehen verloren. Auf dem Server den Namen einer lokalen Sicherung derselben Version angeben. `lostOrChanged` prüfen und `ID` durch den Wert von `approval` ersetzen. Nach Unterbrechung `recover` ausführen. Vor dem Entsperren Zugriffsrechte prüfen.

`server restore` ersetzt `storage/fonts/` durch geprüfte registrierte Schriftarten aus derselben Sicherung wie die Datenbank. Bei älteren Sicherungen ohne Schriftarten zeigt die Vorschau `restoreFonts: false`. Die aktuellen Schriftarten bleiben erhalten.

Bei `fontsourcePaused: true` im Ergebnis fehlen möglicherweise Einträge zur ersten Prüfung. Nur Downloads und Updates von Fontsource sind pausiert. Wiederhergestellte Schriftarten und Dokumente bleiben nutzbar.

Nach der Sicherung erstellte Einträge können fehlen. Fehlt der Eintrag für eine Dateiversion, gilt der nächste erfolgreich geprüfte Download als erster. Alle erhaltenen Hashwerte müssen weiterhin übereinstimmen.

Prüfen Sie die gespeicherten Dateien in der Verwaltung unter „[Schriftarten](/admin/fonts/)“ oder führen Sie `n624-latex admin system preview-fontsource` aus. Bestätigen Sie nach erfolgreicher Prüfung einmal über dieselbe Oberfläche. Verwenden Sie in der CLI `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` mit dem zurückgegebenen Token. Abweichungen verhindern die Bestätigung.

`BACKUP_INPUT_UNAVAILABLE` — Der Auftrag wurde abgebrochen, weil seine Eingabe in der Sicherung fehlt.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Änderungen seit dem Backup gehen verloren. Bei dieser Version lässt sich die Anwendung allein nicht zurücksetzen. Erproben Sie die Datenwiederherstellung vor dem Produktionseinsatz auf einem Testhost.

1. **Ziel bestimmen und aktuellen Zustand sichern.** Ermitteln Sie das Archiv und die zum Schema passende Anwendungsversion. Sichern Sie vor dem Eingriff in Produktion die aktuelle Datenbank, den Speicher und die Konfiguration separat.
2. **Dienste stoppen.** Halten Sie unter der gemeinsamen administrativen Sperre alle Dienste und Timer an, die in die Datenbank oder den Speicher schreiben. So vermeiden Sie Konflikte mit Updates und Bereinigung.
3. **Entpacken und prüfen.** Entschlüsseln und entpacken Sie das Archiv in einen leeren privaten Ordner und prüfen Sie seine Integrität. Bei einem Update-Wiederherstellungspunkt vergleichen Sie außerdem die von root verwaltete Datei `summary.json` mit dem internen Manifest.
4. **Einen einheitlichen Zeitpunkt wiederherstellen.** SQLite und der Speicher der Eingaben und Ausgaben müssen zum **selben Wiederherstellungspunkt** gehören. Legen Sie bei regelmäßigen Backups jedes ZIP am geprüften Speicherort `storage_key` aus der wiederhergestellten Datenbank ab. Verwenden Sie die zugehörigen Versionen, Konfigurationsdateien, Eigentümer und Berechtigungen. Stellen Sie jede Datei aus `projectFinalArtifacts` unter dem geprüften `storagePath` im Speicherverzeichnis wieder her.
5. **Registrierte Schriftarten wiederherstellen.** Stellen Sie jede Schriftart aus `manifest.fonts` unter dem geprüften Pfad `storagePath` relativ zum Stammverzeichnis des Speichers wieder her. Übernehmen Sie Eigentümer und Berechtigungen der übrigen Speicherdateien. Lassen Sie `storage/fonts/` bei älteren Sicherungen ohne Schriftarten unverändert.
6. **Starten und prüfen.** Testen Sie Anmeldung, Umwandlung eines gespeicherten Projekts, Download der Ergebnisse und Erstellung eines neuen Backups. Stoppt der Audit-Export wegen einer abweichenden Position, folgen Sie der [Wiederherstellung der Audit-Protokolle](/de/docs/reference/#監査ログの復旧).

Siehe [Format und Prüfungen betrieblicher Backups](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) und [Konzept der Update-Wiederherstellungspunkte](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Signaturschlüssel für Tickets {#ticket-keys}

Die Wiederherstellung behält die Schlüssel des Zielservers und die längere Sperrfrist aus beiden Datenbanken bei.
