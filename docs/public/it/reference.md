---
slug: reference
category: Gestione e sviluppo
title: Riferimento per la gestione e lo sviluppo
description: Consulta i dettagli su salvataggio e recupero nel client, autenticazione MCP e procedure di migrazione.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "acb26b32dab6"
translatedFrom: "568277fbfeac"
---

## Salvare e recuperare gli output {#成果物の保存-復旧の仕様}

> [!DETAILS] Specifiche e procedure
>
> - **Sostituzione atomica della directory.** La CLI e Local MCP mantengono percorsi come `.render/result.pdf`, `job.json` e quelli delle anteprime. Verificano dimensione e SHA-256 dichiarati per ogni file e sostituiscono la directory quando l’insieme è completo. Durante lo scambio la directory può scomparire brevemente. I programmi esterni devono leggerla dopo il termine del comando.
> - **Recupero automatico.** Una directory accanto a quella di output, di nome `<output-name>.latex-renderer-state`, conserva lo stato di recupero ed è esclusa dalla raccolta degli input. I dati temporanei vengono rimossi all’uscita normale. Dopo un arresto forzato, il download successivo ripristina il vecchio insieme se lo scambio non era stato confermato oppure mantiene il nuovo ed elimina il vecchio se era confermato. Non eliminare la directory di stato durante l’operazione o prima del recupero.
> - **Mutua esclusione e anomalie.** Scritture concorrenti nella stessa destinazione si interrompono con `OUTPUT_BUSY`. Il tempo trascorso da solo non scalza un processo attivo. In caso di riutilizzo del PID l’operazione si ferma per precauzione. Metadati danneggiati, file sconosciuti o collegamenti esterni richiedono una verifica prima di eliminare elementi.
> - **File dell’utente e limiti.** I normali file dell’utente vengono copiati nel nuovo insieme. Se viene rilevata una modifica durante il download, la pubblicazione viene annullata e la modifica è preservata. È preferibile una destinazione dedicata. Ogni insieme ammette fino a 1 GiB e 10.000 elementi. Prevedi spazio per entrambi e per i dati temporanei. Sono supportati solo file system locali. Si rifiutano percorsi con collegamenti simbolici, collegamenti fisici o punti di montaggio di altri file system. Non sono garantiti il blocco su condivisioni di rete né l’atomicità totale in caso di interruzione di corrente. Su Windows, se un file aperto impedisce lo scambio, il vecchio insieme viene mantenuto.

## Limiti dell’autenticazione web {#web認証の境界}

> [!DETAILS] Specifiche e procedure
>
> Le sessioni sul server proteggono `/app/`, `/admin/` e le rispettive API. Sono esclusi dall’indice di ricerca pubblico. Gli utenti normali usano `/app/` e solo amministratori e proprietari possono accedere a `/admin/`. L’identità si basa su `issuer + subject` del provider esterno o sul `login name` dell’autenticazione con password. E-mail e nome visualizzato non sono chiavi di autenticazione. Caricamenti di ZIP, processi, file di output e compilazione TeX passano per il renderer sul server.
>
> > [!NOTE]
> > Il browser non memorizza in modo permanente i ticket di breve durata. La sessione sul server li riemette quando necessario. Non condividere cookie di sessione, token CSRF o ticket.

## Registrazione e diagnostica di Remote MCP {#remote-mcpの登録-診断}

> [!DETAILS] Specifiche e procedure
>
> - **Registrazione dinamica dei client (DCR).** Le registrazioni incomplete o inattive vengono normalmente rimosse dopo 30 giorni. Sono protette quelle referenziate da codici di autorizzazione validi o da famiglie di token. Il limite globale è 10.000. Se dopo la pulizia compare `invalid_client`, registra nuovamente il client. Sono ammesse richieste DCR standard senza nome del client, mantenendo la validazione del nome e dell’URI di reindirizzamento.
> - **Richieste di autorizzazione temporanee (schema 20).** Se il flusso passa per l’accesso, la richiesta viene salvata con un breve ID casuale che consente di riprenderla senza inserire il lungo `state` OAuth nell’URL di ritorno. Dura 10 minuti ed è utilizzabile una sola volta se corrispondono il browser autenticato e il cookie dedicato. Le schede simultanee hanno ID distinti. Il limite globale è di 1.000 richieste e ogni browser ammette fino a 8 cookie di continuazione. Raggiunto il limite viene restituito `503` mantenendo le richieste esistenti. Il database conserva solo gli hash dell’ID e del cookie. Il riavvio e il ripristino dei backup non ne prolungano la validità.
> - **Limiti per IP e intestazioni di origine.** DCR ammette 10 registrazioni per IP sorgente attendibile ogni 15 minuti. I client dietro lo stesso proxy di uscita condividono il limite. Dall’undicesimo tentativo vengono restituiti HTTP `429`, `temporarily_unavailable` e `Retry-After`. I metadati non validi non consumano la quota. In caso di IP assente o non valido viene restituito `503` perché l’operatore controlli il proxy, senza raggruppare i client non identificati. Mantieni il backend sull’interfaccia di loopback e configura il proxy perché sostituisca `X-Latex-Renderer-Client-IP` con l’indirizzo reale. I valori arbitrari di `X-Forwarded-For` vengono ignorati. Sui percorsi Cloudflare viene trattato anche `CF-Connecting-IP` all’interno del confine di fiducia.
> - **Verifica amministrativa della connettività.** Il comando seguente verifica la discovery pubblica e la challenge Bearer `401` senza inviare credenziali, modificare configurazioni, seguire reindirizzamenti o mostrare corpi, cookie o segreti.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **Isolare la fase dell’errore.** Una discovery `200` e una challenge `401` corrette verificano solo queste fasi. Confronta fase, ora e `X-Request-ID` con i log `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error` e `remote_mcp.rpc_result`. Tieni codici OAuth, token, cookie, verificatori PKCE, sorgenti e ID utente fuori da log e issue.
> - **L’autenticazione riesce ma fallisce la discovery delle azioni.** Verifica separatamente `initialize`, la notifica di inizializzazione e `tools/list` dopo l’emissione del token. Anche HTTP `200` può accompagnare un `error` JSON-RPC. `remote_mcp.rpc_result` registra stato HTTP, classificazione del risultato, versione del protocollo, numero di strumenti, byte di risposta e struttura di base dell’elenco. Il buffer di ispezione è limitato a 256 KiB. Se il limite viene superato, si registra solo `inspection_limited` e la risposta resta invariata. Una risposta SSE o una richiesta `GET` che restituisce `405` non bastano a diagnosticare un guasto. Controlla `Accept`, `Content-Type`, la negoziazione del protocollo e l’arrivo delle richieste dal proxy. Verifica a parte in produzione l’OIDC esterno, i criteri Cloudflare e un account ChatGPT reale.

## Risultati e risorse MCP {#mcpの結果とresource}

> [!DETAILS] Specifiche e procedure
>
> Le risposte di Remote MCP hanno tre livelli.
> 1. **`content` standard.** Contiene ID di input e processo, stato, offset, cursore, disponibilità e diagnostica limitata per decidere come proseguire e chiamare lo strumento successivo. Anche i client senza `structuredContent` o risorse personalizzate possono creare, correggere e renderizzare di nuovo.
> 2. **`structuredContent`.** Contiene l’oggetto validato completo per l’elaborazione automatica.
> 3. **Risorse MCP (`latex-renderer://jobs/...`).** Contengono dati voluminosi come PDF, `compile.log` completo, JSON grezzo, `svg/manifest.json` e `svg/objects/*.svg`. Solo lo stesso proprietario OAuth può leggerle. Si applicano gli stessi limiti di dimensioni e conservazione dei file normali. Tutti i livelli escludono chiavi API, token OAuth, ticket, testo sorgente e base64 grezzo.

## Attesa e nuovi tentativi della CLI {#cliの待機と再試行}

> [!DETAILS] Specifiche e procedure
>
> Se la richiesta di stato riceve un HTTP transitorio `502`, `503`, `504` o un JSON non valido, la CLI ripete soltanto la richiesta di stato dello stesso processo **fino a 5 volte**, con attese di 1, 2, 4, 8 e 8 secondi senza prolungare il tempo totale. La creazione di processi, il caricamento, il rinnovo di token e la verifica dei file non vengono ripetuti automaticamente. Gli errori di autenticazione e autorizzazione sono restituiti subito. Se la CLI smette di attendere, il server può continuare il processo.
>
> Mentre un processo attende risorse del server, lo stato viene richiesto meno spesso. Normalmente la CLI e Local MCP lo richiedono ogni secondo e le pagine web ogni 1–4 secondi. Durante l’attesa di risorse lo richiedono ogni 3–5 secondi e, quando l’attesa supera i 2 minuti, ogni 10–15 secondi. L’intervallo varia entro ciascuna fascia. Una pagina web nascosta usa la fascia successiva, più lunga, e un editor nascosto sospende le richieste. L’inizio o la fine dell’elaborazione può quindi comparire con un ritardo fino a 5 secondi, o fino a 15 secondi dopo 2 minuti di attesa o in una pagina nascosta che attende risorse. Quando viene rilevato un cambiamento di stato, si torna all’intervallo normale. Se mostri di nuovo la pagina, la aggiorni o annulli il processo, lo stato viene richiesto subito. Le scadenze non cambiano. Remote MCP non attende e restituisce lo stato attuale a ogni chiamata.

## Formato JSON della CLI {#cliのjson形式}

> [!DETAILS] Specifiche e procedure
>
> Con `--json` lo standard output usa i formati seguenti. Sono esclusi la chiave API, `uploadTicket` e `jobTicket`.
>
> - **Successo (codice di uscita `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **Errore della CLI o dell’API (codice di uscita `1`)**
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
>   Quando non è certo che il processo sia stato accettato, gli errori di rendering contengono `admissionUncertain` e `idempotencyKey`, oltre all’identificatore dell’input, della revisione salvata o del processo da ripetere. Se è disponibile un ID, `jobId` e `lastStatus` consentono di continuare a seguirlo. Se `lastStatus` è null, il client non ha ancora letto lo stato.
> - **Processo terminato con errore, per esempio per un errore LaTeX (codice di uscita `2`).** `result` contiene i dati del processo e i percorsi salvati. La risposta include `success: false`.

## Migrazione e recupero da versioni precedenti {#旧版からの移行と特殊復旧}

Se parti da una versione tra v1.7.4 e v1.7.8, esegui il controllo preliminare e aggiorna prima l’Updater. [Prima dell’aggiornamento](/it/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Migrare un vecchio programma di aggiornamento e risolvere gli errori di estrazione
>
> ### Requisiti per l’aggiornamento da versioni precedenti (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Questa guida non copre l’aggiornamento sul posto da v1.0.0–v1.1.6 / v1.3.0. Conservare il server originale e i dati e [configurare un server separato](/it/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> In `/etc/latex-renderer/update-manager.env` impostare `UPDATE_DEPLOY_USER` su un account esistente non root con le credenziali di distribuzione e un UID diverso da quello di `latex-renderer-update`.
>
> Per distribuire v1.3.3–v1.3.4, l’account di distribuzione deve poter eseguire `$HOME/.local/share/pnpm/bin/pnpm` nella versione `11.24.0`.
>
> **v1.2.x / v1.3.1–v1.3.9** — Installare questi pacchetti prima del primo aggiornamento. La versione v1.7.3 richiede `/usr/bin/bsdtar`.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Per creare e verificare il backup, usare i comandi seguenti al posto dell’interfaccia di amministrazione.
>
> Prima di ogni passaggio salvare separatamente i dati archiviati e la configurazione. Verificare il nuovo archivio in `BACKUP_DIRECTORY` con la versione attendibile installata. Attendere `restore_test.completed`. La v1.2.x salva solo SQLite.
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
> Per questa migrazione una tantum, usa la [distribuzione server v1.3.3](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3). Come utente normale, segui [Scaricare e verificare la distribuzione](/it/docs/self-hosting/#v1-6-9をダウンロードして検証) cambiando la prima riga `version=` in `version=1.3.3`. Adegua `asset=` a `version=` (`asset="latex-renderer-server-$version.tar.gz"`). Resta nello stesso terminale per conservare il `bundle_root` ottenuto durante la verifica e l’estrazione.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Aggiornamenti → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> Il web e l’API non ricevono privilegi sudo né token GitHub.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Aggiornamenti](/it/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/it/docs/updates/#update-preflight)
>
> ### GNU tar interrompe l’estrazione con Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Su Ubuntu, se GNU `tar` usa `openat2`, la restrizione `RestrictSUIDSGID=true` del programma di aggiornamento può interrompere l’estrazione di archivi con sottodirectory con `ENOSYS` (Function not implemented). La versione corretta conserva l’ispezione con GNU `tar` e la verifica delle firme. Solo l’estrazione passa a `/usr/bin/bsdtar` in una directory temporanea privata vuota, senza importare proprietari, ACL o attributi estesi. `RestrictSUIDSGID` resta attivo e il `tar` di sistema viene mantenuto.
>
> Il vecchio programma può fallire anche estraendo la propria correzione. Accertati che non ci siano operazioni in corso, che applicazione e database siano integri e che sia stato verificato un backup cifrato. Usa il `bootstrap-v1` installato per **aggiornare prima solo il programma di aggiornamento indipendente** a una versione pubblicata con la correzione. Questa verifica e il ritorno alla v1.7.4, quando consentito, richiedono una versione supportata di `/usr/local/bin/gh` come normale file eseguibile di proprietà di root.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Controlla la nuova versione del programma e i valori `ready` e `pending=false`. Applica poi la stessa versione all’applicazione dal web o con il normale comando `update apply` della CLI di amministrazione.
>
> Il programma di aggiornamento `v1.4.0-rc.3` presenta un problema noto. La copia del pacchetto eseguita da root mantiene il proprietario non privilegiato e fallisce con `Release extraction requires a private regular bundle`. Lascia attive le verifiche, aggiorna prima il programma a una versione pubblicata con la correzione di proprietà e poi l’applicazione. Puoi provare separatamente l’estrazione sotto root e systemd con `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs`.

> [!DETAILS] Esaminare i blocchi degli aggiornamenti o delle modifiche a TeX
>
> ### Il blocco delle modifiche è occupato {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` evita la sovrapposizione tra aggiornamento dell’applicazione e modifica a TeX. Attendi il termine dell’operazione attiva. **Non eliminare mai il file `/run/latex-renderer/mutation.lock`.** La sua rimozione può far coesistere due blocchi indipendenti. Se il problema si presenta durante il recupero interno di un ambiente TeX in un aggiornamento, potrebbe esserci contesa con la stessa operazione. Verifica log e servizi arrestati prima di riprovare.
>
> Solo se nessuna operazione è in corso e il log conferma il termine di quella precedente, arresta entrambi i gestori e ispeziona il processo che detiene il blocco.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Termina quel processo e riavvia i gestori solo se hai verificato che sia un ausiliario di blocco orfano di un’operazione conclusa.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Identità del renderer in versioni candidate precedenti {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　Versioni candidate della v1.3.4
>
> L’aggiornamento da `v1.3.4-rc.3` a `v1.3.4-rc.4` falliva prima del cambio dei servizi quando i file inclusi nell’hash di identità del renderer sono passati da 5 a 6. Per questa migrazione usa `v1.3.4-rc.5`, che include anche i dati di compatibilità precedenti. La checksum dell’intero pacchetto e la firma di provenienza verificano anche il file aggiunto.

## Ambienti di esecuzione del programma di aggiornamento {#updaterの実行領域}

> [!DETAILS] Specifiche e procedure
>
> Update Manager separa rigorosamente l’albero `verified` di root con la distribuzione verificata, `build` non root per installare dipendenze ed eseguire la build e `assembly` di root con i risultati consentiti. Gli script di deployment eseguiti da root usano sempre la copia verificata di `assembly`. I passaggi eseguiti dall’utente di deployment, come la pubblicazione su Cloudflare, usano una copia temporanea `deployment-build` dopo le verifiche di root. Lo stesso vale per il ritorno alla versione precedente.

## Percorsi di installazione e protezioni su Windows {#windowsの配置と保護}

> [!DETAILS] Specifiche e procedure
>
> Quando cambi il percorso di installazione in Windows, la directory predefinita dei comandi diventa la sottocartella `bin`. Se imposti `LATEX_RENDER_BIN_DIRECTORY`, i lanciatori gestiti vengono collocati lì e condividono il percorso fra il PATH dell’utente e Local MCP. Gli altri lanciatori restano intatti. `setup repair` può correggere il percorso registrato in precedenza. La vecchia voce PATH viene conservata per altre applicazioni. Usa percorsi assoluti senza punti e virgola, virgolette o caratteri di controllo. Se `--open` o l’interfaccia grafica non riescono ad aprire il browser o il visualizzatore, il PDF salvato viene conservato.

## Condivisione e conservazione dei progetti {#保存プロジェクトの共有-保持}

> [!DETAILS] Regole di condivisione e conservazione
>
> - Il web (`/app/`), la CLI, l’API pubblica, Local MCP e Remote MCP condividono i progetti e la cronologia di revisioni immutabili di ciascun utente. Più chiavi API o account di servizio dello stesso utente possono consultarli e aggiornarli. Puoi anche usare input e processi temporanei senza salvarli in un progetto.
> - La combinazione di input, documento principale, motore e formati di output identifica la revisione. Revisioni con output diversi possono condividere l’input. I formati scelti in **Converti di nuovo** valgono solo per quella esecuzione. Scegli la configurazione iniziale per usare gli output salvati nella revisione.
> - **Eliminazione di un progetto.** Una volta confermata l’eliminazione, il progetto scompare. La stessa transazione rimuove la bozza, svuota le descrizioni delle modifiche e le note delle verifiche PDF ed elimina le condizioni del documento prive di riferimenti da modifiche o verifiche. Il testo delle condizioni referenziate e i registri di revisioni, verifiche e audit vengono conservati. Per i progetti eliminati prima della migrazione 034, la pulizia pianificata applica lo stesso trattamento a un massimo di 100 progetti a esecuzione.
> - **File di input e quota.** Gli ZIP utilizzati da revisioni attive, bozze o processi conservati possono rimanere oltre la scadenza. Dopo la scadenza la pulizia automatica può rimuovere lo ZIP quando cessano i riferimenti attivi e la protezione del backup. Se un amministratore richiede un’eliminazione di un input consentita, la pulizia rimuove il file. I metadati del progetto sono esclusi dalla quota. La dimensione dell’input conta fino all’eliminazione del file.
> - **Righe degli input nel database.** Una riga diventa eliminabile, per impostazione predefinita, 30 giorni dopo l’eliminazione del file (`SOURCE_HISTORY_RETENTION_DAYS`). La pulizia rimuove al massimo 1.000 righe a esecuzione. I riferimenti, inclusi quelli da revisioni di progetti eliminati e da record ancora validi per la ripetizione delle richieste, conservano la riga. Le righe dei file eliminati non occupano quota.
> - **Ripristino.** Gli utenti non possono annullare l’eliminazione di un progetto. I backup precedenti possono contenere i dati presenti al momento della creazione per tutto il periodo di conservazione. [Creare, verificare e ripristinare i backup](/it/docs/backups/)

## Lingua dell’interfaccia {#表示言語}

L’editor salva **Lingua dell’interfaccia** nell’account. Se non è impostata, esamina in ordine le lingue del browser e usa l’inglese se nessuna è supportata. Il motore e la codifica del documento si configurano separatamente.

| Area | Copertura della traduzione |
| --- | --- |
| Web e configurazione | Azioni, stato delle operazioni, conferme e diagnostica. |
| CLI e MCP | La guida e le richieste della CLI usano la lingua del terminale. Le descrizioni MCP remote usano la lingua dell’account. |
| Editor | Modifica, ricerca e sostituzione, salvataggio e conflitti, stato di compilazione e controlli di anteprima sono disponibili in 18 lingue. |
| Guide pubbliche | Tutte le guide sono disponibili nelle 18 lingue elencate qui sotto. Usa il menu della lingua in cima alla pagina. |

L’editor supporta inglese, giapponese, cinese semplificato, coreano, spagnolo, portoghese, francese, tedesco, italiano, russo, turco, polacco, ceco, neerlandese, svedese, norvegese bokmål, danese e finlandese. I log di TeX e dei pacchetti esterni mantengono il testo originale per agevolare la diagnosi.

## Registro di controllo {#監査ログ}

L’amministrazione mostra autore, destinazione ed esito di ogni operazione. I dettagli riportano entrambi gli orari. Un risultato assente non indica un errore.

Come proprietario, filtra il registro di controllo per visualizzare i backup non riusciti. Se il server ha confermato un aumento dei dati durante il backup, il motivo appare accanto al risultato.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Riuscito (`succeeded`), Non riuscito (`failed`), In corso (`in_progress`), Nessun esito registrato (`no_result`)

## Recuperare i log di audit {#監査ログの復旧}

Dopo il ripristino del database, la posizione di esportazione (`export_database_id`, numero di sequenza della riga `export_sequence` e `export_token`) può non corrispondere più allo stato del database. In tal caso esportazione e pulizia vengono interrotte per proteggere i dati.

1. Arresta i servizi e i timer di esportazione e pulizia durante l’indagine e il recupero.
2. Conserva separatamente il database ripristinato, le esportazioni cifrate esistenti e tutti i file di checkpoint attuali e precedenti. Verifica integrità, chiavi esterne e stato delle migrazioni del database ripristinato.
3. Se manca un checkpoint compatibile e decidi di esportare di nuovo le righe presenti, sposta i file di checkpoint fuori dai percorsi attivi. Verifica anche il percorso di `AUDIT_EXPORT_CHECKPOINT` se impostato. Conserva righe di audit, sequenze SQLite e `export.lock`.
4. Esegui un’esportazione manuale con le credenziali del servizio di produzione. Prima di riavviare i timer, verifica che l’output sia decifrabile e che sia stato generato un nuovo checkpoint in formato 3.

Saranno esportate di nuovo solo le righe presenti nel database ripristinato. Per riconciliare i duplicati usa insieme `export_database_id`, `export_sequence` e `export_token`. Il solo timestamp non identifica una riga.

## Chiavi di firma dei ticket {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Usa la cartella predefinita ticket-keys senza TICKET_SIGNING_KEY_FILE. Ruota la chiave nella configurazione del server. `sudo n624-latex server ticket-keys status --format text`
