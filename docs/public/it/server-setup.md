---
slug: server-setup
category: Hosting in proprio
title: Assistente di configurazione del server
description: Configura autenticazione, HTTPS e limiti di esecuzione su un server preparato, dal browser o dal terminale.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "b76d18c13449"
translatedFrom: "8d2377fb6e50"
---

## Scegliere una procedura {#どの手順を使うか}

Per una nuova installazione, [prepara il server](/it/docs/self-hosting/#準備するもの) e apri l’assistente in un **browser**. Su un’installazione esistente, lo stesso assistente permette di modificare l’accesso e i limiti di esecuzione.

- Esegui `sudo /usr/bin/n624-latex server setup --plan` sul server per verificare i pacchetti richiesti e lo spazio libero. Risolvi i problemi segnalati e ripeti la verifica.
- La prima configurazione prevede cinque passaggi. Dopo l’installazione, controlla lo stato nella panoramica e applica un gruppo di impostazioni alla volta. Usa `--ingress` per aprire direttamente Rete e HTTPS. I controlli automatici non prolungano la sessione. Si chiude dopo 10 minuti di inattività o 30 minuti in totale.
- Se Docker segnala moduli del kernel mancanti su un host minimale, segui le indicazioni e riprova. Per esempio, se è richiesto `nf_tables`, un amministratore deve eseguire `sudo modprobe nf_tables`.

## Aprire nel browser {#ブラウザで開く}

Collegati via SSH con l’account di deployment senza privilegi di root ed esegui il comando seguente. **Tieni aperto il terminale fino al termine della configurazione.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Alla prima installazione, verifica le attività preparatorie e digita `PREPARE` per proseguire. Attendi il completamento del download della versione firmata, della preparazione dei servizi e della creazione e verifica del primo ambiente TeX.
2. Individua l’URL monouso nel terminale. È valido per **5 minuti**.
3. Aprilo sul server o usa l’**inoltro di porta SSH** per raggiungere la stessa porta dal tuo computer. Se la porta indicata è `41234`, esegui il comando seguente in un altro terminale locale e apri nel browser l’URL indicato dall’assistente.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Non condividere l’URL di configurazione e non esporre la porta su Internet o tramite proxy inverso.

## Controllare e applicare la configurazione {#プレビューから適用まで}

1. **Scegli la modalità di accesso e il metodo di autenticazione.** Per una nuova installazione configura HTTPS e il primo proprietario. Inserisci password e segreti client OIDC nei campi nascosti dedicati.
2. **Controlla l’anteprima.** Verifica l’URL pubblico e il metodo di accesso. Se cambi metodo, prepara l’identità del proprietario per il nuovo metodo mentre riesci ancora ad accedere.
3. **Applica le modifiche.** Attendi l’avvio o il riavvio dei servizi.
4. **Accedi e crea un PDF.** Usa un’altra finestra del browser per [verificare l’installazione](/it/docs/self-hosting/#導入完了の確認).

Se abiliti password e OIDC in una nuova installazione, registra prima il proprietario con password e aggiungi a quell’account i valori OIDC `issuer` e `subject`. Nei limiti di esecuzione, la soglia di avvio indica la RAM libera prima di iniziare il processo, mentre il limite durante l’esecuzione indica la RAM utilizzabile dal contenitore.

Attivo per impostazione predefinita su Access, disattivato su OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Si collega solo l’identità verificata dopo l’approvazione. La richiesta esige la stessa origine e non crea sessioni.

Se la procedura guidata segnala che non è stato possibile scrivere nel registro di controllo, verifica l’esito dell’operazione. L’errore di scrittura non annulla le modifiche già applicate.

Su un server autonomo già installato, apri **Aggiorna la configurazione HTTPS gestita dalla procedura guidata** nella panoramica del browser o nel menu del terminale. Puoi disattivare o riattivare gli aggiornamenti della configurazione Nginx dedicata se la gestione è verificata. Un file precedente senza registrazione richiede una corrispondenza esatta e una sola conferma dell’amministratore. Se lo gestisci personalmente, non confermare. La scelta vale per gli aggiornamenti futuri. La configurazione attiva di Nginx rimane invariata.

[Admin Web](/admin/system/) — **Gestione della configurazione HTTPS**

`n624-latex admin system status --json` mostra lo stato della gestione HTTPS. Se il servizio di aggiornamento non può verificare lo stato attuale, appare `unavailable`. `managed` da solo non autorizza gli aggiornamenti automatici. Continua a gestire separatamente il tuo proxy.

- Verifica i criteri sul server — `sudo n624-latex server config ingress-policy status --format text`
- Verifica dopo una configurazione interrotta — `sudo n624-latex server config status`
- Solo se occorre ripristinare la configurazione — `sudo n624-latex server config recover`

In caso di ricarica in sospeso o registri in conflitto, fermati e conserva i registri per la verifica locale.

## Verificare una modifica interrotta {#中断した変更を確認する}

- Se perdi la connessione dopo avere iniziato ad applicare le modifiche, controlla prima il risultato della stessa operazione.
- Se il processo dell’assistente è terminato, riavvialo per la stessa destinazione e scegli **Recover** sul web o **`RECOVER`** nel terminale. Se è già stato registrato un proprietario, l’assistente riutilizza la registrazione e prosegue fino alla conferma. Questo recupero della configurazione non ripristina un precedente backup del database.
- I file di recupero possono contenere segreti TLS o OIDC. Evita di modificarli manualmente. Quando chiedi assistenza, comunica solo il codice di errore visualizzato e la fase.

## Aprire nel terminale {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Apri una categoria e seleziona le impostazioni da modificare. Premi Invio per conservare un valore. Torna al menu per rivedere le modifiche. Configura HTTPS automatico nella LAN nella categoria rete e HTTPS.

La configurazione iniziale mostra requisiti e spazio libero. Puoi registrare l’agente o saltare il passaggio. Sul server installato verifica lo stato e il ripristino dopo un aggiornamento, gestisci l’agente o scegli il ripristino locale. Verifica la destinazione prima di digitare `APPLY`. La revoca di tutte le chiavi esterne disattiva anche quelle di rendering. In `n624-latex admin` scegli `tex` → `history` per vedere motivi ed esiti.

Nel terminale puoi omettere `--approval` per `config apply`, modifiche al relay HTTPS e rotazione o rimozione delle chiavi dei ticket. Controlla il piano e digita `y` per applicarlo. Per `restore apply`, digita il nome esatto del backup.

Se il ripristino si interrompe, scegli `RECOVER` nel menu di ripristino e digita `RECOVER` per confermare, anche se l’elenco non si carica.

### Configurazione non interattiva {#non-interactive-server-settings}

Usa questi comandi per la prima installazione con HTTPS dedicato o Cloudflare e per modificare autenticazione, pubblicazione, limiti o inattività. Controlla lo schema e verifica le differenze e l’impatto. Salva l’ID ricevuto in `approval` e ripeti la stessa modifica.

Per la [configurazione iniziale](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`), ometti `--reason`. Questo esempio modifica il limite della coda su un server esistente.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Il formato predefinito è JSON. Usa `--format text` per le tabelle. I codici di uscita sono 0 per successo, 2 per input o approvazione non validi, 3 per autenticazione o permessi, 4 per errore operativo e 5 per ripristino necessario. Dopo un’interruzione controlla `server config status` e usa `server config recover` se necessario. Prima di cambiare metodo prepara il proprietario con `server auth prepare-owner`. Passa i segreti tramite lo standard input o file privati. [Prima installazione, input riservati e specifica JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Ripristino interattivo dell’accesso {#interactive-auth-recovery}

Controlla OIDC con `server auth oidc status`. Nel terminale usa `server auth oidc confirm --owner-id ID` per approvare un nuovo accesso del proprietario o `server auth oidc discard` per eliminare la copia locale precedente. Se un segreto viene divulgato, revocalo subito presso il fornitore. Elimina la copia locale conservata.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Usa un terminale root privato senza registrazione. Per OIDC, disattiva prima la registrazione di corpi, query, intestazioni e risposte sui proxy perimetrali. Digita `POLICY` per ripristinare i criteri di accesso precedenti o `RETAINED` per il segreto OIDC precedente confermato. L’input è nascosto. `Ctrl+C` annulla prima dell’approvazione.

**OIDC**  Apri `/login/recovery/` sul sito pubblico attendibile in una finestra privata. Verifica host e porta HTTPS prima di inserire il codice monouso. Controlla l’indirizzo del provider prima di accedere.

### Modificare il limite della coda su un server attivo {#稼働中のキュー上限を変更する}

`system config` mostra per ogni impostazione il valore effettivo, l’origine, il valore predefinito dell’host, l’unità e l’intervallo consentito. Per esempio, per limitare a 50 tutti i processi non terminati, in coda e in esecuzione, usa questi comandi.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Questo comando rimuove la modifica e ripristina il valore predefinito dell’host.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Impostazioni](/admin/settings/) → **Lunghezza massima della coda** → **Modifica**. Per rimuovere la modifica scegli **Ripristina il valore predefinito dell’host**, indica un motivo e conferma. Impostare o rimuovere una modifica richiede l’accesso in scrittura all’Admin API. Solo un proprietario può aumentare un limite.

In Amministrazione → Utenti, apri **Utilizzo e limiti** per vedere lo spazio occupato, i processi in attesa o in corso, i limiti e la loro origine. Solo i proprietari possono aumentare i limiti, anche con un ripristino. Ridurli preserva i file e i processi accettati. Ogni utente può vedere i propri limiti in Archiviazione o con `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Condizioni per avviare un rendering {#start-conditions}

Prima dell’avvio, il Worker controlla la RAM libera, la pressione della memoria, la pressione dell’I/O su disco e lo spazio di archiviazione libero. Finché una condizione non è soddisfatta, i nuovi processi restano in coda. Partono automaticamente quando tutte le condizioni sono soddisfatte. I processi in corso proseguono. I controlli non riservano memoria e non cambiano il limite di memoria di un rendering in corso.

La pressione (PSI di Linux) è la quota degli ultimi 10 secondi in cui tutte le attività erano ferme in attesa di memoria o di I/O su disco. I limiti predefiniti sono 10% per la memoria e 50% per l’I/O su disco. Inserisci una percentuale maggiore di 0 e fino a 100, oppure `off` per saltare quel controllo. Il controllo della RAM libera resta attivo.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

La chiave per la pressione della memoria è `renderer_memory_psi_limit_percent`. Con un limite alto o `off`, un processo può iniziare anche se all’host manca memoria o il suo spazio di archiviazione è sovraccarico. Il rendering può rallentare altri servizi o esaurire la memoria. Solo un Owner può alzare un limite o disattivare un controllo. Sugli host senza PSI questi controlli vengono saltati.

Anche i backup pianificati, gli aggiornamenti pianificati di TeX, la pulizia automatica delle immagini e la pulizia aggiuntiva dei file scaduti controllano questo carico prima di iniziare. Inoltre un backup e il lavoro sulle immagini evitano di iniziare insieme. Un backup pianificato attende fino a 30 minuti. Gli aggiornamenti di TeX e la pulizia delle immagini attendono fino a 24 ore. Dopo iniziano anche sotto carico, ma un aggiornamento di TeX segnala un errore se lo spazio libero è ancora insufficiente. La pulizia aggiuntiva dei file viene lasciata alla pulizia oraria, che viene sempre eseguita. Gli aggiornamenti di sicurezza, il ripristino, gli aggiornamenti dell’applicazione e le attività avviate manualmente non attendono. La [pagina Sistema](/admin/system/) mostra le attività in attesa e i motivi.

### Stati operativi e metriche {#operating-states}

Il pannello **Stati operativi** nella pagina Sistema dell’amministrazione e `health` in `n624-latex admin system status --json` mostrano separatamente i servizi, il Worker, Docker, l’accettazione di nuovi lavori e l’avvio dei rendering.

- L’attesa è un arresto normale. La richiesta o il lavoro successivo avvia il servizio.
- Finché le risorse dell’host sono insufficienti, i rendering attendono e partono da soli quando tornano disponibili. Non è un guasto e nessun servizio va riavviato.
- **Non verificato** significa che non ci sono informazioni attuali. Docker viene verificato solo quando il Worker lo usa.

Il server può anche fornire metriche Prometheus a un sistema di monitoraggio. Sono disattivate per impostazione predefinita. Una volta attivate, solo gli amministratori di questo host possono leggerle tramite un socket locale. Non sono disponibili sul sito web né tramite l’API. Il server non conserva uno storico e non invia nulla all’esterno. L’applicazione dell’impostazione riavvia il Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Vedere [stati operativi e metriche (in inglese)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) per il significato di ogni valore, un esempio con il node exporter di Prometheus e i limiti.

### Crea con Image Manager {#runtime-builder}

Disattivato per impostazione predefinita. Prepara il builder prima di attivarlo. Il Runtime attivo resta in uso. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Conserva le immagini di rendering precedenti per le anteprime {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Disattiva per risparmiare spazio. Se manca l’immagine originale, le nuove anteprime usano quella attuale e possono apparire diverse. I PDF salvati e le anteprime esistenti restano invariati.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Limitare i nuovi processi durante una lunga carenza di risorse {#shortage-limit}

Per impostazione predefinita, il server continua ad accettare processi anche quando mancano risorse e li lascia in attesa. Può anche smettere di accettare nuovi processi quando nessuno è riuscito a partire per un certo numero di minuti consecutivi. Indica da 5 a 1440 minuti. Il valore predefinito `0` disattiva il limite.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Finché il limite è attivo, i nuovi processi, le nuove anteprime delle bozze e i nuovi tentativi restituiscono `503 RESOURCE_SHORTAGE`. I processi accettati restano in attesa e puoi ancora controllare e annullare i processi e scaricare i risultati. Il limite termina quando una misura mostra che il lavoro può iniziare, quando le risorse non si possono leggere o dopo due minuti senza misure. Torna attivo solo dopo che è trascorso di nuovo tutto il tempo. Le modalità di manutenzione sono indipendenti e il limite non le modifica mai.

La [pagina Sistema](/admin/system/) mostra se il limite è attivo. Solo un proprietario può impostare un tempo più lungo o disattivarlo. I 30 minuti qui sopra sono un esempio, non una raccomandazione basata su misure. Osserva il **Tempo di attesa** in quella pagina e scegli un tempo più lungo delle normali carenze del tuo host.

### Conservazione di risultati e sorgenti {#render-retention-controls}

**Applica la conservazione ai dati esistenti** — `POST /system/retention`, `admin:jobs:write`

- **Dati da modificare** — Risultati (`outputs`) / File di input (`sources`)
- **Si applica a** — Un utente (`--user <user-id>`) / Tutti gli utenti

Nella sezione di amministrazione puoi saltare una pagina senza modificarla. Vengono anticipate solo le scadenze conteggiate in questa pagina. Se i dati cambiano, verifica di nuovo la stessa pagina e conferma il nuovo piano.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Imposta ore e conservazione a lungo termine nei limiti utente. Solo il proprietario può estendere la durata della cronologia, anche con un ripristino.

- Prossima pulizia — Conservazione della cronologia degli input (`source_history_retention_days`), Conservazione del registro di controllo (`audit_log_retention_days`).
- Nuovi progetti (`project_output_mode`) — A tempo `timed`, Solo versione finale `final`, Conversioni selezionate `individual`, Ultima conversione riuscita `latest`, Tutte le conversioni riuscite `all`
- Consenti di conservare i risultati delle conversioni senza scadenza (`allow_project_artifact_pinning`) — Sì `allow`, No `deny`

Se il server o l’account vieta la conservazione senza scadenza, i risultati dei nuovi progetti scadono indipendentemente dall’opzione predefinita.

Usa `--user` per fissare un limite per utente entro quello del server. Imposta `allow_project_artifact_pinning` a `deny` per impedire nuove conservazioni a lungo termine. Quelle esistenti restano valide. Solo un proprietario può revocare il blocco.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

In [Impostazioni nell’area di amministrazione](/admin/settings/) puoi esaminare le impostazioni in vigore e visualizzare un’anteprima delle modifiche, anche con `n624-latex admin system config preview <key> [value]`. Imposta separatamente la conservazione dei risultati singoli, dei risultati dei progetti e delle sorgenti singole. Ogni nuovo lavoro registra questi valori all’ammissione. Anche per le anteprime delle bozze le impostazioni vengono registrate all’accettazione. Si applica ai nuovi lavori accettati. La pulizia usa il valore predefinito dell’host per i record precedenti privi di un valore registrato. Vedi [conservazione dei risultati e protezione dei download](/it/docs/api/#render-retention).

### Versioni precedenti e installazioni manuali {#旧版-手動配置の場合}

> [!DETAILS] Eseguire direttamente server-setup.mjs
>
> Se hai preparato il server senza APT con utente dedicato, Node.js e Docker rootless, e hai collocato una versione verificata in `/opt/latex-renderer/current`, puoi chiamare direttamente `server-setup.mjs`. Per preparare un nuovo host consulta le [istruzioni manuali](/it/docs/self-hosting/#現在の提供状況).
>
> | Attività                                       | Argomento di avvio | Condizioni                                                                              |
> | ---------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------- |
> | Modificare autenticazione o limiti esistenti   | `--existing`       | Proprietario registrato e servizi operativi                                             |
> | Configurare e registrare il primo proprietario | `--initial`        | Distribuzione e ambiente pronti, senza configurazione operativa o database preesistente |
> | Modificare HTTPS dedicato gestito              | `--ingress`        | HTTPS standalone dedicato. La migrazione da Nginx condiviso è un’operazione distinta.   |
>
> - **Interfaccia da terminale**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Interfaccia nel browser**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Consulta la [specifica degli input e del recupero dell’assistente](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Chiavi di firma dei ticket {#ticket-keys}

Ruota la chiave nella configurazione del server. `server setup --web` / `server setup --cui`. Il riavvio delle API richiede alcuni minuti. I rendering in corso continuano. Di norma, elimina la vecchia chiave dopo 35 minuti. In caso di fuga, il proprietario deve revocarla subito in Amministrazione → Sistema. I suoi ticket aperti non saranno più validi.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Ripristino in sospeso — `sudo n624-latex server config recover`

## Impostazioni e requisiti dei caratteri {#font-status}

Su un server già installato, la voce **Impostazioni e requisiti dei caratteri** del menu del terminale spiega come controllare gli aggiornamenti.

**Accedi come amministratore → [Caratteri](/admin/fonts/) → Download di caratteri esterni**

I download e l’accesso degli utenti comuni sono disattivati per impostazione predefinita anche sui server esistenti. Solo Google Fonts è preselezionato. Il salvataggio non avvia download né aggiornamenti automatici. Puoi aggiungere file anche con i download disattivati.

Seleziona le origini, consenti i download e salva. Autorizza separatamente i download per gli utenti comuni.

Un amministratore consente i download dalla fonte. Il proprietario attiva la destinazione e gli aggiornamenti normali settimanali. I controlli di sicurezza sono automatici. Restano in vigore le versioni fissate e le pause dopo il ripristino.

Le vecchie versioni restano protette finché non trascorrono 30 giorni senza riferimenti. Il server controlla che la creazione, il controllo e la pubblicazione dell’archivio siano terminati e che il processo di backup abbia finito di leggere i caratteri. Lo stesso archivio deve superare la verifica nella generazione corrente.

La rimozione non attende la fine dell’invio. Gli errori di invio vengono ancora notificati.

Per vedere i tuoi elementi da aggiornare e la relativa cronologia, esegui questo comando con la tua chiave di amministratore. Serve il permesso di leggere le informazioni di sistema `admin:system:read`. Il valore fisso per la rimozione delle vecchie versioni non indica se è in corso.

`n624-latex admin system font-updates --format text`

## Invio delle notifiche {#notification-delivery}

L’invio è disattivato per impostazione predefinita. Dopo l’installazione il proprietario del server può scegliere gli eventi per destinazione nel browser o nel terminale, salvare e inviare una prova. Usa HTTPS con una chiave HMAC di almeno 32 caratteri o SMTP. Per SMTP, scegli TLS fin dall’inizio (di solito sulla porta 465) o STARTTLS (di solito sulla porta 587).

Seleziona separatamente gli eventi dei caratteri. I messaggi omettono i nomi di caratteri personali, file, documenti e progetti.

Scegli gli eventi. Lascia vuoti tutti i campi della destinazione per mantenerla. Modificarla o disattivarla elimina i messaggi in attesa. Se mantieni la destinazione, vengono eliminati solo i messaggi in attesa per gli eventi deselezionati.

La prova usa la destinazione salvata. Applica prima le modifiche al canale. Controlla l’ID prima di confermare. Cambia quando sostituisci la destinazione e non rivela l’indirizzo.

Se il test è in coda, il server lo ha accettato. Verifica la ricezione a destinazione. Se hai dubbi sull’accettazione, controlla lo stato della consegna nelle notifiche di Admin Web prima di riprovare.

Se la destinazione salvata o gli eventi del canale cambiano durante la verifica, la procedura guidata annulla il salvataggio, la disattivazione o la prova. Riapri le impostazioni di invio delle notifiche e controlla i valori attuali.

Il server segnala l’apertura e la risoluzione dei problemi con un massimo di cinque tentativi. I proprietari possono controllare errori e coda, correggere le impostazioni e inviare una prova.

**Webhook (JSON)**

| Campo | Significato |
| --- | --- |
| `id` | ID evento |
| `kind` | Tipo di notifica |
| `state` | Stato |
| `severity` | Gravità |
| `time` | Data e ora |
| `text` | Messaggio |
| `link` | Link alle notifiche |
| `backupFailure` | [Motivo dell’errore (facoltativo)](/it/docs/backups/). Esempio — `data_growth` (La quantità di dati è aumentata durante il backup) |
| `nextBackupAt` | Prossimo backup automatico (UTC, facoltativo) |

Solo gli eventi `backup_failed` nello stato `opened` possono includere gli ultimi due campi.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
