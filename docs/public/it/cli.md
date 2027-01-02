---
slug: cli
category: CLI
title: Convertire documenti e scaricare i risultati con la CLI
description: Compila TeX nel terminale e scarica PDF, log e anteprime.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "78557aa16e81"
translatedFrom: "97c9b3fde5e1"
---

Nella cartella che contiene `main.tex`, esegui `n624-latex main.tex` per salvare il PDF nella stessa cartella. Al primo utilizzo, [installa la CLI](/it/docs/client/) e configura la connessione.

Per leggere la guida nella lingua del terminale, esegui `n624-latex render --help` o `n624-latex admin --help`. Sul server usa `sudo n624-latex server config --help --format text`. La configurazione del server restituisce JSON per impostazione predefinita. Negli script aggiungi `--json` ai comandi per i documenti e l’amministrazione.

Nel terminale esegui `n624-latex` senza argomenti oppure usa `n624-latex menu` (`latex-render menu`). Digita un numero per scegliere. Esc torna al menu precedente. Ctrl+C o la fine dell’input chiude il menu. Il cambio di connessione vale solo per questa sessione. Premi Invio per rifiutare l’eliminazione o la sostituzione. Il menu non si apre con `--json` o se l’ingresso o l’uscita sono reindirizzati.

Nel terminale puoi omettere l’ID in `n624-latex jobs download` o `n624-latex admin api-keys rotate`. Sposta `>` con le frecce e premi Invio o digita un numero. Controlla il nome prima di eliminare o sostituire.

Nella CLI di amministrazione, `api-keys get` mostra tutte le chiavi, `revoke` include quelle scadute ma non revocate e `rotate` mostra solo quelle attive. Se elenco e dettagli restituiscono 403, verifica l’ID inserito prima di confermare la modifica. Prima di approvare l’accesso, verifica nome, email e fornitore. Se non è possibile identificare il richiedente, l’approvazione si blocca. Se colleghi un account esistente, verificane anche nome ed email.

Prima di approvare o rifiutare, la CLI confronta i dettagli della richiesta selezionata con l’elenco. Verifica il gestore di accesso e l’ID presso il gestore. Per approvare, controlla se l’account verrà creato o collegato, verifica il ruolo e digita y minuscola.

Scegli un Project, una revisione, un Job o una Source dall’elenco. **Altri** apre la pagina successiva. Filtra per stato i processi dell’account, inclusi quelli singoli. Le anteprime delle bozze sono escluse. Seleziona una Source per vederne i file. L’ultimo elemento scelto o creato compare per primo finché non cambi connessione.

Dal menu puoi aggiungere i file mancanti o proseguire. Se manca un file, `--check-files` interrompe la conversione prima del caricamento. Ripeti `--add-file` per ogni percorso indicato. Cambia solo la copia da inviare.

Controlla la rimozione o le integrazioni nel menu di installazione prima di confermare. Per impostazione predefinita si conservano connessioni, chiavi e competenze.

Il menu mostra e usa la versione attuale per modificare la bozza o i requisiti. In caso di conflitto, confronta e unisci le due copie prima di riprovare. Dopo un rendering o una prova, controlla lo stato e scarica i risultati o visualizza l’errore. Per la pulizia, scegli le revisioni e verifica cosa verrà eliminato e cosa resterà.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Autenticazione {#認証}

Apri la schermata di configurazione nel browser per salvare la chiave API.

```sh
n624-latex setup --gui
```

Se non puoi aprire un browser, per esempio in una sessione SSH, registra la chiave tramite lo **standard input** per evitare che compaia negli argomenti del comando. In Bash o Zsh esegui la prima riga, incolla la chiave, premi Invio e prosegui con le righe successive.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Su Windows puoi anche usare l’[immissione nascosta del programma di installazione](/it/docs/windows/#インストール).

Questi comandi verificano la presenza di una chiave salvata e la eliminano, rispettivamente.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` mostra l’origine effettiva della connessione e la fonte della credenziale: il nome di un profilo salvato, la variabile d’ambiente `LATEX_RENDER_API_KEY` o nessuna fonte. Con `--json`, consulta i campi `origin` e `credentialSource`.

- Se non hai scelto esplicitamente una connessione, `LATEX_RENDER_API_KEY` ha la precedenza sulla chiave salvata.
- `logout` rimuove il profilo selezionato e mostra il percorso del vecchio file delle credenziali se esiste ancora (JSON: `legacyCredentialPath`). In caso di successo, `removed` vale sempre true. `profileRemoved` e `legacyRemoved` indicano cosa è stato eliminato.
- `n624-latex auth logout --remove-legacy` elimina anche il file, persino in assenza di profili. Gli altri profili conservano le loro copie. Il server MCP locale verifica le credenziali a ogni chiamata. Le operazioni in corso possono concludersi. Se necessario, disattiva a parte la variabile d’ambiente o revoca la chiave sul server.

### Scegliere il server {#接続先サーバー}

Esegui **`n624-latex connection`** per gestire le connessioni da un menu nel terminale.

1. Aggiungi una connessione indicando un nome, l’URL HTTPS del tuo server e una chiave API emessa da quel server. La chiave non viene mostrata durante l’inserimento.
2. Se hai più connessioni, imposta come predefinita quella che usi di più.

`n624-latex main.tex` usa la connessione predefinita. Con `n624-latex --profile work main.tex` ne scegli un’altra per un solo comando. Per Local MCP imposta `LATEX_RENDER_PROFILE=work` nel suo ambiente di avvio.

Per riutilizzare una chiave salvata da una versione precedente, scegli **Import saved key** e conferma il server a cui appartiene. Per l’automazione esegui `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Una chiave salvata viene usata solo con il server confermato.

Per registrare un server senza interazione, passa la chiave tramite standard input.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

In CI puoi impostare insieme `LATEX_RENDER_BASE_URL` e `LATEX_RENDER_API_KEY`. Se scegli esplicitamente una connessione, viene usata la sua chiave salvata.

## Configurazione e diagnosi {#セットアップと診断}

Apri le impostazioni di connessione e integrazione con `n624-latex setup`. Se non riesci a collegarti, verifica prima lo stato con i comandi seguenti. Se `n624-latex` non viene trovato, consulta [Installazione e PATH](/it/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` esamina l’installazione e le credenziali in sola lettura e omette il valore della chiave API. Se rileva problemi, restituisce il codice di uscita `2`.

| Installazione | Aggiornamento e riparazione |
| --- | --- |
| APT | [Aggiorna con APT](/it/docs/client/#apt-版の更新) o [reinstalla](/it/docs/client/#状態確認と修復) i pacchetti danneggiati. [Registra Local MCP manualmente](/it/docs/mcp/#local-mcpの登録). |
| Homebrew | [Aggiorna con Homebrew](/it/docs/client/#homebrew-版の更新) o [reinstalla](/it/docs/client/#状態確認と修復) i pacchetti danneggiati. Configura le integrazioni IA con `n624-latex setup`. |
| Programma di installazione scaricabile | [Aggiorna dalla configurazione](/it/docs/client/#配布インストーラー版の更新). Ripara le integrazioni e i lanciatori gestiti con `n624-latex setup repair`. |

Per disinstallare, segui le [istruzioni del metodo usato](/it/docs/client/#アンインストール). L’interfaccia di configurazione è locale e si chiude all’uscita dalla CLI.

## Rendering {#レンダリング}

### Convertire direttamente un file TeX {#tex-ファイルを直接変換する}

Indica il file `.tex` nella cartella del progetto per generare il PDF. Puoi riferirti a immagini, bibliografia e file `.sty` locali con percorsi relativi.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Se ometti `-o`, viene salvato nella cartella da cui hai eseguito il comando un PDF con lo stesso nome base, per esempio `main.pdf`.
- In caso di errore LaTeX vengono mostrati file, riga e ID processo, se identificabili. L’ultimo PDF salvato correttamente viene conservato se la compilazione o il download fallisce.

#### Scegliere il motore LaTeX {#latex-のエンジンを選ぶ}

Per usare XeLaTeX, scrivi il nome del motore prima del file.

```sh
n624-latex xelatex main.tex
```

Se non indichi il motore, la CLI cerca all’inizio del documento `% !TeX program = xelatex` o
`% !TEX TS-program = xelatex`. Se non trova direttive, consulta
`.n624-latex.json` nella radice del progetto. Puoi condividere questo file
in Git per usare lo stesso motore su altri computer.

```json
{"engine":"xelatex"}
```

Se non viene specificato alcun motore, si usa LuaLaTeX. pLaTeX e upLaTeX richiedono
che l’ambiente di esecuzione del server includa la collezione giapponese.

| Motore | Cosa verificare durante la migrazione di un documento |
| --- | --- |
| LuaLaTeX | Controlla la configurazione dei documenti che usano `fontspec` o LuaTeX-ja. |
| pdfLaTeX | Non supporta `fontspec`. Usa la configurazione dei caratteri per pdfLaTeX. |
| XeLaTeX | Supporta `fontspec`. Verifica la presenza di pacchetti specifici di LuaTeX. |
| pLaTeX / upLaTeX | Usa una classe di documento giapponese compatibile con il motore. Per `jsarticle` con upLaTeX, specifica l’opzione di classe `uplatex`. |

La gestione della bibliografia dipende dai pacchetti e dalla configurazione del documento. Includi i file `.bib` e i `.bst` personalizzati. I documenti BibTeX con pLaTeX e upLaTeX usano rispettivamente pBibTeX e upBibTeX. Consulta nell’[ambiente di rendering](/app/environment/) la verifica di PDF e SVG.

### Convertire uno ZIP o richiedere più output {#zip-複数の出力を指定する}

Usa il sottocomando `render` per convertire uno ZIP o scaricare l’insieme degli output, compresi log, anteprime e SVG.

Usa `--engine xelatex` con `render` o `projects save`. Il motore predefinito è LuaLaTeX. `projects render` usa il motore salvato nell’ambiente attuale. `jobs get` mostra `runtimeDigest` e, se è cambiato, `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Esempi**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Il percorso predefinito è la cartella corrente e il valore predefinito di `--entrypoint` è `main.tex`. La CLI prepara un input di massimo 500 file e attende il completamento. Il punto di ingresso può essere un percorso relativo a un file `.tex`. Il server verifica che il percorso sia sicuro e che il file esista.
- Con `--svg` vengono estratti come SVG distinti anche le espressioni matematiche più esterne e i diagrammi TikZ di primo livello. Se non ci sono formule o diagrammi da estrarre, la conversione riesce e il risultato SVG contiene solo `manifest.json`.

### Riutilizzare l’input per più documenti {#同じ入力から複数の文書を作る-source-の再利用}

Se una cartella o uno ZIP contiene più documenti principali, carica l’input una volta con `source upload` e riutilizzane l’ID. Usa una cartella di output (`--output`) diversa per ogni processo.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Puoi anche vedere la scadenza di un input caricato, elencarne i file e salvare lo ZIP originale o un singolo file. Se esiste già un file con lo stesso nome, il comando si interrompe senza sostituirlo. Per una revisione di un progetto salvato, usa `projects source`.

Cerca per parte del percorso, nome o ID del progetto o data di creazione (UTC). Puoi combinare i filtri. Mantieni i filtri e usa `nextCursor` anche se la pagina è vuota.

Al posto di `--date`, indica due orari UTC. L’inizio `--created-from` è incluso, la fine `--created-before` è esclusa.

`skippedFileNameCount` — Ogni pagina indica quante sorgenti sono state escluse dalla ricerca per nome perché prive di un elenco di file.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Pulizia della destinazione, esclusioni e caricamenti duplicati
>
> - Usa una cartella dedicata ai risultati. Il client controlla la destinazione prima di caricare i file o inviare il lavoro e di nuovo al salvataggio. Copia il contenuto degli altri file e sostituisce l’intera cartella. Gli inode cambiano, quindi riavvia il monitoraggio dei file. I file con più collegamenti fisici vengono rifiutati. Su POSIX, le nuove cartelle hanno permessi 0700. Il client ripristina le date di accesso e modifica dei file se il file system lo consente, con una possibile perdita di precisione.
> - **Pulizia degli output precedenti.** Se scarichi di nuovo i risultati dello stesso processo, la CLI conserva i file locali che il server non elenca più. Se tutti i risultati di un processo riuscito sono scaduti, il comando termina con codice `1` senza modificare i file. Per un altro processo vengono eliminati solo i file generati presenti nel precedente `job.json` e assenti dal nuovo risultato.
> - **Controllo della destinazione.** I percorsi con collegamenti simbolici vengono rifiutati. Su POSIX si controllano anche proprietà e permessi di scrittura del gruppo e degli altri utenti. Windows ignora il controllo dei bit di modalità POSIX.
> - **Esclusione della directory di output.** Se `--output` punta a una sottocartella del progetto, viene esclusa dal successivo ZIP precisamente quella cartella. Le cartelle con un nome simile rimangono incluse. La radice del progetto non può essere la destinazione.
> - **Caricamenti duplicati.** Se il server conserva uno ZIP valido dello stesso proprietario con lo stesso SHA-256, restituisce `uploadRequired: false` e salta il trasferimento. Solo quel proprietario può usare l’ID dell’input nei processi successivi.

## Progetti e revisioni salvati {#保存projectと改訂}

Usa la CLI per gestire e ricompilare progetti e revisioni presenti sul server. Il web, l’API, MCP e le altre chiavi dello stesso utente condividono i progetti. Le operazioni temporanee `render` e `source upload` non richiedono il salvataggio in un progetto.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Se non ricevi risposta, ripeti `projects create` entro 24 ore con lo stesso nome e la stessa chiave `--idempotency-key`. Se la ometti, la CLI la genera e la mostra in caso di errore di connessione.
- **`save`** prepara la cartella o lo ZIP come input e salva una revisione immutabile nel progetto. Con `--svg` gli output iniziali della revisione sono PDF e SVG.
- **`render`** crea un processo da una revisione salvata. Solo `--svg` sostituisce le impostazioni di output. Se la risposta all’invio va persa, ripeti il comando entro 24 ore con le stesse opzioni e il valore `--idempotency-key` riportato nell’errore. Usa una chiave nuova per richiedere un altro processo.
- **`list`, `get` e `jobs`** accettano `--cursor` per recuperare la pagina successiva.
- **`delete`** nasconde il progetto nell’elenco. I processi esistenti non vengono eliminati immediatamente. Dopo l’eliminazione non potrai scaricare gli ZIP dei sorgenti delle versioni. Salva prima quelli che ti servono.

### Bozza condivisa {#cli-draft}

Usa la versione di `show`. Scarica il testo UTF-8 in un nuovo file, modificalo e invia ogni percorso della bozza con il file locale. Usa la versione restituita per l’anteprima o il salvataggio. In caso di conflitto, scarica un’altra copia e unisci le due versioni.

`draft show` — Per elencare i file della bozza in pagine, imposta `--page-size` (1–50). Passa `nextCursor` come `--cursor` finché `nextCursor` non vale `null`. In caso di `DRAFT_VERSION_CONFLICT`, scarta le pagine precedenti e ricomincia senza `--cursor`.

`draft put` — Fino a 100 file per modifica, 1 MiB ciascuno e 4 MiB in totale.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Requisiti del documento {#cli-requirements}

Per `edit`, indica l’intero array `conditions.entries` e la versione (0 se assente). Per `check`, indica una richiesta di verifica dell’ambiente.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Funzioni, pacchetti e caratteri del motore {#cli-renderer}

I risultati con `not_checked` non sono verificati. La ricerca dei pacchetti può includere anche nomi di distribuzioni e file ausiliari.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Cambia la conservazione dei risultati {#project-output-retention}

`cleanup` — Elimina risultati non protetti. Conferma ogni pagina entro 15 minuti. I risultati protetti restano disponibili. Gli altri diventano subito inaccessibili. Lo spazio si libera con la pulizia.

`hours` imposta la durata per i nuovi lavori. `inherit` ripristina il valore predefinito attuale. Con `target`, controlla `plan.job` prima di modificare un lavoro. Ridurre la durata può farlo scadere subito.

[Mostra la conservazione dei risultati del progetto](/it/docs/projects/#project-output-retention). Controlla e spiega gli effetti. Ripeti con `--plan-hash` solo dopo la conferma. La rimozione della protezione può causare la scadenza immediata. `release-all` rimuove tutte le protezioni aggiuntive. La versione finale resta protetta. Applica `individual` prima di usare `pin`. Puoi usare `release` in qualsiasi modalità.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Versione finale di un progetto {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Versione finale di un progetto](/it/docs/projects/#project-final-version)

### Controllare lo spazio e ripulire le revisioni {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

Nel terminale puoi omettere `--plan-hash` per `cleanup` e `set-retention`. Controlla il nuovo piano e digita y per applicarlo. Con `--plan-hash` indica gli ID del progetto e di tutti i destinatari. Dal menu scegli una pulizia richiesta in questa sessione. Altrimenti indica il `planHash` originale.

- **`storage`** mostra i byte di sorgenti, risultati e prenotazioni, le revisioni, le bozze e i processi che usano ogni sorgente e il limite del tuo account. Non misura l’uso effettivo del disco.
- **`plan-cleanup`** controlla soltanto le revisioni selezionate e non rimuove nulla. Una revisione con `reasons` vuoto si può rimuovere. `estimatedSourceBytes` è lo spazio liberabile in seguito. `sharedSourceBytes` resta occupato perché altre revisioni, bozze o processi usano gli stessi sorgenti.
- **Revisioni conservate.** Non si possono rimuovere l’ultima revisione, quella adottata, quelle protette con `protect`, quelle con una verifica del PDF registrata, la revisione iniziale di una bozza e quelle ancora collegate alla cronologia dei processi.
- **`cleanup`** richiede le stesse revisioni del piano e il relativo `planHash`. Se nel frattempo i riferimenti o la protezione sono cambiati, non rimuove nulla e mostra i motivi. Lo spazio si libera al termine del periodo di conservazione e della protezione dei backup. `cleanup-status` mostra il risultato per 24 ore.
- **Autorizzazioni.** Controllo e piano richiedono `render:project:read`, `cleanup` richiede `render:project:delete` e la modifica della protezione richiede `render:create`.

## Operazioni sui processi {#ジョブ操作}

Nel menu Jobs puoi vedere i dettagli di produzione. Quando confronti i PDF, lascia vuoto un campo SHA-256 per leggere il valore dal manifesto. Il comando richiede entrambi gli hash.

`jobs list` richiede `render:read:own`. Usa `--cursor <nextCursor>` per la pagina successiva. Imposta `--page-size` tra 1 e 100 (50 per impostazione predefinita).

Dopo la pulizia automatica, i processi restano nella cronologia fino alla scadenza della voce. Se `status` e `detailAccess` valgono `expired`, i dettagli non sono più disponibili.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Consulta gli input, le condizioni e le misure per fase. Usa `--limit` e passa `page.nextOffset` come `--offset` per la pagina successiva. Con `render:pdf:inspect` puoi leggere anche i messaggi qpdf salvati. Il PDF potrebbe aprirsi anche se il controllo della struttura fallisce. Dopo `projects render` o `jobs retry`, usa `jobs manifest <jobId>` sulla stessa connessione con l’ID del lavoro restituito. `fontEvidence.pinned` mostra le versioni e gli ID fissati. Se il server restituisce questi dati all’accettazione, la CLI li mostra automaticamente su stderr nel terminale o nel risultato del menu, senza altre richieste. La selezione non prova che il PDF usi questi font.
  - **Controllo della struttura del PDF**
    - `passed` — Superato
    - `failed` — Non superato
    - `requires_review` — Da verificare
    - `not_checked` — Impossibile verificare la struttura del PDF. Prima della versione 8, un errore di lettura poteva risultare come controllo non superato. Richiedi un nuovo rapporto.
- `jobs compare` (`render:pdf:inspect`) — Richiedi prima un’ispezione per ciascun PDF e attendi entrambi i rapporti. Confronta i due rapporti tramite ID del lavoro e SHA-256 del PDF. Verifica separatamente metadati, testo e immagini delle pagine. Il solo hash non garantisce la riproducibilità. PDF e SVG possono differire.
  I nomi, l’incorporamento e i sottoinsiemi dei font del PDF vengono confrontati separatamente dalle versioni registrate fissate per ogni processo. Non si avvia una nuova verifica. I dati mancanti o parziali vengono ignorati.

- **Scaricare e attendere.** Questi comandi usano la chiave API per rinnovare un token di breve durata. `jobs download` attende la fine del processo prima di sostituire l’insieme dei file salvati. Se l’attesa fallisce o viene interrotta, i file precedenti restano intatti. `delete` si applica solo ai processi terminati.
- **Salvare anche l’input.** `jobs download --include-source` salva lo ZIP originale dell’input come `<sourceId>.zip` insieme ai risultati. Se l’input non è disponibile, il comando indica il motivo e non salva nulla.
- **`--bundle`** — Salvare l’originale e i risultati in un unico ZIP. `manifest.json` riporta il lavoro, il motore, gli orari, i dati di produzione, le dimensioni, gli hash SHA-256 e i motivi delle omissioni. `source.zip` resta invariato.
  Per i progetti salvati, lo ZIP contiene il file `source.zip` della revisione usata per il processo. Per scaricare la revisione serve anche `render:project:read`. Per le bozze, `omitted` riporta `unsaved_draft` e le istruzioni per il recupero. Se la versione è ancora quella corrente, salvala come revisione e scaricala.
- **Ripetere l’intero processo.** `jobs retry` mette in coda un nuovo processo con input, file principale, motore e output del processo terminato. Richiede che l’input sia ancora conservato e che la chiave di rendering attiva del processo (anche quella successiva a una rotazione) abbia il permesso `render:create`. Ripetendo entro 24 ore lo stesso ID del processo e `--idempotency-key` ottieni lo stesso nuovo processo. Le chiavi hanno da 16 a 200 lettere ASCII, cifre, `.`, `_`, `:` o `-` e iniziano con una lettera o una cifra. Se la ometti, la CLI ne genera una e la riporta nell’errore quando non può confermare l’invio. Con `--json` il risultato contiene `jobId`, `retryOfJobId` e lo `status` attuale. Il codice di uscita `0` indica accettazione o ripetizione riuscita, `1` un errore della CLI o dell’API e `130` Ctrl+C durante l’invio. Controlla il completamento con `jobs get` e il nuovo ID.
- **Limite di tempo.** Caricamento, rendering e download hanno un limite complessivo di 30 minuti. Il server può continuare a elaborare un processo accettato. Prosegui con lo stesso ID usando `jobs get` o `jobs download`.
- **Ottenere altre anteprime PNG.** All’inizio viene generata solo la prima pagina. Il download normale recupera i PNG già generati. Usa per esempio `--preview-page 2 5` per generare quelle pagine, verificarne dimensioni e SHA-256 e salvarle. Il PDF non viene ricompilato e la conservazione non viene prolungata.
- **Scaricare il PDF in anticipo e riprovare gli SVG.** Nei processi PDF e SVG, con `--pdf-only` ottieni il PDF senza attendere gli SVG. Se fallisce solo l’estrazione SVG, il PDF resta disponibile e il successo è parziale. `retry-svg` ripete solo l’estrazione. Sono ammessi 8 tentativi incluso il primo, senza prolungare la conservazione. Se l’ambiente di esecuzione è cambiato, crea un nuovo processo. Consulta [PDF disponibile in anticipo e nuovi tentativi SVG](/it/docs/api/#pdfの先行公開とsvgの再試行).
- **Nuovi tentativi dopo problemi di rete.** Le consultazioni dello stato vengono ripetute in caso di errore transitorio. Gli errori di autenticazione e autorizzazione vengono restituiti subito. Se la CLI smette di attendere, il server potrebbe continuare l’elaborazione. Consulta lo stesso `<jobId>` prima di crearne un altro. Vedi [Attesa e nuovi tentativi della CLI](/it/docs/reference/#cliの待機と再試行).

## File di output {#成果物}

Per scaricare il PDF in anticipo, scegliere le pagine PNG o riprovare gli SVG, consulta [Ottenere PDF, PNG e SVG](/it/docs/outputs/).

| Percorso | Contenuto |
| --- | --- |
| `.render/result.pdf` | PDF generato con successo |
| `.render/compile.log` | Log della compilazione LaTeX |
| `.render/errors.json` | Errori e avvisi di tutti i passaggi. Gli avvisi precedenti sono conteggiati a parte. |
| `.render/job.json` | Stato finale del processo |
| `.render/previews/page-N.png` | Anteprime di massimo 100 pagine |
| `.render/svg/manifest.json` | Corrispondenza fra SVG, posizioni nei sorgenti e coordinate del PDF |
| `.render/svg/objects/*.svg` | SVG distinto per ogni espressione matematica o diagramma TikZ |

## Output JSON {#json出力}

Aggiungi `--json` a qualsiasi comando per scrivere un singolo oggetto JSON sullo standard output senza messaggi di avanzamento. Usa lo stesso risultato di `client-core` della visualizzazione normale e non include chiavi API o token di breve durata.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Consulta il [formato JSON della CLI](/it/docs/reference/#cliのjson形式) per gli schemi di successo ed errore e i codici di uscita.

## Font aggiuntivi {#追加フォント}

I font caricati sono privati. Solo gli amministratori possono condividere i propri font. Gli altri utenti possono leggere l’originale tramite TeX. Condividi solo se la ridistribuzione è consentita.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Seleziona per ID. Ripeti per aggiungerne altri. I font aggiuntivi richiedono LuaLaTeX o XeLaTeX. Seleziona al massimo 16 font (64 MiB).

Puoi usare file Regular e Bold della stessa famiglia. Usa nomi di file e di stili distinti. Deve cambiare il peso, l’inclinazione o la larghezza. Scegli un font variabile da solo nella sua famiglia.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Elenca e consulta i font
- `render:fonts:write` — Carica, disattiva ed elimina font
- `render:fonts:share` — Condividi con tutti (solo amministratori)

- Verifica i font richiesti (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnosi in sola lettura di un sorgente o una revisione — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Con `--diagnosis` indica un solo campione da 1 a 32 unità di codice UTF-16. Si verificano solo caratteri isolati se il Runtime identifica una sola variante. Anche i caratteri non verificati potrebbero essere disponibili.
  - `tex_environment` — Chiedi all’amministratore di verificare i pacchetti TeX e il supporto linguistico, poi riprova.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Solo amministratori (`render:fonts:write` + `render:fonts:share`)
  - Esporta un pacchetto di font — `fonts export pack.bin <id> [ids...]`
  - Importa un pacchetto di font — `fonts import pack.bin`
  - Controlla archivio dei font — `fonts diagnose` → `plan`
  - Rimuovi caricamenti scaduti — `fonts diagnose --repair <plan>`

Verifica che la licenza consenta uso sul server, incorporamento e condivisione. Carica un file alla volta senza archivio.

Usa LuaLaTeX per i font variabili. I font a colori non sono supportati. `fonts show <id>` → `engines`.

## Registro di controllo {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` elenca gli errori, inclusi i rifiuti e i timeout. JSON conserva ogni evento e aggiunge `outcome`.

Con una chiave del proprietario che consente di leggere il registro di controllo e lo stato del sistema, il testo può indicare che la quantità di dati è aumentata durante un backup non riuscito.
