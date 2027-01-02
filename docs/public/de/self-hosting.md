---
slug: self-hosting
category: Selbsthosting
title: LaTeX Renderer auf dem eigenen Server betreiben
description: Wählen Sie eine unterstützte Konfiguration, bereiten Sie den Host vor und richten Sie den Dienst mit Updates und Backups ein.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "348109fb5cda"
translatedFrom: "c6bf33bd1db8"
---

## Installationsmöglichkeiten {#現在の提供状況}

Installieren Sie das [APT-Paket](/de/docs/client/#debian-ubuntu-の-apt-パッケージ) und starten Sie den Assistenten, um einen Server einzurichten. Der Assistent konfiguriert HTTPS, Anmeldeverfahren und ersten Eigentümer.

### Ablauf der Erstinstallation {#初回導入の順序}

1. **Server vorbereiten.** Prüfen Sie die [unterstützten Systeme und Zugangswege](#対応する構成) und [installieren Sie Docker Engine und Nginx](#準備するもの).
2. **APT-Paket installieren.** Folgen Sie zum Installieren von `n624-latex` der [Anleitung für Debian und Ubuntu](/de/docs/client/#debian-ubuntu-の-apt-パッケージ).
3. **Server einrichten.** Starten Sie `sudo /usr/bin/n624-latex server setup --plan` von einem unprivilegierten Bereitstellungskonto. Erfüllen Sie die noch offenen Voraussetzungen und setzen Sie die [Einrichtung im Browser](/de/docs/server-setup/#ブラウザで開く) fort.
4. **Erstes PDF erzeugen.** Öffnen Sie die eingerichtete HTTPS-URL, [melden Sie sich an und wandeln Sie ein Testdokument um](#導入完了の確認). Der Assistent bereitet die erste TeX-Umgebung vor.

Für einen vorhandenen Server siehe [Über die Verwaltung aktualisieren](/de/docs/updates/), für die Installation aus einem Tar-Archiv die [manuelle Anleitung](#v1-6-9をダウンロードして検証).

## Automatisches HTTPS im LAN {#lan-内の自動-https}

Mit **Akebi** können Sie eine aus der privaten Server-IP abgeleitete HTTPS-URL einrichten. Dafür lässt sich zunächst der gemeinsame Zertifikatsdienst verwenden. Siehe [HTTPS im LAN mit Akebi verwenden](/de/docs/lan-https/).

## Unterstützte Konfigurationen {#対応する構成}

APT unterstützt Neuinstallationen auf einem einzelnen Host mit `systemd` unter Debian 12 oder 13 bzw. Ubuntu 24.04 oder 26.04 für amd64 oder arm64. Die LaTeX-Kompilierung läuft mit Rootless Docker unter einem eigenen Benutzer.

| Bereitstellungsmodus (`DEPLOYMENT_MODE`) | Eingang | Anmeldeverfahren |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache oder HTTPS im LAN (Akebi) | Lokale Passwörter, OIDC oder beides |
| `cloudflare` | Cloudflare Tunnel und ein Worker | Cloudflare Access oder native Authentifizierung (Passwörter, OIDC oder beides) |

- **OIDC.** Ermöglicht den Identitätsanbieter (IdP) Ihrer Organisation.
- **Cloudflare Access.** Richten Sie in Cloudflare eine Access-Anwendung für die Benutzer ein.
- **Lokale Passwörter.** Registrieren Sie Benutzer ohne externen IdP in der Serververwaltung.
- **Passwörter und OIDC.** Aktivieren Sie beide über die native Authentifizierung mit `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` und `AUTH_OIDC_ENABLED=true`. Für ältere Konfigurationen mit nur einem Verfahren verwenden Sie `AUTH_MODE`.

## Server vorbereiten {#準備するもの}

Installieren Sie Verwaltungstools aus vertrauenswürdigen Paketen in Verzeichnissen, in die nur root schreiben darf. Registrieren Sie separat installiertes [Node.js 24/26 und Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) vor der Einrichtung. Folgen Sie bei einem Upgrade der [Anleitung zur Vorabprüfung](/de/docs/updates/#update-preflight).

Halten Sie 4 GiB für den Updater frei. Für Backup-Uploads muss `BACKUP_UPLOAD_EXECUTABLE` auf ein vertrauenswürdiges Programm außerhalb von `/usr/local/bin` zeigen.

- **Arbeitskonto.** Melden Sie sich mit einem unprivilegierten Konto an und führen Sie die Einrichtungsbefehle mit `sudo` aus.
- **Datenträger.** Die Erstprüfung verlangt **mindestens 5 GiB freien Platz** in jedem Dateisystem, das `/opt` oder `/var/lib` enthält. Planen Sie weiteren Platz für TeX-Images, Versionen, Ergebnisse und verschlüsselte Backups ein.
- **Docker Engine.** Installieren Sie Docker Engine und `docker-ce-rootless-extras` aus dem offiziellen Repository. Der Assistent richtet Rootless Docker für die Kompilierung ein. Siehe die offiziellen Hinweise für [Debian](https://docs.docker.com/engine/install/debian/) oder [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Installieren Sie es mit `sudo apt install nginx`. Neue APT-Installationen prüfen die Installation von Nginx auch dann, wenn Caddy, Apache oder Cloudflare als Eingang dienen.
- **Zugang und TLS.** Bereiten Sie für eigenes HTTPS Hostname, Zertifikat und privaten Schlüssel vor und halten Sie Adresse und Port für das integrierte HTTPS frei. Für Cloudflare bereiten Sie Tunnel, DNS und Worker vor. Siehe [Voraussetzungen für HTTPS im LAN](#lan-内の自動-https).
- **Zugangsdaten**
  - OIDC benötigt Aussteller-URL, Client-ID, Clientgeheimnis und das stabile `subject` des ersten Eigentümers.
  - Cloudflare Access benötigt Angaben zur Access-Anwendung und das `subject` des Eigentümers.
  - Für Passwörter benötigen Sie den Anmeldenamen und das anfängliche Passwort des Eigentümers.
- **Ausgehende Verbindungen.** Der Server benötigt HTTPS-Zugriff auf GitHub Releases und Attestations, GHCR (`ghcr.io`), TeX-Live-Archive und Paket-Repositories für Debian bzw. Ubuntu.
- **APT-Paket.** Enthält Node.js. Siehe [APT-Anleitung](/de/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Installation prüfen {#導入完了の確認}

1. Öffnen Sie `/admin/` an der eingerichteten HTTPS-URL und melden Sie sich als der bei der Installation registrierte Eigentümer an.
2. Öffnen Sie `/app/` unter derselben URL, wählen Sie die [Beispieldatei `main.tex`](/de/docs/#最短でpdfを作る) und klicken Sie auf **In PDF umwandeln**.
3. Öffnen Sie das PDF auf der Ergebnisseite und prüfen Sie, ob es den Beispieltext anzeigt.

> [!DETAILS] Zusätzliche Prüfungen von Diensten und Ausgaben
>
> Administrierende können eine Testumwandlung über die öffentliche URL ausführen. Der dazu ausgegebene API-Schlüssel wird unmittelbar danach widerrufen.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Prüfen können Sie auch den Zugang für normale Benutzer, öffentliche Anleitungen, die angezeigte TeX-Umgebung mit Sprachen und Image sowie typische Ausgaben wie japanische Dokumente oder SVGs.

### Benutzer registrieren und Schlüssel ausgeben {#利用者と-api-キーの発行}

Sobald Sie sich unter `/admin/` als Eigentümer anmelden können, registrieren Sie die Benutzer. Bei mehreren Anmeldemethoden zuerst eine auswählen.

- Geben Sie für die Anmeldung mit Passwort mindestens 12 Zeichen ein oder wählen Sie **Passwort generieren**. Wählen Sie **Kopieren** und sichern Sie das generierte Passwort, bevor Sie das Konto anlegen. Danach können Sie es nicht mehr anzeigen.
- **Cloudflare Access / OIDC** — Zuerst die App-URL senden. Nach der Anmeldung **Zugriff anfordern** wählen. Unter **Verwaltung → Benutzer** die Identität prüfen, eine Rolle wählen und genehmigen oder ablehnen. Nur Eigentümer können ein bestehendes Konto nach Name oder E-Mail auswählen. Die Verknüpfung gewährt alle Rechte des Kontos. Nach Genehmigung erneut anmelden. Anfragen verfallen nach 14 Tagen. Nach Ablehnung 7 Tage warten. Sind Anfragen deaktiviert, wählen Sie beim Anlegen des Kontos **Mit Kennung hinzufügen**.
- **Web und Remote MCP.** Legen Sie den Benutzer unter **Benutzer** an, hinterlegen Sie seine Identität für das gewählte Verfahren und teilen Sie ihm die URL der Webanwendung mit.
- **CLI, Local MCP und HTTP-API.** Erstellen Sie ein mit dem Benutzer verknüpftes Dienstkonto. Stellen Sie unter **API-Schlüssel → API-Schlüssel ausstellen** einen Render-Schlüssel mit `render:create` und `render:read:own` (Präfix `lrk_...`) aus und übermitteln Sie ihn über einen sicheren Kanal. Bei deaktiviertem Konto funktionieren API-Schlüssel nicht. Nach der Aktivierung funktionieren nicht abgelaufene, nicht widerrufene Schlüssel wieder, wenn der Eigentümer aktiv ist.

### API-Schlüssel ersetzen, dessen Geheimnis nie angekommen ist {#発行済み-api-キーのシークレットを受け取れなかった場合}

Wurde der Schlüssel ausgestellt, das einmalig angezeigte Geheimnis aber nie übermittelt, widerrufen Sie ihn und erstellen Sie für dasselbe Dienstkonto einen neuen mit den vorgesehenen Berechtigungen.

Ermitteln Sie mit der Admin-CLI ID, Dienstkonto und Berechtigungen des ausgestellten Schlüssels. Das Beispiel stellt einen Render-Schlüssel neu aus. Setzen Sie Ihre eigenen IDs, Namen und Berechtigungen ein.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

In `/admin/` öffnen Sie **API-Schlüssel** und suchen den Schlüssel anhand von Name und Präfix. Prüfen Sie unter **Details** Schlüssel-ID, Dienstkonto und Berechtigungen. Klicken Sie in dieser Zeile auf **Widerrufen** und bestätigen Sie. Wählen Sie dann **API-Schlüssel ausstellen**, Dienstkonto, Schlüsseltyp und die vorgesehenen Berechtigungen, geben Sie einen Namen ein und klicken Sie auf **Ausstellen**. Wählen Sie **Kopieren**, speichern Sie den Schlüssel sicher und wählen Sie **Schließen**. Der Schlüssel wird nur einmal angezeigt. Übermitteln Sie ihn über einen sicheren Kanal.

## Renderer mit dem öffentlichen Gateway verbinden {#ai-relay}

Die Administration muss einmalig das HTTPS-Relay oder den Agenten aktivieren.

**HTTPS**

Öffnen Sie **HTTPS-Relay** in der Servereinrichtung, um die öffentliche Adresse zu prüfen. `/mcp` und `/.well-known/oauth-protected-resource/mcp` müssen über HTTPS auf Port 443 erreichbar sein.

Auch `sudo n624-latex server ai https status --json` zeigt den Status. Prüfen Sie die Vorschau mit `sudo n624-latex server ai https enable` oder `sudo n624-latex server ai https disable` und bestätigen Sie mit demselben Befehl und `--approval ID`. Normalerweise startet Remote MCP neu. Ist der Dienst gestoppt oder ausgefallen, speichert das Setup die Deaktivierung, ohne ihn zu starten. Beim nächsten Start bleibt das Relay aus. Beim Ausschalten bleibt der gemeinsame Schlüssel für den Agenten erhalten.

**Agent**

`server ai` akzeptiert weiterhin den alten Namen `server chatgpt`. `--skip` verschiebt die Einrichtung. Registrieren Sie den Agenten mit `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Richten Sie den Dienst separat ein und starten Sie ihn. Prüfen Sie ihn mit `sudo n624-latex server ai --status`.

`--stop` stoppt und deaktiviert den Dienst. `--retire-key` widerruft zuerst den Schlüssel und stoppt und deaktiviert dann den Dienst. Zur Schlüsselrotation ergänzen Sie den Registrierungsbefehl um `--rotate-agent-key`. Starten Sie nach erfolgreicher Schlüsselrotation den Agentendienst neu. Wenn Sie sich nach `--retire-key` erneut registrieren, führen Sie stattdessen `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` aus.

[App hinzufügen](/de/docs/ai-connections/#アプリを追加する)

### Anhänge in ChatGPT {#chatgpt-attachments}

Bei direktem Remote MCP und HTTPS-Relay ruft Renderer die Dateien ab. Fehlt `REMOTE_MCP_FILE_ORIGINS` oder ist der Wert leer, ist der Import aus. Für Agenten gelten die [Gateway-Einstellungen](#public-mcp-gateway).

OpenAI nennt keine festen Auslieferungshosts. Bei Änderungen kann eine feste Liste versagen (`ATTACHMENT_ORIGIN_INVALID`). Für ChatGPT empfiehlt sich `REMOTE_MCP_FILE_ORIGINS=*` in `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Verwenden Sie `*` allein. Gemischte Listen verhindern den Start. Angemeldete Nutzer mit `mcp:render` können den Dienst damit innerhalb der Zeit-, Größen- und Parallelitätsgrenzen öffentliche HTTPS-URLs über Port 443 abrufen lassen.
>
> Beide Varianten sperren Zugangsdaten, Fragmente, Weiterleitungen, IP-Literale, nicht öffentliche Adressen und bekannte Renderer- und Gateway-Namen. Unbekannte Aliasse können unerkannt bleiben. Protokollieren Sie keine signierten URLs oder Hostnamen.

Führen Sie `sudo systemctl restart latex-renderer-remote-mcp.service` aus. Aktualisieren Sie die Werkzeuge in ChatGPT, prüfen Sie `attachmentImport` in `get_renderer_capabilities` und testen Sie ZIP-Import und PDF-Prüfung. Zum Abschalten leeren Sie `REMOTE_MCP_FILE_ORIGINS`, starten den Dienst neu und aktualisieren die Werkzeuge.

Nur für eine feste Liste benötigen Sie `get_profile` mit einem direkt über Remote MCP verbundenen Testkonto. Setzen Sie `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` auf dessen ID, starten Sie den Dienst neu und aktualisieren Sie die Liste. Hängen Sie in ChatGPT eine Beispieldatei an und rufen Sie `verify_attachment_delivery_origin` auf. Das Werkzeug liefert nur den HTTPS-Ursprung, ohne die Datei abzurufen. Am öffentlichen Gateway fehlt es.

Tragen Sie geprüfte HTTPS-Ursprünge (DNS-Namen, Port 443) durch Kommas getrennt in `REMOTE_MCP_FILE_ORIGINS` ein. Entfernen Sie `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, starten Sie neu und aktualisieren Sie die Werkzeuge.

### Eigenes öffentliches Gateway betreiben {#public-mcp-gateway}

Bearbeiten Sie `/etc/latex-renderer-mcp-gateway/gateway.env`. Pausieren Sie neue Uploads. Lassen Sie laufende Aufrufe, Uploads und erneute Abschlussversuche im selben Prozess enden, bevor Sie das Gateway neu starten.

Bei ausgehenden Agenten ruft das Gateway die Dateien ab. Fehlt `GATEWAY_FILE_ORIGINS`, ist nur `https://files.oaiusercontent.com` erlaubt. Ein leerer Wert deaktiviert den Import. Nutzen Sie geprüfte Ursprünge mit Kommatrennung oder für ChatGPT `GATEWAY_FILE_ORIGINS=*`. Es gelten dieselben [Zugriffsregeln und Ausschlüsse](#chatgpt-attachments). Aktualisieren Sie nach dem Neustart die Werkzeuge und testen Sie ZIP und PDF.

- [Grenzen für Anhänge](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Weiterleitung über den Agenten (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Reguläre Aufrufe teilen sich `GATEWAY_MAX_OPERATIONS` (256 pro Prozess) und `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (meist 32 pro Profil). `0` hebt die jeweilige Grenze auf. Erhöhen oder entfernen Sie ein altes `GATEWAY_MAX_OPERATIONS=2`, sonst bleibt es bei zwei Aufrufen.
- `GATEWAY_QUEUE_WAIT_MS` erlaubt normalerweise 10000 ms Wartezeit, `0` lehnt sofort ab. `GATEWAY_MAX_QUEUED` (16 insgesamt) und `GATEWAY_MAX_QUEUED_PER_PROFILE` (meist 4 pro Profil) begrenzen die Warteschlange. Ist die Warteschlange voll oder die Wartezeit abgelaufen, meldet das Gateway `gateway_busy`. Das Limit gilt auch für die Wartezeit vor dem Start eines Downloads.
- Antworten über `GATEWAY_ORDINARY_RESPONSE_BYTES` (Standard 160 KiB) zählen vollständig zu `GATEWAY_LARGE_BUDGET_BYTES` (Standard 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` begrenzt jede Antwort (im Beispiel 24 MiB). Ist das Gesamtlimit oder das Profillimit (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`) erreicht, warten neue Aufrufe und Lesevorgänge über HTTPS und den Dateikanal des Agenten. Abbrechen bleibt möglich. Für Antworten, die einen Platz oder Speicher belegen, gilt unabhängig von der Größe eine Frist von standardmäßig 60 Sekunden ab Versandbereitschaft (`GATEWAY_REPLY_DELIVERY_MS`). Beachten Sie die [Speichergrenzen der Dienste](#service-memory-limits) und die [vollständige Einstellungstabelle](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` blendet native Uploads standardmäßig aus. `test` gilt für aufgeführte Profile, `on` für alle. Beide setzen `mcp:render` voraus. Mit allen Rechten sehen Sie standardmäßig 74 Werkzeuge, mit Uploads 77. Downloads und URL-Importe sind unabhängig davon.

Rufen Sie für `test` pro Konto `get_profile` über das Gateway auf. Übernehmen Sie `structuredContent.id` in `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (mindestens eine eindeutige ID, Kommas ohne Leerzeichen). Bei `off` und `on` bleibt die Liste leer.

## Aktualisierungen und Rollback {#更新とロールバック}

### Anwendung aktualisieren {#アプリケーションを更新する}

[Vor dem Upgrade](/de/docs/updates/#update-preflight)

- Öffnen Sie als Eigentümer **Verwaltung → Updates**. Siehe [Server aktualisieren oder zur vorherigen Version zurückkehren](/de/docs/updates/).
- Zum Ändern der TeX-Live-Version oder der Sprachen öffnen Sie **Verwaltung → TeX-Umgebung**. Siehe [TeX-Umgebung konfigurieren](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migration und besondere Wiederherstellungsverfahren
>
> ### Root-Updater v1.2.x auf getrennte Berechtigungen umstellen {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Siehe [Anleitung zur Updater-Migration](/de/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar bricht das Entpacken mit Function not implemented ab {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Siehe [Vorgehen bei Entpackfehlern](/de/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Änderungssperre ist belegt {#mutation-lockが使用中と表示される場合}
>
> Siehe [Prozess ermitteln, der die Sperre hält](/de/docs/reference/#mutation-lockが使用中と表示される場合).

## Backups {#バックアップ}

Regelmäßige Sicherungen, Wiederherstellungspunkte vor Updates, Rücksicherungstests und Wiederherstellung beschreibt [Backups erstellen, prüfen und wiederherstellen](/de/docs/backups/). Stimmt die Audit-Exportposition nach einer Rücksicherung nicht überein, folgen Sie der [Wiederherstellung der Audit-Protokolle](/de/docs/reference/#監査ログの復旧).

## Fehlerbehebung {#問題が起きた場合}

| Symptom | Zuerst prüfen |
| --- | --- |
| `/app/` ist nicht erreichbar | DNS, TLS-Zertifikat, Tunnel-/Proxy-Konfiguration und Startreihenfolge lokaler Dienste |
| Nur Administrierende können sich nicht anmelden | Explizite Eigentümeridentität bzw. Zugangsdaten, `AUTH_MODE`, Aussteller, Audience und Rollen |
| TeX-Image lässt sich nicht beziehen | HTTPS-Zugriff auf `ghcr.io`, Paketsichtbarkeit und Architektur des Tags |
| TeX-Änderung dauert lange | Vorgangs-ID und bereinigte Image-Manager-Protokolle |
| Update wird abgelehnt | Unveränderlichkeit der Version, Archiv-Digest, Updatepfad und freier Speicherplatz |
| Hostvorbereitung stoppt wegen eines unsicheren Pfads | Prüfen, ob `/var/lib/latex-renderer` dem Eigentümer `root:latex-renderer` gehört und Modus `2770` hat |
| Nur die Updateseite funktioniert nicht | `client-dist/manifest.json` in der Distribution und Zustand von Admin Web |
| Umwandlung startet nicht | Warteschlange, mindestens 5 GiB freier Platz, Worker-Dienst und Rootless-Docker-Socket |
| Direkt nach einem Update treten Probleme auf | Annahme neuer Aufträge stoppen und alte und neue Anwendungs- und Umgebungsversionen prüfen, bevor Sie über ein Rollback entscheiden |

Notieren Sie Vorgangs-ID, fehlgeschlagene Phase und einen weitergebbaren Fehlercode. Siehe [Fehlerbehebung](/de/docs/troubleshooting/), [Sicherheit von Konten und Dokumenten](/de/docs/security/) sowie [Bereitstellung und Konfigurationsdateien (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Speichergrenzen der Dienste {#service-memory-limits}

Für die dauerhaft laufenden Dienste gelten vorläufige Grenzen für Speicher und Prozesse. Die Werte werden nach Messungen auf produktiven Hosts angepasst.

| Dienste | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Jeder Dienst setzt außerdem `TasksMax=256`, `MemorySwapMax=0` und `OOMPolicy=stop`. Beendet der Kernel einen Prozess der Unit, um Speicher freizugeben, stoppt systemd den Dienst und startet ihn neu.

Die Grenzen halten einen einzelnen außer Kontrolle geratenen Dienst auf. Sie gelten je Unit, reservieren keinen RAM und verhindern keinen Speichermangel des ganzen Hosts. Die drei APIs, Remote MCP und Web haben zusammen ein `MemoryMax` von etwa 7 GiB, mit dem eigenständigen Gateway 8 GiB. Das übersteigt bereits den RAM kleiner Hosts. Das öffentliche MCP-Gateway und der Agent kommen auf demselben Host mit 2 GiB und 1 GiB hinzu. Senken Sie die Grenzen auf kleinen Hosts so, dass für den Render-Worker, seine Aufträge und das Betriebssystem genug RAM bleibt.

Node.js bemisst seinen JavaScript-Heap nach diesen Grenzen. `MemoryHigh` begrenzt den Heap daher praktisch auf etwas mehr als die Hälfte seines Werts: etwa 432 MiB bei 768 MiB, 560 MiB bei 1 GiB und 864 MiB bei 1,5 GiB. Frühere Versionen richteten sich nach dem RAM des Hosts.

Führen Sie zum Ändern `sudo systemctl edit UNIT` mit dem Namen der tatsächlich laufenden Unit aus, tragen Sie die neuen Werte ein und starten Sie den Dienst neu:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Auf Hosts, die vor dem gemeinsamen Webdienst eingerichtet wurden, heißt er `latex-renderer-admin-web.service`. Legen Sie das Drop-in unter diesem Namen an. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` zeigt, welche Unit geladen ist. Drop-ins unter `/etc/systemd/system/UNIT.d/` bleiben bei Anwendungsupdates erhalten.

Die Grenzen des öffentlichen MCP-Gateways und des Agenten müssen zu ihren eingestellten Anfragegrenzen passen. Wenn Sie `GATEWAY_MAX_*` in `gateway.env` oder `RENDERER_RELAY_MAX_*` in `agent-limits.env` erhöhen, erhöhen Sie auch `MemoryHigh` und `MemoryMax` desselben Dienstes. Wie sich die Fehlerbilder unterscheiden, steht unter [Speichergrenzen der Dienste](/de/docs/troubleshooting/#service-memory-limits) in der Fehlerbehebung.

## Speicher für Render-Ausgaben {#output-storage}

Der Ausgabespeicher enthält temporäre Dateien, während ein Renderschritt läuft. Bevor der Worker Ergebnisse annimmt, prüft er außerdem die logische Größe sowie die Anzahl der Dateien und Verzeichnisse. Für gespeicherte Dokumente und Ausgaben gelten eigene Speichergrenzen.

| Modus | Anforderungen an den Host und Ausgabeschutz |
| --- | --- |
| `auto` — Automatisch (empfohlen) | Versucht zuerst **ext4-Volume**, dann **Projektquota**. Beide Dateisystemgrenzen müssen geprüft sein. Klappt keines von beiden, wird **Überwachung** verwendet, damit das Rendern auch auf Hosts ohne nutzbare Loop-Geräte oder Projektquotas möglich bleibt, etwa in LXC-Gästen. |
| `ext4-volume` — ext4-Volume | **Vollständig** nach Prüfung durch den Worker. Benötigt nutzbare Loop-Geräte, freien Speicherplatz sowie `e2fsprogs` und `quota`. Der Hostdienst richtet ein eigenes ext4-Volume mit Byte- und Inode-Grenze ein. |
| `project-quota` — Projektquota | **Vollständig**, sobald der Worker durchgesetzte harte Byte- und Inode-Grenzen auf dem vorhandenen ext4- oder XFS-Dateisystem bestätigt. Die Einrichtung weist sie einem eigenen Verzeichnis zu. Bei einer weichen oder für den Worker nicht lesbaren Quota gilt die betreffende Grenze als ungeprüft. XFS kann `prjquota` nutzen. ext4 braucht die Merkmale `project` und `quota` und aktivierte Projektquotas. |
| `zfs-quota` — ZFS-Quota | Höchstens **Teilweise**. Benötigt OpenZFS-Werkzeuge und POSIX-ACLs. Eine geprüfte Dataset-Einstellung `quota` oder `refquota` kann eine gemeinsame Byte-Grenze liefern. Byte- und Objektgrenzen von ZFS-Projekten werden getrennt gemeldet, da sie asynchron durchgesetzt werden. |
| `btrfs-quota` — Btrfs-Quota | Höchstens **Teilweise**. Benötigt `btrfs-progs`, ein eigenes Subvolume und für den Worker lesbare Quota-Daten. Eine geprüfte qgroup oder einfache Quota kann eine gemeinsame Byte-Grenze liefern. Eine Grenze für die Dateianzahl gibt es hier nicht. Die Quota-Abrechnung kann Leistung kosten, besonders bei gemeinsam genutzten Extents und Snapshots. |
| `external-storage` — Externer Speicher | **Teilweise** oder **Nur Überwachung**, je nachdem, was der Worker prüfen kann. Verwenden Sie einen vorbereiteten Einhängepunkt oder ein Verzeichnis, etwa einen Proxmox-LXC-Mountpoint, eine eigene Partition, ein LVM-Volume, Dataset, Subvolume oder Quota-Verzeichnis. Die Grenzen gelten für den gemeinsamen Speicherbereich. |
| `tmpfs` — tmpfs (nicht empfohlen) | **Vollständig** nach Prüfung des Mounts durch den Worker. TeX und seine Ausgaben teilen sich den RAM des Hosts, daher kann er bei großen Dokumenten ausgehen. Die Einrichtung addiert die Ausgabemenge zur TeX-Speichergrenze und zur Schwelle für freien Speicher und warnt, wenn die Speichergrenze des Hosts nicht für beides reicht. |
| `monitoring` — Überwachung | **Nur Überwachung**. Der Worker prüft die Ausgabe während des Renderns und stoppt Schritte, die eine Grenze überschreiten. Zwischen zwei Prüfungen kann der Verbrauch darüber liegen. |

**Vollständig** bedeutet, dass das Dateisystem für den Arbeitsbereich eine Byte-Grenze und eine Inode-Grenze für Dateien und Verzeichnisse durchsetzt. **Teilweise** heißt, dass mindestens eine zutreffende Grenze auf gemeinsamem Speicher geprüft ist. **Nur Überwachung** heißt, dass keine der beiden Dateisystemgrenzen für die eingestellte Ausgabemenge geprüft ist. Der automatische Modus bevorzugt ein eigenes Volume, weil er damit beide Grenzen ohne Änderung am vorhandenen Dateisystem setzen kann. Mit Projektquotas kann er ein Dateisystem mitnutzen, auf dem sie bereits aktiv sind. ZFS, Btrfs und externer Speicher nutzen gemeinsame Bereiche und müssen ausdrücklich gewählt werden. Auch `tmpfs` für vollständige Renderläufe müssen Sie ausdrücklich wählen. Bei einem Worker mit Festplattenspeicher kann ein Schritt mit kleinerer Ausgabemenge ein privates tmpfs mit eigener Byte-Grenze und angerechnetem Speicher verwenden.

Ist ein ausdrücklich gewählter Modus nicht mehr verfügbar, zeigt der Status den Grund. Der Worker beginnt erst wieder mit neuen Aufträgen, wenn der Modus funktioniert. Zum Wechseln verwenden Sie die Servereinrichtung.

Bereiten Sie für ZFS, Btrfs und externen Speicher unter `/var/lib/latex-renderer/output-storage` einen eigenen Pfad vor, der root gehört und für Gruppe und andere nicht beschreibbar ist. Der Worker und die zugeordnete UID des rootless Docker-Containers müssen die übergeordneten Verzeichnisse durchqueren können. Die Einrichtung verwaltet dort ihren Arbeitsbereich und dessen Rechte. Partitionen, Dateisysteme, Mounts und Quotas des Hosts ändert sie nicht. Docker bleibt rootless, auch wenn der Host ein LXC-Gast ist.

Öffnen Sie in der Verwaltung **System → Status** und prüfen Sie **Konfigurierter Ausgabemodus**, **Aktiver Ausgabemodus**, **Ausgabedateisystem**, beide Grenzwerte, **Ausgabeschutz** und **Letzte Ausgabeprüfung**, gegebenenfalls auch **Grund für Wechsel oder Fehler**. Dieselben Daten enthält `rendering.output` in `n624-latex admin system status --json`. Auf dem Host zeigt `sudo n624-latex server config status` sie unter `output`. `sudo /usr/bin/n624-latex server setup --plan` enthält Ausgabestatus und Warnungen.

Zum Ändern des Modus starten Sie `sudo /usr/bin/n624-latex server setup --web` oder `--cui` und wählen **Kapazität und Fristen → Ausgabespeichermodus**. Prüfen und übernehmen Sie die Änderung und kontrollieren Sie danach aktiven Modus und Grenzen in der Verwaltung. Für die Automatisierung prüfen Sie `--set runtime.outputMode=MODE` mit `server config preview` und übergeben dann dieselbe Änderung und die zurückgegebene `--approval`-ID an `server config apply`.

## TeX-Umgebung ändern {#tex環境の初期設定}

Die Ersteinrichtung bereitet die Kompilierungsumgebung vor. Zum Hinzufügen von Sprachen oder Ändern der TeX-Live-Version öffnen Sie **Verwaltung → TeX-Umgebung** (`/admin/tex-environment/`). Das folgende Beispiel unterstützt Englisch und Japanisch.

| Einstellung | Empfohlener Wert |
| --- | --- |
| Auswahlmethode | `latest` (bei Tags mit festem Datum eine zur Architektur passende Version wählen) |
| Sprache | `collection-langenglish`, `collection-langjapanese` |
| Reguläre automatische Updates | `weekly` |

Wählen Sie **Auswahlmethode → Datum** und geben Sie `2026-12-03-r2` (`-r2`–`-r99`) unter **Version** ein. Normale Updates werden auf manuell gestellt. Nur bei einem reinen Datum kann ein fehlendes Image lokal erstellt werden. Die Option ist standardmäßig aktiv. Bei `operator.managerBuilder=true` ist ein veröffentlichtes Basis-Image erforderlich.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Prüfen Sie `current.debianSnapshot` in der Ausgabe von `n624-latex admin tex status`.
- Ermitteln Sie die ID mit `n624-latex admin tex history` und rufen Sie die Details mit `n624-latex admin tex operation <id>` auf.

Wählen Sie `daily`, `weekly`, `monthly` oder `manual` für reguläre Updates. Wochen- und Monatstags bleiben fest. Separat aktivierte Sicherheitsupdates erlauben signierte Korrekturen auch im manuellen Modus oder bei festgelegtem Image. `n624-latex admin tex status` zeigt Schweregrad und Korrekturvorschläge, `n624-latex admin tex history` den Verlauf.

- Aus dem öffentlichen GHCR-Paket wird nur das sprachneutrale **Basisimage** geladen und per Digest festgelegt. Der Server baut mit den gewählten Sprachen und dem aktuellen Renderer-Code ein **Laufzeitimage**. Ein lokales Image mit derselben Konfiguration wird wiederverwendet. Laufzeitimages werden nicht extern veröffentlicht.
- Der Build läuft nach dem Schließen des Browsers weiter. Prüfen Sie danach die aktive Umgebung und die Sprachen in der Verwaltung. Scheitert der Download, prüfen Sie HTTPS-Zugriff auf `ghcr.io` und Architekturkompatibilität.

### Automatische Speicherbereinigung {#自動容量整理}

> [!DETAILS] Ungenutzte Images und Build-Cache bereinigen
>
> Standardmäßig bereinigt Image Manager ungenutzte verwaltete Images alle 24 Stunden. Geschützt sind die aktuelle Basis und Laufzeit sowie deren Rollback-Versionen und in der Konfiguration referenzierte Images. Andere können 24 Stunden nach Erstellung entfernt werden. Für den ungenutzten Build-Cache gilt ein Richtwert von 2 GiB, kein Gesamtlimit für Docker.
>
> Ändern Sie die Werte in `/etc/latex-renderer/renderer.env` und übernehmen Sie sie mit `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service`, während kein TeX-Update läuft.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Ältere Render-Images für Vorschauen behalten. Deaktivieren spart Speicherplatz. Fehlt das ursprüngliche Image, wird das aktuelle verwendet. Neue Vorschauen können dann anders aussehen.
> - `INTERVAL_HOURS` akzeptiert `0` zum Abschalten oder ein Intervall von `1` bis `720` Stunden. Ab 5 Minuten nach dem Start wird alle 5 Minuten geprüft, ob eine Bereinigung fällig ist. Eine gemeinsame Sperre verschiebt sie während Updates und Bereitstellungen. Eine manuelle Bereinigung über Web oder CLI entfernt ungeschützte Elemente ohne Abwarten der Aufbewahrungsfrist.
> - `RETENTION_HOURS` erlaubt `0` bis `8760` Stunden und `BUILD_CACHE_MAX_GIB` erlaubt `0` bis `1024` GiB.
> - Seit `1.3.4-rc.2` werden Buildx-Metadaten von Rootless Docker in `.docker/buildx-worker` im Home-Verzeichnis des Workers isoliert, um Rechtekonflikte mit root-Builds zu vermeiden. Die automatische Bereinigung überspringt Images alter Konfigurationen und manuelle Wiederherstellungsverzeichnisse. Löschen Sie einzelne Elemente erst, wenn feststeht, dass sie nicht mehr benötigt werden. Löschen Sie niemals direkt das Docker-Datenverzeichnis.

## Berechtigungen bei Installation und Betrieb {#sudoと通常運用の境界}

Die Ersteinrichtung legt Systembenutzer, Verzeichnisse, `systemd`-Units, Rootless Docker und Schlüsseldateien mit `sudo` an. **Im Normalbetrieb erhalten Web und Verwaltungs-API keine `sudo`-Rechte.**

- **TeX-Änderungen.** Sie werden beim root gehörenden Image Manager über einen Unix-Socket mit beschränkten Zugriffsrechten angefordert.
- **Updates.** Ein Unix-Socket führt zum unprivilegierten Controller des Update Managers, der fest definierte Operationen an einen kurzlebigen root-Hilfsprozess delegiert.
- **Gegenseitiger Ausschluss.** Eine gemeinsame Sperre serialisiert TeX-Änderungen und Updates. Web und API können keine beliebigen Befehle, Pfade oder URLs an root übergeben.

## Konfiguration und Geheimnisse {#設定と秘密情報}

Hostspezifische Einstellungen und Geheimnisse werden außerhalb der Anwendung und des Git-Arbeitsbaums gespeichert, beispielsweise unter `/etc/latex-renderer/`.

| Pfad | Inhalt | Empfohlener Modus |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Zugangsprofil, URL, Grenzen und nicht geheime IdP-Konfiguration | `0640` |
| `/etc/latex-renderer/deployment.env` | Kennungen und Token nur für das Cloudflare-Profil | `0600` |
| `/etc/latex-renderer/update-manager.env` | Unprivilegiertes Bereitstellungskonto | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Bindings und Routen des Produktions-Workers | `0600` |
| `/etc/cloudflared/config.yml` | Eingangsregeln von Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper und Zugangsdaten der Manager | Je nach Datei |
| `/etc/latex-renderer/ticket-keys/` | Signaturschlüssel für Tickets (`TICKET_SIGNING_KEY_DIR`) | Ordner `0750`, Schlüsseldateien `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Clientgeheimnis des OIDC-Profils | `0440` |

> [!WARNING]
> Übernehmen Sie `.env`, Cloudflare-Token, Tunnel-Zugangsdaten, API-Schlüssel, SQLite-Datenbanken, Dokumente, PDFs oder echte unbereinigte Protokolle nicht in Git, Issues oder Hilfeanfragen. Die `*.example` im Repository dienen als Vorlagen für die Felder.

## Manuelle Installation aus einem Tar-Archiv und ältere Versionen {#手動配置-旧版向けの構築手順-tarball-導入}

Bei APT und `sudo /usr/bin/n624-latex server setup` erledigt oder begleitet der Assistent das Entpacken, die Hostvorbereitung und die Eigentümerregistrierung. Öffnen Sie den folgenden Abschnitt bei manueller Bereitstellung von `v1.12.2` oder zur Prüfung von Zugriffsgrenzen und Authentifizierungswechsel.

> [!DETAILS] Mit v1.12.2 herunterladen, prüfen, bereitstellen und Eigentümer registrieren
>
> Verwenden Sie für eine neue manuelle Installation die stabile Version [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2) mit dem Archiv `latex-renderer-server-1.12.2-managed.tar.gz`. Tag und Dateien sind nach Veröffentlichung unveränderlich. Direktbereitstellungen aus dem Entwicklungszweig `main` und lokale `docker build` für TeX sind für den Betrieb nicht unterstützt.
>
> ### v1.12.2 herunterladen und prüfen {#v1-6-9をダウンロードして検証}
>
> Passen Sie `asset=` an `version=` an. Verwenden Sie ab v1.8 `latex-renderer-server-$version-managed.tar.gz`. Lassen Sie bei älteren Versionen `-managed` weg.
>
> Stellen Sie `curl`, `jq`, `tar`, `sha256sum` und eine mit `gh attestation verify` kompatible GitHub CLI bereit. Node.js und Corepack werden später bei der Hostvorbereitung installiert.
>
> Führen Sie Folgendes als normaler Benutzer in derselben Bash-Sitzung aus. Geprüft werden der SHA-256-Wert von GitHub Releases und die Herkunftssignatur von GitHub Actions. Die Herkunftsdaten gehen ohne GitHub-Konto oder Token von der öffentlichen API an `gh`. Scheitert ein Schritt, bleibt `bundle_root` ungesetzt. Beheben Sie die Ursache und versuchen Sie es erneut.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Host vorbereiten {#ホストを準備}
>
> Installieren Sie `setfacl` für Speicherberechtigungen, `bsdtar` zum Entpacken im eingeschränkten Updater und `unzip` für ZIP-Prüfungen. Installieren Sie nach den offiziellen Anleitungen Node.js 26 oder 24 (`/usr/local/bin/node` und `/usr/local/bin/corepack`) und die Werkzeuge für Rootless Docker. Installieren Sie für `cloudflare` zusätzlich `cloudflared`. Update Manager installiert und prüft das festgelegte pnpm mit Corepack für den Bereitstellungsbenutzer.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Initialisieren Sie den Host vom üblichen Bereitstellungskonto und richten Sie Rootless Docker für `latex-render-worker` ein.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Hostspezifische Konfiguration anlegen {#ホスト固有設定を作成}
>
> Setzen Sie bei einer neuen manuellen Installation `RENDERER_OUTPUT_MODE` in `renderer.env`. Der Standard ist `auto`. Voraussetzungen der Modi und das Ändern einer verwalteten Installation beschreibt [Speicher für Render-Ausgaben](/de/docs/self-hosting/#output-storage).
>
> Erstellen Sie in allen Profilen `renderer.env` und konfigurieren Sie `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` und `AUTH_MODE`. Es gibt keinen Alias wie `ADMIN_ALLOWED_ORIGINS`. Der für Browseroperationen erlaubte Ursprung muss exakt `PUBLIC_ORIGIN` entsprechen.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profil `cloudflare`.** Ersetzen Sie `example.com`, `REPLACE_*`, alle UUIDs und die Access-Audience durch die Werte Ihrer Installation. Lassen Sie bei einem fernverwalteten Tunnel die lokale `config.yml` weg und bestätigen Sie zuerst, dass der Konnektor aktiv ist.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **Profil `standalone`.** Installieren Sie Nginx, Caddy oder Apache, kopieren Sie ein Beispiel aus `deploy/reverse-proxy/` und geben Sie FQDN und Zertifikatspfade an. Der Proxy entfernt eingehende `CF-Access-*`-Header und überschreibt die Client-IP. Binden Sie die lokalen Dienste auf Ports 3100 bis 3105 nicht direkt nach außen.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **Bei `AUTH_MODE=oidc`.** Registrieren Sie `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` beim IdP. Setzen Sie in `renderer.env` die Werte `OIDC_ISSUER` und `OIDC_CLIENT_ID` und speichern Sie das Geheimnis separat ohne abschließenden Zeilenumbruch. Eine Anmeldung gilt, bis das ID-Token des IdP abläuft, höchstens aber 8 Stunden. Ist das zu kurz, verlängern Sie die Gültigkeit des ID-Tokens beim IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Dienste bereitstellen {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - Die Erstbereitstellung lädt das unveränderliche veröffentlichte Archiv erneut und prüft es, trennt den root-Kontrollbaum vom unprivilegierten Build-Baum, baut `client-dist` und installiert es unter `/opt/latex-renderer/releases/$release_id`. Hosts mit bestehender Datenbank oder vorhandenem `current` werden abgewiesen. Verwenden Sie danach das normale Updateverfahren.
> - Prüfen Sie vor der Bereitstellung `renderer.env` (Eigentümer root, Modus `0640`, keine doppelten Schlüssel), `PUBLIC_ORIGIN`, die Authentifizierungseinstellungen sowie Eigentümer, Rechte und Länge des Peppers und der Geheimnisse, ohne deren Werte anzuzeigen.
> - Der Updater liegt getrennt unter `/opt/latex-renderer/updater`, wie in `docs/independent-updater.md` im Repository beschrieben. Nur die primäre Gruppe des Bereitstellungsbenutzers kann `/opt/latex-renderer/update-staging` durchqueren. Jeder Zwischenstand ist mit `0700` isoliert und wird nach Abschluss oder, bei Unterbrechung, bei einem späteren Start nach Ablauf von 24 Stunden bereinigt.
>
> ### Öffentliche Zugriffsgrenzen {#公開境界}
>
> - **`cloudflare-access`.** Schützen Sie `/auth/*`, `/app/`, `/admin/` und `/oauth/authorize` über dieselbe Access-Anwendung für menschliche Benutzer und prüfen Sie die Audience auch am Ursprung. Achten Sie bei Cloudflare mit OIDC oder Passwort darauf, dass Access `/auth/*` nicht blockiert. Dokumentation und Downloads sind öffentlich. Worker Routes bedienen nur den öffentlichen Teil der Render-API. Ordnen Sie die Eingangsregeln des Tunnels mit spezifischen API- und Verwaltungspfaden zuerst, danach dem Web als Standard und zuletzt `http_status:404`.
> - **`standalone`.** Ein TLS-Reverse-Proxy verteilt Anfragen nach Pfad an lokale Dienste. Nur kleine JSON-Ticketoperationen gehen an das Standalone Gateway auf Port 3105. Das Nginx-Beispiel begrenzt Verbindungen und Anfrageraten für Passwortanmeldung und Ticket-API. Caddy und Apache ohne Erweiterungen bieten keine entsprechende Begrenzung pro Client. Diese muss daher am Load Balancer oder beim Anbieter erfolgen. Halten Sie `/internal/*`, Datenbank und Verwaltungssockets privat.
>
> ### Erster Eigentümer {#最初のowner}
>
> Die externe Identität wird über `provider + issuer + subject`, die Passwortidentität über `login name` bestimmt. Die E-Mail-Adresse dient nur zur Anzeige. Konten werden weder anhand identischer E-Mail-Adressen verknüpft noch bei der Anmeldung automatisch erstellt. Führen Sie das Verfahren der gewählten Methode einmal aus.
>
> **Cloudflare Access oder OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Lokales Passwort (Beispielname `owner`)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### AUTH_MODE später ändern {#後からauth-modeを変更する場合}
>
> Verwenden Sie dieses Verfahren, wenn der [Serverassistent](/de/docs/server-setup/) nicht verfügbar ist.
> Erstellen Sie ein verschlüsseltes Backup und stoppen Sie die Verwaltungs-API. Ergänzen Sie mit der unveränderlichen Benutzer-ID aus der Verwaltung oder aus `users list` (Format `user_...`) die neue Anmeldemethode. Das Überschreiben bestehender Zugangsdaten wird abgewiesen, bestehende Sitzungen werden widerrufen. Ändern Sie anschließend `renderer.env` und starten Sie API und Web neu. Behalten Sie die bisherigen Zugangsdaten, bis die Anmeldung im privaten Fenster geprüft ist.
>
> Führen Sie zunächst die folgende Vorbereitung und danach nur die Befehle für das Zielverfahren aus.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **Zum Wechseln auf OIDC oder Cloudflare Access** geben Sie `oidc` oder `cloudflare-access` ein.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Zum Wechseln auf Passwort** verwenden Sie die verdeckte Eingabe.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
