---
slug: self-hosting
category: Hosting in proprio
title: Gestire LaTeX Renderer sul proprio server
description: Scegli una configurazione supportata, prepara l’host e installa il servizio con aggiornamenti e backup.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "0f0b08411802"
translatedFrom: "c6bf33bd1db8"
---

## Opzioni di installazione {#現在の提供状況}

Per configurare un server, installa il [pacchetto APT](/it/docs/client/#debian-ubuntu-の-apt-パッケージ) ed esegui l’assistente. L’assistente imposta HTTPS, il metodo di accesso e il primo proprietario.

### Ordine della prima installazione {#初回導入の順序}

1. **Prepara il server.** Controlla i [sistemi e le modalità di accesso supportati](#対応する構成) e [installa Docker Engine e Nginx](#準備するもの).
2. **Installa il pacchetto APT.** Segui le [istruzioni per Debian e Ubuntu](/it/docs/client/#debian-ubuntu-の-apt-パッケージ) per installare `n624-latex`.
3. **Configura il server.** Da un account di deployment non root esegui `sudo /usr/bin/n624-latex server setup --plan`. Risolvi i prerequisiti mancanti e continua con la [configurazione nel browser](/it/docs/server-setup/#ブラウザで開く).
4. **Crea il primo PDF.** Apri l’URL HTTPS configurato, [accedi e converti un documento di prova](#導入完了の確認). L’assistente prepara il primo ambiente TeX.

Per un server esistente, consulta [Aggiornare dall’amministrazione](/it/docs/updates/). Per installare da un archivio tar, segui le [istruzioni manuali](#v1-6-9をダウンロードして検証).

## HTTPS automatico nella LAN {#lan-内の自動-https}

**Akebi** permette di configurare un URL HTTPS derivato dall’IP privato del server. Puoi iniziare con il servizio di certificati condiviso. Consulta [Usare HTTPS nella LAN con Akebi](/it/docs/lan-https/).

## Configurazioni supportate {#対応する構成}

APT supporta nuove installazioni su un singolo host con `systemd` che esegua Debian 12 o 13 oppure Ubuntu 24.04 o 26.04, su amd64 o arm64. La compilazione LaTeX usa Docker rootless con un utente dedicato.

| Modalità di deployment (`DEPLOYMENT_MODE`) | Ingresso | Metodi di accesso |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache o HTTPS nella LAN (Akebi) | Password locali, OIDC o entrambi |
| `cloudflare` | Cloudflare Tunnel e un Worker | Cloudflare Access o autenticazione nativa (password, OIDC o entrambi) |

- **OIDC.** Permette di usare il provider di identità (IdP) dell’organizzazione.
- **Cloudflare Access.** Prepara un’applicazione Access per gli utenti in Cloudflare.
- **Password locali.** Registra gli utenti nell’amministrazione del server senza un IdP esterno.
- **Password e OIDC.** Attiva entrambi con l’autenticazione nativa usando `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` e `AUTH_OIDC_ENABLED=true`. Per le configurazioni precedenti a metodo singolo usa `AUTH_MODE`.

## Preparare il server {#準備するもの}

Installa gli strumenti con privilegi da pacchetti affidabili in directory in cui possa scrivere solo root. Se hai installato [Node.js 24/26 e Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) separatamente, registrali prima della configurazione iniziale. Per gli aggiornamenti, segui le [istruzioni per il controllo preliminare](/it/docs/updates/#update-preflight).

Lascia 4 GiB liberi per l’Updater. Se carichi i backup, imposta `BACKUP_UPLOAD_EXECUTABLE` sul percorso di un programma affidabile esterno a `/usr/local/bin`.

- **Account di lavoro.** Collegati con un account non root ed esegui i comandi di configurazione con `sudo`.
- **Disco.** Il controllo iniziale richiede **almeno 5 GiB liberi** in ogni file system che contenga `/opt` o `/var/lib`. Prevedi altro spazio per immagini TeX, versioni, risultati e backup cifrati.
- **Docker Engine.** Installa Docker Engine e `docker-ce-rootless-extras` dal repository ufficiale. L’assistente configura Docker rootless per la compilazione. Consulta le istruzioni ufficiali per [Debian](https://docs.docker.com/engine/install/debian/) o [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Installalo con `sudo apt install nginx`. Le nuove installazioni APT verificano che Nginx sia presente anche se esponi il servizio con Caddy, Apache o Cloudflare.
- **Accesso e TLS.** Per HTTPS proprio prepara nome host, certificato e chiave privata, e lascia disponibili indirizzo e porta per HTTPS integrato. Per Cloudflare prepara Tunnel, DNS e Worker. Consulta i [requisiti di HTTPS nella LAN](#lan-内の自動-https).
- **Credenziali**
  - OIDC richiede URL dell’emittente, ID e segreto del client e il `subject` stabile del primo proprietario.
  - Cloudflare Access richiede i dati dell’applicazione Access e il `subject` del proprietario.
  - Per le password prepara nome di accesso e password iniziale del proprietario.
- **Connettività in uscita.** Il server deve poter raggiungere via HTTPS GitHub Releases e Attestations, GHCR (`ghcr.io`), gli archivi di TeX Live e i repository dei pacchetti di Debian o Ubuntu.
- **Pacchetto APT.** Include Node.js. Consulta le [istruzioni APT](/it/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Verificare l’installazione {#導入完了の確認}

1. Apri `/admin/` all’URL HTTPS configurato e accedi come proprietario registrato durante l’installazione.
2. Apri `/app/` allo stesso URL, seleziona il [`main.tex` di esempio](/it/docs/#最短でpdfを作る) e fai clic su **Converti in PDF**.
3. Apri il PDF nella pagina dei risultati e verifica che mostri il testo di esempio.

> [!DETAILS] Verifiche aggiuntive di servizi e output
>
> Gli amministratori possono provare la conversione dall’URL pubblico. La chiave API emessa per la verifica viene revocata subito dopo.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Puoi verificare anche l’accesso di un utente normale, le guide pubbliche, le lingue e l’immagine indicate nell’ambiente TeX e gli output usati di frequente, come documenti in giapponese o SVG.

### Registrare utenti ed emettere chiavi {#利用者と-api-キーの発行}

Quando riesci ad accedere come proprietario a `/admin/`, registra gli utenti. Se ci sono più metodi di accesso, scegline prima uno.

- Per accedere con una password, inserisci almeno 12 caratteri o scegli **Genera password**. Usa **Copia** e conserva la password generata in un luogo sicuro prima di creare l’utente. In seguito non potrai più visualizzarla.
- **Cloudflare Access / OIDC** — Invia prima l’URL dell’app. Dopo l’accesso scegli **Richiedi accesso**. In **Amministrazione → Utenti** verifica l’identità, scegli il ruolo e approva o rifiuta. Solo il proprietario può scegliere un utente esistente per nome o email. Il collegamento concede tutti i permessi dell’account. Accedi di nuovo dopo l’approvazione. Le richieste scadono dopo 14 giorni. Dopo un rifiuto attendi 7 giorni. Se le richieste sono disattivate, quando crei l’utente scegli **Aggiungi con un identificatore**.
- **Web e Remote MCP.** Crea l’utente in **Utenti**, registrane l’identità per il metodo di accesso scelto e forniscigli l’URL dell’applicazione web.
- **CLI, Local MCP e API HTTP.** Crea un account di servizio collegato all’utente. In **Chiavi API → Emetti chiave API**, emetti una chiave di rendering con `render:create` e `render:read:own` (prefisso `lrk_...`) e consegnala tramite un canale sicuro. Le chiavi API non funzionano se l’account è disattivato. Alla riattivazione, le chiavi non scadute né revocate funzionano se il proprietario è attivo.

### Sostituire una chiave API il cui segreto non è mai arrivato {#発行済み-api-キーのシークレットを受け取れなかった場合}

Se la chiave è stata emessa ma il segreto, mostrato una sola volta, non è arrivato al destinatario, revocala e creane una nuova per lo stesso account di servizio con i permessi previsti.

Nella CLI di amministrazione cerca l’ID della chiave emessa, l’account di servizio e i permessi. L’esempio riemette una chiave di rendering. Sostituisci ID, nome e permessi con i tuoi.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

In `/admin/` apri **Chiavi API** e trova la chiave in base a nome e prefisso. In **Dettagli** verifica ID della chiave, account di servizio e permessi. Fai clic su **Revoca** in quella riga e conferma. Poi scegli **Emetti chiave API**, seleziona account di servizio, tipo di chiave e permessi previsti, inserisci un nome e fai clic su **Emetti**. Fai clic su **Copia**, salva la chiave in un luogo sicuro e fai clic su **Chiudi**. La chiave viene mostrata una sola volta. Inviala tramite un canale sicuro.

## Collegare Renderer al gateway pubblico {#ai-relay}

L’amministratore deve attivare una sola volta il relay HTTPS o l’agente.

**HTTPS**

Apri **Inoltro HTTPS** nella configurazione del server per verificare l’indirizzo pubblico. `/mcp` e `/.well-known/oauth-protected-resource/mcp` devono essere accessibili via HTTPS sulla porta 443.

Puoi anche verificare lo stato con `sudo n624-latex server ai https status --json`. Controlla l’anteprima con `sudo n624-latex server ai https enable` o `sudo n624-latex server ai https disable` e ripeti il comando con `--approval ID` per confermare. Di norma Remote MCP si riavvia. Se il servizio è fermo o si è arrestato per un errore, la disattivazione viene salvata senza avviarlo. Al prossimo avvio il relay resterà disattivato. La disattivazione conserva la chiave condivisa con l’agente.

**Agente**

`server ai` accetta anche il nome precedente `server chatgpt`. Usa `--skip` per rimandare la configurazione. Registra l’agente con `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, poi configura e avvia il servizio separatamente. Verifica lo stato con `sudo n624-latex server ai --status`.

`--stop` arresta e disabilita il servizio. `--retire-key` revoca prima la chiave, poi arresta e disabilita il servizio. Per ruotare la chiave aggiungi `--rotate-agent-key` al comando di registrazione. Una volta ruotata la chiave, riavvia il servizio dell’agente. Se ripeti la registrazione dopo `--retire-key`, esegui invece `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Aggiungere l’app](/it/docs/ai-connections/#アプリを追加する)

### Allegati di ChatGPT {#chatgpt-attachments}

Con Remote MCP diretto e il relay HTTPS, Renderer recupera i file. Se `REMOTE_MCP_FILE_ORIGINS` è assente o vuoto, l’importazione è disattivata. Per l’agente consulta le [impostazioni del gateway](#public-mcp-gateway).

OpenAI non specifica gli host di distribuzione. Se cambiano, un elenco fisso può bloccare l’importazione (`ATTACHMENT_ORIGIN_INVALID`). Per ChatGPT conviene impostare `REMOTE_MCP_FILE_ORIGINS=*` in `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Usa `*` da solo. Un elenco misto impedisce l’avvio. Gli utenti autenticati con `mcp:render` possono così chiedere al servizio di accedere a URL HTTPS pubblici sulla porta 443 entro i limiti di tempo, dimensioni e concorrenza.
>
> Entrambe le modalità rifiutano credenziali, frammenti, reindirizzamenti, indirizzi IP letterali, indirizzi non pubblici e nomi noti di Renderer e del gateway. Gli alias sconosciuti possono sfuggire al controllo. Non registrare URL firmati o nomi host nei log.

Esegui `sudo systemctl restart latex-renderer-remote-mcp.service`. Aggiorna gli strumenti in ChatGPT, controlla `attachmentImport` in `get_renderer_capabilities` e prova a importare uno ZIP e a esaminare un PDF. Per disattivare l’importazione, svuota `REMOTE_MCP_FILE_ORIGINS`, riavvia e aggiorna gli strumenti.

Solo per un elenco preciso, chiama `get_profile` con un account di prova collegato direttamente a Remote MCP. Assegna il suo ID a `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, riavvia e aggiorna gli strumenti. Allega un esempio in ChatGPT e chiama `verify_attachment_delivery_origin`. Restituisce solo l’origine HTTPS senza scaricare il file. Il gateway pubblico non offre questo strumento.

Inserisci in `REMOTE_MCP_FILE_ORIGINS` le origini HTTPS verificate (nomi DNS, porta 443) separate da virgole. Rimuovi `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, riavvia e aggiorna gli strumenti.

### Gestire un gateway pubblico proprio {#public-mcp-gateway}

Modifica `/etc/latex-renderer-mcp-gateway/gateway.env`. Sospendi i nuovi caricamenti e lascia che le chiamate, i caricamenti e i tentativi di completamento in corso terminino nello stesso processo prima di riavviare il gateway.

Con un agente in uscita il gateway recupera i file. Se manca `GATEWAY_FILE_ORIGINS`, è consentito solo `https://files.oaiusercontent.com`. Un valore vuoto disattiva l’importazione. Usa origini verificate separate da virgole o `GATEWAY_FILE_ORIGINS=*` per ChatGPT. Valgono le stesse [regole di accesso ed esclusioni](#chatgpt-attachments). Dopo il riavvio aggiorna gli strumenti e prova ZIP e PDF.

- [Limiti degli allegati](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Inoltro tramite agente (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Le chiamate condividono `GATEWAY_MAX_OPERATIONS` (256 per processo) e `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (di norma 32 per profilo). `0` elimina il rispettivo limite. Aumenta o rimuovi il vecchio `GATEWAY_MAX_OPERATIONS=2` per superare le due chiamate.
- `GATEWAY_QUEUE_WAIT_MS` consente di norma 10000 ms di attesa. `0` comporta il rifiuto immediato. `GATEWAY_MAX_QUEUED` (16 in totale) e `GATEWAY_MAX_QUEUED_PER_PROFILE` (di norma 4 per profilo) limitano la coda. Se la coda è piena o il tempo di attesa scade, il gateway restituisce `gateway_busy`. Il limite si applica anche all’attesa prima che inizi un download.
- Le risposte oltre `GATEWAY_ORDINARY_RESPONSE_BYTES` (valore predefinito 160 KiB) contano per intero nel limite `GATEWAY_LARGE_BUDGET_BYTES` (di norma 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` limita ogni risposta (24 MiB nell’esempio). Al raggiungimento del limite globale o per profilo (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`), le nuove chiamate e le letture tramite HTTPS e sul canale file dell’agente attendono. È ancora possibile annullare le operazioni. Se la risposta occupa un posto o memoria, il tempo predefinito per inviarla è di 60 secondi da quando è pronta, indipendentemente dalle dimensioni (`GATEWAY_REPLY_DELIVERY_MS`). Consulta i [limiti di memoria dei servizi](#service-memory-limits) e la [tabella completa delle impostazioni](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` nasconde i caricamenti nativi per impostazione predefinita. `test` li offre ai profili elencati e `on` a tutti. Entrambi richiedono `mcp:render`. Con tutti i permessi hai 74 strumenti di base e 77 con i caricamenti. Download e importazioni tramite URL sono indipendenti.

Per `test`, chiama `get_profile` tramite il gateway per ogni account. Copia ogni `structuredContent.id` in `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (uno o più ID distinti, separati da virgole senza spazi). Lascia l’elenco vuoto per `off` e `on`.

## Aggiornamenti e ripristino della versione {#更新とロールバック}

### Aggiornare l’applicazione {#アプリケーションを更新する}

[Prima dell’aggiornamento](/it/docs/updates/#update-preflight)

- Come proprietario, apri **Amministrazione → Aggiornamenti**. Consulta [Aggiornare il server o tornare alla versione precedente](/it/docs/updates/).
- Per cambiare versione o lingue di TeX Live, apri **Amministrazione → Ambiente TeX**. Consulta [Configurare l’ambiente TeX](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migrazione e recupero in casi particolari
>
> ### Migrare il programma di aggiornamento root v1.2.x alla separazione dei privilegi {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Consulta le [istruzioni di migrazione del programma di aggiornamento](/it/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar interrompe l’estrazione con Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Consulta la [procedura per gli errori di estrazione](/it/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Il blocco delle modifiche è occupato {#mutation-lockが使用中と表示される場合}
>
> Consulta come [individuare il processo che detiene il blocco](/it/docs/reference/#mutation-lockが使用中と表示される場合).

## Backup {#バックアップ}

Per backup periodici, punti precedenti a un aggiornamento, prove di ripristino e recupero, consulta [Creare, verificare e ripristinare i backup](/it/docs/backups/). Se la posizione di esportazione di audit non corrisponde dopo il ripristino, consulta [Recuperare i log di audit](/it/docs/reference/#監査ログの復旧).

## Risoluzione dei problemi {#問題が起きた場合}

| Sintomo | Prima verifica |
| --- | --- |
| Impossibile raggiungere `/app/` | DNS, certificato TLS, configurazione di Tunnel o proxy e ordine di avvio dei servizi locali |
| Solo gli amministratori non possono accedere | Identità o credenziale esplicita del proprietario, `AUTH_MODE`, emittente, destinatari e ruoli |
| Impossibile ottenere l’immagine TeX | Accesso HTTPS a `ghcr.io`, visibilità del pacchetto e architettura del tag |
| Una modifica a TeX richiede molto tempo | ID operazione e log di Image Manager con i dati sensibili oscurati |
| Un aggiornamento viene rifiutato | Immutabilità della versione, digest dell’archivio, percorso di aggiornamento e spazio disponibile |
| La preparazione dell’host si ferma per un percorso non sicuro | Verifica che `/var/lib/latex-renderer` appartenga a `root:latex-renderer` e abbia modalità `2770` |
| Fallisce solo la pagina degli aggiornamenti | Presenza di `client-dist/manifest.json` nella distribuzione e stato di Admin Web |
| La conversione non parte | Stato della coda, almeno 5 GiB liberi, servizio worker e socket Docker rootless |
| Si manifestano problemi subito dopo un aggiornamento | Blocca l’ammissione di nuovi processi e confronta le versioni vecchie e nuove di applicazione e ambiente prima di decidere se ripristinare |

Annota l’ID operazione, la fase dell’errore e un codice di errore che puoi condividere. Consulta [Risoluzione dei problemi](/it/docs/troubleshooting/), [Sicurezza di account e documenti](/it/docs/security/) e [Configurazione del deployment e relativi file (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Limiti di memoria dei servizi {#service-memory-limits}

I servizi sempre attivi partono con limiti provvisori di memoria e task. I valori verranno rivisti dopo le misurazioni sugli host di produzione.

| Servizi | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Ogni servizio imposta anche `TasksMax=256`, `MemorySwapMax=0` e `OOMPolicy=stop`. Se il kernel termina un processo dell’unità per liberare memoria, systemd arresta il servizio e lo riavvia.

I limiti contengono un singolo servizio fuori controllo. Valgono per unità, non riservano RAM e non impediscono l’esaurimento della memoria dell’intero host. Le tre API, l’MCP remoto e il web hanno insieme un `MemoryMax` di circa 7 GiB, o 8 GiB con il gateway autonomo. È già più della RAM dei piccoli host. Il gateway MCP pubblico e l’agente aggiungono 2 GiB e 1 GiB sullo stesso host. Sui piccoli host riduci i limiti in modo da lasciare RAM sufficiente al worker di rendering, ai suoi processi e al sistema operativo.

Node.js dimensiona l’heap JavaScript in base a questi limiti. In pratica `MemoryHigh` limita l’heap a poco più di metà del proprio valore: circa 432 MiB con 768 MiB, 560 MiB con 1 GiB e 864 MiB con 1,5 GiB. Le versioni precedenti si basavano sulla RAM dell’host.

Per modificarli esegui `sudo systemctl edit UNIT` con il nome dell’unità effettivamente in esecuzione, aggiungi i nuovi valori e riavvia il servizio:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Sugli host installati prima del servizio web unificato, questo si chiama `latex-renderer-admin-web.service`. Crea il drop-in con quel nome. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` mostra quale è caricato. I drop-in in `/etc/systemd/system/UNIT.d/` restano dopo gli aggiornamenti dell’applicazione.

I limiti del gateway MCP pubblico e dell’agente devono coprire i rispettivi limiti di richiesta configurati. Se aumenti `GATEWAY_MAX_*` in `gateway.env` o `RENDERER_RELAY_MAX_*` in `agent-limits.env`, aumenta anche `MemoryHigh` e `MemoryMax` dello stesso servizio. Per distinguere i tipi di errore vedi [Limiti di memoria dei servizi](/it/docs/troubleshooting/#service-memory-limits) nella risoluzione dei problemi.

## Archiviazione dell’output di rendering {#output-storage}

Lo spazio di output contiene file temporanei durante una fase di rendering. Prima di accettare i risultati, il worker controlla anche la dimensione logica e il numero di file e directory. Documenti e output salvati hanno limiti propri.

| Modalità | Requisiti dell’host e protezione dell’output |
| --- | --- |
| `auto` — Automatico (consigliato) | Prova prima **Volume ext4** e poi **Quota di progetto**. Entrambi i limiti del file system devono essere verificati. Se nessuno funziona, usa **Monitoraggio**, così il rendering continua anche su host senza dispositivi loop o quote di progetto utilizzabili, come alcuni guest LXC. |
| `ext4-volume` — Volume ext4 | **Completa** dopo la verifica del worker. Richiede dispositivi loop utilizzabili, spazio su disco e gli strumenti `e2fsprogs` e `quota`. Il servizio dell’host prepara un volume ext4 dedicato con limiti di byte e inode. |
| `project-quota` — Quota di progetto | **Completa** quando il worker verifica limiti rigidi di byte e inode applicati sul file system ext4 o XFS esistente. La configurazione li assegna a una directory dedicata. Con una quota flessibile o non leggibile dal worker, il limite corrispondente resta non verificato. XFS può usare `prjquota`. ext4 richiede le funzionalità `project` e `quota` e le quote di progetto attive. |
| `zfs-quota` — Quota ZFS | Al massimo **Parziale**. Richiede gli strumenti OpenZFS e il supporto ACL POSIX. Un valore verificato di `quota` o `refquota` del dataset può fornire un limite di byte condiviso. I limiti di byte e oggetti dei progetti ZFS sono indicati a parte perché vengono applicati in modo asincrono. |
| `btrfs-quota` — Quota Btrfs | Al massimo **Parziale**. Richiede `btrfs-progs`, un subvolume dedicato e dati delle quote leggibili dal worker. Un qgroup o una quota semplice verificati possono fornire un limite di byte condiviso. Btrfs qui non fornisce un limite al numero di file. Il calcolo delle quote può ridurre le prestazioni, soprattutto con extent condivisi e snapshot. |
| `external-storage` — Archiviazione esterna | **Parziale** o **Solo monitoraggio**, secondo ciò che il worker può verificare. Usa un punto di montaggio o una directory già pronti, per esempio un mount point Proxmox LXC, una partizione dedicata, un volume LVM, un dataset, un subvolume o una directory con quota. I limiti valgono per lo spazio condiviso. |
| `tmpfs` — tmpfs (sconsigliato) | **Completa** dopo che il worker ha verificato il montaggio. TeX e il suo output condividono la RAM dell’host, quindi i documenti grandi possono esaurirla. La configurazione somma la quota di output al limite di memoria di TeX e alla soglia di memoria libera e avvisa se il limite di memoria dell’host non copre entrambi. |
| `monitoring` — Monitoraggio | **Solo monitoraggio**. Il worker controlla l’output durante il rendering e ferma le fasi oltre un limite. Tra un controllo e l’altro l’uso può superarlo. |

**Completa** significa che il file system applica all’area di lavoro un limite di byte e uno di inode per file e directory. **Parziale** significa che almeno un limite applicabile è verificato su spazio condiviso. **Solo monitoraggio** significa che nessuno dei due limiti è verificato per l’output configurato. La modalità automatica preferisce un volume proprio, perché può impostare entrambi i limiti senza modificare il file system esistente. Con la quota di progetto può riutilizzare un file system in cui queste quote sono già attive. Le modalità ZFS, Btrfs ed esterna usano spazio condiviso e vanno scelte esplicitamente. Scegli esplicitamente anche `tmpfs` per i rendering completi. Con un worker su disco, una fase con una quota di output più piccola può usare un tmpfs privato con un proprio limite di byte e memoria conteggiata.

Se una modalità scelta esplicitamente non è più disponibile, lo stato ne mostra il motivo e il worker ne attende il ripristino prima di avviare nuovi rendering. Per cambiare modalità usa la configurazione del server.

Per ZFS, Btrfs e archiviazione esterna prepara in `/var/lib/latex-renderer/output-storage` un percorso separato, di proprietà di root e senza permesso di scrittura per gruppo e altri. Il worker e l’UID corrispondente del container Docker rootless devono poter attraversare le directory superiori. La configurazione vi gestisce la propria area di lavoro e i permessi. Non modifica partizioni, file system, montaggi o quote dell’host. Docker resta rootless, anche quando l’host è un guest LXC.

Nell’amministrazione web apri **Sistema → Stato** e controlla **Modalità di output configurata**, **Modalità di output effettiva**, **File system di output**, entrambi i limiti, **Protezione dell’output** e **Ultimo controllo dell’output**, oltre a **Motivo dell’alternativa o dell’errore** se presente. Gli stessi dati sono in `rendering.output` di `n624-latex admin system status --json`. Sull’host `sudo n624-latex server config status` li riporta come `output` e `sudo /usr/bin/n624-latex server setup --plan` include stato dell’output e avvisi.

Per cambiare modalità apri `sudo /usr/bin/n624-latex server setup --web` o `--cui` e scegli **Capacità e termini → Modalità di archiviazione dell’output**. Verifica e applica la modifica, poi controlla modalità effettiva e limiti nell’amministrazione. Per l’automazione vedi l’anteprima di `--set runtime.outputMode=MODE` con `server config preview`, poi passa la stessa modifica e l’ID restituito in `--approval` a `server config apply`.

## Modificare l’ambiente TeX {#tex環境の初期設定}

La configurazione iniziale prepara l’ambiente di compilazione. Per aggiungere lingue o cambiare la versione di TeX Live, apri **Amministrazione → Ambiente TeX** (`/admin/tex-environment/`). L’esempio seguente supporta inglese e giapponese.

| Impostazione | Valore consigliato |
| --- | --- |
| Metodo di selezione | `latest` (per un tag con data fissa, scegline uno compatibile con la tua architettura) |
| Lingua | `collection-langenglish`, `collection-langjapanese` |
| Aggiornamenti automatici ordinari | `weekly` |

Scegli **Metodo di selezione → Data** e inserisci `2026-12-03-r2` (`-r2`–`-r99`) in **Versione**. Gli aggiornamenti ordinari passeranno alla modalità manuale. Solo una data senza suffisso consente di creare in locale un’immagine mancante. L’opzione è attiva per impostazione predefinita. Con `operator.managerBuilder=true` è necessaria un’immagine di base pubblicata.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Controlla `current.debianSnapshot` nel risultato di `n624-latex admin tex status`.
- Trova l’ID con `n624-latex admin tex history` e consulta i dettagli con `n624-latex admin tex operation <id>`.

Scegli `daily`, `weekly`, `monthly` o `manual` per gli aggiornamenti ordinari. I tag settimanali e mensili restano fissi. Attivando separatamente gli aggiornamenti di sicurezza, autorizzi le correzioni firmate anche in modalità manuale o con un’immagine bloccata. Consulta la gravità e le correzioni proposte con `n624-latex admin tex status` e la cronologia con `n624-latex admin tex history`.

- Dal pacchetto pubblico su GHCR viene scaricata solo l’**immagine di base** priva di lingue, fissata al digest. Il server costruisce un’**immagine di esecuzione** con le lingue scelte e il codice attuale del renderer. Se esiste un’immagine locale con la stessa configurazione, viene riutilizzata. Le immagini di esecuzione non vengono pubblicate all’esterno.
- La build continua anche se chiudi il browser. Controlla poi l’ambiente attivo e le lingue nell’amministrazione. Se il download fallisce, verifica la connessione HTTPS a `ghcr.io` e la compatibilità dell’architettura.

### Pulizia automatica del disco {#自動容量整理}

> [!DETAILS] Pulizia di immagini inutilizzate e cache di build
>
> Per impostazione predefinita Image Manager pulisce le immagini gestite inutilizzate ogni 24 ore. Protegge base e ambiente di esecuzione attivi, quelli precedenti conservati per il ripristino e le immagini referenziate nella configurazione. Le altre possono essere eliminate 24 ore dopo la creazione. La pulizia usa 2 GiB come valore indicativo per la cache di build inutilizzata, senza imporre un limite complessivo a Docker.
>
> Modifica i valori in `/etc/latex-renderer/renderer.env` e applicali con `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` quando non è in corso un aggiornamento di TeX.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Conserva le immagini di rendering precedenti per le anteprime. Disattiva per risparmiare spazio. Se manca l’immagine originale, le nuove anteprime usano quella attuale e possono apparire diverse.
> - `INTERVAL_HOURS` accetta `0` per disattivare la pulizia o un intervallo da `1` a `720` ore. A partire da 5 minuti dopo l’avvio, ogni 5 minuti viene controllato se la pulizia è dovuta. Un blocco comune la rimanda durante aggiornamenti e deployment. La pulizia manuale dal web o dalla CLI elimina gli elementi non protetti senza attendere la fine della conservazione.
> - `RETENTION_HOURS` accetta da `0` a `8760` ore e `BUILD_CACHE_MAX_GIB` da `0` a `1024` GiB.
> - Da `1.3.4-rc.2`, i metadati Buildx di Docker rootless sono isolati in `.docker/buildx-worker` nella home del worker per evitare conflitti di permessi con le build di root. La pulizia automatica ignora le immagini delle configurazioni precedenti e le directory di recupero manuale. Elimina i singoli elementi solo dopo aver verificato che siano superflui. Non eliminare mai direttamente la directory dei dati di Docker.

## Privilegi di installazione e gestione {#sudoと通常運用の境界}

L’installazione iniziale prepara utenti di sistema, directory, unità `systemd`, Docker rootless e file di chiavi con `sudo`. **Durante il normale funzionamento, il web e l’API di amministrazione non ricevono privilegi `sudo`.**

- **Modifiche a TeX.** Vengono richieste a Image Manager, di proprietà di root, tramite un socket Unix con permessi limitati.
- **Aggiornamenti.** Un socket Unix comunica con il controller non root di Update Manager, che delega operazioni fisse a un processo ausiliario root di breve durata.
- **Mutua esclusione.** Un blocco condiviso serializza le modifiche a TeX e gli aggiornamenti. Il web e l’API non possono passare comandi, percorsi o URL arbitrari a root.

## Configurazione e segreti {#設定と秘密情報}

Le impostazioni specifiche dell’host e i segreti sono conservati fuori dall’applicazione e dall’albero di lavoro Git, per esempio in `/etc/latex-renderer/`.

| Percorso | Contenuto | Modalità consigliata |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Profilo di accesso, URL, limiti e configurazione non segreta dell’IdP | `0640` |
| `/etc/latex-renderer/deployment.env` | Identificatori e token specifici del profilo Cloudflare | `0600` |
| `/etc/latex-renderer/update-manager.env` | Account di deployment non root | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Binding e percorsi del Worker di produzione | `0600` |
| `/etc/cloudflared/config.yml` | Ingresso di Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper e credenziali dei gestori | Dipende dal file |
| `/etc/latex-renderer/ticket-keys/` | Chiavi di firma dei ticket (`TICKET_SIGNING_KEY_DIR`) | Cartella `0750`, file delle chiavi `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Segreto del client per il profilo OIDC | `0440` |

> [!WARNING]
> Non inviare a Git e non incollare in issue o richieste di assistenza file `.env`, token Cloudflare, credenziali di Tunnel, chiavi API, database SQLite, documenti, PDF o log reali non oscurati. I `*.example` nel repository sono modelli per consultare i campi.

## Installazione manuale da archivio tar e versioni precedenti {#手動配置-旧版向けの構築手順-tarball-導入}

Con APT e `sudo /usr/bin/n624-latex server setup`, l’assistente esegue o guida l’estrazione, la preparazione dell’host e la registrazione del proprietario. Espandi la sezione seguente se distribuisci `v1.12.2` manualmente o devi controllare i limiti di accesso o il cambio di autenticazione.

> [!DETAILS] Scaricare, verificare, distribuire e registrare il proprietario con v1.12.2
>
> Per una nuova installazione manuale usa la versione stabile [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), archivio `latex-renderer-server-1.12.2-managed.tar.gz`. Il tag e i file diventano immutabili dopo la pubblicazione. Il deployment diretto dal ramo di sviluppo `main` e la `docker build` locale di TeX non rientrano nell’uso operativo supportato.
>
> ### Scaricare e verificare v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Adegua `asset=` a `version=`. Da v1.8 in poi usa `latex-renderer-server-$version-managed.tar.gz`. Per le versioni precedenti ometti `-managed`.
>
> Prepara `curl`, `jq`, `tar`, `sha256sum` e una CLI GitHub compatibile con `gh attestation verify`. Node.js e Corepack vengono installati più avanti durante la preparazione dell’host.
>
> Come utente normale, esegui i passaggi seguenti nella stessa sessione Bash. Vengono verificati sia lo SHA-256 di GitHub Releases sia la firma di provenienza di GitHub Actions. I dati di provenienza vengono passati dall’API pubblica a `gh` senza account o token GitHub. Se un passaggio fallisce, `bundle_root` resta non definita. Correggi la causa e riprova.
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
> ### Preparare l’host {#ホストを準備}
>
> Installa `setfacl` per i permessi di archiviazione, `bsdtar` per l’estrazione nel programma di aggiornamento confinato e `unzip` per controllare gli ZIP. Segui le istruzioni ufficiali per installare Node.js 26 o 24 (`/usr/local/bin/node` e `/usr/local/bin/corepack`) e gli strumenti di Docker rootless. Per `cloudflare` installa anche `cloudflared`. Update Manager installa e verifica con Corepack la versione di pnpm indicata per l’utente di deployment.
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
> Dall’account di deployment abituale, inizializza l’host e configura Docker rootless per `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Creare la configurazione specifica dell’host {#ホスト固有設定を作成}
>
> Per una nuova installazione manuale imposta `RENDERER_OUTPUT_MODE` in `renderer.env`. Il valore predefinito è `auto`. I requisiti delle modalità e la modifica di un’installazione gestita sono descritti in [Archiviazione dell’output di rendering](/it/docs/self-hosting/#output-storage).
>
> Crea `renderer.env` per tutti i profili e configura `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` e `AUTH_MODE`. Non esiste un alias come `ADMIN_ALLOWED_ORIGINS`. L’origine consentita per le operazioni del browser deve coincidere esattamente con `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profilo `cloudflare`.** Sostituisci `example.com`, `REPLACE_*`, tutti gli UUID e l’audience di Access con i valori della tua installazione. Per un Tunnel gestito da remoto, ometti il `config.yml` locale e verifica prima che il connettore sia attivo.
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
> - **Profilo `standalone`.** Installa Nginx, Caddy o Apache, copia un esempio da `deploy/reverse-proxy/` e indica FQDN e percorsi dei certificati. Il proxy elimina le intestazioni `CF-Access-*` in ingresso e sovrascrive l’IP del client. Non esporre direttamente i servizi locali sulle porte da 3100 a 3105.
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
> - **Con `AUTH_MODE=oidc`.** Registra `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` nell’IdP. In `renderer.env` configura `OIDC_ISSUER` e `OIDC_CLIENT_ID` e salva il segreto in un file separato senza ritorno a capo finale. L’accesso dura fino alla scadenza del token ID dell’IdP, per un massimo di 8 ore. Se è troppo poco, prolunga la durata del token ID nell’IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Distribuire i servizi {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - L’avvio iniziale scarica e verifica nuovamente l’archivio immutabile pubblicato, separa l’albero di controllo di root dall’albero di build senza privilegi, costruisce `client-dist` e lo distribuisce in `/opt/latex-renderer/releases/$release_id`. Rifiuta host con un database o un `current` esistenti. Dopo l’installazione usa l’aggiornamento normale.
> - Prima del deployment, verifica `renderer.env` (appartenente a root, modalità `0640`, nessuna chiave duplicata), `PUBLIC_ORIGIN`, le impostazioni di autenticazione e proprietà, permessi e lunghezza del pepper e dei segreti, senza mostrarne i valori.
> - Il programma di aggiornamento è conservato separatamente in `/opt/latex-renderer/updater`, come descritto da `docs/independent-updater.md` nel repository. Solo il gruppo primario dell’utente di deployment può attraversare `/opt/latex-renderer/update-staging`. Ogni area di preparazione è isolata con `0700` e viene pulita al termine o, se interrotta, a un avvio successivo trascorse 24 ore.
>
> ### Limiti dell’accesso pubblico {#公開境界}
>
> - **`cloudflare-access`.** Proteggi `/auth/*`, `/app/`, `/admin/` e `/oauth/authorize` con la stessa applicazione Access per utenti umani e verifica l’audience anche all’origine. Con Cloudflare e OIDC o password, evita che Access blocchi `/auth/*`. Documentazione e download sono pubblici. Le Worker Routes servono solo la parte pubblica dell’API di rendering. Nelle regole di ingresso del Tunnel inserisci prima i percorsi specifici di API e amministrazione, poi il web come predefinito e infine `http_status:404`.
> - **`standalone`.** Un proxy inverso TLS distribuisce le richieste per percorso ai servizi locali. Solo le piccole operazioni JSON sui ticket passano allo Standalone Gateway sulla porta 3105. L’esempio Nginx limita connessioni e frequenza per l’accesso con password e l’API dei ticket. Caddy e Apache senza estensioni non forniscono limiti equivalenti per client. È quindi obbligatorio applicarli su un bilanciatore o presso il provider. Tieni privati `/internal/*`, il database e i socket di gestione.
>
> ### Primo proprietario {#最初のowner}
>
> L’identità esterna è determinata da `provider + issuer + subject` e quella con password da `login name`. L’e-mail serve solo per la visualizzazione. Gli account non vengono collegati per coincidenza dell’e-mail né creati automaticamente all’accesso. Esegui una sola volta la procedura del metodo scelto.
>
> **Cloudflare Access o OIDC**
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
> **Password locale (esempio con il nome `owner`)**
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
> ### Modificare AUTH_MODE in seguito {#後からauth-modeを変更する場合}
>
> Usa questa procedura quando l’[assistente del server](/it/docs/server-setup/) non è disponibile.
> Crea un backup cifrato e arresta l’API di amministrazione. Con l’ID immutabile ottenuto dall’amministrazione o tramite `users list` (formato `user_...`), aggiungi il nuovo metodo di autenticazione. La sovrascrittura delle credenziali esistenti viene rifiutata e le sessioni attuali sono revocate. Modifica poi `renderer.env` e riavvia l’API e il web. Conserva le vecchie credenziali finché non hai verificato il nuovo accesso in una finestra privata.
>
> Esegui prima la preparazione seguente e poi solo i comandi del metodo di destinazione.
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
> **Per passare a OIDC o Cloudflare Access**, inserisci `oidc` o `cloudflare-access`.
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
> **Per passare alla password**, inseriscila nel campo nascosto.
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
