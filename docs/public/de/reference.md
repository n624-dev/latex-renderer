---
slug: reference
category: Betrieb und Entwicklung
title: Referenz für Betrieb und Entwicklung
description: Lesen Sie nach, wie der Client Ergebnisse speichert und wiederherstellt, wie MCP authentifiziert und wie ältere Installationen migriert werden.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "9cf6f114e099"
translatedFrom: "568277fbfeac"
---

## Ausgaben speichern und wiederherstellen {#成果物の保存-復旧の仕様}

> [!DETAILS] Spezifikationen und Verfahren
>
> - **Atomarer Verzeichniswechsel.** CLI und Local MCP behalten Pfade wie `.render/result.pdf`, `job.json` und die Vorschaudateien bei. Sie prüfen bei allen Dateien die angekündigte Größe und den SHA-256-Wert und wechseln erst zum vollständigen Verzeichnis. Das Verzeichnis kann beim Umschalten kurz fehlen. Externe Programme sollten es nach Befehlsabschluss lesen.
> - **Automatische Wiederherstellung.** Ein Nachbarverzeichnis der Ausgabe namens `<output-name>.latex-renderer-state` speichert den Wiederherstellungszustand und wird bei der Erfassung von Quellen ausgeschlossen. Bei normaler Beendigung werden Zwischendaten gelöscht. Nach erzwungener Beendigung stellt der nächste Download den alten Satz wieder her, wenn der Wechsel noch nicht bestätigt war. War er bestätigt, bleibt der neue Satz und der alte wird bereinigt. Entfernen Sie das Zustandsverzeichnis weder im Betrieb noch vor der Wiederherstellung.
> - **Sperren und Unregelmäßigkeiten.** Gleichzeitige Schreibvorgänge zum selben Ziel stoppen mit `OUTPUT_BUSY`. Zeitablauf allein verdrängt keinen aktiven Prozess. Bei wiederverwendeter PID stoppt der Vorgang vorsorglich. Beschädigte Metadaten, unbekannte Dateien und externe Links erfordern vor dem Löschen eine Prüfung.
> - **Benutzerdateien und Grenzen.** Normale Benutzerdateien werden in den neuen Satz kopiert. Wird beim Download eine Bearbeitung erkannt, wird die Veröffentlichung abgebrochen und die Bearbeitung bleibt erhalten. Ein eigenes Ausgabeziel wird empfohlen. Jeder Satz darf bis zu 1 GiB und 10.000 Einträge umfassen. Für beide Sätze und Zwischendaten muss Platz vorhanden sein. Unterstützt werden nur lokale Dateisysteme. Pfade mit symbolischen Links, Hardlinks oder eingehängten anderen Dateisystemen werden abgewiesen. Sperrverhalten von Netzwerkfreigaben und vollständige Atomarität bei Stromausfall sind nicht garantiert. Verhindert eine geöffnete Datei unter Windows den Wechsel, bleibt der vorige Satz erhalten.

## Authentifizierungsgrenzen im Web {#web認証の境界}

> [!DETAILS] Spezifikationen und Verfahren
>
> Serversitzungen schützen `/app/`, `/admin/` und ihre APIs. Sie stehen nicht im öffentlichen Suchindex. Normale Benutzer arbeiten mit `/app/`. Auf `/admin/` haben nur Administrierende und Eigentümer Zugriff. Die Identität ergibt sich aus `issuer + subject` des externen Anbieters oder dem `login name` der Passwortanmeldung. E-Mail und Anzeigename dienen nicht als Anmeldeschlüssel. ZIP-Uploads, Aufträge, Ausgaben und TeX-Kompilierung laufen über den serverseitigen Renderer.
>
> > [!NOTE]
> > Kurzlebige Tickets werden nicht dauerhaft im Browser gespeichert. Die Serversitzung stellt sie bei Bedarf neu aus. Geben Sie Sitzungscookies, CSRF-Token und Tickets nicht weiter.

## Registrierung und Diagnose von Remote MCP {#remote-mcpの登録-診断}

> [!DETAILS] Spezifikationen und Verfahren
>
> - **Dynamische Clientregistrierung (DCR).** Unvollständige oder inaktive Registrierungen werden üblicherweise nach 30 Tagen bereinigt. Von gültigen Autorisierungscodes oder Tokenfamilien referenzierte Einträge bleiben geschützt. Die globale Obergrenze ist 10.000. Registrieren Sie den Client bei `invalid_client` nach einer Bereinigung neu. Standardkonforme DCR-Anfragen ohne Clientnamen werden akzeptiert. Die Prüfungen von Name und Weiterleitungs-URI bleiben bestehen.
> - **Temporäre Autorisierungsanfragen (Schema 20).** Ist eine Anmeldung zwischengeschaltet, wird die Anfrage unter einer kurzen zufälligen ID abgelegt. So lässt sie sich fortsetzen, ohne den langen OAuth-`state` in die Rückkehr-URL zu schreiben. Sie gilt 10 Minuten und kann bei passendem angemeldetem Browser und zugehörigem Cookie einmal verwendet werden. Gleichzeitige Tabs haben getrennte IDs. Global sind 1.000 Anfragen möglich, pro Browser 8 Fortsetzungscookies. Beim Erreichen der Grenze wird `503` zurückgegeben und bestehende Anfragen bleiben erhalten. Die Datenbank enthält nur Hashes von ID und Cookie. Neustart und Rücksicherung verlängern die Gültigkeit nicht.
> - **IP-Grenzen und Herkunftsheader.** DCR erlaubt pro vertrauenswürdiger Quell-IP 10 Registrierungen in 15 Minuten. Clients hinter demselben ausgehenden Proxy teilen das Kontingent. Ab dem 11. Versuch werden HTTP `429`, `temporarily_unavailable` und `Retry-After` zurückgegeben. Ungültige Metadaten verbrauchen kein Kontingent. Fehlende oder ungültige IPs führen zu `503`, damit der Betrieb den Proxy prüfen kann, ohne unbekannte Clients zusammenzufassen. Halten Sie das Backend auf Loopback und lassen Sie den Proxy `X-Latex-Renderer-Client-IP` durch die tatsächliche Adresse ersetzen. Beliebige `X-Forwarded-For`-Werte werden ignoriert. Bei Cloudflare-Routen wird auch `CF-Connecting-IP` innerhalb der Vertrauensgrenze verarbeitet.
> - **Administrative Verbindungsprüfung.** Der folgende Befehl prüft öffentliche Discovery und Bearer-Challenge `401`, ohne Zugangsdaten zu senden, Einstellungen zu ändern, Weiterleitungen zu folgen oder Antwortinhalte, Cookies oder Geheimnisse auszugeben.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **Fehlerphase eingrenzen.** Eine erfolgreiche Discovery-Antwort `200` und eine korrekte Challenge `401` belegen nur diese Phasen. Gleichen Sie Phase, Zeitpunkt und `X-Request-ID` mit den Protokollen `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error` und `remote_mcp.rpc_result` ab. Halten Sie OAuth-Codes, Token, Cookies, PKCE-Verifier, Quellen und Benutzerkennungen aus Protokollen und Issues heraus.
> - **Authentifizierung erfolgreich, Aktionserkennung fehlgeschlagen.** Prüfen Sie nach der Tokenausgabe separat `initialize`, die Initialisierungsbenachrichtigung und `tools/list`. HTTP `200` kann auch bei einem JSON-RPC-`error` auftreten. `remote_mcp.rpc_result` protokolliert HTTP-Status, Ergebnisklasse, Protokollversion, Werkzeuganzahl, Antwortgröße und Grundstruktur der Liste. Der Prüfpuffer ist auf 256 KiB begrenzt. Bei Überschreitung wird nur `inspection_limited` protokolliert, die Antwort bleibt unverändert. Eine SSE-Antwort oder eine `GET`-Anfrage mit Ergebnis `405` genügt nicht als Fehlernachweis. Prüfen Sie `Accept`, `Content-Type`, Protokollaushandlung und Weiterleitung vom Proxy. Externes OIDC, Cloudflare-Richtlinien und ein echtes ChatGPT-Konto sind separat in Produktion zu prüfen.

## MCP-Ergebnisse und Ressourcen {#mcpの結果とresource}

> [!DETAILS] Spezifikationen und Verfahren
>
> Antworten von Remote MCP bestehen aus drei Ebenen.
> 1. **Standardmäßiges `content`.** Enthält Quellen- und Auftrags-IDs, Status, Offset, Cursor, Verfügbarkeit und begrenzte Diagnosen für die nächste Entscheidung und den nächsten Werkzeugaufruf. Auch Clients ohne `structuredContent` oder eigene Ressourcen können Quellen erstellen, korrigieren und erneut rendern.
> 2. **`structuredContent`.** Enthält das vollständige geprüfte Objekt zur automatischen Verarbeitung.
> 3. **MCP-Ressourcen (`latex-renderer://jobs/...`).** Enthalten umfangreiche Daten wie PDF, vollständiges `compile.log`, rohes JSON, `svg/manifest.json` und `svg/objects/*.svg`. Nur derselbe OAuth-Eigentümer darf sie lesen. Es gelten dieselben Größen- und Aufbewahrungsgrenzen wie für reguläre Dateien. Alle Ebenen schließen API-Schlüssel, OAuth-Token, Tickets, Quelltext und rohe Base64-Daten aus.

## Warten und Wiederholungen in der CLI {#cliの待機と再試行}

> [!DETAILS] Spezifikationen und Verfahren
>
> Liefert die Statusabfrage einen vorübergehenden HTTP-Fehler `502`, `503`, `504` oder ungültiges JSON, wiederholt die CLI ausschließlich die Abfrage desselben Auftrags **bis zu 5-mal** nach 1, 2, 4, 8 und 8 Sekunden, ohne die Gesamtwartezeit zu verlängern. Auftragserstellung, Upload, Tokenerneuerung und Dateiprüfung werden nicht automatisch wiederholt. Fehler bei Authentifizierung und Berechtigungen werden sofort zurückgegeben. Beendet die CLI das Warten, kann der Server den Auftrag fortsetzen.
>
> Solange ein Auftrag auf Serverressourcen wartet, wird der Status seltener abgefragt. Normalerweise fragen die CLI und Local MCP jede Sekunde ab, Webseiten alle 1–4 Sekunden. Beim Warten auf Ressourcen erfolgt die Abfrage alle 3–5 Sekunden und nach mehr als 2 Minuten Wartezeit alle 10–15 Sekunden. Der Abstand variiert innerhalb des jeweiligen Bereichs. Eine ausgeblendete Webseite verwendet den nächstlängeren Bereich, ein ausgeblendeter Editor pausiert die Abfragen. Beginn oder Ende der Verarbeitung können daher bis zu 5 Sekunden verzögert erscheinen, nach 2 Minuten Wartezeit oder auf einer ausgeblendeten Seite, die auf Ressourcen wartet, bis zu 15 Sekunden. Sobald eine Statusänderung erkannt wird, gilt wieder der normale Abstand. Wenn Sie die Seite wieder einblenden, aktualisieren oder den Auftrag abbrechen, wird der Status sofort abgefragt. Fristen ändern sich nicht. Remote MCP wartet nicht und gibt bei jedem Aufruf den aktuellen Status zurück.

## JSON-Format der CLI {#cliのjson形式}

> [!DETAILS] Spezifikationen und Verfahren
>
> Mit `--json` gelten folgende Formate für die Standardausgabe. API-Schlüssel, `uploadTicket` und `jobTicket` sind ausgeschlossen.
>
> - **Erfolg (Exitcode `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **CLI- oder API-Fehler (Exitcode `1`)**
>   ```json
>   {
>     "success": false,
>     "command": "auth.login",
>     "error": {
>       "code": "INVALID_API_KEY",
>       "message": "Input is not a render API key",
>       "status": 400
>     }
>   }
>   ```
>   Ist unklar, ob ein Auftrag angenommen wurde, enthalten Renderfehler `admissionUncertain` und `idempotencyKey` sowie die Kennung der betroffenen Quelle, gespeicherten Revision oder des wiederholten Auftrags. Ist eine Auftrags-ID bekannt, können Sie den Auftrag mit `jobId` und `lastStatus` weiter verfolgen. Ist `lastStatus` null, hat der Client den Status noch nicht gelesen.
> - **Auftrag mit Fehler beendet, etwa bei einem LaTeX-Fehler (Exitcode `2`).** `result` enthält Auftragsdaten und gespeicherte Pfade. Die Antwort enthält `success: false`.

## Migration und Wiederherstellung älterer Versionen {#旧版からの移行と特殊復旧}

Bei einem Upgrade von v1.7.4 bis einschließlich v1.7.8 führen Sie zuerst die Vorabprüfung durch und aktualisieren den Updater. [Vor dem Upgrade](/de/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Älteren Updater migrieren und Entpackfehler beheben
>
> ### Voraussetzungen für Updates von älteren Versionen (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Diese Anleitung deckt keine direkte Aktualisierung von v1.0.0–v1.1.6 / v1.3.0 ab. Behalten Sie den alten Server samt Daten und [richten Sie einen separaten Server ein](/de/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> Tragen Sie in `/etc/latex-renderer/update-manager.env` für `UPDATE_DEPLOY_USER` ein bestehendes Konto ohne Root-Rechte mit Zugangsdaten für die Bereitstellung und einer anderen UID als `latex-renderer-update` ein.
>
> Bei der Bereitstellung von v1.3.3–v1.3.4 muss das Bereitstellungskonto `$HOME/.local/share/pnpm/bin/pnpm` in Version `11.24.0` ausführen können.
>
> **v1.2.x / v1.3.1–v1.3.9** — Installieren Sie diese Pakete vor dem ersten Update. Für v1.7.3 ist `/usr/bin/bsdtar` erforderlich.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Erstellen und prüfen Sie die Sicherung mit den folgenden Befehlen statt über die Verwaltungsoberfläche.
>
> Sichern Sie vor jedem Schritt Speicherinhalte und Konfiguration separat. Prüfen Sie das neue Archiv aus `BACKUP_DIRECTORY` mit der vertrauenswürdigen installierten Version. Warten Sie auf `restore_test.completed`. v1.2.x sichert nur SQLite.
>
> ```bash
> sudo systemctl start latex-renderer-backup.service
> sudo journalctl -u latex-renderer-backup.service -n 10 -o cat
> ARCHIVE=/path/to/backup.tar.age  # backup.completed → file
> sudo BACKUP_AGE_IDENTITY_FILE=/etc/latex-renderer/secrets/backup-age-identity \
>   /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/restore-test.mjs "$ARCHIVE"
> ```
>
> **v1.2.x (User=root) → v1.3.3**
>
> Verwenden Sie für diese einmalige Migration die [Serverdistribution v1.3.3](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3). Folgen Sie als normaler Benutzer der Anleitung [Distribution herunterladen und prüfen](/de/docs/self-hosting/#v1-6-9をダウンロードして検証) und ändern Sie die erste Zeile `version=` in `version=1.3.3`. Passen Sie `asset=` an `version=` an (`asset="latex-renderer-server-$version.tar.gz"`). Behalten Sie dieselbe Terminalsitzung bei, damit die beim Prüfen und Entpacken gesetzte `bundle_root` erhalten bleibt.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Aktualisierungen → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> Web und API erhalten weder sudo-Rechte noch GitHub-Token.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Aktualisierungen](/de/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/de/docs/updates/#update-preflight)
>
> ### GNU tar bricht das Entpacken mit Function not implemented ab {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Verwendet GNU `tar` unter Ubuntu `openat2`, kann die Updater-Beschränkung `RestrictSUIDSGID=true` das Entpacken von Archiven mit Unterverzeichnissen mit `ENOSYS` (Function not implemented) stoppen. Der korrigierte Updater behält Archivprüfung mit GNU `tar` und Signaturprüfung bei. Nur die Extraktion erfolgt mit `/usr/bin/bsdtar` in einen leeren privaten temporären Ordner, ohne Übernahme von Eigentümern, ACLs oder erweiterten Attributen. `RestrictSUIDSGID` bleibt aktiv und das systemeigene `tar` erhalten.
>
> Der alte Updater kann bereits beim Entpacken seiner eigenen Korrektur scheitern. Prüfen Sie, dass keine Vorgänge laufen, Anwendung und Datenbank intakt sind und ein verschlüsseltes Backup verifiziert wurde. Verwenden Sie die installierte `bootstrap-v1`, um **zuerst nur den eigenständigen Updater** auf eine veröffentlichte Version mit der Korrektur zu aktualisieren. Diese Prüfung und eine zulässige Rückkehr zu v1.7.4 erfordern eine unterstützte Version von `/usr/local/bin/gh` als reguläre ausführbare Datei im Besitz von root.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Prüfen Sie die neue Updater-Version sowie `ready` und `pending=false`. Wenden Sie dieselbe Version anschließend über das Web oder den regulären Admin-CLI-Befehl `update apply` auf die Anwendung an.
>
> Im Updater `v1.4.0-rc.3` ist ein Problem bekannt. Beim Kopieren des Pakets als root bleibt der unprivilegierte Eigentümer erhalten und der Vorgang scheitert mit `Release extraction requires a private regular bundle`. Lassen Sie die Prüfungen aktiv, aktualisieren Sie zuerst den Updater auf eine veröffentlichte Version mit der Eigentümerkorrektur und dann die Anwendung. Die Extraktion unter root und systemd lässt sich separat mit `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs` testen.

> [!DETAILS] Sperren bei Updates und TeX-Änderungen untersuchen
>
> ### Änderungssperre ist belegt {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` verhindert gleichzeitige Anwendungsupdates und TeX-Änderungen. Warten Sie, bis der aktive Vorgang beendet ist. **Löschen Sie niemals die Datei `/run/latex-renderer/mutation.lock`.** Sonst können zwei unabhängige Sperren nebeneinander bestehen. Tritt der Fehler beim internen Wiederherstellen einer TeX-Umgebung während eines Updates auf, kann derselbe Vorgang mit sich selbst konkurrieren. Prüfen Sie Protokolle und angehaltene Dienste vor einer Wiederholung.
>
> Stoppen Sie beide Manager und untersuchen Sie den sperrenden Prozess erst, wenn kein Vorgang läuft und das Protokoll den Abschluss des früheren Vorgangs bestätigt.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Beenden Sie den Prozess und starten Sie die Manager nur dann neu, wenn Sie ihn als verwaisten Sperr-Hilfsprozess eines abgeschlossenen Vorgangs identifiziert haben.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Renderer-Identität in älteren Release Candidates {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　Release Candidates von v1.3.4
>
> Das Update von `v1.3.4-rc.3` auf `v1.3.4-rc.4` scheiterte vor dem Dienstwechsel, als die Anzahl der Dateien im Identitätshash des Renderers von 5 auf 6 stieg. Verwenden Sie für diesen Wechsel `v1.3.4-rc.5` mit den bisherigen Kompatibilitätsdaten. Die Prüfsumme des Gesamtpakets und die Herkunftssignatur prüfen auch die hinzugefügte Datei.

## Ausführungsumgebungen des Updaters {#updaterの実行領域}

> [!DETAILS] Spezifikationen und Verfahren
>
> Update Manager trennt strikt den root-Baum `verified` mit der geprüften Distribution, `build` ohne root für Abhängigkeiten und Build sowie `assembly` von root mit den zugelassenen Ergebnissen. Als root ausgeführte Bereitstellungsskripte nutzen immer die geprüfte Kopie von `assembly`. Schritte als Bereitstellungsbenutzer, etwa die Veröffentlichung bei Cloudflare, nutzen nach den root-Prüfungen eine temporäre `deployment-build`-Kopie. Dasselbe gilt beim Rollback.

## Installationspfade und Schutz unter Windows {#windowsの配置と保護}

> [!DETAILS] Spezifikationen und Verfahren
>
> Wird der Installationsort unter Windows geändert, dient dessen Unterordner `bin` als Standardverzeichnis für Befehle. Bei gesetztem `LATEX_RENDER_BIN_DIRECTORY` werden verwaltete Startprogramme dort abgelegt. Benutzer-PATH und Local MCP verwenden denselben Pfad. Andere Startprogramme bleiben erhalten. `setup repair` kann den zuvor registrierten Pfad korrigieren. Der alte PATH-Eintrag bleibt für andere Anwendungen erhalten. Verwenden Sie absolute Pfade ohne Semikolon, Anführungs- oder Steuerzeichen. Kann `--open` oder die grafische Oberfläche Browser oder Betrachter nicht öffnen, bleibt das gespeicherte PDF erhalten.

## Gemeinsame Nutzung und Aufbewahrung von Projekten {#保存プロジェクトの共有-保持}

> [!DETAILS] Regeln für gemeinsame Nutzung und Aufbewahrung
>
> - Web (`/app/`), CLI, öffentliche API, Local MCP und Remote MCP teilen Projekte und den Verlauf unveränderlicher Revisionen eines Benutzers. Mehrere API-Schlüssel oder Dienstkonten desselben Benutzers können diese einsehen und aktualisieren. Temporäre Quellen und Aufträge sind auch ohne Speicherung in einem Projekt möglich.
> - Die Kombination aus Quellen, Hauptdokument, Satzmotor und Ausgabeformaten bestimmt die Revision. Revisionen mit unterschiedlichen Ausgaben können dieselben Quellen verwenden. Unter **Erneut umwandeln** gewählte Formate gelten nur für diesen Lauf. Wählen Sie die anfänglichen Einstellungen, um die gespeicherten Ausgabeformate der Revision zu nutzen.
> - **Projekt löschen.** Sobald die Löschung festgeschrieben ist, verschwindet das Projekt. In derselben Transaktion werden der Entwurf, Änderungsbeschreibungen, Notizen aus PDF-Prüfungen und Dokumentbedingungen ohne Verweis durch eine Änderung oder Prüfung entfernt. Der Text referenzierter Bedingungen sowie Revisions-, Prüfungs- und Auditdatensätze bleiben erhalten. Bei vor Migration 034 gelöschten Projekten bereinigt der geplante Lauf bis zu 100 Projekte auf dieselbe Weise.
> - **Quelldateien und Kontingent.** ZIP-Dateien, die aktive Revisionen, Entwürfe oder aufbewahrte Aufträge verwenden, können über ihre Ablaufzeit hinaus erhalten bleiben. Nach Ablauf kann die automatische Bereinigung eine ZIP-Datei entfernen, sobald aktive Verweise und der Sicherungsschutz entfallen. Bei einer zulässigen Löschanforderung durch die Administration entfernt die Bereinigung die Datei. Projektmetadaten zählen nicht zum Speicherkontingent. Die Größe einer Quelle zählt bis zum Abschluss der Dateilöschung.
> - **Datenbankzeilen für Quellen.** Eine Zeile kann standardmäßig 30 Tage nach der Dateilöschung bereinigt werden (`SOURCE_HISTORY_RETENTION_DAYS`). Pro Lauf werden bis zu 1.000 Zeilen entfernt. Referenzen, etwa durch Revisionen gelöschter Projekte oder gültige Datensätze für wiederholte Anfragen, halten die Zeile fest. Zeilen mit gelöschten Dateien belegen kein Kontingent.
> - **Wiederherstellung.** Benutzer können die Projektlöschung nicht rückgängig machen. Ältere Sicherungen können die zum Sicherungszeitpunkt vorhandenen Daten bis zum Ablauf ihrer Aufbewahrung enthalten. [Backups erstellen, prüfen und wiederherstellen](/de/docs/backups/)

## Sprache der Oberfläche {#表示言語}

Der Editor speichert **Anzeigesprache** im Konto. Fehlt eine Einstellung, prüft er die Browsersprachen in Reihenfolge und verwendet Englisch, wenn keine unterstützt wird. Satzmotor und Dokumentkodierung werden separat konfiguriert.

| Bereich | Übersetzungsumfang |
| --- | --- |
| Web und Einrichtung | Aktionen, Ausführungsstatus, Bestätigungen und Diagnosen. |
| CLI und MCP | CLI-Hilfe und Eingabeaufforderungen verwenden die Terminalsprache. Remote-MCP-Beschreibungen verwenden die Kontosprache. |
| Editor | Bearbeitung, Suchen und Ersetzen, Speichern und Konflikte, Kompilierungsstatus und Vorschau-Steuerelemente sind in 18 Sprachen verfügbar. |
| Öffentliche Anleitungen | Alle Anleitungen sind in den unten aufgeführten 18 Sprachen verfügbar. Die Sprache lässt sich oben auf der Seite wechseln. |

Der Editor unterstützt Englisch, Japanisch, vereinfachtes Chinesisch, Koreanisch, Spanisch, Portugiesisch, Französisch, Deutsch, Italienisch, Russisch, Türkisch, Polnisch, Tschechisch, Niederländisch, Schwedisch, Norwegisch (Bokmål), Dänisch und Finnisch. Protokolle von TeX und externen Paketen behalten zur Diagnose den Originalwortlaut bei.

## Audit-Protokoll {#監査ログ}

Die Verwaltung zeigt pro Vorgang Akteur, Ziel und Ergebnis. Die Details enthalten beide Zeitpunkte. Ein fehlendes Ergebnis bedeutet keinen Fehler.

Filtern Sie als Eigentümer das Prüfprotokoll nach fehlgeschlagenen Sicherungen. Hat der Server bestätigt, dass die Datenmenge während der Sicherung zunahm, erscheint der Grund neben dem Ergebnis.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Erfolgreich (`succeeded`), Fehlgeschlagen (`failed`), In Arbeit (`in_progress`), Kein Ergebnis erfasst (`no_result`)

## Audit-Protokolle wiederherstellen {#監査ログの復旧}

Nach einer Rücksicherung der Datenbank kann die Exportposition (`export_database_id`, Zeilensequenz `export_sequence` und `export_token`) vom Datenbankstand abweichen. Export und Bereinigung stoppen dann zum Schutz der Daten.

1. Stoppen Sie für Untersuchung und Wiederherstellung die Dienste und Timer für Export und Bereinigung.
2. Bewahren Sie wiederhergestellte Datenbank, bestehende verschlüsselte Exporte und sämtliche aktuellen und früheren Kontrollpunktdateien separat auf. Prüfen Sie Integrität, Fremdschlüssel und Migrationsstand der wiederhergestellten Datenbank.
3. Gibt es keinen passenden Kontrollpunkt und möchten Sie die vorhandenen Zeilen neu exportieren, verschieben Sie die Kontrollpunktdateien aus den aktiven Pfaden. Prüfen Sie auch den Pfad von `AUDIT_EXPORT_CHECKPOINT`, falls gesetzt. Behalten Sie Audit-Zeilen, SQLite-Sequenzen und `export.lock` bei.
4. Führen Sie einen manuellen Export mit den Zugangsdaten des Produktionsdienstes aus. Prüfen Sie, dass sich die Ausgabe entschlüsseln lässt und ein neuer Kontrollpunkt im Format 3 entstanden ist, bevor Sie die Timer neu starten.

Nur in der wiederhergestellten Datenbank vorhandene Zeilen werden erneut exportiert. Gleichen Sie Duplikate mithilfe der Kombination aus `export_database_id`, `export_sequence` und `export_token` ab. Der Zeitstempel allein identifiziert eine Zeile nicht.

## Signaturschlüssel für Tickets {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Verwenden Sie das Standardverzeichnis ticket-keys ohne TICKET_SIGNING_KEY_FILE. Rotieren Sie den Schlüssel in der Servereinrichtung. `sudo n624-latex server ticket-keys status --format text`
