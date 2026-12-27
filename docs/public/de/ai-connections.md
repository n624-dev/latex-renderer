---
slug: ai-connections
category: KI und MCP
title: KI-Verbindungen (Eigener Server)
description: ChatGPT oder Claude mit dem eigenen Renderer verbinden und Zugriffe verwalten.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "46f84eccb893"
translatedFrom: "73262aaff6c1"
---

So verbinden Sie Ihren eigenen Server über das öffentliche Gateway. [KI-Verbindungen (Diese Website)](/de/docs/mcp/)

Das gehostete Gateway leitet Anfragen weiter. Für die Verarbeitung benötigen Sie ein Konto auf einem selbst gehosteten LaTeX Renderer mit aktivierter KI-Anbindung. Ihr Renderer speichert Dokumente, Aufträge und Ergebnisse.

## App hinzufügen {#アプリを追加する}

Die Administration muss einmalig das HTTPS-Relay oder den Agenten aktivieren. Die URL in beiden Tabellen gehört zum **öffentlichen Gateway**.

**ChatGPT** — Aktivieren Sie in den App-Einstellungen der Webversion den Entwicklermodus und erstellen Sie eine App.

| Feld | Wert |
| --- | --- |
| Name | Ein bisher unbenutzter Name |
| MCP-Server-URL | `https://latex-mcp.n624.jp/mcp` |
| Authentifizierung | OAuth |
| Client-ID und Client-Geheimnis | Beide Felder leer lassen |

**Claude** — Öffnen Sie bei den Plugins das Menü zum Hinzufügen und wählen Sie einen benutzerdefinierten Konnektor.

| Feld | Wert |
| --- | --- |
| Server-URL | `https://latex-mcp.n624.jp/mcp` |
| Name | Beliebiger Name |
| Anmeldeverfahren | OAuth (automatisch erkannt) |
| OAuth-Client | `Claude's OAuth client (CIMD)` |
| Zusätzliche Header | Keine |

Die Einträge in beiden Verzeichnissen stehen noch aus. Prüfen Sie bei Bedarf Tarif und Arbeitsbereich.

Bei beiden Apps fragt das Gateway anschließend nach der **Adresse Ihres eigenen LaTeX Renderers**, etwa `latex.example.com`. Melden Sie sich mit Ihrem LaTeX Renderer-Konto an. Für einen privaten Server verwenden Sie einen Verbindungscode.

Prüfen Sie, wer den Zugriff anfordert und wohin der Browser zurückkehrt. Stimmen die Domains überein, erscheint die Domain nur einmal. Verlassen Sie sich nicht allein auf **Von der App angegebener Name (nicht überprüft)**. Wählen Sie bei unerwarteten Anfragen oder Weiterleitungen an eine lokale App **Abbrechen**.

## Verbindung zum Renderer wählen {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Bei öffentlichem HTTPS mit Weiterleitung über Port 443 geben Sie unter **Ihre LaTeX Renderer-Adresse** einen Namen wie `latex.example.com` ein oder fügen Sie die Seitenadresse aus dem Browser ein. Wählen Sie **Weiter**, melden Sie sich am Renderer an und erlauben Sie den Zugriff.

### Agent {#エージェント}

Stellen Sie sicher, dass Sie Renderer etwa über LAN oder VPN erreichen.

1. Für private Server muss die Administration einen Agenten registrieren und starten, der das Gateway kontaktiert. Wählen Sie **Mein Server ist über das Internet nicht erreichbar** → **Verbindungscode anfordern**.
2. Melden Sie sich bei Renderer an und öffnen Sie **KI-Verbindungen** im Kontomenü. Fehlt der Eintrag, hängen Sie `/oauth/relay` an die Serveradresse an und öffnen Sie diese Adresse. Geben Sie unter **Verbindungscode** die acht Ziffern ein und wählen Sie **Weiter**. Ab dem Öffnen der Zustimmungsseite haben Sie standardmäßig fünf Minuten für die Freigabe. Dann verfällt der Code.
3. Prüfen Sie App und Rechte. Wählen Sie **Zugriff erlauben** und im ursprünglichen Browser **Genehmigung prüfen**.

### Berechtigungen {#権限}

Voreingestellt sind `mcp:read` und `mcp:render`. In Renderer können Sie das Abbrechen von Aufträgen und das Löschen gespeicherter Projekte und Ergebnisse einzeln erlauben. Beide Optionen sind anfangs aus. Zum Löschen ist Lese- oder Renderzugriff nötig. Sie können ihn gleichzeitig gewähren. Verbinden Sie sich erneut, um Rechte hinzuzufügen. Nur erlaubte Werkzeuge werden angezeigt. Aktualisieren Sie bei Bedarf die Liste in der App.

- **Dokumente und Ergebnisse ansehen** (`mcp:read`) — Die App kann auch Protokolle und Einstellungen lesen und Dateien herunterladen.
- **Dokumente erstellen, bearbeiten und konvertieren** (`mcp:render`) — Die App kann auch Dateien im Dokument hinzufügen und entfernen.
- **Abbrechen von Konvertierungen erlauben** (`mcp:cancel`) — Die App kann wartende und laufende Konvertierungen abbrechen.
- **Löschen von Projekten und Konvertierungsergebnissen erlauben** (`mcp:delete`) — Die App kann auch Revisionen löschen, die Aufbewahrungsdauer der Ergebnisse ändern und die endgültige Version festlegen.

Bei älteren Renderern über HTTPS zeigt das Gateway das leere Kontrollkästchen zum Abbrechen nur auf Anfrage der App an. Löschen erfordert eine ausdrückliche Anfrage und bereits erteilte Lese- oder Renderrechte.

Wenn Sie eine Berechtigung auswählen sollen, gehen Sie zurück und wählen Sie eine aus. Bei einer Verbindung per Code über einen älteren Agenten zeigt Renderer das leere Kästchen zum Abbrechen nur auf Anfrage der App an. Löschen können Sie so nicht erlauben.

Prüfen Sie **Server**, **Konto** und **Berechtigungen** am Gateway und wählen Sie **Verbindung bestätigen**.

**Erste Nachricht zum Prüfen der Verbindung**

> Kann ich auf diesem Server LuaLaTeX und TikZ verwenden? Bitte prüfe das, bevor du etwas kompilierst.

## Anhänge und Downloads {#添付とダウンロード}

Bei aktivierter Übernahme aus ChatGPT sind ein TeX-ZIP, 2–100 einzelne Dateien oder ein PDF zur Prüfung möglich. Für das PDF gelten höchstens 20 MiB. Original und Bericht bleiben ab Annahme eine Stunde zugänglich.

Standardmäßig erlaubt Renderer 20 MiB pro ZIP und nach dem Entpacken insgesamt 100 MiB bei höchstens 500 Dateien.

Bei HTTPS ruft der Renderer die Dateien ab, beim Agenten das Gateway.

Native Übertragungen in Claude erfordern einen Verzeichniseintrag, einen zugelassenen Host und ein berechtigtes Konto. Bei aktivierter Übertragung akzeptiert Claude pro Upload ein ZIP, 1–10 nicht leere Dateien oder ein PDF zur Prüfung und bietet bis zu zehn Downloads je Antwort an.

Die Beispielkonfiguration erlaubt insgesamt 20 MiB je Agentenimport und 200 MiB pro Download. Weitere Grenzen setzen Server und App. Öffnen Sie geschützte PDF- oder TeX-ZIP-Links im Browser der Freigabe. Geben Sie Links nicht weiter. Fordern Sie nach Ablauf (standardmäßig zehn Minuten) einen neuen Link an. Nutzen Sie für große Dateien die Weboberfläche.

## Verbindungen verwalten {#接続を管理する}

Öffnen Sie [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) im Browser der Freigabe. Nach spätestens 30 Tagen ist eine neue Verbindung über die App nötig.

- **Verbindung trennen** — Beendet diesen Zugriff. Dokumente bleiben erhalten. Mit **Verbindung vergessen** löschen Sie anschließend den Eintrag.
- **Verbindungsart ändern** — Bestätigen Sie die andere Methode mit demselben Konto am selben Renderer. Rechte und Laufzeit lassen sich dabei nicht erweitern.
- **Erneut anmelden** — Bestätigen Sie bei HTTPS auf Aufforderung die bisherigen Rechte mit dem ursprünglichen Konto und wählen Sie **Anmeldung bestätigen**.

Das Gateway speichert Verbindungsdaten, Kontokennungen, gegebenenfalls die von Renderer übermittelten Anzeigenamen, Freigaben und verschlüsselte HTTPS-Zugangsdaten. Der private Agentenschlüssel bleibt lokal. Quellen, Anhänge und Ergebnisse werden weitergeleitet und nicht dauerhaft gespeichert. Beachten Sie auch die Datenschutzregeln des KI-Dienstes.

## Fehler beheben {#接続できないとき}

- **Die Verbindung zu Renderer konnte nicht überprüft werden** — Prüfen Sie die öffentliche HTTPS-URL, die Renderer-Version und die Relay-Einstellungen und versuchen Sie es erneut.
- `agent_upgrade_required` / `renderer_upgrade_required` — Bitten Sie die Administration, Agent und Renderer zu aktualisieren.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Lassen Sie die Importeinstellungen prüfen. Prüfen Sie bei einem abgelaufenen Link vor dem erneuten Anhängen derselben Dateien, ob der Import bereits erfolgreich war.
- Bei `invalid_client` URL prüfen und App erneut registrieren.
- Bei ungültigem Code neu beginnen. Bei **Offline** den Agenten prüfen lassen.
- Bei **In Wartung** oder `429` warten. Nach einer Unterbrechung vor dem erneuten Absenden den Auftrag prüfen.

## Serververwaltung {#管理者向けの操作}

Öffnen Sie **HTTPS-Relay** in der Servereinrichtung, um die öffentliche Adresse zu prüfen. `/mcp` und `/.well-known/oauth-protected-resource/mcp` müssen über HTTPS auf Port 443 erreichbar sein.

Auch `sudo n624-latex server ai https status --json` zeigt den Status. Prüfen Sie die Vorschau mit `sudo n624-latex server ai https enable` oder `sudo n624-latex server ai https disable` und bestätigen Sie mit demselben Befehl und `--approval ID`. Normalerweise startet Remote MCP neu. Ist der Dienst gestoppt oder ausgefallen, speichert das Setup die Deaktivierung, ohne ihn zu starten. Beim nächsten Start bleibt das Relay aus. Beim Ausschalten bleibt der gemeinsame Schlüssel für den Agenten erhalten.

`server ai` akzeptiert weiterhin den alten Namen `server chatgpt`. `--skip` verschiebt die Einrichtung. Registrieren Sie den Agenten mit `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Richten Sie den Dienst separat ein und starten Sie ihn. Prüfen Sie ihn mit `sudo n624-latex server ai --status`.

`--stop` stoppt und deaktiviert den Dienst. `--retire-key` widerruft zuerst den Schlüssel und stoppt und deaktiviert dann den Dienst. Zur Schlüsselrotation ergänzen Sie den Registrierungsbefehl um `--rotate-agent-key`. Starten Sie nach erfolgreicher Schlüsselrotation den Agentendienst neu. Wenn Sie sich nach `--retire-key` erneut registrieren, führen Sie stattdessen `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` aus.
