---
slug: ai-connections
category: IA e MCP
title: Connessioni ai servizi di IA (Il tuo server)
description: Collega ChatGPT o Claude al tuo Renderer e gestisci gli accessi.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "dd7fd7aba483"
translatedFrom: "73262aaff6c1"
---

Usa questa guida per connetterti al tuo server tramite il gateway pubblico. [Connessioni ai servizi di IA (Questo sito)](/it/docs/mcp/)

Il gateway ospitato inoltra le richieste. Per elaborare i documenti serve un account su un’installazione autonoma di LaTeX Renderer con le connessioni ai servizi di IA abilitate. Il tuo Renderer conserva documenti, lavori e risultati.

## Aggiungere l’app {#アプリを追加する}

L’amministratore deve attivare una sola volta il relay HTTPS o l’agente. L’URL di entrambe le tabelle è quello del **gateway pubblico**.

**ChatGPT** — Nelle impostazioni delle app sul Web, attiva la modalità sviluppatore e crea un’app.

| Campo | Valore |
| --- | --- |
| Nome | Un nome che non hai ancora usato |
| URL del server MCP | `https://latex-mcp.n624.jp/mcp` |
| Autenticazione | OAuth |
| ID e segreto del client | Lascia vuoti entrambi i campi |

**Claude** — Nella sezione dei plugin, apri il menu per aggiungerne uno e scegli un connettore personalizzato.

| Campo | Valore |
| --- | --- |
| URL del server | `https://latex-mcp.n624.jp/mcp` |
| Nome | Un nome a scelta |
| Metodo di accesso | OAuth (rilevamento automatico) |
| Client OAuth | `Claude's OAuth client (CIMD)` |
| Intestazioni aggiuntive | Nessuna |

L’integrazione non è ancora presente nei due cataloghi. Controlla il piano e le impostazioni dell’area di lavoro.

Per entrambe le app, il gateway chiede poi **l’indirizzo del tuo LaTeX Renderer**, ad esempio `latex.example.com`. Accedi con il tuo account LaTeX Renderer. Per un server privato usa un codice di connessione.

Verifica chi richiede l’accesso e dove tornerà il browser. Se i domini coincidono, il dominio compare una sola volta. Non basarti solo su **Nome dichiarato dall’app (non verificato)**. Scegli **Annulla** se non ti aspettavi la richiesta o il ritorno a un’app locale.

## Scegliere come raggiungere Renderer {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Se l’amministratore ha configurato il relay HTTPS pubblico sulla porta 443, in **Indirizzo del tuo LaTeX Renderer** inserisci un nome come `latex.example.com` o incolla l’indirizzo della pagina dal browser. Scegli **Continua**, accedi a Renderer e autorizza l’accesso.

### Agente {#エージェント}

Verifica di poter accedere a Renderer, ad esempio dalla rete locale o tramite VPN.

1. Per un server privato, l’amministratore deve registrare e avviare un agente che si collega al gateway. Scegli **Il mio server non è raggiungibile da Internet** → **Ottieni un codice di connessione**.
2. Accedi a Renderer e apri **Connessioni ai servizi di IA** nel menu del tuo account. Se la voce manca, aggiungi `/oauth/relay` alla fine dell’indirizzo del server e apri la pagina. Inserisci le otto cifre in **Codice di connessione** e scegli **Continua**. Per impostazione predefinita hai cinque minuti per autorizzare l’accesso dall’apertura della pagina di consenso. Poi il codice scade.
3. Verifica app e permessi. Scegli **Consenti accesso** e torna al browser iniziale per selezionare **Controlla l’approvazione**.

### Autorizzazioni {#権限}

I permessi predefiniti sono `mcp:read` e `mcp:render`. In Renderer puoi autorizzare separatamente l’annullamento dei processi e l’eliminazione di progetti salvati e risultati. Entrambe le opzioni sono disattivate inizialmente. Per eliminare serve il permesso di lettura o rendering, che puoi concedere nello stesso momento. Riconnettiti per aggiungere permessi. Sono elencati solo gli strumenti consentiti. Se l’elenco è vecchio, aggiornalo nell’app.

- **Visualizzare documenti e risultati** (`mcp:read`) — L’app può anche consultare i registri e le impostazioni e scaricare file.
- **Creare, modificare e convertire documenti** (`mcp:render`) — L’app può anche aggiungere e rimuovere file dal documento.
- **Consenti di interrompere le conversioni** (`mcp:cancel`) — Può interrompere le conversioni in coda e in corso.
- **Consenti di eliminare progetti e risultati delle conversioni** (`mcp:delete`) — Può anche eliminare revisioni, cambiare il periodo di conservazione dei risultati e scegliere la versione finale.

Con le versioni precedenti di Renderer via HTTPS, il gateway mostra la casella di annullamento non selezionata solo se l’app lo richiede. Per eliminare servono una richiesta esplicita e un permesso di lettura o rendering già concesso.

Se ti viene chiesto di scegliere un permesso, torna indietro e selezionane uno. Se usi un codice con un agente meno recente, Renderer mostra la casella di annullamento solo se l’app lo richiede. La casella è deselezionata. Non puoi autorizzare l’eliminazione in questo modo.

Sul gateway verifica **Server**, **Account** e **Autorizzazioni**. Scegli **Conferma la connessione**.

**Primo messaggio per verificare la connessione**

> Posso usare LuaLaTeX e TikZ su questo server? Verifica prima di compilare qualsiasi cosa.

## Allegati e download {#添付とダウンロード}

Se l’importazione da ChatGPT è attiva, allega un archivio ZIP TeX, da 2 a 100 file singoli o un PDF da esaminare (massimo 20 MiB). Il PDF e il rapporto restano accessibili per un’ora dall’accettazione.

Per impostazione predefinita Renderer accetta 20 MiB per ZIP e 100 MiB totali dopo l’estrazione di un massimo di 500 file.

Con HTTPS è Renderer a recuperare gli allegati. Con l’agente se ne occupa il gateway.

I trasferimenti nativi di Claude richiedono la pubblicazione nel catalogo, l’approvazione dell’host e un account idoneo. Se abilitato, Claude accetta per invio uno ZIP, da 1 a 10 file non vuoti o un PDF da esaminare e offre fino a dieci download per risposta.

La configurazione di esempio consente 20 MiB totali per importazione tramite agente e 200 MiB per download. Valgono anche i limiti del client e del server. Apri i link protetti a PDF o ZIP nel browser usato per l’autorizzazione e non condividerli. Alla scadenza (dieci minuti per impostazione predefinita), chiedi un nuovo link. Per file grandi usa l’interfaccia web di Renderer.

## Gestire le connessioni {#接続を管理する}

Apri [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) nel browser dell’autorizzazione. Alla scadenza (al massimo 30 giorni), riconnettiti dall’app.

- **Disconnetti** — Interrompe questo accesso e conserva i documenti. Poi usa **Dimentica la connessione** per eliminare la voce.
- **Cambia metodo di connessione** — Conferma l’altro metodo sulla stessa installazione con lo stesso account. Non puoi ampliare i permessi né prolungare l’accesso.
- **Accedi di nuovo** — Se richiesto per HTTPS, autorizza gli stessi permessi con l’account originale e scegli **Conferma l’accesso**.

Il gateway conserva dati di connessione, identificativi degli account, nomi visualizzati se forniti da Renderer, autorizzazioni e credenziali HTTPS cifrate. La chiave privata dell’agente rimane sul tuo server. Il gateway inoltra sorgenti, allegati e risultati senza salvarli in modo permanente. Consulta anche l’informativa del servizio di IA.

## Risolvere i problemi {#接続できないとき}

- **Impossibile verificare la connessione a Renderer** — Controlla l’URL HTTPS pubblico, la versione di Renderer e le impostazioni del relay, poi riprova.
- `agent_upgrade_required` / `renderer_upgrade_required` — Chiedi all’amministratore di aggiornare l’agente e Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Chiedi all’amministratore di controllare le impostazioni di importazione. Se un link scade, verifica se i file sono già stati importati prima di allegarli di nuovo.
- Per `invalid_client`, controlla l’indirizzo e registra nuovamente l’app.
- Se il codice non è valido, ricomincia. Se compare **Offline**, fai controllare l’agente.
- Con **In manutenzione** o `429`, attendi. Dopo un’interruzione, verifica il lavoro prima di inviarlo di nuovo.

## Amministrazione del server {#管理者向けの操作}

Apri **Inoltro HTTPS** nella configurazione del server per verificare l’indirizzo pubblico. `/mcp` e `/.well-known/oauth-protected-resource/mcp` devono essere accessibili via HTTPS sulla porta 443.

Puoi anche verificare lo stato con `sudo n624-latex server ai https status --json`. Controlla l’anteprima con `sudo n624-latex server ai https enable` o `sudo n624-latex server ai https disable` e ripeti il comando con `--approval ID` per confermare. Di norma Remote MCP si riavvia. Se il servizio è fermo o si è arrestato per un errore, la disattivazione viene salvata senza avviarlo. Al prossimo avvio il relay resterà disattivato. La disattivazione conserva la chiave condivisa con l’agente.

`server ai` accetta anche il nome precedente `server chatgpt`. Usa `--skip` per rimandare la configurazione. Registra l’agente con `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, poi configura e avvia il servizio separatamente. Verifica lo stato con `sudo n624-latex server ai --status`.

`--stop` arresta e disabilita il servizio. `--retire-key` revoca prima la chiave, poi arresta e disabilita il servizio. Per ruotare la chiave aggiungi `--rotate-agent-key` al comando di registrazione. Una volta ruotata la chiave, riavvia il servizio dell’agente. Se ripeti la registrazione dopo `--retire-key`, esegui invece `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
