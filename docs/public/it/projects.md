---
slug: projects
category: Progetti
title: Preparare i file TeX e ZIP
description: Scegli i file da inviare, controlla i limiti e configura modelli e bibliografie per ciascun motore.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "40f0b42b32b6"
translatedFrom: "e33ba17897df"
---

## Struttura del progetto {#構成}

- **Documento con un solo file.** Carica direttamente il `.tex` nell’applicazione web o esegui `n624-latex main.tex` con la CLI.
- **Documento con immagini, bibliografia o più file sorgente.** Mantieni i percorsi relativi. Nell’applicazione web seleziona i file insieme o un’intera cartella. Puoi anche raccogliere tutto in **un unico ZIP**. Nella CLI puoi indicare direttamente una cartella.
- **Creare lo ZIP.** Seleziona il contenuto della cartella, per esempio `main.tex` e `images/`, e comprimilo. Se includi la cartella superiore, al momento della conversione dovrai indicare un percorso di ingresso come `project/main.tex`.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Punto di ingresso e percorsi relativi**
Il documento principale predefinito è `main.tex` nella radice del progetto. Anche se scegli un `.tex` in una sottocartella, come `docs/main.tex`, **la directory di lavoro della compilazione resta la radice del progetto**. Per includere da `docs/main.tex` il file `body.tex` della stessa cartella, scrivi `\input{docs/body.tex}`. Se scrivi `\input{body.tex}`, il compilatore cerca `body.tex` nella radice.

## Esempio minimo in giapponese {#日本語の最小例}

Il motore predefinito è **LuaLaTeX**. Per provare un documento in giapponese, salva il testo seguente come `main.tex` in UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Cerca i pacchetti e i caratteri disponibili nell’[ambiente di rendering](/app/environment/). L’elenco viene generato dal contenitore del server durante il deployment ed è usato anche per le ricerche di Remote MCP. Se manca un pacchetto, invia all’amministratore il messaggio pertinente di `compile.log`.

- **Pacchetti e classi** — `\documentclass{article}`, `\usepackage{tikz}`
- **Caratteri** — `Harano Aji`

## Modelli e bibliografie per motore {#エンジン別のテンプレートと書誌}

Inizia con `main.tex` in UTF-8. Per un documento vuoto, l’editor offre i modelli `article` e `report`. Se scegli pLaTeX o upLaTeX, offre anche il modello giapponese `jsarticle`. La classe LuaLaTeX `ltjsarticle` mostrata sopra richiede un ambiente con la raccolta giapponese.

| Motore | Esempio di classe del documento | Esempio di configurazione dei font | Bibliografia BibTeX tradizionale | Bibliografia Biber con `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` o `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Mappe dei font dell’ambiente di esecuzione giapponese | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Mappe dei font dell’ambiente di esecuzione giapponese | pBibTeX, `jplain` | Biber |

pLaTeX e upLaTeX richiedono la raccolta giapponese. `fontspec` funziona con LuaLaTeX e XeLaTeX. Gli esempi della tabella vengono verificati in UTF-8. Per modificare nell’editor file in Shift_JIS o EUC-JP, consulta [come preparare una copia in UTF-8](/it/docs/web/#ブラウザーで文書を編集する).

È il documento a stabilire come elaborare la bibliografia. Una bibliografia tradizionale usa `\bibliographystyle{plain}` (`jplain` negli esempi giapponesi) e `\bibliography{references}`. Per Biber, inserisci `\usepackage[backend=biber]{biblatex}` e `\addbibresource{references.bib}` nel preambolo e `\printbibliography` nel testo. In entrambi i casi servono `\cite{sample}` e un file `.bib` con la voce corrispondente. Le combinazioni della tabella sono gli esempi rappresentativi per i quali la CI dell’immagine del renderer verifica la risoluzione delle citazioni e della bibliografia.

## Progetti e revisioni salvati {#保存projectと改訂}

Prima di ripetere la conversione, controlla nel menu della revisione i nomi dei file, le versioni e gli ID dei font salvati. Espandi i font aggiuntivi nella cronologia delle conversioni o nel controllo dei font. Se la stessa registrazione è accessibile, vedrai anche famiglia e stile. Le versioni non verificate non vengono sostituite con quelle attuali.

I documenti convertiti nell’applicazione web (`/app/`) vengono salvati nei progetti.

- **Registrazione automatica delle revisioni.** Ogni nuova combinazione di contenuto, documento principale, motore e formati di output viene salvata come revisione del progetto. Le revisioni precedenti restano nella cronologia. Anche la modifica dei caratteri selezionati o del profilo di creazione genera una nuova revisione.
- **Convertire una revisione precedente.** Fai clic su **Converti di nuovo** per usare il documento e il motore salvati. Se cambi il formato di output in questa fase, il risultato viene aggiunto alla cronologia delle conversioni della stessa revisione.
- **Condivisione ed eliminazione.** Applicazione web, CLI, API HTTP e MCP condividono progetti e revisioni dell’utente. Eliminare un progetto ne nasconde la registrazione. Gli input e gli output esistenti vengono rimossi secondo i tempi di conservazione. Per un’eliminazione completa e immediata contatta l’amministratore. Gli input referenziati da revisioni attive concorrono alla quota dell’utente. Consulta [Condivisione e conservazione](/it/docs/reference/#保存プロジェクトの共有-保持). Dopo l’eliminazione non potrai scaricare gli ZIP dei sorgenti delle versioni. Salva prima quelli che ti servono.

Dal menu della revisione (…) consulta le conversioni e scegli la versione finale. Eliminando il progetto perdi la bozza. Lo ZIP dell’ultima revisione esclude le modifiche non salvate.

**[Spazio e pulizia revisioni](/app/storage/)**

Se serve spazio, scegli un progetto e rimuovi le vecchie revisioni. Le revisioni spariscono subito e per sempre. Lo spazio si libera dopo la scadenza e la fine della protezione dei backup.

### Cambia la conservazione dei risultati {#project-output-retention}

**Elimina risultati non protetti** — Conferma entro 15 minuti. Solo i risultati contrassegnati per l’eliminazione in questa pagina diventano subito inaccessibili. La pulizia può liberare spazio in seguito. Ogni pagina indica entro quando puoi applicare le modifiche. La scadenza di conservazione di ogni risultato è indicata separatamente.

**Pagina successiva senza eliminare** lascia invariata questa pagina. Il pulsante di eliminazione mostra quanti risultati verranno eliminati solo da questa pagina. Dopo la conferma, verifica quanti ne sono stati eliminati. Se c’è un’altra pagina, scegli **Esamina i candidati rimanenti**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` imposta la durata per i nuovi lavori. `inherit` ripristina il valore predefinito attuale. Con `target`, controlla `plan.job` prima di modificare un lavoro. Ridurre la durata può farlo scadere subito.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

La modalità vale per i nuovi lavori. I risultati protetti restano fino alla rimozione della protezione. La versione finale resta in ogni modalità. Un errore o un successo parziale non sostituisce l’ultimo successo. Solo i risultati conservati entrano nel backup. Log e anteprime scadono separatamente.

- `timed` — A tempo
- `final` — Solo versione finale (predefinita)
- `latest` — Tra i lavori riusciti con la stessa regola si conserva l’ultimo accettato. Un lavoro precedente che termina dopo mantiene la scadenza originale. `immediate=true` — Al successo di un lavoro più recente, il risultato precedente viene messo in coda per l’eliminazione, salvo se è la versione finale o ha una revisione PDF.
- `all` — Tutti i successi
- `individual` — Applica `individual` prima di usare `pin`. Puoi usare `release` in qualsiasi modalità.

Se l’amministratore blocca le nuove conservazioni a lungo termine, la modalità attuale resta visibile. Puoi passare a `timed` o `final` e revocare le conservazioni esistenti.

Se il server o l’account vieta la conservazione senza scadenza, i risultati dei nuovi progetti scadono indipendentemente dall’opzione predefinita. I risultati già salvati senza scadenza restano tali.

Controlla e spiega gli effetti. Ripeti con `planHash` solo dopo la conferma. La rimozione della protezione può causare la scadenza immediata. `release-all` rimuove tutte le protezioni aggiuntive. La versione finale resta protetta.

`{"change":"release-all"}` — Prima di eliminare il progetto, controlla i totali di tutte le pagine in `plan.releaseAll`. Vedrai i lavori (`count`), i byte (`bytes`) e i lavori che scadono subito (`expireNow`). La modalità resta invariata. Se la selezione cambia, ripeti l’anteprima.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Versione finale di un progetto {#project-final-version}

Il proprietario può contrassegnare come versione finale un lavoro concluso di una specifica revisione salvata, purché il PDF pubblicato non sia scaduto. Il PDF e gli SVG pubblicati restano disponibili senza scadenza finché il lavoro è selezionato. Le protezioni separate restano attive se cambi la versione finale. Rimuovi entrambe prima di eliminare un processo o un progetto o di riprovare a generare gli SVG.

Nella pagina web del progetto, scegli **Imposta come versione finale** nella cronologia delle conversioni o **Rimuovi versione finale** per rimuovere la selezione. Senza altre protezioni torna in vigore la scadenza originale. I file scaduti possono essere eliminati subito. In MCP, leggi la selezione con `get_project_final_version` e modificala con `update_project_final_version`. Le modifiche tramite Remote MCP diretto e MCP pubblico richiedono `mcp:delete`. Un client IA deve spiegare l’effetto e ottenere la tua conferma prima di sostituire o rimuovere la selezione.

Leggi `selectionRevision` con [`projects final`](/it/docs/cli/#project-final-version). Passa il valore a `projects mark-final` per cambiare la selezione o a [`projects unmark-final`](/it/docs/cli/#project-final-version) per rimuoverla. Puoi omettere il token quando contrassegni un lavoro solo se la selezione non è mai cambiata.

Il proprietario può anche usare `GET` e `PATCH` su `/api/v1/projects/{projectId}/final-version` con una chiave API oppure su `/app/api/v1/projects/{id}/final-version` con una sessione del browser. La chiave API richiede l’ambito `render:project:state:read` per la lettura e `render:project:state:write` per le modifiche. Per i PATCH eseguiti con una sessione del browser, l’app Web richiede la propria origine nell’header `Origin` e il token CSRF nell’header `X-CSRF-Token`. In PATCH invia il valore letto come `expectedSelectionRevision` (`null` se la selezione non è mai cambiata) e un `target` con `revisionId` e `jobId`. Per rimuovere la selezione usa `target: null`. Se ricevi `409 FINAL_VERSION_CHANGED`, rileggi la selezione.

### Accesso ai processi dei progetti condivisi {#共有-project-の-job-アクセス}

La tabella riguarda i processi ordinari associati a una revisione salvata. Il proprietario del progetto vede nella cronologia i processi creati tramite tutte e quattro le modalità di accesso. Nella cronologia di MCP e HTTP, `detailAccess: "different_connection"` indica che i dettagli del processo non sono accessibili dalla connessione corrente. I processi e i progetti di altri utenti non sono accessibili. Anche una voce contrassegnata come `available` richiede il permesso previsto per l’operazione e uno stato del processo compatibile.

| Modalità di accesso | Cronologia della revisione                            | Stato del processo                                                                                               | File di output               | Operazioni sui processi esistenti                                                                                                                                                                |
| ------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web                 | Proprietario del progetto che ha effettuato l’accesso | Tutti i processi dell’utente                                                                                     | Tutti i processi dell’utente | L’utente può annullare o eliminare i propri processi. Un nuovo tentativo richiede la credenziale di rendering attiva del processo, compresa l’identità interna di Remote MCP quando applicabile. |
| Remote MCP          | `mcp:read`                                            | `mcp:read` e l’account di servizio Remote MCP dedicato all’utente                                                | Stessi requisiti dello stato | Stesso account di servizio con `mcp:cancel` per annullare, `mcp:delete` per eliminare o `mcp:render` per riprovare.                                                                              |
| Local MCP           | `render:read:own`                                     | Token del processo rinnovato con una chiave della stessa catena di rotazione della chiave originale del processo | Stessi requisiti dello stato | Stessa catena di rotazione. Annullamento ed eliminazione richiedono un token rinnovato, un nuovo tentativo richiede `render:create`.                                                             |
| API HTTP            | `render:read:own`                                     | Token valido per quel processo                                                                                   | Stessi requisiti dello stato | Annullamento ed eliminazione richiedono un token valido. Un nuovo tentativo richiede `render:create` e una chiave della stessa catena di rotazione della chiave originale del processo.          |

Per annullare o eliminare con un ticket rinnovato, la chiave richiede anche `render:create`.

Il rinnovo del token tramite HTTP richiede `render:read:own` e una chiave della stessa catena di rotazione della chiave originale del processo. Alla creazione del processo si può emettere un token con `render:create`. Con una normale rotazione della chiave API dopo l’introduzione del tracciamento delle rotazioni, la chiave sostitutiva attiva eredita l’accesso entro i limiti dei propri permessi. La vecchia chiave e i suoi token smettono di funzionare. Le chiavi emesse in modo indipendente per lo stesso account di servizio possono consultare la cronologia condivisa con il permesso di lettura e creare nuovi processi da revisioni condivise con il permesso di creazione. Le operazioni sui processi esistenti restano riservate alla catena di rotazione originale. La sola revoca non trasferisce l’accesso. Nemmeno le rotazioni precedenti all’introduzione del tracciamento trasferiscono permessi.

Continuano ad applicarsi lo stato del processo e i tempi di conservazione dei file di output. Le anteprime delle bozze seguono regole di lettura separate.

### Modificare nel browser {#ブラウザーで編集する}

Apri un progetto salvato e scegli **Modifica TeX**. Le modifiche vengono salvate nella bozza. Quando interrompi la digitazione, inizia la compilazione e, se riesce, il PDF si aggiorna. Se l’anteprima fallisce, puoi consultare l’ultimo PDF disponibile e la versione della bozza a cui corrisponde.

I progetti nuovi si aprono con un `main.tex` vuoto. Finché il documento principale resta vuoto, puoi iniziare da un modello. Per riprendere una versione salvata, scegli **Modifica da questa revisione**. Se hai già una bozza, conferma prima di sostituirla.

Per compilare solo su richiesta, disattiva **Compilazione automatica** e fai clic su **Compila**. Scegli **⋯** → **Salva una versione** → **Risultati della versione salvata** e fai clic su **Salva una versione** per conservare la bozza e le impostazioni. Se ti occorrono gli SVG, apri la revisione salvata e fai clic su **Converti di nuovo**.
L’editor mostra lo stato di compilazione e l’anteprima mentre lavori.

## File esclusi dal caricamento {#送信から除外されるもの}

- **Esclusioni automatiche.** La CLI ignora `.git`, `node_modules`, `.n624-latex.json`, `.render` e i file ausiliari di LaTeX come `.aux`. I collegamenti simbolici vengono rifiutati.
- **File non supportati.** Se una cartella da inviare contiene estensioni non supportate, la CLI mostra il percorso e si ferma. Per tenere un file come `README.md` nel progetto ed escluderlo dal caricamento, aggiungi al file `.latexrenderignore` nella radice una riga con `README.md`. Il server applica allo ZIP le stesse regole sulle estensioni.
- **Estensioni ammesse** (senza distinzione fra maiuscole e minuscole)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  I file `.bst` sono stili bibliografici BibTeX e possono trovarsi in sottocartelle. Se uno stile personalizzato ha un’estensione non elencata, consulta l’amministratore prima di cambiarla.

## Limiti {#制限}

- **Numero di file.** Al massimo 500.
- Usa fino a 10 componenti per percorso, file incluso. Ogni nome può avere al massimo 200 caratteri e 255 byte UTF-8. Rinomina i percorsi che differiscono solo per maiuscole o normalizzazione Unicode.
- **Dimensioni predefinite.** 20 MiB per lo ZIP, 100 MiB in totale dopo l’estrazione e 20 MiB per file.
- **Punto di ingresso.** Percorso relativo a un file `.tex` nei sorgenti. Il valore predefinito è `main.tex` nella radice.
- **Sicurezza.** Sono disattivati l’accesso alla shell da TeX (incluso `\write18`), l’esecuzione di comandi esterni e le connessioni alla rete esterna. Le funzioni che avviano programmi esterni non sono disponibili.
- **Risorse.** L’amministratore definisce limiti di tempo, spazio per utente e conservazione degli output.
