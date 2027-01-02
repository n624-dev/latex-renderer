---
slug: ai-connections
category: IA e MCP
title: Connessioni ai servizi di IA (Il tuo server)
description: Collega ChatGPT o Claude al tuo Renderer e gestisci gli accessi.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "3a53bc093576"
translatedFrom: "dfd0754ec736"
---

Usa questa guida per connetterti al tuo server tramite il gateway pubblico. [Connessioni ai servizi di IA (Questo sito)](/it/docs/mcp/)

Il gateway ospitato inoltra le richieste. Per elaborare i documenti serve un account su un’installazione autonoma di LaTeX Renderer con le connessioni ai servizi di IA abilitate. Il tuo Renderer conserva documenti, lavori e risultati.

## Aggiungere l’app {#アプリを追加する}

L’amministratore deve attivare una sola volta il relay HTTPS o l’agente.

### Aggiungere dalla directory di Claude {#claude-のディレクトリから追加する}

1. Apri [LaTeX Renderer nella directory di Claude](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) e aggiungilo. È inclusa una skill che spiega a Claude come usarlo.
2. Collega il connettore incluso. Quando si apre la pagina del gateway, continua con [Scegliere come raggiungere Renderer](#renderer-への接続方式を選ぶ).

### Registrare manualmente {#手動で登録する}

Per ChatGPT, o se non puoi usare la directory di Claude, registra l’URL del gateway pubblico. Per HTTPS inserisci poi l’indirizzo del tuo server nella pagina del gateway.

| Campo | ChatGPT | Claude |
| --- | --- | --- |
| Primo passo | Nelle impostazioni delle app sul Web, attiva la modalità sviluppatore e crea un’app. | Nella sezione dei plugin, apri il menu per aggiungerne uno e scegli un connettore personalizzato. |
| Nome | Un nome che non hai ancora usato | Un nome a scelta |
| URL del server MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Autenticazione | OAuth | OAuth (rilevamento automatico) |
| ID e segreto del client | Lascia vuoti entrambi i campi | — |
| Client OAuth | — | `Claude's OAuth client (CIMD)` |
| Intestazioni aggiuntive | — | Nessuna |

L’integrazione non è ancora presente nella directory di ChatGPT. Controlla il piano e le impostazioni dell’area di lavoro.

## Scegliere come raggiungere Renderer {#renderer-への接続方式を選ぶ}

Verifica chi richiede l’accesso e dove tornerà il browser. Se i domini coincidono, il dominio compare una sola volta. Non basarti solo su **Nome dichiarato dall’app (non verificato)**. Scegli **Annulla** se non ti aspettavi la richiesta o il ritorno a un’app locale.

### HTTPS {#https}

Se l’amministratore ha configurato il relay HTTPS pubblico sulla porta 443, in **Indirizzo del tuo LaTeX Renderer** inserisci un nome come `latex.example.com` o incolla l’indirizzo della pagina dal browser. Scegli **Continua**, accedi a Renderer. Prima di autorizzare, verifica l’account in alto a destra.

### Agente {#エージェント}

Verifica di poter accedere a Renderer, ad esempio dalla rete locale o tramite VPN.

1. Per un server privato, l’amministratore deve registrare e avviare un agente che si collega al gateway. Scegli **Ottieni un codice di connessione**.
2. Accedi a Renderer e apri **Connessioni ai servizi di IA** nel menu del tuo account. Se la voce manca, aggiungi `/oauth/relay` alla fine dell’indirizzo del server e apri la pagina. Inserisci le otto cifre in **Codice di connessione** e scegli **Continua**. Per impostazione predefinita hai cinque minuti per autorizzare l’accesso dall’apertura della pagina di consenso. Poi il codice scade.
3. Verifica app e permessi. Scegli **Consenti accesso** e torna al browser iniziale per selezionare **Controlla l’approvazione**.

### Autorizzazioni {#権限}

I permessi predefiniti sono `mcp:read` e `mcp:render`.

- **Visualizzare documenti e risultati** (`mcp:read`) — L’app può anche consultare i registri e le impostazioni e scaricare file.
- **Creare, modificare e convertire documenti** (`mcp:render`) — L’app può anche aggiungere e rimuovere file dal documento.
- **Consenti di interrompere le conversioni** (`mcp:cancel`) — Può interrompere le conversioni in coda e in corso.
- **Consenti di eliminare progetti e risultati delle conversioni** (`mcp:delete`) — Può anche eliminare revisioni, cambiare il periodo di conservazione dei risultati e scegliere la versione finale.
- **Consenti di scaricare e registrare font personali** (`mcp:fonts:prepare`) — L’app può solo scaricare e registrare i tuoi font personali. Se non selezioni questa opzione, i relativi strumenti non appariranno nell’elenco. Disattivata per impostazione predefinita. Questa versione salva solo la tua scelta. Non scarica né registra font. [Modifiche ai permessi da v1.12.2 Stable](/it/docs/updates/#permission-changes)

In Renderer puoi autorizzare separatamente l’annullamento dei processi e l’eliminazione di progetti salvati e risultati. Entrambe le opzioni sono disattivate inizialmente. Per eliminare serve il permesso di lettura o rendering, che puoi concedere nello stesso momento. Riconnettiti per aggiungere permessi. Sono elencati solo gli strumenti consentiti. Se l’elenco è vecchio, aggiornalo nell’app.

Con le versioni precedenti di Renderer via HTTPS, il gateway mostra la casella di annullamento non selezionata solo se l’app lo richiede. Per eliminare servono una richiesta esplicita e un permesso di lettura o rendering già concesso.

Se ti viene chiesto di scegliere un permesso, torna indietro e selezionane uno. Se usi un codice con un agente meno recente, Renderer mostra la casella di annullamento solo se l’app lo richiede. La casella è deselezionata. Non puoi autorizzare l’eliminazione in questo modo.

Sul gateway verifica **Server**, **Account** e **Autorizzazioni**. Se manca l’indirizzo o il nome dell’account, espandi la voce per vedere l’identificativo. Se tutto corrisponde, scegli **Consenti la connessione**.

**Primo messaggio per verificare la connessione**

> Posso usare LuaLaTeX e TikZ su questo server? Verifica prima di compilare qualsiasi cosa.

## Allegati e download {#添付とダウンロード}

**ChatGPT** richiede l’importazione tramite URL dei file. Con HTTPS è Renderer a recuperare gli allegati. Con l’agente se ne occupa il gateway.

Allega un archivio ZIP TeX, da 2 a 100 file singoli o un PDF da esaminare (massimo 20 MiB). Il PDF e il rapporto restano accessibili per un’ora dall’accettazione.

[Recuperare il risultato dell’importazione di un allegato](/it/docs/mcp/#添付の取り込み結果を確認する) / [Esaminare un PDF allegato in ChatGPT](/it/docs/mcp/#chatgptに添付したpdfを検査する)

I trasferimenti nativi di **Claude** richiedono la pubblicazione nel catalogo, l’approvazione dell’host e un account idoneo. Un connettore personalizzato da solo non basta. Attiva il trasferimento di file in Claude. I caricamenti nativi sono disattivati per impostazione predefinita e richiedono un profilo abilitato dal gateway con `mcp:render`.

Se abilitato, Claude accetta per invio uno ZIP, da 1 a 10 file non vuoti o un PDF da esaminare e offre fino a dieci download per risposta.

Se non puoi allegare file, carica uno ZIP [nell’app web di Renderer](/it/docs/web/) o [invialo a blocchi](/it/docs/mcp/#chunked-upload).

Per impostazione predefinita Renderer accetta 20 MiB per ZIP e 100 MiB totali dopo l’estrazione di un massimo di 500 file.

La configurazione di esempio consente 20 MiB totali per importazione tramite agente e 200 MiB per download. Valgono anche i limiti del client e del server. Apri i link protetti a PDF o ZIP nel browser usato per l’autorizzazione e non condividerli. Alla scadenza (dieci minuti per impostazione predefinita), chiedi un nuovo link. Per file grandi usa l’interfaccia web di Renderer.

## Gestire le connessioni {#接続を管理する}

Apri [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) nel browser dell’autorizzazione. Alla scadenza (al massimo 30 giorni), riconnettiti dall’app.

- **Disconnetti** — Interrompe questo accesso e conserva i documenti. Poi usa **Dimentica la connessione** per eliminare la voce.
- **Cambia metodo di connessione** — Conferma l’altro metodo sulla stessa installazione con lo stesso account. Non puoi ampliare i permessi né prolungare l’accesso.
- **Accedi di nuovo** — Se richiesto per HTTPS, autorizza gli stessi permessi con l’account originale e scegli **Conferma l’accesso**.

Il gateway conserva dati di connessione, identificativi degli account, nomi visualizzati se forniti da Renderer, autorizzazioni e credenziali HTTPS cifrate. La chiave privata dell’agente rimane sul tuo server. Il gateway inoltra sorgenti, allegati e risultati senza salvarli in modo permanente. Consulta anche l’informativa del servizio di IA.

## Risolvere i problemi {#接続できないとき}

- Se dopo l’accesso tramite HTTPS si aprono contemporaneamente due pagine di conferma identiche, conferma la connessione su una sola pagina.
- **Impossibile verificare la connessione a Renderer** — Controlla l’URL HTTPS pubblico, la versione di Renderer e le impostazioni del relay, poi riprova.
- `agent_upgrade_required` / `renderer_upgrade_required` — Chiedi all’amministratore di aggiornare l’agente e Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — L’importazione è disattivata. Chiedi all’amministratore di attivarla. [Allegati di ChatGPT](/it/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Verifica che l’origine del file sia consentita. [Allegati di ChatGPT](/it/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Se un link scade, verifica se i file sono già stati importati prima di allegarli di nuovo. [Recuperare il risultato dell’importazione di un allegato](/it/docs/mcp/#添付の取り込み結果を確認する)
- In caso di `gateway_busy`, attendi `retryAfterSeconds` secondi. Se manca la risposta, controlla il risultato prima di ripetere una scrittura.
- `SVG_NOT_RETRYABLE` — Riprova a generare l’SVG solo se il PDF è riuscito e l’SVG è fallito.
- `RETENTION_CONFLICT` — Controlla modalità di conservazione e protezioni attive. Puoi fissare solo risultati non protetti in modalità individuale e rimuovere solo protezioni esistenti. Modifica la scadenza solo per risultati disponibili, non protetti e non più in uso.
- Per `invalid_client`, controlla l’indirizzo e registra nuovamente l’app.
- Se il codice non è valido, ricomincia. Se compare **Offline**, fai controllare l’agente.
- Con **In manutenzione** o `429`, attendi. Dopo un’interruzione, verifica il lavoro prima di inviarlo di nuovo.

## Amministrazione del server {#管理者向けの操作}

- [Collegare Renderer al gateway pubblico](/it/docs/self-hosting/#ai-relay)
- [Allegati di ChatGPT](/it/docs/self-hosting/#chatgpt-attachments)
- [Gestire un gateway pubblico proprio](/it/docs/self-hosting/#public-mcp-gateway)
