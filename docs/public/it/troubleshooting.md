---
slug: troubleshooting
category: Risoluzione dei problemi e sicurezza
title: Risoluzione dei problemi
description: Individua le cause dei problemi di accesso, installazione, conversione e download.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "359d816fa835"
translatedFrom: "ff0af188ed88"
---

## Da dove iniziare {#確認する順序}

1. **Consulta lo [stato del servizio](/status/)** per verificare se è in corso un incidente generale o una manutenzione.
2. **Verifica il processo esistente.** Se hai già avviato una conversione, apri lo stesso processo nella **Cronologia** o esegui `n624-latex jobs get <jobId>` con la CLI.
3. **Consulta la diagnostica e il log.** Sul web apri la diagnostica nella pagina dei risultati. Nella CLI consulta `.render/errors.json` e il log dettagliato `.render/compile.log`. Se l’errore riguarda un file generato, correggi il file sorgente indicato nella diagnosi.

Apri [Notifiche](/admin/notifications/) nel menu di amministrazione per vedere i problemi aperti e la cronologia. Il numero indica le notifiche aperte non lette. Segui il link in ciascuna notifica per esaminare il problema. Contrassegnarla come letta per tutti non chiude il problema.

Solo i proprietari vedono gli avvisi sui caratteri. I problemi temporanei delle ultime 24 ore sono distinti dai danni confermati. Licenza e sicurezza richiedono una revisione. Danni e modifiche della compatibilità richiedono una nuova verifica positiva. Gli errori automatici richiedono un nuovo tentativo riuscito o un intervento esplicito.

Gli amministratori possono eseguire `n624-latex admin notifications list` o scegliere `notifications` nel menu `n624-latex admin`. Aggiungi `--all` per la cronologia. `n624-latex admin notifications get ID` mostra i dettagli. `n624-latex admin notifications seen ID --yes` contrassegna la notifica come letta per tutti. La notifica si chiude dopo il ripristino. Solo i proprietari vedono gli avvisi sui backup.

[Invio delle notifiche](/it/docs/server-setup/#notification-delivery) — Il server segnala l’apertura e la risoluzione dei problemi con un massimo di cinque tentativi. I proprietari possono controllare errori e coda, correggere le impostazioni e inviare una prova.

## Problemi frequenti {#代表的な問題}

### Installazione e accesso {#インストール-ログイン}

- **Impossibile trovare `n624-latex`.**
  Apri un nuovo terminale o una nuova finestra di PowerShell. Se il problema persiste, controlla il [PATH su Linux o macOS](/it/docs/client/#linux-macos) o le [istruzioni di installazione su Windows](/it/docs/windows/#インストール).
- **Non riesci ad accedere all’applicazione web.**
  Usa l’account registrato e il metodo indicato dall’amministratore (password, OIDC o Cloudflare Access). Se si blocca una connessione da ChatGPT o Claude, consulta [Verificare la connessione Remote MCP](/it/docs/mcp/#chatgptなどの接続を確認する).
- **La CLI restituisce `401` o `403`.**
  Esegui `n624-latex auth status` per controllare la chiave registrata. Chiedi all’amministratore di verificare che sia attiva e disponga dei permessi `render:create` e `render:read:own`. Se occorre, [registra di nuovo la chiave](/it/docs/cli/#認証). Per un server tuo verifica anche l’[URL del server (`LATEX_RENDER_BASE_URL`)](/it/docs/cli/#接続先サーバー).

### Caricamento e conversione {#アップロード-変換}

- **Il documento principale non viene trovato nello ZIP.**
  L’ingresso predefinito è `main.tex` nella radice. Controlla se hai incluso la cartella superiore oppure specifica il percorso relativo del documento. Consulta [Preparare lo ZIP](/it/docs/projects/#構成).
- **La dimensione o l’estensione di un file viene rifiutata.**
  Rimuovi i file generati superflui o non supportati oppure configura `.latexrenderignore`. Controlla i [file ammessi e i limiti](/it/docs/projects/#制限).
- **La conversione resta in coda o la connessione si interrompe.**
  Il server potrebbe continuare a elaborarla. Riapri la stessa pagina dei risultati o consulta lo stesso ID processo prima di crearne un altro.
- **Mancano pacchetti o caratteri, oppure scade il tempo.**
  Cerca i nomi disponibili nell’[ambiente di rendering](/app/environment/). Se scade il tempo, controlla macro complesse, immagini grandi e diagrammi TikZ vicino al punto in cui si è interrotto il log.

### Scaricare i file {#成果物の取得}

- **È presente il PDF ma mancano gli SVG.**
  Se compare **Successo parziale**, salva prima il PDF e seleziona **Riprova solo SVG**. Consulta [Ripetere l’estrazione SVG](/it/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **L’anteprima PNG è ancora in preparazione.**
  Attendi qualche istante o riapri la stessa pagina. Puoi scaricare il PDF definitivo senza attendere.
- **La destinazione è occupata o compare `OUTPUT_BUSY`.**
  Chiudi il visualizzatore che tiene aperto il PDF di output o attendi la fine del processo che scrive nella cartella, quindi ripeti il download.
- **Risultato scaduto o spazio insufficiente.**
  Per un risultato scaduto, converti nuovamente la revisione salvata o i file locali. Se hai raggiunto la quota, elimina i processi completati che non servono più. Se il disco del server è pieno, informa l’amministratore. Puoi anche [pianificare e rimuovere le revisioni salvate](/it/docs/cli/#revision-cleanup) che non servono più.

## Archiviazione dell’output di rendering su un server self-hosted {#output-storage}

Apri **Sistema → Stato** nell’amministrazione web oppure esegui `n624-latex admin system status --json`. Confronta **Modalità di output configurata** con **Modalità di output effettiva**, poi controlla **Protezione dell’output**, i due limiti e **Ultimo controllo dell’output**. Se la causa è nota, compare in **Motivo dell’alternativa o dell’errore**. Gli stessi dati compaiono nel riepilogo della configurazione, con `sudo n624-latex server config status` e con `sudo /usr/bin/n624-latex server setup --plan`.

- **La modalità automatica mostra Monitoraggio.** Il rendering può continuare. Il worker interrompe un processo quando rileva un output oltre il limite, ma l’uso può superarlo prima del rilevamento. Verifica se l’host dispone di dispositivi loop utilizzabili o di un file system ext4 o XFS con quote di progetto applicate. Alcuni guest LXC non offrono nessuno dei due. Mantieni Docker in modalità rootless e usa la modalità che l’host può verificare.
- **Una modalità scelta esplicitamente mostra Non disponibile oppure l’ultimo controllo non è riuscito.** Leggi la causa e i log dei servizi di output e del worker. Per uno spazio preparato in anticipo verifica che sia montato e scrivibile e che il worker e l’UID corrispondente del container raggiungano l’area di lavoro. Ripara la modalità o scegline un’altra nella configurazione del server. Il worker non abbandona da solo una modalità scelta esplicitamente.
- **ZFS, Btrfs o l’archiviazione esterna mostra Parziale o Solo monitoraggio.** Controlla i limiti condivisi indicati e se vengono applicati alla quantità di output configurata. Un’assegnazione troppo grande, il conteggio asincrono dei progetti ZFS o i dati delle quote nascosti dall’host del container possono lasciare il monitoraggio come unico controllo durante la scrittura.
- **tmpfs segnala poca memoria o un documento grande non riesce.** Il controllo preliminare somma la quota di output tmpfs al limite di memoria di TeX e alla soglia di avvio, poi confronta entrambi con il limite di memoria dell’host. Con **Automatico (consigliato)** l’output non viene messo in tmpfs.

Dopo aver sistemato i prerequisiti dell’host, esegui questi comandi come root. Lo script ausiliario ferma il socket di attivazione prima del worker, poi avvia il worker o il suo socket secondo la modalità configurata.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Controlla di nuovo la modalità effettiva e il risultato. Cambio di modalità e prerequisiti sono descritti in [Archiviazione dell’output di rendering](/it/docs/self-hosting/#output-storage).

## Un servizio si riavvia per il limite di memoria {#service-memory-limits}

Esegui `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` e leggi il journal del servizio con `journalctl -u UNIT`. Il gateway MCP pubblico scrive in un proprio spazio dei nomi del journal. Per consultarlo aggiungi `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Il kernel ha terminato un processo dell’unità. L’esaurimento della memoria dell’intero host può causarlo anche se l’unità è sotto `MemoryMax`.
- **Il journal mostra `Reached heap limit` o `JavaScript heap out of memory`.** Node.js ha esaurito l’heap JavaScript, limitato da `MemoryHigh`. Il processo si arresta da solo, quindi `Result` mostra `core-dump` o `signal` invece di `oom-kill`.
- **Il servizio rallenta senza riavviarsi.** L’uso di memoria resta sopra `MemoryHigh` e il kernel ne sta recuperando una parte.

Dopo una chiusura per memoria esaurita, confronta le variazioni di `/sys/fs/cgroup/system.slice/<unit>/memory.events` con il log del kernel (`journalctl -k`) al momento del riavvio. Il contatore `oom_kill` conta le vittime di entrambi i tipi di esaurimento. Un aumento di `max` indica pressione sul limite rigido dell’unità. I contatori possono azzerarsi quando il cgroup viene ricreato.

- Se il log mostra `Memory cgroup out of memory`, verifica che il cgroup limitato sia l’unità stessa. Aumenta `MemoryHigh` e `MemoryMax` con un drop-in solo se ha superato il proprio limite e l’host ha RAM disponibile.
- Se mostra un `Out of memory` globale, riduci il carico o aggiungi RAM. Alzare il limite dell’unità non serve.

Per il gateway MCP pubblico e l’agente verifica anche se `GATEWAY_MAX_*` o `RENDERER_RELAY_MAX_*` è stato aumentato. Vedi [Limiti di memoria dei servizi](/it/docs/self-hosting/#service-memory-limits).

## I processi attendono risorse del server {#resource-wait}

Un processo che attende risorse del server resta in coda e parte automaticamente quando le condizioni sono soddisfatte. La sola attesa non lo fa fallire. Puoi annullarlo se non ti serve più.

Se il Worker è inattivo e non ci sono lavori in attesa, è normale che l’ultima misurazione risalga a qualche tempo fa. Le risorse verranno misurate di nuovo prima della prossima conversione.

Gli amministratori possono vedere le condizioni non soddisfatte, i valori misurati e richiesti e l’ora della misura in **Condizione di avvio** nella [pagina Sistema](/admin/system/) o in `rendering.admission` di `n624-latex admin system status --json`. Per esaminare l’host, esegui questi comandi.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **La RAM libera è poca.** Arresta i servizi che non servono o aggiungi RAM. Se la RAM libera richiesta supera la RAM dell’host, nessun processo può partire. In questo caso compare un avviso e conviene rivedere l’impostazione.
- **La pressione è alta.** Cerca backup, copie di grandi dimensioni e uso dello swap con `vmstat 5`. Trova la causa prima di alzare un limite.
- **Una misura non riesce.** Se PSI non è leggibile, i processi attendono fino a 30 secondi e poi partono senza quel controllo. La pagina mostra **Nessuna misura**.

## Richiedere assistenza {#問い合わせ}

- **Amministratore del server.** Indica l’ora del problema, l’operazione interrotta, il codice di errore e, se disponibile, l’ID processo (`job_...`).
- **Segnala un errore o proponi un miglioramento** nell’[elenco pubblico delle segnalazioni](https://github.com/n624-dev/latex-renderer/issues). Descrivi che cosa stavi facendo, i passaggi e le condizioni per riprodurre il problema e l’eventuale codice di errore. Rimuovi le informazioni sensibili.
- **Per assistenza privata sul plugin ufficiale di ChatGPT** scrivi a [contact@n624.jp](mailto:contact@n624.jp). Usa lo stesso indirizzo per domande sulla privacy o per chiedere l’eliminazione dei dati di connessione. Nel primo messaggio descrivi l’operazione e indica il codice di errore, se disponibile.

Non inserire chiavi API, cookie, documenti originali, PDF o log completi non modificati nelle segnalazioni pubbliche o nella prima e-mail.
