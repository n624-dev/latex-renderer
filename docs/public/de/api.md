---
slug: api
category: API
title: Öffentliche API
description: Senden Sie ein ZIP über HTTP, fragen Sie den Status der Umwandlung ab und laden Sie das PDF herunter.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "adf206bef61f"
translatedFrom: "ce91cc588729"
---

## Ablauf {#利用の流れ}

Bereiten Sie einen Render-API-Schlüssel (`lrk_...`) und eine [kompatible ZIP-Datei](/de/docs/projects/#構成) vor. Den gesamten Ablauf können Sie mit dem [curl-Beispiel](#curlの例) testen.

1. **Quellen reservieren.** Berechnen Sie die ZIP-Größe in Byte und den SHA-256-Wert. Reservieren Sie den Quelldatensatz (Source) mit `POST /api/v1/source-tickets`.
2. **ZIP hochladen.** Nur wenn `uploadRequired` den Wert `true` hat, senden Sie das ZIP mit der zurückgegebenen URL und dem kurzlebigen `uploadTicket` per `PUT`. Liegt bereits ein identisches gültiges ZIP desselben Benutzers vor, wird es wiederverwendet.
3. **Auftrag erstellen.** Geben Sie die vorbereitete `sourceId` und den relativen Pfad des Hauptdokuments (`entrypoint`) in `POST /api/v1/render-tickets` an. Für eine einmalige Umwandlung können Sie auch den [früheren Ablauf](#ジョブ作成) verwenden, der die Schritte 1 bis 3 zusammenfasst.
4. **Status prüfen und herunterladen.** Fragen Sie mit dem kurzlebigen `jobTicket` regelmäßig `GET /api/v1/jobs/{jobId}` ab und rufen Sie nach Abschluss das PDF und weitere Dateien ab.

OpenAPI-Definitionen beschreiben [Reservierungen und Auftragserstellung (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) sowie [Uploads und Download der Ergebnisse (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Authentifizierung und Berechtigungsbereiche {#認証とスコープ}

Übermitteln Sie alle Zugangsdaten im HTTP-Header `Authorization: Bearer <TOKEN>`.

- **API-Schlüssel (`lrk_...`).** Für Reservierung von Quellen, Auftragserstellung, Projektverwaltung, erneute Ausstellung von Auftragstoken (`job-tickets`) und SVG-Wiederholungen.
  - `render:create` erlaubt das Erstellen von Aufträgen, das Anlegen, Umbenennen und Entfernen von Projekten sowie das Speichern und Schützen von Revisionen.
  - `render:read:own` erlaubt die Erneuerung kurzlebiger Token für eigene Aufträge und das Abrufen von Projekten und Verlauf.
  - `render:project:read` — Dateien, Unterschiede und Source-ZIPs gespeicherter Revisionen lesen, den Speicherverbrauch des Projekts abrufen und die Bereinigung von Revisionen planen. Wählen Sie diese Berechtigung beim Ausstellen des Schlüssels ausdrücklich aus.
  - `render:project:state:read` — Dokumentbedingungen, übernommene Revision und PDF-Prüfvermerke lesen.
  - `render:project:state:write` — Dokumentbedingungen ändern, eine Revision übernehmen und eine PDF-Prüfung festhalten.
  - `render:project:delete` — Bereinigung gespeicherter Revisionen ausführen.
  - `render:draft:read` — Metadaten und Dateien des gemeinsamen Entwurfs lesen.
  - `render:draft:write` — Gemeinsame Entwürfe öffnen, bearbeiten und speichern.
  - `render:pdf:inspect` — PDF-Untersuchungen für Aufträge dieses Schlüssels anfordern und lesen.
  - `render:fonts:prepare` — Local MCP darf nur private Schriften des Schlüsselinhabers abrufen und registrieren. Ohne Auswahl bleibt das Werkzeug in der Liste ausgeblendet. Zusätzlich sind `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` erforderlich. Durch Schlüsselwechsel, Updates oder erneutes Verbinden erhalten bestehende Schlüssel diese Berechtigung nicht. [Geänderte Berechtigungen seit v1.12.2 Stable](/de/docs/updates/#permission-changes)
- **Kurzlebige Token (`uploadTicket` und `jobTicket`).** Für ZIP-Upload, Statusabfrage, Abbruch, Dateidownload und Löschung eines Auftrags. Zum Abbrechen oder Löschen mit einem erneuerten Ticket braucht der Schlüssel auch `render:create`.

Wählen Sie die Berechtigungen zum Lesen oder Ändern des Dokumentstatus und zum Ausführen der Revisionsbereinigung beim Ausstellen des Schlüssels ausdrücklich aus.

> [!WARNING]
> Halten Sie API-Schlüssel, `uploadTicket` und `jobTicket` aus Protokollen, URL-Abfrageparametern und Eingabe-ZIPs heraus.

Wird ein API-Schlüssel in der Verwaltung rotiert, kann der neue Schlüssel für vorhandene Aufträge Token erneuern, die Erstellungsantwort mit derselben `Idempotency-Key` erneut abrufen und die SVG-Extraktion wiederholen. Der alte Schlüssel und seine Token werden sofort ungültig. Wartende Aufträge können fortgesetzt werden, wenn der neue Schlüssel rendern darf. Das gilt für Rotationen nach dem Upgrade.

Unabhängig ausgestellte Schlüssel erhalten bei diesen Vorgängen `404`, auch wenn sie zum selben Dienstkonto gehören. Widerrufen Sie einen kompromittierten Schlüssel. Quellen und gespeicherte Projekte teilt ein Benutzer über alle seine Schlüssel hinweg. Aus einer gemeinsamen Quelle kann er einen neuen Auftrag erstellen. Steht bei einem Verlaufseintrag `detailAccess: "different_connection"`, öffnen Sie die Details über die Verbindung, der der Auftrag gehört.

## API-Endpunkte {#apiエンドポイント}

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Auftragsverlauf (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Prüfen, ob das Gateway antwortet. Keine Authentifizierung nötig. HEAD liefert keinen Inhalt. |
| `GET` | `/api/v1/source-tickets` | Aktuelle ZIP-Grenzen mit einem Rendering-API-Schlüssel abrufen |
| `POST` | `/api/v1/source-tickets` | Quellen reservieren oder ein ZIP desselben Benutzers wiederverwenden |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Eingabe-ZIP hochladen und prüfen |
| `GET` | `/api/v1/sources/downloads/list` | Quellen für einmalige Renderings auflisten, neueste zuerst (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Status, Ablaufzeit und Dateiliste einer Quelle für ein einmaliges Rendering abrufen |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Original-ZIP einer Quelle für ein einmaliges Rendering herunterladen |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Eine Datei über `path` in ihren Originalbytes herunterladen |
| `POST` | `/api/v1/render-tickets` | Auftrag aus Quellen erstellen, SVG wiederholen oder Upload für einen einzelnen Auftrag reservieren |
| `POST` | `/api/v1/job-tickets/{jobId}` | `jobTicket` für einen eigenen Auftrag neu ausstellen |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Ausgaben eines beendeten Auftrags als ein ZIP abrufen (mit Quelle bei `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | ZIP im früheren Einzelauftragsablauf direkt hochladen |
| `GET` | `/api/v1/jobs/{jobId}` | Status und Fehler des Auftrags abrufen |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Wartenden oder laufenden Auftrag abbrechen |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | PDF, Protokolle, strukturierte Fehler oder SVG abrufen |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Vorschau `page-N.png` abrufen (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Abgeschlossenen Auftrag zum Löschen vormerken |
| `GET` / `POST` | `/api/v1/projects` | Gespeicherte Projekte auflisten oder anlegen |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Details und Revisionen abrufen, Projekt umbenennen oder entfernen (Eintrag ausblenden) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Metadaten und Dateiliste des gemeinsamen Entwurfs abrufen |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Text aus der angegebenen Entwurfsversion lesen |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Gemeinsamen Entwurf öffnen |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Mehrere Änderungen auf genau diese Entwurfsversion anwenden |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | PDF-Vorschau der angegebenen Version erzeugen oder wiederverwenden |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Entwurf als unveränderliche Revision speichern |

### Umgebung, Schriftarten und Diagnose {#api-environment}

Ergebnisse mit `not_checked` sind ungeprüft. Die Paketsuche kann auch Namen von Distributionen und Hilfsdateien finden.

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Render-Umgebung und Grenzen abrufen |
| `GET` | `/api/v1/environment/profiles` | Autorenprofile und ihren Prüfstatus abrufen |
| `POST` | `/api/v1/environment/packages/check` | Prüfen, ob die angegebenen Pakete installiert sind |
| `GET` | `/api/v1/environment/packages/search` | Paketnamen suchen |
| `GET` | `/api/v1/fonts` | Schriften auflisten (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Benötigte Schriften prüfen (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Schriftpaket importieren (Nur für Administratoren, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Schriftpaket exportieren (Nur für Administratoren, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Schriftspeicher prüfen (Nur für Administratoren, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Schrift hochladen (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Schriftdetails anzeigen (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Für alle freigeben (nur Administratoren) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Schrift deaktivieren (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Schrift löschen (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Prüfen, ob die angegebenen Schriften installiert sind |
| `GET` | `/api/v1/environment/fonts/search` | Schriftnamen suchen |
| `POST` | `/api/v1/environment/requirements/check` | Anforderungen des Dokuments mit der Runtime vergleichen |
| `POST` | `/api/v1/environment/requirements/probe` | Kleines Testdokument einreihen oder dessen Ergebnis lesen |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Neuen Auftrag mit den aufbewahrten Quellen und Einstellungen eines abgeschlossenen Auftrags einreihen |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Ausschnitt der Diagnose lesen |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Protokoll nach Byte-Position oder Zeilennummer lesen |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Kennungen von Eingaben, Runtime und Ausgaben des Auftrags lesen |
| `POST` | `/api/v1/pdf-inspections/compare` | Untersuchungsergebnisse zweier PDFs vergleichen |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Untersuchung des angegebenen PDF lesen oder anfordern |

Verwenden Sie `Prefer: render-production-v1` für Ausführungsdetails oder `Prefer: render-production-v2`, wenn Sie auch Schriftinformationen benötigen. Ältere Server können eine unbekannte Präferenz ignorieren und HTTP 200 zurückgeben. Fehlt bei v2 im Manifest `production` oder im PDF-Vergleich `executionComparison`, wiederholen Sie die jeweilige Anfrage mit v1.

`fontEvidence` / `fontDiff` — Schriftnamen, Einbettung und Teilmengen im PDF werden getrennt von den pro Auftrag festgelegten registrierten Schriftversionen verglichen. Es startet keine neue Prüfung. Fehlende oder unvollständige Einträge werden übersprungen.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Eingaben, Bedingungen und Messwerte je Schritt anzeigen. Mit `limit` die Anzahl festlegen und für die nächste Seite `page.nextOffset` als `offset` übergeben. (`Prefer: render-production-v5`) Mit `render:pdf:inspect` können Sie auch gespeicherte qpdf-Meldungen lesen. Die PDF lässt sich auch bei fehlgeschlagener Strukturprüfung möglicherweise öffnen.
  - **PDF-Strukturprüfung**
    - `passed` — Bestanden
    - `failed` — Fehlgeschlagen
    - `requires_review` — Überprüfung erforderlich
    - `not_checked` — Die PDF-Struktur konnte nicht geprüft werden. Vor Version 8 konnte ein Lesefehler als fehlgeschlagene Prüfung erscheinen. Fordern Sie einen neuen Bericht an.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Der Bericht zeigt bis zu sechs Zeilen von qpdf und kennzeichnet Kürzungen. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Fordern Sie zuerst für beide PDFs eine Prüfung an und warten Sie auf beide Berichte. Beide Prüfberichte mit Auftrags-ID und PDF-SHA-256 vergleichen. Metadaten, Text und Seitenbilder getrennt prüfen. Ein Hash allein garantiert keine Reproduzierbarkeit. PDF und SVG können voneinander abweichen.

### Revisionen und Speicherplatz {#api-revisions}

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Vorbereitete Quellen als unveränderliche Revision speichern |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Auftragsverlauf einer Revision abrufen |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Dateien einer gespeicherten Revision auflisten oder mit `path` Text lesen |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Eine Datei in zwei gespeicherten Revisionen desselben Projekts vergleichen. Mit `nextOffset` fortsetzen |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Revision erneut umwandeln |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Bedingungen, Übernahme und optional den Änderungsverlauf der Revisionen lesen |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Bedingungen bei der erwarteten Version ersetzen |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Übernommene Revision festlegen oder aufheben |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Aufbewahrung der Projektergebnisse anzeigen](/de/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Ungeschützte Ergebnisse löschen (`plan.cleanup`). Auswirkungen prüfen und erklären. Erst nach Bestätigung mit `planHash` wiederholen. Bei Freigabe können Ergebnisse sofort ablaufen. `release-all` hebt alle zusätzlichen Schutzregeln auf. Die Endfassung bleibt geschützt. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Endfassung eines Projekts](/de/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Endfassung eines Projekts](/de/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | PDF-Prüfungen des Projekts auflisten oder festhalten |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Speicherverbrauch des Projekts, für den Eigentümer sichtbare Source-Verweise und Kontokontingent abrufen |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Ausdrücklichen Schutz einer gespeicherten Revision setzen oder aufheben |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Bereinigung ausgewählter gespeicherter Revisionen planen |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Bereinigung mit dem aktuellen Plan-Hash ausführen. Dieselbe Auswahl mit demselben Hash liefert innerhalb von 24 Stunden erneut das ursprüngliche Ergebnis. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Mit `planHash` als Abfrageparameter innerhalb von 24 Stunden nach der Bereinigung abrufen, welche Revisionen entfernt wurden. Ein fehlendes oder abgelaufenes Ergebnis liefert `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Genau das gespeicherte Source-ZIP herunterladen |

> [!DETAILS] Gespeicherte Projekte und Wartungsmodi
>
> - **Vorschau eines gemeinsamen Entwurfs.** Senden Sie `version` mit einem API-Schlüssel, der `render:create` und `render:draft:write` besitzt. Mit dem Token zur zurückgegebenen `jobId` kann derselbe Benutzer Status und Ausgaben der Vorschau lesen. Token für gemeinsame Vorschauen erlauben weder Abbruch noch Löschung.
> - Die Listen verwenden `cursor` und `pageSize`. Zum Speichern benötigt `POST .../revisions` die Felder `sourceId`, `entrypoint`, `displayName` und `originalFilename`. Diese Aktion verwendet eine Revision desselben Projekts ohne Autorenprofil erneut, wenn `sourceId`, `entrypoint`, `engine`, `outputs` und `fontIds` übereinstimmen. Das Rendern einer Revision (`POST .../render`) erfordert eine `Idempotency-Key` mit 16 bis 200 Zeichen. Fehlt `outputs`, gelten die anfänglichen Einstellungen.
> - **Einschränkungen bei Wartung**
>   - `reject-new-jobs` erlaubt das Anzeigen, Umbenennen und Entfernen von Projekten, das Speichern von Revisionen und das Vorbereiten von Quellen. Neue Aufträge werden abgewiesen.
>   - `read-only` — Lesen bleibt möglich. Projektänderungen und Schreibzugriffe auf Quelldateien sind gesperrt, auch bei bereits reservierten Uploads.
>   - `lockdown` (`503 LOCKDOWN`) — Neue Anfragen, Ansichten und Downloads sind gesperrt. Übertragungen stoppen. Laufende Aufträge kehren in die Warteschlange zurück, bis ein Administrator den Stopp aufhebt. Auch bei einem kurzen Stopp kommen Vorschauen, PDF-Prüfungen und Dokumenttests zurück in die Warteschlange.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Mit `pageSize` (1–50) lesen Sie die Dateiliste des Entwurfs seitenweise. Übergeben Sie `nextCursor` als `cursor`, bis `nextCursor` den Wert `null` hat. Bei `DRAFT_VERSION_CONFLICT` verwerfen Sie die bisherigen Seiten und beginnen ohne `cursor` von vorn.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtern Sie die Aufträge des Kontos einschließlich einmaliger Aufträge nach Status. Entwurfsvorschauen sind ausgenommen. Nächste Seite — `status=failed&cursor=<nextCursor>`.

Nach der automatischen Bereinigung bleiben Aufträge bis zum Ablauf der Aufbewahrungsfrist im Verlauf. Wenn `status` und `detailAccess` den Wert `expired` haben, sind keine Details mehr verfügbar.

**`POST /api/v1/projects`** Der Header `Idempotency-Key` ist optional. Senden Sie denselben Namen und Schlüssel innerhalb von 24 Stunden erneut, um die Projekt-ID zu erhalten. Eine Änderung von `displayName` ergibt `409 IDEMPOTENCY_CONFLICT`. Wurde das Projekt gelöscht, antwortet der Server mit `410 IDEMPOTENT_RESOURCE_GONE`.

## Quelle für ein einmaliges Rendering herunterladen {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Suchen Sie nach einem Teil des Dateipfads, Projektname oder ID und Erstellungsdatum (UTC). Die Filter lassen sich kombinieren. Behalten Sie die Filter bei und folgen Sie `nextCursor` auch bei leeren Seiten. `nextCursor` → `cursor`.

Statt `date` können Sie zwei UTC-Zeitpunkte angeben. Der Zeitraum beginnt mit `createdFrom` und endet vor `createdBefore`.

`skippedFileNameCount` — Jede Seite zeigt, wie viele Quellen die Dateinamensuche wegen fehlender Dateilisten übersprungen hat.

`retentionReason=project` — Bleibt erhalten, solange ein Projekt die Quelle nutzt. `retentionReason=job` — Bleibt erhalten, solange ein Auftrag die Quelle nutzt.

`retention.state=none`, `retention.reasons=["revision"]` — Bleibt erhalten, solange ein Projekt die Quelle nutzt. `retention.reasons=["job"]` — Bleibt erhalten, solange ein Auftrag die Quelle nutzt.

Verwenden Sie einen Rendering-API-Schlüssel mit `render:read:own` und die Quellen-ID aus der Reservierung, dem Auftragsstatus oder dem Ergebnis von `create_source` (`source.id`) bei direktem Remote MCP. Eine fertige eigene Quelle, die für ein einmaliges Rendering angelegt wurde, lässt sich herunterladen, solange sie aufbewahrt wird, auch ohne Auftrag oder nach einem fehlgeschlagenen Auftrag. Der Server speichert die Downloadberechtigung beim Anlegen. Quellen aus Projektänderungen oder Speichervorgängen laden Sie über die Projekt-API herunter.

`create_source` verwendet zuerst eine passende Quelle, die heruntergeladen werden kann. Gibt es nur eine ältere Quelle unbekannter Herkunft, speichert das Werkzeug eine herunterladbare Kopie, sofern das Speicherkontingent reicht. Andernfalls gibt es die alte Quelle mit dem optionalen Feld `source.downloadUnavailableReason` und dem Wert `"legacy_origin"` zurück. Die ID bleibt zum Rendern verwendbar. Beide Download-Routen geben für sie `404 SOURCE_NOT_FOUND` zurück.

Für eine einzelne Datei kodieren Sie den vollständigen relativen ZIP-Pfad als URL-Parameter `path`. Behalten Sie die ursprüngliche Schreibweise und Groß- und Kleinschreibung bei. Beide Routen liefern einen Anhang mit SHA-256 in `Content-Digest`, einem hexadezimalen SHA-256-Wert in Anführungszeichen als `ETag` und `X-Source-Download-Size` in Byte. Sie können das ZIP erneut hochladen.

`404` steht für unbekannte oder nicht zugängliche Quellen und fehlende Dateien. `409 SOURCE_NOT_READY` bedeutet, dass der Upload noch läuft. `410` unterscheidet `SOURCE_EXPIRED`, `SOURCE_DELETED` und `SOURCE_ARCHIVE_UNAVAILABLE` (Archiv fehlt oder Integritätsprüfung fehlgeschlagen). `429 SOURCE_DOWNLOAD_LIMIT` meldet, dass der Eigentümer oder der Dienst zu viele laufende Downloads hat. Versuchen Sie es nach Abschluss einer Übertragung erneut.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` liefert die Ausgaben eines beendeten Auftrags und die ursprüngliche Quelle (`source.zip`) in einem ZIP. Nötig ist der Render-API-Schlüssel, dem der Auftrag gehört, mit `render:read:own`. Ein `jobTicket` ist nicht erforderlich. Ohne `includeSource` enthält das ZIP nur die Ausgaben. Enthalten sind die noch aufbewahrten Ausgaben. Vorschauen und Protokolle können vor dem PDF ablaufen. Alle Dateien werden vor Beginn der Übertragung geprüft. Ist eine davon nicht verfügbar, schlägt die gesamte Anfrage fehl. Ein laufender Auftrag ergibt `409 JOB_NOT_FINISHED`, nicht verfügbare Ausgaben ergeben `410 ARTIFACT_NOT_AVAILABLE`. Bricht die Verbindung vorzeitig ab, ist das ZIP unvollständig. Verwerfen Sie es und versuchen Sie es erneut.

`manifest.json` enthält Auftrag, Engine, Zeitangaben, Produktionsdaten, Dateigrößen, SHA-256-Prüfsummen und Gründe für fehlende Dateien. `source.zip` bleibt unverändert.

Bei gespeicherten Projekten enthält das ZIP die `source.zip` der für den Auftrag verwendeten Revision. Für diese Revision ist zusätzlich `render:project:read` erforderlich. Bei Entwürfen enthält `omitted` den Grund `unsaved_draft` und Hinweise zum Abruf. Ist die Version noch aktuell, speichern Sie sie als Revision und laden Sie diese herunter.

## Auftrag erstellen {#ジョブ作成}

### Methode 1. Wiederverwendbare Quellen vor dem Auftrag vorbereiten (empfohlen) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reservieren Sie die Quellen.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Erneuter `POST` für denselben Vorgang mit demselben noch gültigen `Idempotency-Key`**

Andere Größe oder anderer SHA-256-Wert → `409 IDEMPOTENCY_CONFLICT`. Bei identischer Anfrage entscheidet der Status der Source.

- Aktive Reservierung mit nutzbarer Nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Upload läuft → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP-Datei mit der erfassten Größe vorhanden → `200` (`uploadRequired: false`)
- `ready` — ZIP-Datei fehlt oder hat eine andere Größe → `409 SOURCE_NOT_READY`. Reservieren Sie erneut mit einem neuen Schlüssel.

2. Laden Sie das ZIP nur bei `uploadRequired: true` hoch. Größe und SHA-256 müssen der Reservierung exakt entsprechen. Ein erfolgreicher `PUT` liefert HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Erstellen Sie den Auftrag mit der bereitstehenden `sourceId`. Der Standard für `entrypoint` ist `main.tex`, für `outputs` ist es `["pdf"]`. Ausschließlich `["svg"]` anzufordern ist nicht zulässig. Unterschreitet der freie Speicher die eingestellte Untergrenze, geben neue Auftragsanfragen `503 STORAGE_PRESSURE` zurück. Das gilt auch für die Umwandlung gespeicherter Revisionen, neue Entwurfsvorschauen und reine SVG-Wiederholungen. Reservierungen im früheren Einzelauftragsablauf prüfen den Speicher beim Upload. Hat ein Administrator die automatische Begrenzung eingeschaltet, geben neue Auftragsanfragen bei einem langen Ressourcenmangel `503 RESOURCE_SHORTAGE` zurück. Angenommene Aufträge und wiederholte Anfragen mit demselben `Idempotency-Key` sind nicht betroffen.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Die Antwort enthält weder `uploadTicket` noch `uploadUrl`, da das ZIP bereits vorhanden ist.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Methode 2. Direkt für einen einzelnen Auftrag reservieren und hochladen {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Senden Sie das ZIP an die zurückgegebene `uploadUrl` (`/api/v1/jobs/{jobId}/source`) mit dem `uploadTicket` und der Methode `PUT`. Die Erfolgsantwort ist HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Quellenaufbewahrung und Idempotency-Key
>
> - **Verwaiste Quellen und Referenzen.** Maßgeblich ist der spätere Zeitpunkt aus der ursprünglichen Frist (standardmäßig 1 Stunde, über `source_orphan_retention_minutes` auf 5 Minuten bis 24 Stunden einstellbar) und einer etwaigen renderbedingten Aufbewahrungsfrist. Bei der Annahme eines einmaligen Auftrags wird die Aufbewahrungsdauer der Quelle gespeichert (standardmäßig 7 Tage). Ein späterer einmaliger Auftrag kann die Frist für eine gemeinsam genutzte Quelle verlängern. Gespeicherte Revisionen, Entwurfseingaben und ältere Aufträge ohne eigene Quellenaufbewahrungsfrist können die Quelle darüber hinaus nutzbar halten. Ist die Frist beim Wegfall der letzten solchen Referenz bereits abgelaufen, wird die Quelle unzugänglich und kann bereinigt werden. Eine Referenz macht teilweise hochgeladene oder in Löschung befindliche Quellen nicht wieder bereit.
> - **Bedeutung von `expiresAt`.** Wenn `uploadRequired` den Wert `true` hat, nennt das Quellticket die Frist für die Upload-Reservierung (10 Minuten). Für eine fertige Quelle nennt es die oben beschriebene Frist. Die Download-Metadaten der [Quellseite in der Webanwendung](/de/docs/web/#source-downloads) verwenden dieselbe Frist. Dort ist `expiresAt` gleich `null`, wenn Referenzen die Quelle weiter nutzbar halten oder kein Download möglich ist. Ein MCP-`sourceRef` gilt höchstens 15 Minuten und verlängert die Aufbewahrung nicht.
> - Ob sich eine Quelle über diese Routen herunterladen lässt, hängt von ihrer Herkunft ab. Auch ältere Quellen sind zulässig, wenn sie nachweislich für ein einmaliges Rendering angelegt wurden. Quellen unbekannter Herkunft können weiterhin zum Rendern verwendbar sein. Eingaben für Projektrevisionen beziehen Sie über die Projekt-API.
> - **Verhalten von `Idempotency-Key`.** Bei Wiederverwendung eines identischen ZIP wird der Schlüssel ab Annahme für 24 Stunden registriert. Erneutes Senden verlängert die Frist nicht. Innerhalb der Frist liefert abweichender Inhalt `409`, abgelaufene ursprüngliche Quellen liefern `410`, gelöschte Quellen `404` und ein laufender Upload `409`. Nach 24 Stunden lässt sich der Schlüssel ohne Warten auf die Bereinigung wiederverwenden. Die ursprünglichen Quellen werden dadurch nicht wiederhergestellt.

### Frühe PDF-Verfügbarkeit und SVG-Wiederholungen {#pdfの先行公開とsvgの再試行}

Hinweise für Web und CLI stehen unter [PDF, PNG und SVG abrufen](/de/docs/outputs/).

- **Vorabzugriff und `stages`.** Bei einem Auftrag für PDF und SVG sind geprüftes PDF und Vorschauen schon vor Abschluss der SVGs verfügbar. Der globale `status` beschreibt das Gesamtergebnis. `stages.pdf` (mit `sha256`) und `stages.svg` (mit `attempt`) geben Status, Abschlusszeit und Fehler der einzelnen Phasen an. Für ältere Aufträge werden die Felder nicht nachträglich abgeleitet.
- **Nur SVG wiederholen.** Verwenden Sie `POST /api/v1/render-tickets` mit API-Schlüssel-Authentifizierung (`jobTicket` ist nicht zulässig), dem Request-Body `{"retrySvgJobId":"job_..."}` und einer `Idempotency-Key`. Die Antwort enthält die ursprüngliche `jobTicket`. Die Extraktion wird ohne erneute PDF-Kompilierung und ohne Fristverlängerung wiederholt. Höchstens 8 Versuche einschließlich des ersten sind bei übereinstimmenden Quellen, PDF und Laufzeitumgebung möglich. SVG-Diagnosen stehen in `svg/compile.log`, `svg/errors.json` und `svg/dependencies.json`.

> [!DETAILS] Koordinaten und Schema von svg/manifest.json (schemaVersion 2)
>
> SVGs werden als `svg/objects/math-NNNNNN.svg` oder `tikz-NNNNNN.svg` mit `Content-Type: image/svg+xml` und `Content-Disposition: attachment` gespeichert. Bei abweichender Objektzahl oder aktivem Inhalt (externe Verweise, Skripte oder Ereignisattribute) schlägt der gesamte Auftrag fehl. `svg/manifest.json` enthält die Zuordnungen. Neue Ausgaben verwenden immer `schemaVersion: 2`. Version `1` bleibt lesbar. Wird nichts extrahiert, ist `objects` ein leeres Array.
>
> - **Koordinaten (`coordinateSystem`).** `id` und `page` beginnen bei 1. Die Einheit ist der PDF-Punkt (1/72 Zoll), mit Ursprung oben links, x nach rechts und y nach unten.
> - **Bekannte Position (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Unbekannte Position (`placementStatus: "unknown"`).** Kann SyncTeX beispielsweise mehrere Ausdrücke in derselben Zeile nicht unterscheiden, entfallen `page`, `x` und `y` ohne Koordinatenschätzung. In diesem Fall beschreiben `width` und `height` die Größe des extrahierten SVGs und nicht die Position im PDF. Prüfen Sie `schemaVersion` und `placementStatus` vor dem Einblenden über dem PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## ZIP hochladen {#zipアップロード}

Dieser Endpunkt lädt ein ZIP für einen im früheren Ablauf reservierten Auftrag hoch. Für separat vorbereitete Quellen verwenden Sie `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Auftragsstatus {#ジョブ状態}

| Status | Bedeutung | Aktion des Clients |
| --- | --- | --- |
| `reserved` / `uploading` | Reserviert oder im Upload | ZIP vor Ablauf senden |
| `queued` / `validating` / `running` | Wartend, in Prüfung oder Kompilierung | Zwischen Abfragen warten |
| `succeeded` | Erfolgreich | PDF und benötigte Dateien herunterladen |
| `failed` / `timeout` / `rejected` | Fehlgeschlagen, Zeitlimit erreicht oder abgewiesen | Fehler prüfen |
| `canceled` | Abgebrochen | Bei Bedarf neuen Auftrag erstellen |
| `deleting` / `deleted` / `expired` | In Löschung, gelöscht oder abgelaufen | Bei Bedarf neuen Auftrag erstellen |

### Aufbewahrung und Schutz laufender Downloads {#render-retention}

`retention.deadline`, `retention.reasons` — Frist und Gründe für die Speicherung von Eingabe oder Ergebnis. Der Link läuft separat ab. `none` = Unbefristet, `unknown` = Unbekannt.

Nach der automatischen Bereinigung einmaliger Ergebnisse ist ein erneuter Lauf möglich, solange Source und Auftragsverlauf verfügbar sind.

Die Ergebnisse neuer Aufträge laufen standardmäßig nach 7 Tagen für einmalige Renderings und nach 30 Tagen für gerenderte Projektrevisionen ab. Die Frist beginnt mit der Veröffentlichung der PDF-Datei oder ersatzweise mit dem Abschluss bzw. der letzten Aktualisierung des Auftrags. Nach Ablauf kann auch bei noch nicht bereinigten Dateien kein neuer Download beginnen. Das gilt für Web, API, Renderer und Remote MCP. Rechtzeitig begonnene Downloads, ZIP-Abrufe und MCP-Lesevorgänge erneuern ihren Löschschutz nur bei laufender Datenübertragung. Er endet bei Abschluss oder Trennung. Bei ungewöhnlichem Abbruch läuft er 5 Minuten nach der letzten Erneuerung aus. Schlägt die Erneuerung fehl, bricht die Übertragung ab, ohne abgelaufene Dateien zu reaktivieren.

Bei der Annahme speichert jeder neue Auftrag seine Aufbewahrungseinstellungen. Änderungen gelten für neue Aufträge. Die als [Endfassung eines Projekts](/de/docs/projects/#project-final-version) ausgewählte PDF-Datei und die veröffentlichten SVG-Ausgaben haben keine Ablauffrist. Siehe [Aufbewahrungseinstellungen in der Administration](/de/docs/server-setup/#render-retention-controls). Separate Speicherungen bleiben beim Wechsel der Endfassung bestehen. Heben Sie beide Schutzarten vor dem Löschen eines Auftrags oder Projekts oder einem erneuten SVG-Versuch auf.

## Häufige Fehler {#共通エラー}

Geben Sie bei einer Fehlermeldung den Wert des Antwortheaders `X-Request-Id` an. Bei standardisierten JSON-Fehlern steht derselbe Wert in `error.requestId`. Verwenden Sie für MCP und OAuth den Antwortheader.

Die HTTP-APIs geben den Header sowohl bei Erfolg als auch bei Fehlern zurück. Sie akzeptieren IDs mit 1–128 ASCII-Zeichen (Buchstaben, Ziffern, `_`, `-`, `=`). Fehlt die ID, ist sie ungültig oder entspricht sie einem bekannten Format für Zugangsdaten, erzeugen die APIs eine UUID. Der Header wird protokolliert. Geben Sie darin niemals Zugangsdaten oder Dokumentinhalte an. Das öffentliche MCP-Gateway vergibt immer eine neue UUID und übermittelt sie bei authentifizierten HTTPS-Aufrufen an den Renderer.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP-Status | Bedeutung | Wann wiederholen |
| --- | --- | --- |
| `400` | Ungültige Eingabe, Header oder ZIP-Inhalte | Vor dem Senden korrigieren |
| `401` / `403` | Token ungültig, abgelaufen oder Berechtigung unzureichend | Zugangsdaten und Berechtigungen prüfen |
| `404` / `410` | Auftrag oder Datei fehlt, gehört einem anderen Schlüssel oder Quellen abgelaufen | Bei Bedarf neuen Auftrag erstellen |
| `408` | `UPLOAD_TIMEOUT` | Upload wiederholen |
| `409` | Unvereinbarer Zustand oder Konflikt bei `Idempotency-Key` | Aktuellen Zustand abfragen |
| `429` / `503` | Anfragelimit, fehlende Kapazität, volle Warteschlange oder Wartung | Vor dem nächsten Versuch warten |

## curl-Beispiel {#curlの例}

Dieses vollständige Bash-Beispiel für Linux reserviert die Quellen, lädt `source.zip` hoch, fragt den Status bis zu 60-mal alle 2 Sekunden ab und speichert das PDF. Führen Sie es im ZIP-Ordner aus. Es benötigt `curl`, `jq`, `sha256sum` und `uuidgen`. Ändern Sie bei einem eigenen Server `base`.

> [!DETAILS] ZIP hochladen und PDF herunterladen
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

Ist der Auftrag nach 60 Abfragen noch offen, verwenden Sie die angezeigte `jobId`, um ihn später erneut abzufragen. Läuft `jobTicket` ab, rufen Sie `POST /api/v1/job-tickets/{jobId}` mit dem API-Schlüssel auf, der den Auftrag erstellt hat. Die folgenden Beispiele zeigen Reservierung und ZIP-Upload.

## PowerShell {#powershell}

> [!DETAILS] PowerShell-Beispiel
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] JavaScript-/TypeScript-Beispiel
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python-Beispiel
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Zusätzliche Schriften {#追加フォント}

Hochgeladene Schriften sind privat. Nur Administratoren können eigene Schriften freigeben. Andere Nutzer können das Original über TeX lesen. Geben Sie nur Schriften frei, deren Weitergabe erlaubt ist.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Senden Sie eine TTF-, OTF-, TTC- oder OTC-Datei bis 32 MiB als `application/octet-stream` an `POST /api/v1/fonts`. Für `licenseText` gilt eine Grenze von 64 KiB. Der Server erfasst den ursprünglichen `.otc`-Namen und speichert die Datei als `.ttc`. Ein Namenskonflikt stoppt den gesamten Import. Bei allen Formaten werden die gespeicherten Dateinamen ohne Beachtung der Groß- und Kleinschreibung verglichen.

Verwenden Sie einen ASCII-Dateinamen mit höchstens 128 Byte einschließlich der Erweiterung.
Senden Sie eine JSON-Zeile in UTF-8, LF und die Schriftdaten. Setzen Sie Content-Length auf die Gesamtgröße in Bytes.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Verwenden Sie `fontIds` beim Rendern einer Source und beim Speichern einer Revision. Änderungen und Entwurfsvorschauen übernehmen die Auswahl. MCP erlaubt keinen Schrift-Upload. Zusätzliche Schriften erfordern LuaLaTeX oder XeLaTeX. Höchstens 16 Schriften auswählen (64 MiB). `"fontIds": ["font_…"]`

Beim erneuten Speichern desselben Entwurfs ist die Reihenfolge in `fontIds` egal. Lassen Sie das Feld weg, um die Schriften zu übernehmen, oder senden Sie `[]`, um die Auswahl zu löschen.

Regular und Bold derselben Familie können in separaten Dateien liegen. Datei- und Stilnamen müssen eindeutig sein. Stärke, Neigung oder Breite müssen sich unterscheiden. Wählen Sie eine variable Schrift als einzige ihrer Familie.

Senden Sie zur Schriftprüfung `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` oder `{"projectId":"project_…","revisionId":"revision_…"}` an `POST /api/v1/fonts/check`. Die Antwort enthält `items`, `candidates`, `unavailable`, `truncated`.

Ergänzen Sie `"diagnosis":{"characters":"A字"}`, um die lokale Diagnose in `diagnosis.items` in derselben Reihenfolge zu erhalten. Die Textprobe darf bis zu 32 UTF-16-Codeeinheiten enthalten. `not_checked` bedeutet ungeprüft. Es werden keine Schriften heruntergeladen oder ausgewählt.

Senden Sie `GET /api/v1/job-tickets/{jobId}/diagnostics` mit `Prefer: diagnostics-fonts`, um `diagnostics.missingFonts` zu erhalten.

Administratoren können `{"fontIds":["font_…"]}` an `/fonts/export` senden und die erhaltene `application/octet-stream`-Datei an `/fonts/import` (≤ 16 Schriftarten, 32 MiB) übertragen. Senden Sie zum Bereinigen abgelaufener Uploads `{}` an `/fonts/diagnose` und verwenden Sie den zurückgegebenen `plan` in `{"repair":"…"}`.

Beim Speichern wird auch geprüft, ob übernommene Schriften zur gewählten Engine passen. Pro Prozess können zwei Pakete gleichzeitig exportiert werden. `503 FONT_EXPORT_BUSY` bedeutet, dass Sie vor einem neuen Versuch die in `Retry-After` angegebene Anzahl Sekunden warten müssen.

Prüfen Sie die Lizenz für Servernutzung, Einbettung und Freigabe. Laden Sie die Dateien einzeln ohne Archiv hoch.

Verwenden Sie LuaLaTeX für variable Schriften. Farbschriften werden nicht unterstützt. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

In `faces[]` enthält `version` die Version aus der Datei oder bei unbekannter Version eine leere Zeichenfolge. `licenseName` und `licenseText` erscheinen nur, wenn sie lesbar sind. Eine Registrierung ist auch möglich, wenn `fsType` ungleich null ist. Wird das Einbetten bei der Umwandlung verweigert, kann die Diagnose `font-embedding-restricted` melden.
