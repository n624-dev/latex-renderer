---
slug: server-setup
category: Hosting in proprio
title: Assistente di configurazione del server
description: Configura autenticazione, HTTPS e limiti di esecuzione su un server preparato, dal browser o dal terminale.
navOrder: 64
updated: "2026-12-22"
since: "v1.4.0"
---

## Scegliere una procedura {#どの手順を使うか}

Per una nuova installazione, [prepara il server](/it/docs/self-hosting/#準備するもの) e apri l’assistente in un **browser**. Su un’installazione esistente, lo stesso assistente permette di modificare l’accesso e i limiti di esecuzione.

- Esegui `sudo /usr/bin/n624-latex server setup --plan` sul server per verificare i pacchetti richiesti e lo spazio libero. Risolvi i problemi segnalati e ripeti la verifica.
- Per modificare un’installazione esistente con HTTPS dedicato o HTTPS nella LAN (Akebi), aggiungi `--ingress` al comando di avvio.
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

## Verificare una modifica interrotta {#中断した変更を確認する}

- Se perdi la connessione dopo avere iniziato ad applicare le modifiche, controlla prima il risultato della stessa operazione.
- Se il processo dell’assistente è terminato, riavvialo per la stessa destinazione e scegli **Recover** sul web o **`RECOVER`** nel terminale. Se è già stato registrato un proprietario, l’assistente riutilizza la registrazione e prosegue fino alla conferma. Questo recupero della configurazione non ripristina un precedente backup del database.
- I file di recupero possono contenere segreti TLS o OIDC. Evita di modificarli manualmente. Quando chiedi assistenza, comunica solo il codice di errore visualizzato e la fase.

## Aprire nel terminale {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Apri una categoria e seleziona le impostazioni da modificare. Premi Invio per conservare un valore. Torna al menu per rivedere le modifiche. Configura HTTPS automatico nella LAN nella categoria rete e HTTPS.

### Configurazione non interattiva {#non-interactive-server-settings}

Usa questi comandi per la prima installazione con HTTPS dedicato o Cloudflare e per modificare autenticazione, pubblicazione, limiti o inattività. Controlla lo schema e verifica le differenze e l’impatto. Salva l’ID ricevuto in `approval` e ripeti la stessa modifica.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --set runtime.maxQueueLength=70
sudo n624-latex server config apply --approval "$approval" --set runtime.maxQueueLength=70
```

L’output è in JSON. I codici di uscita sono 0 per successo, 2 per input o approvazione non validi, 3 per autenticazione o permessi, 4 per errore operativo e 5 per ripristino necessario. Dopo un’interruzione controlla `server config status` e usa `server config recover` se necessario. Prima di cambiare metodo prepara il proprietario con `server auth prepare-owner`. Passa i segreti tramite lo standard input o file privati. [Prima installazione, input riservati e specifica JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Conservazione di risultati e sorgenti {#render-retention-controls}

In [Sistema nell’area di amministrazione](/admin/system/) puoi esaminare le impostazioni in vigore e visualizzare un’anteprima delle modifiche, anche con `n624-latex admin system config preview <key> [value]`. Imposta separatamente la conservazione dei risultati singoli, dei risultati dei progetti e delle sorgenti singole. Ogni nuovo lavoro registra questi valori all’ammissione. Anche per le anteprime delle bozze le impostazioni vengono registrate all’accettazione. L’anteprima delle modifiche nell’area di amministrazione indica che vengono modificati zero elementi esistenti, comprese le anteprime delle bozze e la cronologia dei lavori. La pulizia usa il valore predefinito dell’host per i record precedenti privi di un valore registrato. Vedi [conservazione dei risultati e protezione dei download](/it/docs/api/#render-retention).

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
