---
slug: web
category: Applicazione web
title: Convertire documenti nel browser
description: Crea un PDF da un file TeX o ZIP e consulta i risultati delle conversioni precedenti.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "b8ec9b7d924e"
translatedFrom: "7088d0fc72bc"
---

## Creare un PDF nel browser {#ブラウザでpdfへ変換}

**Arresto di emergenza** — Le nuove richieste, le visualizzazioni e i download sono bloccati. I trasferimenti si interrompono. I lavori in corso tornano in coda finché un amministratore non riattiva il servizio. Anche dopo un breve arresto, le anteprime, le verifiche dei PDF e i test dei documenti tornano in coda.

1. Apri l’[applicazione web](/app/) e accedi con il metodo indicato dall’amministratore.
2. Seleziona i file o trascinali sulla pagina.
   - Per un documento costituito da un solo file, seleziona direttamente il `.tex`.
   - Se comprende immagini, bibliografie o più file `.tex` (per esempio tramite `\input`), seleziona tutti i file insieme oppure scegli la cartella in **Cartella del progetto**. Puoi anche trascinarli sulla pagina o usare un unico `.zip`. Consulta i [file supportati e la struttura dello ZIP](/it/docs/projects/).
   - Se selezioni solo file `.tex`, scegli se convertire ognuno come documento autonomo o tutti insieme come un unico documento. La conversione insieme è preselezionata quando tra i file c’è `main.tex`.
   - I file nascosti e i tipi non supportati di una cartella non vengono inviati. La pagina li elenca prima della conversione.
3. Un `main.tex` al primo livello è il documento principale (il punto di ingresso). Se manca e ci sono più file `.tex`, scegli il documento principale.
   - Prima del caricamento, il browser verifica se mancano file. Per ciascuno indica il file e la riga che lo richiamano. Scegli **Aggiungi file** per inserirlo nel percorso previsto oppure procedi con la conversione. Il controllo può ignorare i nomi generati con macro.
4. Fai clic su **Converti in PDF**. Al termine, la pagina dei risultati mostra il PDF e le anteprime delle pagine.

Scegli una cartella o uno ZIP e premi **Carica senza convertire** per salvare una Source temporanea senza creare progetti o lavori. Puoi filtrare la cronologia per stato.

Il limite di tre processi include quelli con stato sconosciuto. Se ci sono documenti in attesa, scegli **Invia di nuovo** al ripristino della connessione. Il browser riprende a controllare i processi accettati.

Se converti più documenti separatamente sul telefono, apri **Altre azioni** nella riga della conversione non riuscita e seleziona **Scegli file corretti**.

Per usare un motore diverso da LuaLaTeX, selezionalo in **Destinazione e opzioni di output → Motore**. L’[ambiente di rendering](/app/environment/) mostra i motori disponibili e le verifiche di PDF e SVG. pLaTeX e upLaTeX richiedono la collezione giapponese sul server.

**Verifica font** Apri il sorgente caricato o il menu di una revisione salvata. La verifica usa il motore e i font selezionati. Non scarica né sostituisce font. Salva le modifiche in una nuova revisione. **Testo di esempio (facoltativo)** Usa al massimo 32 caratteri. Alcuni, come le emoji, contano doppio. La sola registrazione non conferma il caricamento, la composizione dei glifi o l’incorporamento nel PDF. Controlla il log e il PDF.

**[Caratteri](/app/fonts/)** Controlla lo spazio usato. Seleziona un nome per vedere gli stili, la data di aggiunta e la licenza. Prima di condividere, verifica le restrizioni di incorporamento di ogni stile.

Nella [gestione dei caratteri](/admin/fonts/), espandi una riga degli aggiornamenti automatici per vedere la cronologia di un carattere condiviso che hai aggiunto. Le altre cronologie sono sotto l’elenco. I caratteri degli utenti ordinari sono esclusi dagli aggiornamenti settimanali.

**Se l’eliminazione è stata rinviata** Il server ha conservato la vecchia versione. Prima di riprovare, controllerà se è sicuro eliminarla.

Scegli un’origine consentita. Cerca per nome in Google Fonts e Fontsource. Per Fontsource scegli un sottoinsieme. Si usa la versione più recente in WOFF2. Per GitHub Releases inserisci `owner/repository` e scegli un file. È preselezionata la versione stabile più recente. Il caricamento di file ha un’autorizzazione separata.

Tutti gli stili e le famiglie collegate vengono aggiunti insieme. Scegli i font nelle opzioni di conversione o al salvataggio di una revisione nell’editor. Serve LuaLaTeX o XeLaTeX. I font variabili richiedono LuaLaTeX. Scegli fino a 16 gruppi. Il limite complessivo per tutti gli stili è di 64 file e 64 MiB. Salva la revisione per usare i font nella prossima anteprima. I lavori esistenti mantengono questa versione. Disattivarla blocca le nuove conversioni. Non si può eliminare se un lavoro o una revisione la usa. Dopo aver eliminato un progetto, le sue revisioni non impediscono più di eliminare il font.

Prima di ripetere la conversione, controlla i nomi dei file e le versioni dei caratteri fissati nel risultato o nel menu della cronologia. Il PDF originale resta invariato. Le versioni correnti non sostituiscono quelle non verificabili. I dettagli della conversione mostrano anche la famiglia e lo stile del carattere, se disponibili. Per i caratteri usati nel PDF, consulta i dettagli di produzione.

I font caricati sono privati. Solo gli amministratori possono condividere i propri font. Gli altri utenti possono leggere l’originale tramite TeX. Condividi solo se la ridistribuzione è consentita.

Controlla le condizioni di ogni file prima di condividerlo. Un divieto visualizzato non blocca l’azione. Spetta all’amministratore stabilire se la condivisione è consentita.

## Modificare un documento nel browser {#ブラウザーで文書を編集する}

1. Apri un documento in [Progetti](/app/projects/) e seleziona **Modifica TeX**. Un progetto nuovo contiene un `main.tex` vuoto. Puoi anche scegliere un modello.
2. Le modifiche vengono salvate automaticamente nella bozza. Usa **Allega un file** per aggiungere immagini o bibliografie.
3. Attiva **Compilazione automatica** per aggiornare il PDF quando fai una pausa nella digitazione. Per aggiornarlo subito, fai clic su **Compila**.
4. Fai clic su **Salva una versione** per conservare i sorgenti nella cronologia. Con **Modifica da questa revisione** puoi riprendere una versione salvata. Se esiste già una bozza, viene chiesta conferma prima di sostituirla.

Usa **⋯** nel riquadro del codice per aggiungere file. Il menu **⋯** accanto al pulsante di compilazione consente di salvare una revisione e aprire le impostazioni. Il menu del PDF offre zoom e PNG.

Se la compilazione fallisce, la bozza e l’ultimo PDF valido vengono conservati. Seleziona un errore con nome file e numero di riga per passare a quella riga. Sul cellulare puoi alternare **Codice**, **PDF** e **Errori**. Se il PDF tarda ad apparire, usa **PNG (anteprima leggera)**.

Le anteprime temporanee sono disponibili solo nell’editor. Per conservare un PDF, scaricalo con **Salva PDF**.

L’editor usa UTF-8. Apri i file Shift_JIS o EUC-JP in un editor di testo con la codifica originale, verifica che si leggano correttamente e salva una copia in UTF-8. Allega la copia con lo stesso nome e conferma la sostituzione.

## Ottenere formule e diagrammi TikZ in SVG {#数式や-tikz-を-svg-で取得する}

1. Prima della conversione, apri **Destinazione e opzioni di output** e seleziona **Esporta anche formule e TikZ in SVG**.
2. Puoi scaricare il PDF appena è pronto.
3. **Successo parziale** indica che il PDF è pronto ma l’estrazione SVG non è riuscita. Salva prima il PDF e, se necessario, fai clic su **Riprova solo SVG**.

All’inizio viene generata solo l’anteprima PNG della prima pagina. Le altre vengono generate quando le apri. Il PDF completato può essere scaricato mentre le anteprime sono in preparazione. Consulta [Ottenere PDF, PNG e SVG](/it/docs/outputs/).

## Aprire documenti e risultati precedenti {#以前の文書や結果を開く}

Gli orari seguono il fuso orario del browser. Se cambia l’ora, confronta il simbolo ① o ② accanto all’orario con i valori sotto il titolo.

- La **[Cronologia](/app/history/)** mostra l’avanzamento e i file prodotti. Puoi riaprire la stessa pagina dei risultati dopo aver chiuso il browser.
- In **[Progetti](/app/projects/)** trovi documenti e revisioni salvati. Per convertire sorgenti precedenti, apri la revisione e fai clic su **Converti di nuovo**.
- Apri [Spazio](/app/storage/) nel menu dell’account. I risultati più grandi appaiono per primi. Puoi anche mostrare prima i più recenti o i più vecchi e poi scegliere quali eliminare. Salva prima gli input senza progetto.
- Nell’**[Ambiente di rendering](/app/environment/)** puoi cercare i pacchetti LaTeX e i caratteri disponibili sul server. Se compare un avviso sull’inventario, i risultati provengono da un elenco non verificato. La ricerca dei pacchetti può includere anche nomi di distribuzioni e file ausiliari.

La cronologia si aggiorna automaticamente. PDF, anteprima e registro possono scadere separatamente. Le conversioni scadute restano fino alla scadenza della voce. Quelle eliminate spariscono. In caso di errore leggi il messaggio originale. Per le revisioni salvate, il link al file e alla riga apre l’editor.

Apri una conversione nella cronologia. I dettagli indicano i tempi delle fasi e segnalano file e caratteri dichiarati dal documento. Il JSON contiene tutte le voci. Confronta due PDF dello stesso progetto. Metadati, testo estratto e immagini delle pagine sono verificati separatamente. I dati non verificati non contano come corrispondenze. Apri le pagine diverse in entrambe le anteprime.

I nomi, l’incorporamento e i sottoinsiemi dei font del PDF vengono confrontati separatamente dalle versioni registrate fissate per ogni processo. Non si avvia una nuova verifica. I dati mancanti o parziali vengono ignorati.

Il proprietario può vedere motivo e scadenza della conservazione nella conversione e nel progetto. Prima di salvare scegli **Verifica modifiche**. Confronta la scadenza attuale e quella nuova del risultato interessato. Se alcuni risultati scadono subito, ne viene indicato il numero.

Apri il progetto per le nuove conversioni o i dettagli di un singolo risultato non protetto. In **Conservazione (ore)** inserisci un numero intero entro il limite oppure scegli **Eredita durata**. Il risultato eredita la durata del progetto. La pagina di archiviazione impedisce di eliminare versioni finali e risultati conservati separatamente.

Dopo la scadenza del risultato, puoi riprovare dalla cronologia se i file originali e il processo sono ancora disponibili e hai ancora il permesso di eseguire la conversione.

## Scaricare una sorgente {#source-downloads}

**Spazio → File di input** — Cerca per parte del percorso, nome o ID del progetto o data di creazione (fuso orario del dispositivo). Puoi combinare i filtri. La ricerca include gli input collegati ai progetti scaricabili separatamente.

Ogni pagina indica quante sorgenti sono state escluse dalla ricerca per nome perché prive di un elenco di file.

Accedi come proprietario della sorgente. Apri i dettagli della sorgente dal risultato di un lavoro singolo oppure visita `/app/sources/<sourceId>/` se conosci l’ID. La pagina mostra la disponibilità e consente di scaricare lo ZIP originale o un singolo file finché la sorgente è idonea e conservata.

I dettagli della sorgente mostrano le tue conversioni di questa sorgente dalla più recente. La sorgente e i risultati hanno scadenze separate. Scegli una conversione per data e motore per aprirla o salvare il PDF, i file SVG o lo ZIP con sorgente e risultati, se disponibili. Le conversioni precedenti sono nella pagina successiva.

**Scarica sorgente e risultati in uno ZIP**, nel risultato di un lavoro singolo, riunisce il file `source.zip` originale e i risultati disponibili in un unico ZIP. Lo ZIP sorgente di una revisione salvata si scarica dalla pagina del progetto.

Per i progetti salvati, lo ZIP contiene il file `source.zip` della revisione usata per il processo.

## Informazioni pubbliche e private {#公開される情報}

- **Pagine con accesso.** Accedi all’applicazione web (`/app/`) per consultare i documenti e le conversioni nella cronologia o nei risultati. L’area di amministrazione (`/admin/`) è riservata ad amministratori e proprietari. Consulta [Sicurezza di account e documenti](/it/docs/security/).
- **Pagine pubbliche.** Se non riesci ad accedere, consulta lo [stato del servizio](/status/) o la [risoluzione dei problemi](/it/docs/troubleshooting/). Trovi la CLI in [Download](/downloads/) e le specifiche di integrazione nell’[API pubblica](/it/docs/api/).
