---
slug: api
category: API
title: API pubblica
description: Invia uno ZIP via HTTP, consulta lo stato della conversione e scarica il PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "0a907fc85609"
translatedFrom: "ce91cc588729"
---

## Flusso di lavoro {#利用の流れ}

Prepara una chiave API di rendering (`lrk_...`) e uno [ZIP compatibile](/it/docs/projects/#構成). Per provare il flusso completo, consulta l’[esempio con curl](#curlの例).

1. **Prenota l’input.** Calcola la dimensione in byte e lo SHA-256 dello ZIP. Prenota l’insieme dei file sorgente (Source) con `POST /api/v1/source-tickets`.
2. **Carica lo ZIP.** Solo se `uploadRequired` vale `true`, usa l’URL restituito e il `uploadTicket` di breve durata per inviare lo ZIP con `PUT`. Se esiste già uno ZIP identico e valido dello stesso utente, viene riutilizzato.
3. **Crea il processo.** Usa il `sourceId` preparato e il percorso relativo del documento principale (`entrypoint`) in `POST /api/v1/render-tickets`. Per una conversione singola puoi anche usare il [flusso precedente](#ジョブ作成) che riunisce i passaggi da 1 a 3.
4. **Controlla lo stato e scarica.** Usa il `jobTicket` di breve durata per interrogare `GET /api/v1/jobs/{jobId}` periodicamente e recuperare il PDF e gli altri file al termine.

Le definizioni OpenAPI coprono [prenotazioni e creazione dei processi (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) e [caricamento e download dei risultati (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Autenticazione e ambiti {#認証とスコープ}

Invia tutte le credenziali nell’intestazione HTTP `Authorization: Bearer <TOKEN>`.

- **Chiave API (`lrk_...`).** Usata per prenotare input, creare processi, gestire progetti, riemettere token di processo (`job-tickets`) e riprovare l’estrazione SVG.
  - `render:create` permette di creare processi, creare, rinominare ed eliminare progetti, salvare revisioni e impostarne la protezione.
  - `render:read:own` permette di rinnovare token di breve durata per i propri processi e di consultare progetti e cronologia.
  - `render:project:read` — Leggere file, differenze e ZIP Source delle revisioni salvate, controllare lo spazio usato dal progetto e pianificare la pulizia delle revisioni. Selezionalo esplicitamente quando emetti la chiave.
  - `render:project:state:read` — Leggere le condizioni del documento, la revisione adottata e i controlli del PDF registrati.
  - `render:project:state:write` — Modificare le condizioni del documento, adottare una revisione e registrare un controllo del PDF.
  - `render:project:delete` — Eseguire la pulizia delle revisioni salvate.
  - `render:draft:read` — Leggere metadati e file della bozza condivisa.
  - `render:draft:write` — Aprire, modificare e salvare bozze condivise.
  - `render:pdf:inspect` — Richiedere e leggere le ispezioni dei PDF per i processi di quella chiave.
  - `render:fonts:prepare` — Local MCP potrà scaricare e registrare solo i font privati del titolare della chiave. Senza questa opzione lo strumento non compare nell’elenco. Servono anche `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Rotazione, aggiornamenti e riconnessione non aggiungono il permesso alle chiavi esistenti. [Modifiche ai permessi da v1.12.2 Stable](/it/docs/updates/#permission-changes)
- **Token di breve durata (`uploadTicket` e `jobTicket`).** Usati per caricare lo ZIP, consultare lo stato, annullare, scaricare file o eliminare un processo. Per annullare o eliminare con un ticket rinnovato, la chiave richiede anche `render:create`.

Quando emetti la chiave, seleziona esplicitamente i permessi per leggere o modificare lo stato del documento e per eseguire la pulizia delle revisioni.

> [!WARNING]
> Tieni la chiave API, `uploadTicket` e `jobTicket` fuori da log, stringhe di query degli URL e ZIP di input.

Quando ruoti una chiave API nell’amministrazione, la nuova chiave può, per i processi esistenti, rinnovare i token, recuperare la risposta di creazione con la stessa `Idempotency-Key` e ripetere l’estrazione SVG. La vecchia chiave e i suoi token scadono subito. I processi in coda possono continuare se la nuova chiave ha il permesso di rendering. Questo vale per le rotazioni eseguite dopo l’upgrade.

Le chiavi emesse separatamente ricevono `404` per queste operazioni, anche se appartengono allo stesso account di servizio. Revoca una chiave compromessa. Un utente condivide input e progetti salvati tra tutte le proprie chiavi e può creare un nuovo processo da un input condiviso. Se una voce della cronologia riporta `detailAccess: "different_connection"`, apri i dettagli con la connessione a cui appartiene il processo.

## Endpoint dell’API {#apiエンドポイント}

| Metodo | Percorso | Scopo |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Cronologia dei processi (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Verificare se il gateway risponde. Non richiede autenticazione. HEAD non restituisce contenuto. |
| `GET` | `/api/v1/source-tickets` | Leggere i limiti ZIP attuali con una chiave API di rendering |
| `POST` | `/api/v1/source-tickets` | Prenotare un input o riutilizzare uno ZIP dello stesso utente |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Caricare e verificare lo ZIP di input |
| `GET` | `/api/v1/sources/downloads/list` | Elenca le sorgenti per rendering singoli, dalla più recente (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Ottiene lo stato, la scadenza e l’elenco dei file di una sorgente per un rendering singolo |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Scarica lo ZIP originale di una sorgente per un rendering singolo |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Scarica i byte originali di un file indicato con `path` |
| `POST` | `/api/v1/render-tickets` | Creare un processo da un input, riprovare gli SVG o prenotare un caricamento per un solo processo |
| `POST` | `/api/v1/job-tickets/{jobId}` | Riemettere un `jobTicket` per un proprio processo |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Ottenere i risultati di un processo terminato in uno ZIP (con la sorgente se `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Caricare direttamente lo ZIP nel flusso precedente a processo singolo |
| `GET` | `/api/v1/jobs/{jobId}` | Ottenere stato ed errori del processo |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Annullare un processo in coda o in esecuzione |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Ottenere PDF, log, errori strutturati o SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Ottenere un’anteprima `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Contrassegnare per l’eliminazione un processo terminato |
| `GET` / `POST` | `/api/v1/projects` | Elencare o creare progetti salvati |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Consultare dettagli e revisioni, rinominare o eliminare il progetto (nascondere la registrazione) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Ottenere metadati ed elenco dei file della bozza condivisa |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Leggere il testo dalla versione indicata della bozza |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Aprire una bozza condivisa |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Applicare un gruppo di modifiche alla versione esatta della bozza |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Generare o riutilizzare un’anteprima PDF della versione indicata |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Salvare una bozza come revisione immutabile |

### Ambiente, caratteri e diagnostica {#api-environment}

I risultati con `not_checked` non sono verificati. La ricerca dei pacchetti può includere anche nomi di distribuzioni e file ausiliari.

| Metodo | Percorso | Scopo |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Leggere l’ambiente di rendering e i limiti |
| `GET` | `/api/v1/environment/profiles` | Leggere i profili di scrittura e il loro stato di verifica |
| `POST` | `/api/v1/environment/packages/check` | Verificare se i pacchetti indicati sono installati |
| `GET` | `/api/v1/environment/packages/search` | Cercare nomi di pacchetti |
| `GET` | `/api/v1/fonts` | Elenca i font (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Verifica i font richiesti (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importa un pacchetto di font (Solo amministratori, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Esporta un pacchetto di font (Solo amministratori, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Controlla archivio dei font (Solo amministratori, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Carica un font (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Mostra i dettagli del font (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Condividi con tutti (solo amministratori) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Disattiva un font (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Elimina un font (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Verificare se i font indicati sono installati |
| `GET` | `/api/v1/environment/fonts/search` | Cercare nomi di font |
| `POST` | `/api/v1/environment/requirements/check` | Confrontare i requisiti del documento con la Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Mettere in coda un piccolo documento di prova o leggerne il risultato |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Mettere in coda un nuovo processo con input e impostazioni conservati di un processo terminato |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Leggere una parte della diagnostica |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Leggere il log per posizione in byte o numero di riga |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Leggere gli identificatori di input, Runtime e output del processo |
| `POST` | `/api/v1/pdf-inspections/compare` | Confrontare i risultati dell’ispezione di due PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Leggere o richiedere l’ispezione del PDF indicato |

Usa `Prefer: render-production-v1` per i dettagli di esecuzione o `Prefer: render-production-v2` per includere anche le informazioni sui caratteri. I server meno recenti possono ignorare una preferenza non supportata e restituire HTTP 200. Se con v2 manca `production` nel manifest o `executionComparison` nel confronto dei PDF, ripeti la richiesta corrispondente con v1.

`fontEvidence` / `fontDiff` — I nomi, l’incorporamento e i sottoinsiemi dei font del PDF vengono confrontati separatamente dalle versioni registrate fissate per ogni processo. Non si avvia una nuova verifica. I dati mancanti o parziali vengono ignorati.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Consulta gli input, le condizioni e le misure per fase. Usa `limit` e passa `page.nextOffset` come `offset` per la pagina successiva. (`Prefer: render-production-v5`) Con `render:pdf:inspect` puoi leggere anche i messaggi qpdf salvati. Il PDF potrebbe aprirsi anche se il controllo della struttura fallisce.
  - **Controllo della struttura del PDF**
    - `passed` — Superato
    - `failed` — Non superato
    - `requires_review` — Da verificare
    - `not_checked` — Impossibile verificare la struttura del PDF. Prima della versione 8, un errore di lettura poteva risultare come controllo non superato. Richiedi un nuovo rapporto.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Il rapporto mostra fino a sei righe di qpdf e segnala eventuali tagli. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Richiedi prima un’ispezione per ciascun PDF e attendi entrambi i rapporti. Confronta i due rapporti tramite ID del lavoro e SHA-256 del PDF. Verifica separatamente metadati, testo e immagini delle pagine. Il solo hash non garantisce la riproducibilità. PDF e SVG possono differire.

### Revisioni e archiviazione {#api-revisions}

| Metodo | Percorso | Scopo |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Salvare un input pronto come revisione immutabile |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Ottenere la cronologia dei processi di una revisione |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Elencare i file di una revisione salvata o leggere testo indicando `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Confrontare un file tra due revisioni salvate dello stesso progetto. Continuare con `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Convertire di nuovo una revisione |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Leggere condizioni, adozione e, se richiesta, la cronologia delle modifiche alle revisioni |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Sostituire le condizioni alla versione prevista |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Impostare o rimuovere la revisione adottata |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Mostra la conservazione dei risultati del progetto](/it/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Elimina risultati non protetti (`plan.cleanup`). Controlla e spiega gli effetti. Ripeti con `planHash` solo dopo la conferma. La rimozione della protezione può causare la scadenza immediata. `release-all` rimuove tutte le protezioni aggiuntive. La versione finale resta protetta. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Versione finale di un progetto](/it/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Versione finale di un progetto](/it/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Elencare o registrare i controlli dei PDF del progetto |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Leggere lo spazio usato dal progetto, i riferimenti Source visibili al proprietario e la quota dell’account |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Impostare o rimuovere la protezione esplicita di una revisione salvata |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Pianificare la pulizia delle revisioni salvate selezionate |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Eseguire la pulizia con l’hash del piano corrente. La stessa selezione e lo stesso hash restituiscono il risultato originale entro 24 ore. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Passare `planHash` come parametro di query per sapere, entro 24 ore dalla pulizia, quali revisioni sono state rimosse. Un risultato assente o scaduto restituisce `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Scaricare l’esatto ZIP Source salvato |

> [!DETAILS] Progetti salvati e modalità di manutenzione
>
> - **Anteprima della bozza condivisa.** Con una chiave API che ha `render:create` e `render:draft:write`, invia `version`. Ottenendo il token del `jobId` restituito, lo stesso utente può leggere stato e output dell’anteprima. I token delle anteprime condivise non consentono di annullare o eliminare.
> - Usa `cursor` e `pageSize` per gli elenchi. Per salvare una revisione, invia `sourceId`, `entrypoint`, `displayName` e `originalFilename` a `POST .../revisions`. Questa operazione riutilizza una revisione dello stesso progetto senza profilo di creazione se `sourceId`, `entrypoint`, `engine`, `outputs` e `fontIds` coincidono. Il rendering di una revisione (`POST .../render`) richiede una `Idempotency-Key` da 16 a 200 caratteri. Se ometti `outputs`, vengono usate le impostazioni iniziali.
> - **Restrizioni di manutenzione**
>   - `reject-new-jobs` permette di consultare, rinominare ed eliminare progetti, salvare revisioni e preparare input. I nuovi processi vengono rifiutati.
>   - `read-only` — Consente la lettura. Blocca le modifiche ai progetti e la scrittura dei sorgenti, inclusi i caricamenti già prenotati.
>   - `lockdown` (`503 LOCKDOWN`) — Le nuove richieste, le visualizzazioni e i download sono bloccati. I trasferimenti si interrompono. I lavori in corso tornano in coda finché un amministratore non riattiva il servizio. Anche dopo un breve arresto, le anteprime, le verifiche dei PDF e i test dei documenti tornano in coda.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Per elencare i file della bozza in pagine, imposta `pageSize` (1–50). Passa `nextCursor` come `cursor` finché `nextCursor` non vale `null`. In caso di `DRAFT_VERSION_CONFLICT`, scarta le pagine precedenti e ricomincia senza `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtra per stato i processi dell’account, inclusi quelli singoli. Le anteprime delle bozze sono escluse. Pagina successiva — `status=failed&cursor=<nextCursor>`.

Dopo la pulizia automatica, i processi restano nella cronologia fino alla scadenza della voce. Se `status` e `detailAccess` valgono `expired`, i dettagli non sono più disponibili.

**`POST /api/v1/projects`** L’intestazione `Idempotency-Key` è facoltativa. Reinvia lo stesso nome e la stessa chiave entro 24 ore per recuperare l’ID del progetto. Se modifichi `displayName`, il server restituisce `409 IDEMPOTENCY_CONFLICT`. Se il progetto è stato eliminato, restituisce `410 IDEMPOTENT_RESOURCE_GONE`.

## Scaricare una sorgente per un rendering singolo {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Cerca per parte del percorso, nome o ID del progetto o data di creazione (UTC). Puoi combinare i filtri. Mantieni i filtri e usa `nextCursor` anche se la pagina è vuota. `nextCursor` → `cursor`.

Al posto di `date`, indica due orari UTC. L’inizio `createdFrom` è incluso, la fine `createdBefore` è esclusa.

`skippedFileNameCount` — Ogni pagina indica quante sorgenti sono state escluse dalla ricerca per nome perché prive di un elenco di file.

`retentionReason=project` — Conservato finché un progetto lo usa. `retentionReason=job` — Conservato finché un processo lo usa.

`retention.state=none`, `retention.reasons=["revision"]` — Conservato finché un progetto lo usa. `retention.reasons=["job"]` — Conservato finché un processo lo usa.

Usa una chiave API di rendering con l’ambito `render:read:own` e l’ID della sorgente indicato nella prenotazione, nello stato del lavoro o nel risultato di `create_source` (`source.id`) su una connessione Remote MCP diretta. Puoi scaricare una sorgente pronta di tua proprietà, idonea al download per un rendering singolo, finché è conservata. Puoi farlo anche senza un lavoro o dopo un lavoro non riuscito. L’idoneità viene registrata alla creazione. Per le sorgenti create modificando o salvando un progetto, usa le API dei progetti.

`create_source` riutilizza prima una sorgente corrispondente che si può scaricare. Se l’unica corrispondenza è una vecchia sorgente di origine sconosciuta, lo strumento ne salva una copia scaricabile, se lo consente la quota di archiviazione. Altrimenti restituisce la vecchia sorgente con il campo facoltativo `source.downloadUnavailableReason` impostato su `"legacy_origin"`. L’ID funziona ancora per il rendering, mentre entrambi gli endpoint di download restituiscono `404 SOURCE_NOT_FOUND`.

Per scaricare un file, applica la codifica URL al suo percorso relativo completo nello ZIP e passalo come parametro `path`. Mantieni la grafia originale, comprese maiuscole e minuscole. Entrambi gli endpoint restituiscono un allegato con SHA-256 in `Content-Digest`, l’hash SHA-256 esadecimale tra virgolette in `ETag` e la dimensione in byte in `X-Source-Download-Size`. Puoi caricare di nuovo lo ZIP.

`404` indica una sorgente sconosciuta o inaccessibile, oppure un file mancante. `409 SOURCE_NOT_READY` indica che il caricamento è ancora in corso. `410` distingue `SOURCE_EXPIRED`, `SOURCE_DELETED` e `SOURCE_ARCHIVE_UNAVAILABLE` (archivio mancante o verifica di integrità fallita). `429 SOURCE_DOWNLOAD_LIMIT` indica che il proprietario o il servizio ha raggiunto il limite di download simultanei. Riprova dopo la fine di un trasferimento.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` restituisce in un unico ZIP i risultati di un processo terminato e la sorgente originale (`source.zip`). Serve la chiave API di rendering proprietaria del processo, con `render:read:own`. Non occorre un `jobTicket`. Senza `includeSource`, lo ZIP contiene solo i risultati. Sono inclusi i risultati ancora conservati; anteprime e log possono scadere prima del PDF. Tutti i file vengono verificati prima dell’inizio del trasferimento e, se uno non è disponibile, l’intera richiesta fallisce. Un processo in corso restituisce `409 JOB_NOT_FINISHED`, i risultati non disponibili `410 ARTIFACT_NOT_AVAILABLE`. Se la connessione si interrompe, lo ZIP è incompleto. Eliminalo e riprova.

`manifest.json` riporta il lavoro, il motore, gli orari, i dati di produzione, le dimensioni, gli hash SHA-256 e i motivi delle omissioni. `source.zip` resta invariato.

Per i progetti salvati, lo ZIP contiene il file `source.zip` della revisione usata per il processo. Per scaricare la revisione serve anche `render:project:read`. Per le bozze, `omitted` riporta `unsaved_draft` e le istruzioni per il recupero. Se la versione è ancora quella corrente, salvala come revisione e scaricala.

## Creare un processo {#ジョブ作成}

### Metodo 1. Preparare un input riutilizzabile prima di creare il processo (consigliato) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Prenota l’input.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Ripetizione di `POST` per la stessa operazione con la stessa chiave `Idempotency-Key` ancora valida**

Dimensione o SHA-256 diverso → `409 IDEMPOTENCY_CONFLICT`. Per una richiesta identica, la risposta dipende dallo stato della Source.

- Prenotazione attiva con nonce utilizzabile → `200` (`uploadRequired: true`, `uploadTicket`)
- Caricamento in corso → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP presente con la dimensione registrata → `200` (`uploadRequired: false`)
- `ready` — ZIP assente o di dimensione diversa → `409 SOURCE_NOT_READY`. Ripeti la prenotazione con una nuova chiave.

2. Carica lo ZIP solo quando `uploadRequired: true`. Dimensione e SHA-256 devono corrispondere esattamente alla prenotazione. Se `PUT` ha esito positivo, restituisce HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Crea il processo con il `sourceId` pronto. Il valore predefinito di `entrypoint` è `main.tex` e quello di `outputs` è `["pdf"]`. Non è consentito richiedere solo `["svg"]`. Se lo spazio libero scende sotto il minimo configurato, le nuove richieste di processi restituiscono `503 STORAGE_PRESSURE`. Lo stesso vale per la conversione di revisioni salvate, le nuove anteprime delle bozze e i nuovi tentativi del solo SVG. Le prenotazioni del flusso precedente a processo singolo controllano lo spazio durante il caricamento. Se un amministratore ha attivato il limite automatico, durante una lunga carenza di risorse le nuove richieste di processi restituiscono `503 RESOURCE_SHORTAGE`. I processi accettati e le richieste ripetute con la stessa `Idempotency-Key` non sono interessati.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

La risposta omette `uploadTicket` e `uploadUrl` perché lo ZIP è già disponibile.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metodo 2. Prenotare e caricare direttamente per un solo processo {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Invia lo ZIP all’`uploadUrl` restituito (`/api/v1/jobs/{jobId}/source`) usando il `uploadTicket` e il metodo `PUT`. La risposta di successo è HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Conservazione degli input e Idempotency-Key
>
> - **Input orfani e riferimenti.** Si applica la scadenza più lontana tra quella originale (1 ora per impostazione predefinita, regolabile da 5 minuti a 24 ore con `source_orphan_retention_minutes`) e l’eventuale scadenza di conservazione legata al rendering. All’accettazione di un processo singolo viene registrato il periodo di conservazione dell’input (7 giorni per impostazione predefinita). Un processo singolo successivo può prolungare la scadenza di un input condiviso. Revisioni salvate, input delle bozze e processi meno recenti senza un criterio di conservazione dell’input possono mantenerlo riutilizzabile oltre la scadenza. Se il termine è già trascorso quando viene meno l’ultimo riferimento di questo tipo, l’input diventa inaccessibile e può essere rimosso. Un riferimento non rende nuovamente pronto un input in fase di caricamento o di eliminazione.
> - **Significato di `expiresAt`.** Se `uploadRequired` è `true`, il ticket dell’input indica la scadenza della prenotazione per il caricamento (10 minuti). Per un input pronto, indica la scadenza effettiva descritta sopra. I metadati di download della [pagina dell’input nell’app web](/it/docs/web/#source-downloads) usano la stessa scadenza. In questi metadati, `expiresAt` vale `null` quando i riferimenti consentono di riutilizzare l’input o il download non è disponibile. Un `sourceRef` MCP dura al massimo 15 minuti e non prolunga la conservazione.
> - La possibilità di scaricare una sorgente singola dipende da come è stata creata. Sono idonee anche le sorgenti precedenti di cui è stata accertata l’origine singola. Una vecchia sorgente di origine sconosciuta può ancora essere utilizzabile per il rendering. Usa gli endpoint di download dei progetti per gli input delle revisioni.
> - **Gestione di `Idempotency-Key`.** Quando si riutilizza uno ZIP identico, la chiave viene registrata per 24 ore dall’accettazione. Le ritrasmissioni non prolungano la durata. Entro il termine, contenuti diversi restituiscono `409`, un input originale scaduto restituisce `410`, uno eliminato restituisce `404` e un caricamento in corso restituisce `409`. Dopo 24 ore puoi riutilizzare la chiave senza attendere la pulizia periodica. Questo non ripristina l’input originale.

### PDF disponibile in anticipo e nuovi tentativi SVG {#pdfの先行公開とsvgの再試行}

Per le istruzioni relative a web e CLI, consulta [Ottenere PDF, PNG e SVG](/it/docs/outputs/).

- **Accesso anticipato e `stages`.** In un processo PDF e SVG, il PDF verificato e le anteprime sono disponibili prima del completamento degli SVG. Il `status` globale indica il risultato complessivo. `stages.pdf` (con `sha256`) e `stages.svg` (con `attempt`) riportano stato, ora di completamento ed errori di ciascuna fase. Questi campi non vengono dedotti per i processi meno recenti.
- **Riprovare solo gli SVG.** Usa `POST /api/v1/render-tickets` con autenticazione tramite chiave API (non accetta `jobTicket`), corpo `{"retrySvgJobId":"job_..."}` e una `Idempotency-Key`. Restituisce il `jobTicket` originale e ripete l’estrazione senza ricompilare il PDF o prolungarne la conservazione. Sono ammessi fino a 8 tentativi incluso il primo se input, PDF e ambiente di esecuzione coincidono. La diagnostica SVG è disponibile in `svg/compile.log`, `svg/errors.json` e `svg/dependencies.json`.

> [!DETAILS] Coordinate e schema di svg/manifest.json (schemaVersion 2)
>
> Gli SVG vengono salvati come `svg/objects/math-NNNNNN.svg` o `tikz-NNNNNN.svg` con `Content-Type: image/svg+xml` e `Content-Disposition: attachment`. Se il numero di oggetti non corrisponde o viene rilevato contenuto attivo (riferimenti esterni, script o attributi di evento), fallisce l’intero processo. `svg/manifest.json` registra le corrispondenze. I nuovi output usano sempre `schemaVersion: 2` e resta supportata la lettura della versione `1`. Se non viene estratto nulla, `objects` è un array vuoto.
>
> - **Coordinate (`coordinateSystem`).** `id` e `page` iniziano da 1. L’unità è il punto PDF (1/72 di pollice), con origine nell’angolo in alto a sinistra, asse x verso destra e asse y verso il basso.
> - **Posizione nota (`placementStatus: "known"`)**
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
> - **Posizione sconosciuta (`placementStatus: "unknown"`).** Se SyncTeX non riesce a distinguere, per esempio, più espressioni sulla stessa riga, i campi `page`, `x` e `y` vengono omessi senza stimare le coordinate. In tal caso `width` e `height` misurano l’SVG estratto e non la sua posizione nel PDF. Verifica `schemaVersion` e `placementStatus` prima di sovrapporre l’oggetto al PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Caricare lo ZIP {#zipアップロード}

Questo endpoint carica uno ZIP per un processo prenotato con il flusso precedente. Per un input preparato separatamente usa `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Stati del processo {#ジョブ状態}

| Stato | Significato | Azione del client |
| --- | --- | --- |
| `reserved` / `uploading` | Prenotato o in caricamento | Inviare lo ZIP prima della scadenza |
| `queued` / `validating` / `running` | In coda, in validazione o in compilazione | Attendere fra le interrogazioni |
| `succeeded` | Riuscito | Scaricare il PDF e i file necessari |
| `failed` / `timeout` / `rejected` | Errore, tempo scaduto o rifiuto | Controllare gli errori |
| `canceled` | Annullato | Creare un nuovo processo se occorre |
| `deleting` / `deleted` / `expired` | In eliminazione, eliminato o scaduto | Creare un nuovo processo se occorre |

### Conservazione e protezione dei download in corso {#render-retention}

`retention.deadline`, `retention.reasons` — Scadenza e motivi di conservazione del sorgente o del risultato. Il link scade separatamente. `none` = Senza scadenza, `unknown` = Sconosciuto.

Dopo la pulizia automatica dei risultati occasionali puoi riprovare finché sono disponibili il Source e la cronologia del lavoro.

I risultati dei nuovi processi scadono per impostazione predefinita dopo 7 giorni per i rendering singoli e dopo 30 giorni per i rendering delle revisioni di progetto. Il termine decorre dalla pubblicazione del PDF oppure dal completamento o dall’ultimo aggiornamento del processo. Dopo la scadenza, non si possono iniziare download anche se restano file in attesa di pulizia. La regola vale per web, API, renderer e Remote MCP. Download, recuperi di ZIP e letture MCP iniziati in tempo rinnovano la protezione dall’eliminazione solo durante il trasferimento dei dati. La protezione viene rilasciata al termine o alla disconnessione. In caso di interruzione anomala scade 5 minuti dopo l’ultimo rinnovo. Se il rinnovo fallisce, il trasferimento viene interrotto senza riattivare file scaduti.

Ogni nuovo lavoro registra le impostazioni di conservazione all’ammissione. Le modifiche si applicano ai nuovi lavori. La [versione finale di un progetto](/it/docs/projects/#project-final-version) conserva senza scadenza il PDF selezionato e gli SVG pubblicati. Vedi le [impostazioni di conservazione dell’amministrazione](/it/docs/server-setup/#render-retention-controls). Le protezioni separate restano attive se cambi la versione finale. Rimuovi entrambe prima di eliminare un processo o un progetto o di riprovare a generare gli SVG.

## Errori comuni {#共通エラー}

Quando segnali un errore, indica il valore dell’intestazione di risposta `X-Request-Id`. Negli errori JSON standard, `error.requestId` contiene lo stesso valore. Per MCP e OAuth, consulta l’intestazione.

Le API HTTP restituiscono questa intestazione sia in caso di successo sia in caso di errore. Accettano un ID di 1–128 caratteri ASCII (lettere, cifre, `_`, `-`, `=`). Se l’ID manca, non è valido o corrisponde a un formato noto di credenziali, generano un UUID. L’intestazione viene registrata nei log, quindi non inserirvi mai credenziali o contenuti dei documenti. Il gateway MCP pubblico assegna sempre un nuovo UUID e lo trasmette a Renderer nelle chiamate HTTPS autenticate.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Stato HTTP | Significato | Quando riprovare |
| --- | --- | --- |
| `400` | Input, intestazioni o contenuto ZIP non validi | Correggere i dati prima dell’invio |
| `401` / `403` | Token non valido, scaduto o con ambito insufficiente | Verificare credenziali e permessi |
| `404` / `410` | Processo o file assente, processo di un’altra chiave o input scaduto | Creare un processo se occorre |
| `408` | `UPLOAD_TIMEOUT` | Riprova il caricamento |
| `409` | Stato incompatibile o conflitto di `Idempotency-Key` | Controllare lo stato corrente |
| `429` / `503` | Limite di frequenza, capacità insufficiente, coda piena o manutenzione | Attendere prima di riprovare |

## Esempio con curl {#curlの例}

Questo esempio completo per Bash su Linux prenota l’input, carica `source.zip`, interroga lo stato ogni 2 secondi per un massimo di 60 volte e salva il PDF. Eseguilo nella directory dello ZIP. Richiede `curl`, `jq`, `sha256sum` e `uuidgen`. Per l’hosting in proprio cambia `base`.

> [!DETAILS] Caricare uno ZIP e scaricare il PDF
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

Se dopo 60 interrogazioni il processo è ancora in sospeso, usa il `jobId` mostrato per controllare lo stesso processo in seguito. Se `jobTicket` scade, chiama `POST /api/v1/job-tickets/{jobId}` con la chiave API che ha creato il processo. Gli esempi seguenti mostrano la prenotazione e il caricamento dello ZIP.

## PowerShell {#powershell}

> [!DETAILS] Esempio PowerShell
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

> [!DETAILS] Esempio JavaScript / TypeScript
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

> [!DETAILS] Esempio Python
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

## Font aggiuntivi {#追加フォント}

I font caricati sono privati. Solo gli amministratori possono condividere i propri font. Gli altri utenti possono leggere l’originale tramite TeX. Condividi solo se la ridistribuzione è consentita.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Invia un file TTF, OTF, TTC o OTC di massimo 32 MiB a `POST /api/v1/fonts` come `application/octet-stream`. Il limite di `licenseText` è 64 KiB. Il server registra il nome originale `.otc` e salva il file come `.ttc`. Un conflitto di nomi interrompe l’intera importazione. Per tutti i formati, i nomi finali dei file vengono confrontati senza distinguere tra maiuscole e minuscole.

Usa un nome di file ASCII di massimo 128 byte, estensione inclusa.
Invia una riga JSON in UTF-8, LF e i byte del font. Indica la dimensione totale in Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Usa `fontIds` per il rendering di una Source e per salvare una revisione. Le modifiche e le anteprime della bozza ereditano la selezione. MCP non consente di caricare font. I font aggiuntivi richiedono LuaLaTeX o XeLaTeX. Seleziona al massimo 16 font (64 MiB). `"fontIds": ["font_…"]`

Quando riprovi a salvare una bozza, l’ordine di `fontIds` è irrilevante. Ometti il campo per ereditare i caratteri o invia `[]` per annullare la selezione.

Puoi usare file Regular e Bold della stessa famiglia. Usa nomi di file e di stili distinti. Deve cambiare il peso, l’inclinazione o la larghezza. Scegli un font variabile da solo nella sua famiglia.

Per controllare i caratteri, invia `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` o `{"projectId":"project_…","revisionId":"revision_…"}` a `POST /api/v1/fonts/check`. La risposta contiene `items`, `candidates`, `unavailable`, `truncated`.

Aggiungi `"diagnosis":{"characters":"A字"}` per ricevere la diagnosi locale in `diagnosis.items` nello stesso ordine. Il campione può contenere fino a 32 unità di codice UTF-16. `not_checked` indica che la verifica non è stata eseguita. Nessun carattere viene scaricato o selezionato.

Invia `GET /api/v1/job-tickets/{jobId}/diagnostics` con `Prefer: diagnostics-fonts` per ottenere `diagnostics.missingFonts`.

Gli amministratori possono inviare `{"fontIds":["font_…"]}` a `/fonts/export` e passare il file `application/octet-stream` ricevuto a `/fonts/import` (≤ 16 caratteri, 32 MiB). Per eliminare i caricamenti scaduti, invia `{}` a `/fonts/diagnose` e usa il `plan` ricevuto in `{"repair":"…"}`.

Il salvataggio verifica anche la compatibilità dei caratteri ereditati con il motore scelto. Ogni processo può esportare due pacchetti alla volta. `503 FONT_EXPORT_BUSY` indica di attendere il numero di secondi specificato in `Retry-After` prima di riprovare.

Verifica che la licenza consenta uso sul server, incorporamento e condivisione. Carica un file alla volta senza archivio.

Usa LuaLaTeX per i font variabili. I font a colori non sono supportati. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

In `faces[]`, `version` indica la versione nel file o una stringa vuota se sconosciuta. `licenseName` e `licenseText` compaiono solo se leggibili. Puoi registrare un font anche se `fsType` è diverso da zero. Se l’incorporamento viene negato durante la conversione, la diagnostica può riportare `font-embedding-restricted`.
