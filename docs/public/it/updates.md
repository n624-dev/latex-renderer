---
slug: updates
category: Hosting in proprio
title: Aggiornare il server o tornare alla versione precedente
description: Applica una versione stabile, verifica il risultato e scegli una procedura di recupero in caso di errore.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "e9e1527e5a1c"
translatedFrom: "ca25b516d907"
---

## Modifiche ai permessi da v1.12.2 Stable {#permission-changes}

Due permessi facoltativi riguardano solo il download e la registrazione dei tuoi font privati. Sono esclusi quelli condivisi o di altri utenti. Entrambi sono disattivati per impostazione predefinita. Aggiornamenti, riconnessioni e rotazioni delle chiavi non li aggiungono automaticamente ai consensi esistenti, ai vecchi permessi `mcp` o alle chiavi.

- Per Remote MCP e MCP pubblico, riconnettiti, seleziona **Consenti di scaricare e registrare font personali** (`mcp:fonts:prepare`) nella pagina di consenso di Renderer, approva e aggiorna l’elenco degli strumenti.
- `render:fonts:prepare` — Local MCP potrà scaricare e registrare solo i font privati del titolare della chiave. Senza questa opzione lo strumento non compare nell’elenco. Finché lo strumento non sarà disponibile, questa autorizzazione non apparirà nel modulo web per il rilascio delle chiavi. Servono anche `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Rotazione, aggiornamenti e riconnessione non aggiungono il permesso alle chiavi esistenti.

Senza il permesso, lo strumento resterà nascosto anche dopo la pubblicazione. Si salva solo la scelta.

Gli amministratori possono salvare tutte le impostazioni dei caratteri esterni con una sola richiesta all’API di amministrazione. I download e l’accesso degli utenti comuni sono disattivati per impostazione predefinita anche sui server esistenti. Solo Google Fonts è preselezionato. Il salvataggio non avvia download né aggiornamenti automatici.

Per chi amministra il server, solo `backup request` ottiene la lettura di quattro proprietà di `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) per mostrare l’ora del prossimo backup automatico. Non può modificare timer, consultarne altri o elencare i lavori. Con le vecchie regole l’orario può mancare.

Dopo l’avvio `latex-renderer-ingress-completion.service` verifica il ripristino HTTPS. L’unica eccezione di scrittura è `/etc/latex-renderer/installation-transaction`. Gli utenti non acquisiscono permessi.

## Prima dell’aggiornamento {#更新する前に}

In [Amministrazione](/admin/fonts/) scegli le origini e controlla i font condivisi e l’esito dell’ultimo aggiornamento. Verifica lo spazio usato in [Caratteri](/app/fonts/).

Apri il menu a fine riga per disattivare o eliminare un carattere condiviso. Espandi il nome per vedere perché gli aggiornamenti automatici sono disattivati. I caratteri aggiunti manualmente non si aggiornano automaticamente.

Puoi aggiungere file anche con i download disattivati. Lo spazio usato dall’account include le prenotazioni attive. La quota residua non garantisce spazio libero su disco.

Un amministratore consente i download dalla fonte. Il proprietario attiva la destinazione e gli aggiornamenti normali settimanali. I controlli di sicurezza sono automatici. Restano in vigore le versioni fissate e le pause dopo il ripristino.

Se un aggiornamento è stato annullato perché è cambiato il percorso di archiviazione, la cronologia mostra il motivo.

L’aggiornamento riuscito resta nella cronologia. Se la versione è stata rimossa, la cronologia indica che non puoi più ripristinarla.

Le vecchie versioni restano protette finché non trascorrono 30 giorni senza riferimenti. Il server controlla che la creazione, il controllo e la pubblicazione dell’archivio siano terminati e che il processo di backup abbia finito di leggere i caratteri. Lo stesso archivio deve superare la verifica nella generazione corrente.

La rimozione non attende la fine dell’invio. Gli errori di invio vengono ancora notificati.

Anche con la cronologia ridotta, ogni destinazione può mostrare l’ultimo motivo di rinvio registrato e l’ora della verifica. Lo stato attuale del backup resta ignoto. Senza una registrazione non si può dedurre né un rinvio né la sicurezza del ritiro.

Il comando mostra fino a 10 destinazioni e le ultime 10 operazioni per ciascuna. Il valore fisso per la rimozione delle vecchie versioni non indica se è in corso.

`n624-latex admin system font-updates --format text`

Scegli una destinazione esistente di tua proprietà. L’esempio attiva la destinazione e gli aggiornamenti normali settimanali e disattiva quelli di sicurezza. Le tre opzioni sono disattivate per impostazione predefinita. Sostituisci ID, revisione e motivo. In caso di conflitto ricontrolla. Il salvataggio non avvia aggiornamenti. Solo gli aggiornamenti ordinari settimanali possono essere eseguiti automaticamente. Per salvare serve `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Cosa vuoi cambiare | Dove intervenire |
| --- | --- |
| Applicazione del server | **Amministrazione → Aggiornamenti software** |
| Versione o lingue di TeX Live | **Amministrazione → Ambiente TeX**. Consulta [Modificare l’ambiente TeX](/it/docs/self-hosting/#tex環境の初期設定). |
| Pacchetto APT locale `n624-latex` | [Aggiornare il pacchetto APT](/it/docs/client/#apt-版の更新) |

[≤ v1.6.9](/it/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Crea e verifica un backup cifrato](/it/docs/backups/#手動で作成する).
2. Scegli un momento con pochi processi di conversione attivi.
3. Mantieni la modalità di manutenzione su `normal`. Il programma di aggiornamento arresta e avvia i servizi necessari ed esegue una conversione di prova.

## Prima dell’aggiornamento (v1.7.4–v1.7.8) {#update-preflight}

1. Installa [`n624-latex`](/it/docs/client/#debian-ubuntu-の-apt-パッケージ) dal repository APT firmato. La sola installazione del pacchetto lascia invariato il server. [Preparare il server](/it/docs/self-hosting/#準備するもの)
2. Esegui `sudo /usr/bin/n624-latex server update-preflight` e poi `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` sostituendo `VERSION` con la versione pubblicata desiderata.
3. Quando l’Updater è attivo, applica la stessa [`VERSION`](#正式版を適用する) all’applicazione. Se gli aggiornamenti automatici erano attivi, il controllo preliminare li sospende finché l’applicazione e l’Updater non si aggiornano correttamente. Salvare i criteri o eseguire un ripristino manuale annulla la ripresa automatica.

Il controllo preliminare registra automaticamente gli strumenti installati separatamente se l’eseguibile di Node.js e l’intero pacchetto Corepack corrispondono agli archivi ufficiali indicati. Se usi altre versioni supportate o il server è offline, [registra manualmente gli strumenti verificati](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) e ripeti il controllo. Se il controllo preliminare non può riutilizzare la versione richiesta di GitHub CLI, il server deve poter accedere a GitHub Releases per scaricarla.

## Versioni precedenti {#旧版からの更新}

Verificare la versione attiva di Updater dopo ogni passaggio.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Salvare una copia, v1.7.2](/it/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [passaggi precedenti](#update-preflight)

## Se l’aggiornamento si interrompe {#更新が失敗した場合}

La pagina mostra **Passaggio non riuscito** o **Ultimo passaggio confermato**, la causa, la versione attuale e cosa puoi fare dopo. In **Log dettagliato** puoi consultare e copiare l’ID operazione, l’errore tecnico e il log.

- Se la vecchia pagina mostra `Release vX has no latex-renderer-server-X.tar.gz asset`, serve il controllo preliminare. Se hai tentato l’installazione, verifica prima che la ricerca degli aggiornamenti vada a buon fine.
- `Update preflight paused.` Se il controllo si interrompe, completa le operazioni in corso o il ripristino richiesto e ripetilo. Ripara o reinstalla lo strumento segnalato da un pacchetto affidabile prima di riprovare.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Verifica se è in corso una manutenzione e torna alla modalità `normal` prima di avviare l’aggiornamento.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Segui le istruzioni per [esaminare il punto di recupero dopo un errore](/it/docs/backups/#更新失敗後の復旧点を確認する).

## Applicare una versione stabile {#正式版を適用する}

1. Accedi come proprietario e apri **Amministrazione → Aggiornamenti software** (`/admin/updates/`).
2. Seleziona **Controlla aggiornamenti**. Il controllo cerca solo una versione più recente. Aggiornare l’elenco può avviare un aggiornamento automatico.
3. Scegli la versione proposta o usa **Specifica versione** per inserire e verificare quella esatta. Verifica la destinazione, indica il motivo e scegli **Scarica, verifica e aggiorna**.
4. Segui i passaggi e il tempo trascorso finché lo stato non è **Completato con successo**. L’ID operazione appare accanto al tempo trascorso.
   - Se l’applicazione è aggiornata ma occorre aggiornare il programma di aggiornamento, consulta il risultato della stessa operazione e i relativi dettagli.
   - L’operazione prosegue anche se chiudi il browser. Se compare `502` durante un riavvio, attendi la riconnessione dell’interfaccia. Fino ad allora la pagina mantiene l’ultimo avanzamento confermato.
   - Se il programma di aggiornamento che esegue l’operazione non registra ancora i passaggi, compaiono solo lo stato e il log. Gli aggiornamenti e i ripristini dell’ambiente TeX nell’amministrazione mostrano l’avanzamento allo stesso modo.
   - Se la risposta è andata persa, un altro proprietario o il sistema di aggiornamento automatico potrebbe aver avviato l’operazione visualizzata. Prima di riprovare, controlla la versione corrente e il registro.
5. Accedi da un altro browser o da una finestra privata. Converti un documento rappresentativo, controlla il download del PDF e verifica le versioni dell’applicazione e del programma di aggiornamento.

Esegui `n624-latex admin update status --json` per vedere in `toolchain.node` la versione di Node.js usata dall’Updater in esecuzione e le versioni principali supportate. `toolchain.corepack` riporta la versione di Corepack installata, oppure `null` se non è possibile determinarla.

### Proxy inversi autonomi nell’aggiornamento da v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

L’Updater dell’applicazione non modifica le regole del proxy installate. La Renderer API aggiornata inoltra al Gateway autonomo le richieste di ambiente, confronto di PDF e download singolo di Source che i proxy di v1.7.2 inviano ancora alla porta 3100. Questo percorso accetta 120 richieste al minuto, con un burst di 20, per indirizzo client e poi restituisce HTTP `429`.

Con le regole del proxy fino alla versione v1.10.x inclusa, l’API Renderer inoltra anche le richieste relative ai font. Mantieni `Content-Length` per i caricamenti.

Se la dashboard o la schermata di sistema dell’amministrazione web, `n624-latex admin system status` o lo stato del sistema dell’Admin API segnalano che **la configurazione del proxy inverso è obsoleta**, aggiorna le regole. Se l’accesso è gestito dalla configurazione guidata, anche con Akebi LAN HTTPS, esegui di nuovo `sudo /usr/bin/n624-latex server setup --web --ingress` e applica le impostazioni verificate.

Se gestisci direttamente Nginx, Caddy o Apache, riporta le regole corrispondenti dall’esempio in `deploy/reverse-proxy/` della nuova versione, convalida la configurazione e ricarica il proxy. Le nuove regole inviano `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` e `/api/v1/sources/downloads/*` direttamente a `127.0.0.1:3105`. Mantieni nome host, impostazioni TLS e controlli di accesso.

## Notifiche e aggiornamenti automatici {#通知と自動更新}

Nei criteri di aggiornamento puoi scegliere tra controllo con notifica (predefinito) e applicazione automatica dopo la verifica.

- L’applicazione automatica riguarda solo le versioni stabili.
- Quando parte un aggiornamento automatico, il relativo servizio systemd ne attende la fine. Termina con successo dopo il passaggio sia dell’applicazione sia dell’Updater e registra un errore se l’aggiornamento si ferma o non riesce.
- Per provare una versione candidata in un ambiente di test dedicato, specifica il tag pubblicato nel formato `vX.Y.Z-rc.N`.

## Tornare alla versione precedente {#前の版へ戻す}

Questa versione non consente di ripristinare la sola applicazione. Ripristina il database e l’intero spazio di archiviazione dal punto di ripristino verificato precedente all’aggiornamento insieme alla versione con attestazione di provenienza indicata nel manifesto del punto di ripristino. [ripristino dei dati](/it/docs/backups/#データを復旧する場合)

Il valore massimo di `schema_migrations.version` deve corrispondere al numero dell’ultimo file in `deploy/migrations` di quella versione (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Queste versioni supportano gli avvisi di sicurezza firmati di TeX. Rimuovi eventuali override del Runtime rimasti per la v1.7.2 e lascia che Image Manager annulli l’eventuale sospensione dopo una nuova verifica. La sospensione può continuare finché non viene pubblicato un catalogo degli avvisi. In tal caso termina dopo la pubblicazione o l’aggiornamento alla v1.8 o successiva.

Solo per **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, mantieni il Runtime con gli override e salva l’output di `--record-recovery-pause` nel registro di ripristino.

Finché è attiva la v1.7.2, sono sospesi il controllo degli avvisi di sicurezza TeX firmati, la protezione all’attivazione, le correzioni e i nuovi tentativi automatici e il controllo automatico delle immagini. Evita **Cerca l’ultima versione**, **Applica modifiche** e il ripristino dell’ambiente TeX. Queste operazioni manuali possono sostituire la Runtime senza un controllo firmato.

Per ripristinare la protezione, aggiorna alla v1.8 o successiva. Con le versioni v1.7.3–v1.7.8, la sospensione può durare fino alla pubblicazione di un catalogo di avvisi. Il risultato del nuovo controllo è visibile in **Amministrazione → Ambiente TeX**. Image Manager confronta la Runtime attiva con il punto di controllo firmato corrente. Se non può sostituire in sicurezza una Runtime interessata, la conversione continua e compare un avviso. Gli aggiornamenti di sicurezza automatici riprovano, se sono attivi.

Per creare ed eseguire le Runtime TeX ci si affida all’account del worker e al suo demone Docker rootless. Anche la conversione usa lo stesso demone. Se l’account o il demone vengono compromessi, non sono quindi affidabili nemmeno le prove delle correzioni firmate che Image Manager ne ha ricavato. Un builder di proprietà di Image Manager è previsto nella [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Consulta [Migrazione e recupero da versioni precedenti](/it/docs/reference/#旧版からの移行と特殊復旧) e la [specifica e i criteri di conservazione del programma di aggiornamento](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
