---
slug: ai-connections
category: KI og MCP
title: KI-tilkoblinger
description: Koble ChatGPT eller Claude til din egen Renderer og administrer tilgang.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "098b32244ec8"
translatedFrom: "893d60f9aa8c"
---

Den sentrale gatewayen videresender forespørsler. Dokumentene behandles på din egen LaTeX Renderer. Du trenger en konto der, og KI-tilkoblinger må være aktivert. Renderer lagrer dokumenter, jobber og resultater på serveren din.

## Legg til appen {#アプリを追加する}

- **ChatGPT** · Lag en egen app i appinnstillingene på nettet. Slå på utviklermodus ved behov.
- **Claude** · Legg til en egendefinert kobling i innstillingene for koblinger.

Integrasjonen står ennå ikke i noen av katalogene. Sjekk abonnementet og innstillingene for arbeidsområdet. Oppgi `https://latex-mcp.n624.jp/mcp` som MCP-server og koble til med OAuth.

Kontroller domenet under **Etter godkjenning tilbake til** og eventuelt **Forespurt av**. Ikke stol på **Navn oppgitt av appen (ikke bekreftet)** alene. Velg **Avbryt** hvis du ikke ventet forespørselen eller en retur til en lokal app.

## Velg tilkoblingsmåte {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Hvis administratoren har satt opp offentlig HTTPS på port 443 for gatewayen, oppgir du serveradressen med `/mcp` til slutt under **HTTPS-adresse til Renderer**, for eksempel `https://renderer.example.com/mcp`. Velg **Koble til via HTTPS**, logg på Renderer og godkjenn tilgangen.

### Agent {#エージェント}

Sjekk at du kan åpne Renderer, for eksempel via lokalnettet eller VPN.

1. For en privat server må administratoren registrere og starte en agent som kobler seg til gatewayen. Velg **Bruk en tilkoblingskode**.
2. Logg på Renderer og åpne **KI-tilkoblinger** på `/oauth/relay`. Oppgi de åtte sifrene under **Tilkoblingskode** og velg **Fortsett**. Som standard har du fem minutter på å godkjenne fra du åpner godkjenningssiden. Deretter utløper koden.
3. Sjekk appen og tillatelsene. Velg **Tillat tilgang** og deretter **Sjekk godkjenningen** i den opprinnelige nettleseren.

### Tillatelser {#権限}

Standardvalgene er **Lese dokumenter** og **Opprette, redigere og rendre dokumenter**. Merk av for **Tillat avbrudd av renderingsjobber** hvis valget finnes og du trenger det. **Slette lagret innhold** krever separat godkjenning etter at du har tillatt lesing eller gjengivelse.

Sjekk **Installasjon**, **Konto** og **Tillatelser** på gatewayen. Velg **Bekreft tilkoblingen**.

## Vedlegg og nedlastinger {#添付とダウンロード}

Når import fra ChatGPT er aktivert, kan du legge ved ett TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontroll (maksimalt 20 MiB). PDF-en og rapporten er tilgjengelige i én time fra mottaket er godkjent.

Som standard tillater Renderer 20 MiB per ZIP og totalt 100 MiB for inntil 500 utpakkede filer.

Med HTTPS henter Renderer vedleggene. Med agenten gjør gatewayen det.

Innebygd filoverføring i Claude krever katalogoppføring, godkjent vert og en kvalifisert konto. Når overføring er aktivert, tar Claude imot ett ZIP-arkiv, 1–10 filer med innhold eller én PDF til kontroll per opplasting. Du kan laste ned opptil ti filer per svar.

Eksempeloppsettet tillater totalt 20 MiB per import via agenten og 200 MiB per nedlasting. Grensene til klienten og serveren gjelder også. Åpne beskyttede PDF- og ZIP-lenker i nettleseren du brukte til godkjenning. Hold dem private. Be om en ny lenke ved utløp (normalt ti minutter). Bruk nettappen til Renderer for store filer.

## Administrer tilkoblinger {#接続を管理する}

Åpne [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i nettleseren du brukte til godkjenning. Koble til på nytt fra appen når tilgangen utløper (senest etter 30 dager).

- **Koble fra** · Avslutter denne tilgangen og beholder dokumentene. Fjern deretter oppføringen med **Glem tilkoblingen**.
- **Endre tilkoblingsmetode** · Bekreft den andre metoden med samme konto på samme installasjon. Du kan ikke utvide rettighetene eller forlenge tilgangen.
- **Logg inn på nytt** · Godkjenn de samme tillatelsene med den opprinnelige kontoen når HTTPS krever det. Velg **Bekreft innloggingen**.

Gatewayen lagrer tilkoblingsdata, konto-ID-er, godkjenninger og krypterte HTTPS-opplysninger. Agentens private nøkkel blir på serveren din. Gatewayen videresender kildefiler, vedlegg og resultater uten å lagre dem permanent. Les også personvernerklæringen til KI-tjenesten.

## Feilsøking {#接続できないとき}

- **Kunne ikke bekrefte tilkoblingen til Renderer** · Kontroller den offentlige HTTPS-adressen, Renderer-versjonen og innstillingene for videresending, og prøv igjen.
- `agent_upgrade_required` / `renderer_upgrade_required` · Be administratoren oppdatere agenten og Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Be administratoren sjekke importinnstillingene. Hvis en lenke er utløpt, sjekk om importen lyktes før du legger ved de samme filene igjen.
- Ved `invalid_client`, sjekk adressen og registrer appen på nytt.
- Start på nytt ved ugyldig kode. Be administratoren sjekke agenten ved **Frakoblet fra nettverket**.
- Vent ved **Under vedlikehold** eller `429`. Sjekk jobben etter avbrudd før du sender den på nytt.

## Serveradministrasjon {#管理者向けの操作}

`server ai` godtar også det gamle navnet `server chatgpt`. Utsett oppsettet med `--skip`. Registrer agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, konfigurer og start tjenesten separat. Sjekk status med `sudo n624-latex server ai --status`.

`--stop` stopper og deaktiverer tjenesten. `--retire-key` trekker først tilbake nøkkelen og stopper og deaktiverer deretter tjenesten. Legg til `--rotate-agent-key` i registreringskommandoen for å bytte nøkkel. Start agenttjenesten på nytt når nøkkelen er byttet. Hvis du registrerer på nytt etter `--retire-key`, kjører du i stedet `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
