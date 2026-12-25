---
slug: ai-connections
category: IA e MCP
title: Connessioni ai servizi di IA
description: Collega ChatGPT o Claude al tuo Renderer e gestisci gli accessi.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "b64796dd3334"
translatedFrom: "893d60f9aa8c"
---

Il gateway ospitato inoltra le richieste. Per elaborare i documenti serve un account su un’installazione autonoma di LaTeX Renderer con le connessioni ai servizi di IA abilitate. Il tuo Renderer conserva documenti, lavori e risultati.

## Aggiungere l’app {#アプリを追加する}

- **ChatGPT** · Nelle impostazioni delle app sul Web, attiva la modalità sviluppatore se necessario e crea un’app personalizzata.
- **Claude** · Aggiungi un connettore personalizzato nelle impostazioni dei connettori.

L’integrazione non è ancora presente nei due cataloghi. Controlla il piano e le impostazioni dell’area di lavoro. Inserisci `https://latex-mcp.n624.jp/mcp` come server MCP e avvia la connessione con OAuth.

Controlla il dominio in **Dopo l’approvazione torna a** e, se presente, **Richiesta da**. Non basarti solo su **Nome dichiarato dall’app (non verificato)**. Scegli **Annulla** se non ti aspettavi la richiesta o il ritorno a un’app locale.

## Scegliere come raggiungere Renderer {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Se l’amministratore ha configurato l’accesso pubblico HTTPS sulla porta 443 per il gateway, inserisci l’URL del server che termina con `/mcp` in **URL HTTPS di Renderer**, ad esempio `https://renderer.example.com/mcp`. Scegli **Connetti tramite HTTPS**, accedi a Renderer e autorizza l’accesso.

### Agente {#エージェント}

Verifica di poter accedere a Renderer, ad esempio dalla rete locale o tramite VPN.

1. Per un server privato, l’amministratore deve registrare e avviare un agente che si collega al gateway. Scegli **Usa un codice di connessione**.
2. Accedi a Renderer e apri **Connessioni ai servizi di IA** in `/oauth/relay`. Inserisci le otto cifre in **Codice di connessione** e scegli **Continua**. Per impostazione predefinita hai cinque minuti per autorizzare l’accesso dall’apertura della pagina di consenso. Poi il codice scade.
3. Verifica app e permessi. Scegli **Consenti accesso** e torna al browser iniziale per selezionare **Controlla l’approvazione**.

### Autorizzazioni {#権限}

I permessi predefiniti sono **Leggere i documenti** e **Creare, modificare e renderizzare i documenti**. Se disponibile, seleziona **Consenti di annullare i processi di rendering** solo se serve. **Eliminare i contenuti salvati** richiede un’autorizzazione separata dopo quella di lettura o rendering.

Sul gateway verifica **Installazione**, **Account** e **Autorizzazioni**. Scegli **Conferma la connessione**.

## Allegati e download {#添付とダウンロード}

Se l’importazione da ChatGPT è attiva, allega un archivio ZIP TeX, da 2 a 100 file singoli o un PDF da esaminare (massimo 20 MiB). Il PDF e il rapporto restano accessibili per un’ora dall’accettazione.

Per impostazione predefinita Renderer accetta 20 MiB per ZIP e 100 MiB totali dopo l’estrazione di un massimo di 500 file.

Con HTTPS è Renderer a recuperare gli allegati. Con l’agente se ne occupa il gateway.

I trasferimenti nativi di Claude richiedono la pubblicazione nel catalogo, l’approvazione dell’host e un account idoneo. Se abilitato, Claude accetta per invio uno ZIP, da 1 a 10 file non vuoti o un PDF da esaminare e offre fino a dieci download per risposta.

La configurazione di esempio consente 20 MiB totali per importazione tramite agente e 200 MiB per download. Valgono anche i limiti del client e del server. Apri i link protetti a PDF o ZIP nel browser usato per l’autorizzazione e non condividerli. Alla scadenza (dieci minuti per impostazione predefinita), chiedi un nuovo link. Per file grandi usa l’interfaccia web di Renderer.

## Gestire le connessioni {#接続を管理する}

Apri [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) nel browser dell’autorizzazione. Alla scadenza (al massimo 30 giorni), riconnettiti dall’app.

- **Disconnetti** · Interrompe questo accesso e conserva i documenti. Poi usa **Dimentica la connessione** per eliminare la voce.
- **Cambia metodo di connessione** · Conferma l’altro metodo sulla stessa installazione con lo stesso account. Non puoi ampliare i permessi né prolungare l’accesso.
- **Accedi di nuovo** · Se richiesto per HTTPS, autorizza gli stessi permessi con l’account originale e scegli **Conferma l’accesso**.

Il gateway conserva dati di connessione, identificativi degli account, autorizzazioni e credenziali HTTPS cifrate. La chiave privata dell’agente rimane sul tuo server. Il gateway inoltra sorgenti, allegati e risultati senza salvarli in modo permanente. Consulta anche l’informativa del servizio di IA.

## Risolvere i problemi {#接続できないとき}

- **Impossibile verificare la connessione a Renderer** · Controlla l’URL HTTPS pubblico, la versione di Renderer e le impostazioni del relay, poi riprova.
- `agent_upgrade_required` / `renderer_upgrade_required` · Chiedi all’amministratore di aggiornare l’agente e Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Chiedi all’amministratore di controllare le impostazioni di importazione. Se un link scade, verifica se i file sono già stati importati prima di allegarli di nuovo.
- Per `invalid_client`, controlla l’indirizzo e registra nuovamente l’app.
- Se il codice non è valido, ricomincia. Se compare **Offline**, fai controllare l’agente.
- Con **In manutenzione** o `429`, attendi. Dopo un’interruzione, verifica il lavoro prima di inviarlo di nuovo.

## Amministrazione del server {#管理者向けの操作}

`server ai` accetta anche il nome precedente `server chatgpt`. Usa `--skip` per rimandare la configurazione. Registra l’agente con `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, poi configura e avvia il servizio separatamente. Verifica lo stato con `sudo n624-latex server ai --status`.

`--stop` arresta e disabilita il servizio. `--retire-key` revoca prima la chiave, poi arresta e disabilita il servizio. Per sostituire la chiave aggiungi `--rotate-agent-key` al comando di registrazione. Una volta sostituita la chiave, riavvia il servizio dell’agente. Se ripeti la registrazione dopo `--retire-key`, esegui invece `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
