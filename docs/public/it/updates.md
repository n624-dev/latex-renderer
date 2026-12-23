---
slug: updates
category: Hosting in proprio
title: Aggiornare il server o tornare alla versione precedente
description: Applica una versione stabile, verifica il risultato e scegli una procedura di recupero in caso di errore.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Prima dell’aggiornamento {#更新する前に}

| Cosa vuoi cambiare | Dove intervenire |
| --- | --- |
| Applicazione del server | **Amministrazione → Aggiornamenti** |
| Versione o lingue di TeX Live | **Amministrazione → Ambiente TeX**. Consulta [Modificare l’ambiente TeX](/it/docs/self-hosting/#tex環境の初期設定). |
| Pacchetto APT locale `n624-latex` | [Aggiornare il pacchetto APT](/it/docs/client/#apt-版の更新) |

[≤ v1.6.9](/it/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Crea e verifica un backup cifrato](/it/docs/backups/#手動で作成する).
2. Scegli un momento con pochi processi di conversione attivi.
3. Mantieni la modalità di manutenzione su `normal`. Il programma di aggiornamento arresta e avvia i servizi necessari ed esegue una conversione di prova.

## Prima dell’aggiornamento (v1.7.4–v1.7.8) {#update-preflight}

1. Installa [`n624-latex`](/it/docs/client/#debian-ubuntu-の-apt-パッケージ) dal repository APT firmato. La sola installazione del pacchetto lascia invariato il server. [Preparare il server](/it/docs/self-hosting/#準備するもの)
2. Esegui `sudo /usr/bin/n624-latex server update-preflight` e poi `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` sostituendo `VERSION` con la versione pubblicata desiderata.
3. Quando l’Updater è attivo, applica la stessa [`VERSION`](#正式版を適用する) all’applicazione. Rimane selezionata la modalità **Solo verifica e notifica** finché non riattivi l’applicazione automatica.

Il controllo preliminare registra automaticamente gli strumenti installati separatamente se l’eseguibile di Node.js e l’intero pacchetto Corepack corrispondono agli archivi ufficiali indicati. Se usi altre versioni supportate o il server è offline, [registra manualmente gli strumenti verificati](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) e ripeti il controllo. Se il controllo preliminare non può riutilizzare la versione richiesta di GitHub CLI, il server deve poter accedere a GitHub Releases per scaricarla.

## Versioni precedenti

Verificare la versione attiva di Updater dopo ogni passaggio.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Salvare una copia · v1.7.2](/it/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [passaggi precedenti](#update-preflight)

## Se l’aggiornamento si interrompe {#更新が失敗した場合}

Controlla l’ID operazione e la fase del guasto nel log dettagliato.

- Se la vecchia pagina mostra `Release vX has no latex-renderer-server-X.tar.gz asset`, serve il controllo preliminare. Se hai tentato l’installazione, verifica prima che la ricerca degli aggiornamenti vada a buon fine.
- `Update preflight paused.` Se il controllo si interrompe, completa le operazioni in corso o il ripristino richiesto e ripetilo. Ripara o reinstalla lo strumento segnalato da un pacchetto affidabile prima di riprovare.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Verifica se è in corso una manutenzione e torna alla modalità `normal` prima di avviare l’aggiornamento.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Segui le istruzioni per [esaminare il punto di recupero dopo un errore](/it/docs/backups/#更新失敗後の復旧点を確認する).

## Applicare una versione stabile {#正式版を適用する}

1. Accedi come proprietario e apri **Amministrazione → Aggiornamenti** (`/admin/updates/`).
2. Per ogni aggiornamento inserisci la versione di destinazione esatta e seleziona **Controlla aggiornamenti**. Inseriscila di nuovo subito prima di applicarla e controllala nella finestra di dialogo.
3. Seleziona **Scarica, verifica e aggiorna**, indica il motivo del cambiamento e seleziona **Avvia aggiornamento**.
4. Annota l’**ID operazione** e verifica che lo stato indichi il completamento con successo.
   - Se l’applicazione è aggiornata ma occorre aggiornare il programma di aggiornamento, consulta il risultato della stessa operazione e i relativi dettagli.
   - L’operazione prosegue anche se chiudi il browser. Se compare `502` durante un riavvio, attendi la riconnessione dell’interfaccia.
5. Accedi da un altro browser o da una finestra privata. Converti un documento rappresentativo, controlla il download del PDF e verifica le versioni dell’applicazione e del programma di aggiornamento.

## Notifiche e aggiornamenti automatici {#通知と自動更新}

Nei criteri di aggiornamento puoi scegliere tra controllo con notifica (predefinito) e applicazione automatica dopo la verifica.

- L’applicazione automatica riguarda solo le versioni stabili.
- Per provare una versione candidata in un ambiente di test dedicato, specifica il tag pubblicato nel formato `vX.Y.Z-rc.N`.

## Tornare alla versione precedente {#前の版へ戻す}

Questa versione non consente di ripristinare la sola applicazione. Ripristina il database e l’intero spazio di archiviazione dal punto di ripristino verificato precedente all’aggiornamento insieme alla versione con attestazione di provenienza indicata nel manifesto del punto di ripristino. [ripristino dei dati](/it/docs/backups/#データを復旧する場合)

Il valore massimo di `schema_migrations.version` deve corrispondere al numero dell’ultimo file in `deploy/migrations` di quella versione (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Queste versioni supportano gli avvisi di sicurezza firmati di TeX. Rimuovi eventuali override del Runtime rimasti per la v1.7.2 e lascia che Image Manager annulli l’eventuale sospensione dopo una nuova verifica. La sospensione può continuare finché non viene pubblicato un catalogo degli avvisi. In tal caso termina dopo la pubblicazione o l’aggiornamento alla v1.8 o successiva.

Solo per **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, mantieni il Runtime con gli override e salva l’output di `--record-recovery-pause` nel registro di ripristino.

Consulta [Migrazione e recupero da versioni precedenti](/it/docs/reference/#旧版からの移行と特殊復旧) e la [specifica e i criteri di conservazione del programma di aggiornamento](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
