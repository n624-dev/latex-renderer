---
slug: ai-connections
category: KI und MCP
title: KI-Verbindungen (Eigener Server)
description: ChatGPT oder Claude mit dem eigenen Renderer verbinden und Zugriffe verwalten.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "ff2305d97282"
translatedFrom: "c8b74e2519c7"
---

So verbinden Sie Ihren eigenen Server über das öffentliche Gateway. [KI-Verbindungen (Diese Website)](/de/docs/mcp/)

Das gehostete Gateway leitet Anfragen weiter. Für die Verarbeitung benötigen Sie ein Konto auf einem selbst gehosteten LaTeX Renderer mit aktivierter KI-Anbindung. Ihr Renderer speichert Dokumente, Aufträge und Ergebnisse.

## App hinzufügen {#アプリを追加する}

Die Administration muss einmalig das HTTPS-Relay oder den Agenten aktivieren. Bei HTTPS geben Sie Ihre Serveradresse danach auf der Gateway-Seite an.

**Öffentliches Verzeichnis von Claude**

Öffnen Sie `Connectors` → `Discover` und wählen Sie `LaTeX Renderer`. Stellen Sie mit `Connect` oder `Install` die Verbindung her.

**Alternative für Claude**

1. Wählen Sie auf der Seite für Konnektoren `Add` → `Custom` → `Web`, um einen benutzerdefinierten Konnektor hinzuzufügen.
2. Geben Sie einen Namen und die URL des öffentlichen Gateways `https://latex-mcp.n624.jp/mcp` ein und wählen Sie `Continue`.
3. Behalten Sie die erkannten OAuth-Einstellungen bei. Wählen Sie unter `OAuth client` die Option `Use Claude’s published identity (Recommended)`. Wählen Sie `Add`, ohne zusätzliche Header einzutragen.

LaTeX Renderer ist noch nicht im ChatGPT-Verzeichnis aufgeführt. Die Tabelle zeigt die manuellen Einstellungen für ChatGPT und für einen benutzerdefinierten Konnektor in Claude.

| Feld | ChatGPT | Claude |
| --- | --- | --- |
| Erster Schritt | Aktivieren Sie in den App-Einstellungen der Webversion den Entwicklermodus und erstellen Sie eine App. | Wählen Sie auf der Seite für Konnektoren `Add` → `Custom` → `Web`, um einen benutzerdefinierten Konnektor hinzuzufügen. |
| Name | Ein bisher unbenutzter Name | Beliebiger Name |
| MCP-Server-URL | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Authentifizierung | OAuth | OAuth (automatisch erkannt) |
| Client-ID und Client-Geheimnis | Beide Felder leer lassen | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Zusätzliche Header | — | Keine |

Prüfen Sie bei Bedarf Tarif und Arbeitsbereich.

## Verbindung zum Renderer wählen {#renderer-への接続方式を選ぶ}

Prüfen Sie, wer den Zugriff anfordert und wohin der Browser zurückkehrt. Stimmen die Domains überein, erscheint die Domain nur einmal. Verlassen Sie sich nicht allein auf **Von der App angegebener Name (nicht überprüft)**. Wählen Sie bei unerwarteten Anfragen oder Weiterleitungen an eine lokale App **Abbrechen**.

### HTTPS {#https}

Bei öffentlichem HTTPS mit Weiterleitung über Port 443 geben Sie unter **Ihre LaTeX Renderer-Adresse** einen Namen wie `latex.example.com` ein oder fügen Sie die Seitenadresse aus dem Browser ein. Wählen Sie **Weiter**, melden Sie sich am Renderer an und prüfen Sie vor der Freigabe das Konto oben rechts.

### Agent {#エージェント}

Stellen Sie sicher, dass Sie Renderer etwa über LAN oder VPN erreichen.

1. Für private Server muss die Administration einen Agenten registrieren und starten, der das Gateway kontaktiert. Wählen Sie **Verbindungscode anfordern**.
2. Melden Sie sich bei Renderer an und öffnen Sie **KI-Verbindungen** im Kontomenü. Fehlt der Eintrag, hängen Sie `/oauth/relay` an die Serveradresse an und öffnen Sie diese Adresse. Geben Sie unter **Verbindungscode** die acht Ziffern ein und wählen Sie **Weiter**. Ab dem Öffnen der Zustimmungsseite haben Sie standardmäßig fünf Minuten für die Freigabe. Dann verfällt der Code.
3. Prüfen Sie App und Rechte. Wählen Sie **Zugriff erlauben** und im ursprünglichen Browser **Genehmigung prüfen**.

### Berechtigungen {#権限}

Voreingestellt sind `mcp:read` und `mcp:render`.

- **Dokumente und Ergebnisse ansehen** (`mcp:read`) — Die App kann auch Protokolle und Einstellungen lesen und Dateien herunterladen.
- **Dokumente erstellen, bearbeiten und konvertieren** (`mcp:render`) — Die App kann auch Dateien im Dokument hinzufügen und entfernen.
- **Abbrechen von Konvertierungen erlauben** (`mcp:cancel`) — Die App kann wartende und laufende Konvertierungen abbrechen.
- **Löschen von Projekten und Konvertierungsergebnissen erlauben** (`mcp:delete`) — Die App kann auch Revisionen löschen, die Aufbewahrungsdauer der Ergebnisse ändern und die endgültige Version festlegen.
- **Persönliche Schriftarten herunterladen und registrieren** (`mcp:fonts:prepare`) — Die App darf nur Ihre eigenen Schriftarten herunterladen und registrieren. Ohne diese Auswahl erscheinen die zugehörigen Werkzeuge nicht in der Liste. Standardmäßig deaktiviert. Diese Version speichert nur Ihre Auswahl. Sie lädt keine Schriftarten herunter und registriert keine. [Geänderte Berechtigungen seit v1.12.2 Stable](/de/docs/updates/#permission-changes)

In Renderer können Sie das Abbrechen von Aufträgen und das Löschen gespeicherter Projekte und Ergebnisse einzeln erlauben. Beide Optionen sind anfangs aus. Zum Löschen ist Lese- oder Renderzugriff nötig. Sie können ihn gleichzeitig gewähren. Verbinden Sie sich erneut, um Rechte hinzuzufügen. Nur erlaubte Werkzeuge werden angezeigt. Aktualisieren Sie bei Bedarf die Liste in der App.

Bei älteren Renderern über HTTPS zeigt das Gateway das leere Kontrollkästchen zum Abbrechen nur auf Anfrage der App an. Löschen erfordert eine ausdrückliche Anfrage und bereits erteilte Lese- oder Renderrechte.

Wenn Sie eine Berechtigung auswählen sollen, gehen Sie zurück und wählen Sie eine aus. Bei einer Verbindung per Code über einen älteren Agenten zeigt Renderer das leere Kästchen zum Abbrechen nur auf Anfrage der App an. Löschen können Sie so nicht erlauben.

Prüfen Sie **Server**, **Konto** und **Berechtigungen** am Gateway und wählen Sie **Verbindung bestätigen**.

**Erste Nachricht zum Prüfen der Verbindung**

> Kann ich auf diesem Server LuaLaTeX und TikZ verwenden? Bitte prüfe das, bevor du etwas kompilierst.

## Anhänge und Downloads {#添付とダウンロード}

**ChatGPT** benötigt den Import über Datei-URLs. Bei HTTPS ruft der Renderer die Dateien ab, beim Agenten das Gateway.

Möglich sind ein TeX-ZIP, 2–100 einzelne Dateien oder ein PDF zur Prüfung. Für das PDF gelten höchstens 20 MiB. Original und Bericht bleiben ab Annahme eine Stunde zugänglich.

[Ergebnis eines Anhangimports abrufen](/de/docs/mcp/#添付の取り込み結果を確認する) / [PDF aus ChatGPT prüfen](/de/docs/mcp/#chatgptに添付したpdfを検査する)

Native Übertragungen in **Claude** erfordern einen Verzeichniseintrag, einen zugelassenen Host und ein berechtigtes Konto. Ein eigener Konnektor allein reicht nicht. Aktivieren Sie die Dateiübertragung in Claude. Native Uploads sind standardmäßig aus und erfordern ein vom Gateway zugelassenes Profil mit `mcp:render`.

Bei aktivierter Übertragung akzeptiert Claude pro Upload ein ZIP, 1–10 nicht leere Dateien oder ein PDF zur Prüfung und bietet bis zu zehn Downloads je Antwort an.

Falls die App keine Dateien senden kann, laden Sie eine ZIP-Datei [in der Renderer-Webanwendung](/de/docs/web/) hoch oder [senden Sie sie in Blöcken](/de/docs/mcp/#chunked-upload).

Standardmäßig erlaubt Renderer 20 MiB pro ZIP und nach dem Entpacken insgesamt 100 MiB bei höchstens 500 Dateien.

Die Beispielkonfiguration erlaubt insgesamt 20 MiB je Agentenimport und 200 MiB pro Download. Weitere Grenzen setzen Server und App. Öffnen Sie geschützte PDF- oder TeX-ZIP-Links im Browser der Freigabe. Geben Sie Links nicht weiter. Fordern Sie nach Ablauf (standardmäßig zehn Minuten) einen neuen Link an. Nutzen Sie für große Dateien die Weboberfläche.

## Verbindungen verwalten {#接続を管理する}

Öffnen Sie [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) im Browser der Freigabe. Nach spätestens 30 Tagen ist eine neue Verbindung über die App nötig.

- **Verbindung trennen** — Beendet diesen Zugriff. Dokumente bleiben erhalten. Mit **Verbindung vergessen** löschen Sie anschließend den Eintrag.
- **Verbindungsart ändern** — Bestätigen Sie die andere Methode mit demselben Konto am selben Renderer. Rechte und Laufzeit lassen sich dabei nicht erweitern.
- **Erneut anmelden** — Bestätigen Sie bei HTTPS auf Aufforderung die bisherigen Rechte mit dem ursprünglichen Konto und wählen Sie **Anmeldung bestätigen**.

Das Gateway speichert Verbindungsdaten, Kontokennungen, gegebenenfalls die von Renderer übermittelten Anzeigenamen, Freigaben und verschlüsselte HTTPS-Zugangsdaten. Der private Agentenschlüssel bleibt lokal. Quellen, Anhänge und Ergebnisse werden weitergeleitet und nicht dauerhaft gespeichert. Beachten Sie auch die Datenschutzregeln des KI-Dienstes.

## Fehler beheben {#接続できないとき}

- Wenn sich nach der HTTPS-Anmeldung zwei identische Bestätigungsseiten gleichzeitig öffnen, bestätigen Sie die Verbindung nur auf einer davon.
- **Die Verbindung zu Renderer konnte nicht überprüft werden** — Prüfen Sie die öffentliche HTTPS-URL, die Renderer-Version und die Relay-Einstellungen und versuchen Sie es erneut.
- `agent_upgrade_required` / `renderer_upgrade_required` — Bitten Sie die Administration, Agent und Renderer zu aktualisieren.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Der Import ist deaktiviert. Bitten Sie die Administration um Freischaltung. [Anhänge in ChatGPT](/de/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Prüfen Sie, ob der Ursprung der Datei zugelassen ist. [Anhänge in ChatGPT](/de/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Prüfen Sie bei einem abgelaufenen Link vor dem erneuten Anhängen derselben Dateien, ob der Import bereits erfolgreich war. [Ergebnis eines Anhangimports abrufen](/de/docs/mcp/#添付の取り込み結果を確認する)
- Warten Sie bei `gateway_busy` bitte `retryAfterSeconds` Sekunden. Prüfen Sie bei fehlender Antwort das Ergebnis, bevor Sie einen Schreibvorgang wiederholen.
- `SVG_NOT_RETRYABLE` — Wiederholen Sie nur die SVG-Erstellung, wenn das PDF fertig ist und SVG fehlgeschlagen ist.
- `RETENTION_CONFLICT` — Prüfen Sie Speichermodus und Schutz. Nur ungeschützte Ergebnisse lassen sich im Einzelmodus anheften. Aufheben können Sie nur bestehenden Schutz. Ändern Sie die Frist nur für verfügbare, ungeschützte Ergebnisse, die nicht mehr verwendet werden.
- Bei `invalid_client` URL prüfen und App erneut registrieren.
- Bei ungültigem Code neu beginnen. Bei **Offline** den Agenten prüfen lassen.
- Bei **In Wartung** oder `429` warten. Nach einer Unterbrechung vor dem erneuten Absenden den Auftrag prüfen.

## Serververwaltung {#管理者向けの操作}

- [Renderer mit dem öffentlichen Gateway verbinden](/de/docs/self-hosting/#ai-relay)
- [Anhänge in ChatGPT](/de/docs/self-hosting/#chatgpt-attachments)
- [Eigenes öffentliches Gateway betreiben](/de/docs/self-hosting/#public-mcp-gateway)
