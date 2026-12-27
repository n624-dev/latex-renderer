---
slug: ai-connections
category: KI og MCP
title: KI-tilkoblinger (Egen server)
description: Koble ChatGPT eller Claude til din egen Renderer og administrer tilgang.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "cbd6f9524d67"
translatedFrom: "73262aaff6c1"
---

Bruk denne veiledningen for å koble til din egen server via den offentlige gatewayen. [KI-tilkoblinger (Dette nettstedet)](/no/docs/mcp/)

Den sentrale gatewayen videresender forespørsler. Dokumentene behandles på din egen LaTeX Renderer. Du trenger en konto der, og KI-tilkoblinger må være aktivert. Renderer lagrer dokumenter, jobber og resultater på serveren din.

## Legg til appen {#アプリを追加する}

Administratoren trenger bare å aktivere HTTPS-releet eller agenten én gang. Adressen i begge tabellene går til **den offentlige gatewayen**.

**ChatGPT** — Slå på utviklermodus i appinnstillingene på nettet og opprett en app.

| Felt | Verdi |
| --- | --- |
| Navn | Et navn du ikke har brukt før |
| URL til MCP-serveren | `https://latex-mcp.n624.jp/mcp` |
| Autentisering | OAuth |
| Klient-ID og klienthemmelighet | La begge feltene stå tomme |

**Claude** — Åpne menyen for å legge til en utvidelse og velg en egendefinert kobling.

| Felt | Verdi |
| --- | --- |
| Serverens URL | `https://latex-mcp.n624.jp/mcp` |
| Navn | Valgfritt navn |
| Innloggingsmetode | OAuth (oppdages automatisk) |
| OAuth-klient | `Claude's OAuth client (CIMD)` |
| Ekstra HTTP-hoder | Ingen |

Integrasjonen står ennå ikke i noen av katalogene. Sjekk abonnementet og innstillingene for arbeidsområdet.

For begge appene oppgir du deretter **adressen til din egen LaTeX Renderer** på gatewayens side, for eksempel `latex.example.com`. Logg inn med LaTeX Renderer-kontoen din. Bruk en tilkoblingskode for en privat server.

Sjekk hvem som ber om tilgang og hvor nettleseren går tilbake. Hvis domenene er like, vises domenet bare én gang. Ikke stol på **Navn oppgitt av appen (ikke bekreftet)** alene. Velg **Avbryt** hvis du ikke ventet forespørselen eller en retur til en lokal app.

## Velg tilkoblingsmåte {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Hvis administratoren har satt opp offentlig HTTPS på port 443, skriver du inn et vertsnavn som `latex.example.com` under **Adressen til din LaTeX Renderer** eller limer inn adressen til siden fra nettleseren. Velg **Fortsett**, logg på Renderer og godkjenn tilgangen.

### Agent {#エージェント}

Sjekk at du kan åpne Renderer, for eksempel via lokalnettet eller VPN.

1. For en privat server må administratoren registrere og starte en agent som kobler seg til gatewayen. Velg **Serveren min er ikke tilgjengelig fra internett** → **Hent en tilkoblingskode**.
2. Logg inn på Renderer og åpne **KI-tilkoblinger** i kontomenyen. Hvis valget mangler, legger du til `/oauth/relay` på slutten av serveradressen og åpner den. Oppgi de åtte sifrene under **Tilkoblingskode** og velg **Fortsett**. Som standard har du fem minutter på å godkjenne fra du åpner godkjenningssiden. Deretter utløper koden.
3. Sjekk appen og tillatelsene. Velg **Tillat tilgang** og deretter **Sjekk godkjenningen** i den opprinnelige nettleseren.

### Tillatelser {#権限}

Standardvalgene er `mcp:read` og `mcp:render`. I Renderer velger du separat om appen kan avbryte jobber eller slette lagrede prosjekter og resultater. Begge valgene er av som standard. Sletting krever lese- eller renderingstilgang som du kan gi samtidig. Koble til på nytt for å legge til tillatelser. Bare tillatte verktøy vises. Oppdater listen i appen hvis den er utdatert.

- **Se dokumenter og resultater** (`mcp:read`) — Appen kan også lese logger og innstillinger og laste ned filer.
- **Opprette, redigere og konvertere dokumenter** (`mcp:render`) — Appen kan også legge til og fjerne filer i dokumentet.
- **Tillat å stoppe konverteringer** (`mcp:cancel`) — Appen kan stoppe konverteringer i kø og under behandling.
- **Tillat sletting av prosjekter og konverteringsresultater** (`mcp:delete`) — Appen kan også slette revisjoner, endre hvor lenge resultatene lagres og velge endelig versjon.

Med eldre Renderer over HTTPS viser gatewayen en tom avkrysningsboks for avbryting bare hvis appen ber om det. Sletting krever en uttrykkelig forespørsel og tidligere lese- eller gjengivelsestilgang.

Hvis du blir bedt om å velge en tillatelse, går du tilbake og velger en. Når du kobler til med kode via en eldre agent, viser Renderer en tom avkrysningsboks for avbryting bare hvis appen ber om det. Du kan ikke tillate sletting på denne måten.

Sjekk **Server**, **Konto** og **Tillatelser** på gatewayen. Velg **Bekreft tilkoblingen**.

**Første melding for å sjekke tilkoblingen**

> Kan jeg bruke LuaLaTeX og TikZ på denne serveren? Sjekk dette før du kompilerer noe.

## Vedlegg og nedlastinger {#添付とダウンロード}

Når import fra ChatGPT er aktivert, kan du legge ved ett TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontroll (maksimalt 20 MiB). PDF-en og rapporten er tilgjengelige i én time fra mottaket er godkjent.

Som standard tillater Renderer 20 MiB per ZIP og totalt 100 MiB for inntil 500 utpakkede filer.

Med HTTPS henter Renderer vedleggene. Med agenten gjør gatewayen det.

Innebygd filoverføring i Claude krever katalogoppføring, godkjent vert og en kvalifisert konto. Når overføring er aktivert, tar Claude imot ett ZIP-arkiv, 1–10 filer med innhold eller én PDF til kontroll per opplasting. Du kan laste ned opptil ti filer per svar.

Eksempeloppsettet tillater totalt 20 MiB per import via agenten og 200 MiB per nedlasting. Grensene til klienten og serveren gjelder også. Åpne beskyttede PDF- og ZIP-lenker i nettleseren du brukte til godkjenning. Hold dem private. Be om en ny lenke ved utløp (normalt ti minutter). Bruk nettappen til Renderer for store filer.

## Administrer tilkoblinger {#接続を管理する}

Åpne [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i nettleseren du brukte til godkjenning. Koble til på nytt fra appen når tilgangen utløper (senest etter 30 dager).

- **Koble fra** — Avslutter denne tilgangen og beholder dokumentene. Fjern deretter oppføringen med **Glem tilkoblingen**.
- **Endre tilkoblingsmetode** — Bekreft den andre metoden med samme konto på samme installasjon. Du kan ikke utvide rettighetene eller forlenge tilgangen.
- **Logg inn på nytt** — Godkjenn de samme tillatelsene med den opprinnelige kontoen når HTTPS krever det. Velg **Bekreft innloggingen**.

Gatewayen lagrer tilkoblingsdata, konto-ID-er, visningsnavn hvis Renderer oppgir dem, godkjenninger og krypterte HTTPS-opplysninger. Agentens private nøkkel blir på serveren din. Gatewayen videresender kildefiler, vedlegg og resultater uten å lagre dem permanent. Les også personvernerklæringen til KI-tjenesten.

## Feilsøking {#接続できないとき}

- **Kunne ikke bekrefte tilkoblingen til Renderer** — Kontroller den offentlige HTTPS-adressen, Renderer-versjonen og innstillingene for videresending, og prøv igjen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Be administratoren oppdatere agenten og Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Be administratoren sjekke importinnstillingene. Hvis en lenke er utløpt, sjekk om importen lyktes før du legger ved de samme filene igjen.
- Ved `invalid_client`, sjekk adressen og registrer appen på nytt.
- Start på nytt ved ugyldig kode. Be administratoren sjekke agenten ved **Frakoblet fra nettverket**.
- Vent ved **Under vedlikehold** eller `429`. Sjekk jobben etter avbrudd før du sender den på nytt.

## Serveradministrasjon {#管理者向けの操作}

Åpne **HTTPS-relé** i serveroppsettet for å sjekke den offentlige adressen. `/mcp` og `/.well-known/oauth-protected-resource/mcp` må være tilgjengelige via HTTPS på port 443.

Du kan også sjekke status med `sudo n624-latex server ai https status --json`. Se gjennom endringen med `sudo n624-latex server ai https enable` eller `sudo n624-latex server ai https disable` og gjenta kommandoen med `--approval ID` for å godkjenne. Vanligvis starter Remote MCP på nytt. Hvis tjenesten er stoppet eller har krasjet, lagres innstillingen uten å starte tjenesten. Reléet er fortsatt slått av ved neste oppstart. Nøkkelen som deles med agenten, beholdes når du slår av reléet.

`server ai` godtar også det gamle navnet `server chatgpt`. Utsett oppsettet med `--skip`. Registrer agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, konfigurer og start tjenesten separat. Sjekk status med `sudo n624-latex server ai --status`.

`--stop` stopper og deaktiverer tjenesten. `--retire-key` trekker først tilbake nøkkelen og stopper og deaktiverer deretter tjenesten. Legg til `--rotate-agent-key` i registreringskommandoen for å rotere nøkkelen. Start agenttjenesten på nytt når nøkkelen er rotert. Hvis du registrerer på nytt etter `--retire-key`, kjører du i stedet `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
