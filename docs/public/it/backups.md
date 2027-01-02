---
slug: backups
category: Hosting in proprio
title: Creare, verificare e ripristinare i backup
description: Confronta backup periodici e punti di recupero degli aggiornamenti, verifica un archivio e ripristina i dati.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "2ef16b3c2345"
translatedFrom: "264d62cac203"
---

## Che cosa viene salvato {#何が保存されるか}

I backup pianificati includono i PDF e gli SVG originali conservati a lungo termine. Se elimini i file attivi, i backup esistenti li conservano fino alla scadenza.

| Tipo | Contenuto | Scopo |
| --- | --- | --- |
| **Backup periodico** | Database SQLite e ZIP di input referenziati da revisioni attive, bozze e anteprime in corso, PDF e SVG conservati a lungo termine nei progetti | Proteggere database, progetti e documenti in modifica |
| **Punto di recupero per l’aggiornamento** | SQLite immediatamente prima dell’aggiornamento, intero spazio di archiviazione dell’applicazione e informazioni sulla versione precedente | Indagare sugli errori e ripristinare lo stato precedente |
| **Backup separato della configurazione dell’host** | File come `/etc/latex-renderer/`, chiavi private, certificati TLS e stato di Akebi | Ricostruire l’host dopo un guasto |

- Nell’anteprima del ripristino, `finalFiles` conta ogni file una sola volta.
- Dopo avere ripristinato un backup periodico, apri il progetto nell’editor per rigenerare l’anteprima. Gli output dei processi temporanei e le cache di lavoro sono esclusi.
- Proteggi separatamente configurazioni, certificati e chiave di decifratura (identità age). **Conserva i backup cifrati e la chiave in luoghi sicuri diversi per evitare di perderli entrambi in un unico incidente.**

## Creare manualmente un backup {#手動で作成する}

1. Accedi come proprietario e apri **[Amministrazione → Backup](/admin/backups/)**.
2. Scegli **Crea backup** e conferma. In **Ultimo backup** controlla l’ora e la dimensione.
3. Per impostazione predefinita, il server verifica automaticamente ogni nuovo backup se dispone della chiave di decifrazione. Per ripetere la verifica, scegli **Verifica ultimo backup**. Controlla l’ora in **Ultima verifica riuscita**. In **Backup salvati**, controlla la data di creazione del backup con stato **Verificato**.
4. In **Prossima pulizia** controlla le date dei backup da eliminare. Prima di salvare i limiti, controlla le date in **Backup da eliminare** e **Backup da conservare**.

### Creare e verificare dalla riga di comando {#コマンドで作成-検証する}

Configura sul client la chiave Admin API di un proprietario, poi richiedi il backup.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

La pagina di amministrazione e il terminale mostrano gli orari dei prossimi backup, verifiche e pulizie del sistema previsti da systemd. [Modifiche ai permessi da v1.12.2 Stable](/it/docs/updates/#permission-changes)

I proprietari vedono il motivo nella pagina dei backup e nelle notifiche aperte. L’errore resta visibile durante l’attesa e il backup successivo. Scompare dopo un backup riuscito. L’ora del prossimo avvio automatico appare solo se nota.

| Campo | Significato |
| --- | --- |
| `insufficient_space` | Lo spazio libero era insufficiente. |
| `timeout` | Il tempo per il backup è scaduto. |
| `mismatch` | Il confronto ha rilevato una differenza. |
| `key` | Si è verificato un problema con la chiave di backup. |
| `conflict` | Un’altra operazione è entrata in conflitto con il backup. |
| `data_growth` | La quantità di dati è aumentata durante il backup. |
| `other` | Il backup non è riuscito per un altro motivo. |

Per ripetere la verifica, esegui `n624-latex admin backup verify`. Con `n624-latex admin backup status` controlla nome del file e ora in `latestVerification`. Il server salva il backup in `BACKUP_DIRECTORY`, per impostazione predefinita `/var/lib/latex-renderer/backups`. Nei client meno recenti privi del comando `backup` usa la pagina di amministrazione indicata sopra.

Nella sezione **Capacità e termini** della configurazione del server puoi scegliere ogni giorno alle 02:15 (predefinito), ogni 12 ore alle 02:15 e 14:15 oppure ogni domenica alle 02:15. Gli orari seguono il fuso orario del server.

Alla prima installazione la procedura guidata può creare il primo backup e proporre limiti di conservazione in base alla sua dimensione e allo spazio libero. Controlla e conferma i limiti e l’elenco delle eliminazioni per attivare la pulizia. Puoi anche completare la configurazione e tornare a questo passaggio più tardi. Per un’installazione non interattiva usa [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` mostra la pianificazione configurata, i limiti proposti e il piano attuale di conservazione locale. Indica insieme `--max-age-days`, `--max-generations` e `--max-total-bytes` per vedere in anteprima l’elenco delle eliminazioni e gli avvisi. Dopo la verifica usa `backup retention set` con gli stessi limiti, il `previewToken` ricevuto in `--preview-token`, `--reason` e `--yes`. Dopo un upgrade anche i criteri esistenti attendono questa conferma. La conferma avvia subito la pulizia, che poi si ripete dopo ogni backup riuscito. L’archivio più recente e l’ultimo con ripristino verificato sono protetti. Le copie caricate altrove seguono i propri criteri di conservazione.

Per lasciare spazio libero ad altre attività apri **Capacità e termini** → **Impostazioni avanzate** nella configurazione del server e imposta in byte le riserve dell’area di lavoro e della destinazione dei backup. Entrambe valgono `0` per impostazione predefinita e si sommano allo spazio stimato. Se le due posizioni condividono un file system, il controllo somma le due stime e usa la riserva maggiore. Le impostazioni valgono dal backup successivo. Le opzioni corrispondenti di `sudo n624-latex server config` sono nel [riferimento alla configurazione del server](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verifica su un altro host {#別のホストで検証する}

1. Copia il file `.tar.age` su un host Linux di verifica. Prepara GNU `tar`, `age`, una versione supportata di Node.js (24 o 26) con `node:sqlite` e la chiave di decifratura. Per la conservazione a lungo termine, tieni separati l’archivio e la chiave.
2. [Scarica, verifica ed estrai la distribuzione del server](/it/docs/self-hosting/#v1-6-9をダウンロードして検証) corrispondente alla versione che ha creato il backup. Adegua `asset=` a `version=`. Indica tale versione nel primo `version=`, assegna a `release_dir` la cartella estratta ed esegui lo script della distribuzione.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Il messaggio `restore_test.completed` conferma il completamento della verifica. Il test controlla la coerenza di SQLite e degli ZIP di input estratti in uno spazio temporaneo. Nei backup recenti `application.version` e `application.commit` identificano la versione che ha creato il backup. Per quelli più vecchi con `application: null`, cerca nei tuoi registri la versione usata allora. Puoi verificare anche un backup esterno recuperando l’archivio dal luogo di conservazione.

- `projectFinalArtifactCount` — PDF e SVG conservati a lungo termine nei progetti

## v1.7.2 Salvare una copia {#save-172}

Dopo il primo aggiornamento alla v1.7.3, prima di proseguire copiare il punto verificato della v1.7.2 fuori dalla cartella soggetta a pulizia automatica. Per impostazione predefinita si conservano due punti. Sostituire `POINT_ID` con l’ID di `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Esaminare un punto di recupero dopo un errore {#更新失敗後の復旧点を確認する}

Se dopo un aggiornamento fallito compare `RECOVERY_REVIEW_REQUIRED`, controlla lo stato del punto di recupero con privilegi amministrativi.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Consultare lo stato nelle versioni precedenti
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Prima del controllo preliminare)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Confronta l’ID del punto (`POINT_ID`), le versioni dell’applicazione e del programma di aggiornamento, lo schema del database e i servizi in esecuzione. Se devi ripristinare i dati, conserva prima l’archivio e la configurazione attuale altrove.
2. Esegui `acknowledge` solo dopo avere verificato che non occorra ripristinare i dati e che sia possibile rimuovere la protezione del punto.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Prima del controllo preliminare)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` chiude la verifica e riattiva i servizi se sono soddisfatte le condizioni necessarie. Per ripristinare i dati, mantieni protetto il punto e segui la procedura successiva.

## Ripristinare i dati {#データを復旧する場合}

**Ripristina un backup**

`sudo n624-latex server setup --cui`

Usa solo un archivio locale proveniente da una posizione attendibile. La decifratura con `age` e la verifica dell’integrità non dimostrano chi ha creato l’archivio.

Sostituisce database, account, lavori e file di input. Le modifiche successive e i file esclusi dal backup andranno persi. Sul server indica il nome di un backup locale della stessa versione. Controlla `lostOrChanged` e sostituisci `ID` con il valore di `approval`. Dopo un’interruzione esegui `recover`. Verifica gli accessi prima dello sblocco.

`server restore` sostituisce `storage/fonts/` con i caratteri registrati e verificati dello stesso backup del database. Se un vecchio backup non contiene caratteri, l’anteprima mostra `restoreFonts: false` e i caratteri attuali restano invariati.

Se il risultato indica `fontsourcePaused: true`, potrebbero mancare alcuni dati della prima verifica. Sono sospesi solo i download e gli aggiornamenti da Fontsource. I caratteri e i documenti ripristinati restano utilizzabili.

Potrebbero mancare registrazioni successive al backup. Se non resta alcuna registrazione per una versione di un file, il prossimo download che supera la verifica conta come primo. Tutti gli hash conservati devono ancora corrispondere.

In Amministrazione, apri [Caratteri](/admin/fonts/) e verifica i file salvati oppure esegui `n624-latex admin system preview-fontsource`. Dopo una verifica riuscita, conferma una sola volta nella stessa interfaccia. Nella CLI, usa `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` con il token ricevuto. Qualsiasi discrepanza impedisce la conferma.

`BACKUP_INPUT_UNAVAILABLE` — Il lavoro è stato annullato perché i dati di input non erano inclusi nel backup.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Le modifiche successive al backup andranno perse. Questa versione non consente di ripristinare la sola applicazione. Prova il recupero dei dati su un host di test prima di intervenire in produzione.

1. **Identifica la destinazione e conserva lo stato attuale.** Individua l’archivio e la versione dell’applicazione compatibile con il relativo schema. Prima di intervenire in produzione, salva separatamente database, archiviazione e configurazione attuali.
2. **Arresta i servizi.** Con il blocco amministrativo condiviso, arresta tutti i servizi e i timer che scrivono nel database o nello spazio di archiviazione per evitare conflitti con aggiornamenti e pulizia.
3. **Estrai e verifica.** Decifra ed estrai l’archivio in una cartella privata vuota e verifica l’integrità. Per un punto di aggiornamento, confronta anche `summary.json`, gestito da root, con il manifesto interno.
4. **Ripristina un unico istante.** SQLite e l’archivio degli input e degli output devono provenire dallo **stesso punto di recupero**. Per un backup periodico, colloca ciascuno ZIP nel percorso verificato `storage_key` indicato dal database ripristinato. Usa versioni, file di configurazione, proprietari e permessi corrispondenti. Ripristina ogni file di `projectFinalArtifacts` nel percorso verificato `storagePath` sotto la radice dello spazio di archiviazione.
5. **Ripristina i caratteri registrati.** Ripristina ogni carattere di `manifest.fonts` nel percorso verificato `storagePath`, relativo alla radice dello spazio di archiviazione. Imposta lo stesso proprietario e gli stessi permessi degli altri file archiviati. Per i backup meno recenti senza caratteri, lascia invariata la cartella `storage/fonts/`.
6. **Avvia e verifica.** Prova l’accesso, la conversione di un progetto salvato, il download dei risultati e la creazione di un nuovo backup. Se l’esportazione di audit si arresta per una discordanza di posizione, segui il [recupero dei log di audit](/it/docs/reference/#監査ログの復旧).

Consulta il [formato e le verifiche dei backup operativi](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) e la [struttura dei punti di recupero degli aggiornamenti](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Chiavi di firma dei ticket {#ticket-keys}

Il ripristino mantiene le chiavi del server di destinazione e la scadenza di revoca più lontana tra i due database.
