---
slug: ai-connections
category: KI og MCP
title: KI-tilkoblinger (Egen server)
description: Koble ChatGPT eller Claude til din egen Renderer og administrer tilgang.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "2d863d453886"
translatedFrom: "c8b74e2519c7"
---

Bruk denne veiledningen for å koble til din egen server via den offentlige gatewayen. [KI-tilkoblinger (Dette nettstedet)](/no/docs/mcp/)

Den sentrale gatewayen videresender forespørsler. Dokumentene behandles på din egen LaTeX Renderer. Du trenger en konto der, og KI-tilkoblinger må være aktivert. Renderer lagrer dokumenter, jobber og resultater på serveren din.

## Legg til appen {#アプリを追加する}

Administratoren trenger bare å aktivere HTTPS-releet eller agenten én gang. Ved HTTPS oppgir du deretter din egen serveradresse på gatewayens side.

**Den offentlige katalogen i Claude**

Åpne `Connectors` → `Discover` og velg `LaTeX Renderer`. Velg `Connect` eller `Install` for å koble til.

**Alternativ i Claude**

1. Velg `Add` → `Custom` → `Web` på siden for koblinger for å legge til en egendefinert kobling.
2. Oppgi et navn og URL-en til den offentlige gatewayen `https://latex-mcp.n624.jp/mcp` og velg `Continue`.
3. Behold OAuth-innstillingene som ble funnet automatisk. Velg `Use Claude’s published identity (Recommended)` under `OAuth client`. Velg `Add` uten å legge til ekstra HTTP-hoder.

LaTeX Renderer finnes ennå ikke i katalogen til ChatGPT. Bruk tabellen til å konfigurere ChatGPT eller en egendefinert kobling i Claude manuelt.

| Felt | ChatGPT | Claude |
| --- | --- | --- |
| Første trinn | Slå på utviklermodus i appinnstillingene på nettet og opprett en app. | Velg `Add` → `Custom` → `Web` på siden for koblinger for å legge til en egendefinert kobling. |
| Navn | Et navn du ikke har brukt før | Valgfritt navn |
| URL til MCP-serveren | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Autentisering | OAuth | OAuth (oppdages automatisk) |
| Klient-ID og klienthemmelighet | La begge feltene stå tomme | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Ekstra HTTP-hoder | — | Ingen |

Sjekk abonnementet og innstillingene for arbeidsområdet.

## Velg tilkoblingsmåte {#renderer-への接続方式を選ぶ}

Sjekk hvem som ber om tilgang og hvor nettleseren går tilbake. Hvis domenene er like, vises domenet bare én gang. Ikke stol på **Navn oppgitt av appen (ikke bekreftet)** alene. Velg **Avbryt** hvis du ikke ventet forespørselen eller en retur til en lokal app.

### HTTPS {#https}

Hvis administratoren har satt opp offentlig HTTPS på port 443, skriver du inn et vertsnavn som `latex.example.com` under **Adressen til din LaTeX Renderer** eller limer inn adressen til siden fra nettleseren. Velg **Fortsett**, logg på Renderer. Sjekk kontoen øverst til høyre før du godkjenner.

### Agent {#エージェント}

Sjekk at du kan åpne Renderer, for eksempel via lokalnettet eller VPN.

1. For en privat server må administratoren registrere og starte en agent som kobler seg til gatewayen. Velg **Hent en tilkoblingskode**.
2. Logg inn på Renderer og åpne **KI-tilkoblinger** i kontomenyen. Hvis valget mangler, legger du til `/oauth/relay` på slutten av serveradressen og åpner den. Oppgi de åtte sifrene under **Tilkoblingskode** og velg **Fortsett**. Som standard har du fem minutter på å godkjenne fra du åpner godkjenningssiden. Deretter utløper koden.
3. Sjekk appen og tillatelsene. Velg **Tillat tilgang** og deretter **Sjekk godkjenningen** i den opprinnelige nettleseren.

### Tillatelser {#権限}

Standardvalgene er `mcp:read` og `mcp:render`.

- **Se dokumenter og resultater** (`mcp:read`) — Appen kan også lese logger og innstillinger og laste ned filer.
- **Opprette, redigere og konvertere dokumenter** (`mcp:render`) — Appen kan også legge til og fjerne filer i dokumentet.
- **Tillat å stoppe konverteringer** (`mcp:cancel`) — Appen kan stoppe konverteringer i kø og under behandling.
- **Tillat sletting av prosjekter og konverteringsresultater** (`mcp:delete`) — Appen kan også slette revisjoner, endre hvor lenge resultatene lagres og velge endelig versjon.
- **Tillat nedlasting og registrering av personlige skrifttyper** (`mcp:fonts:prepare`) — Appen kan bare laste ned og registrere dine egne skrifttyper. Hvis du ikke merker av, vises ikke de aktuelle verktøyene i listen. Av som standard. Denne versjonen lagrer bare valget ditt. Den laster ikke ned eller registrerer skrifttyper. [Endrede tillatelser siden v1.12.2 Stable](/no/docs/updates/#permission-changes)

I Renderer velger du separat om appen kan avbryte jobber eller slette lagrede prosjekter og resultater. Begge valgene er av som standard. Sletting krever lese- eller renderingstilgang som du kan gi samtidig. Koble til på nytt for å legge til tillatelser. Bare tillatte verktøy vises. Oppdater listen i appen hvis den er utdatert.

Med eldre Renderer over HTTPS viser gatewayen en tom avkrysningsboks for avbryting bare hvis appen ber om det. Sletting krever en uttrykkelig forespørsel og tidligere lese- eller gjengivelsestilgang.

Hvis du blir bedt om å velge en tillatelse, går du tilbake og velger en. Når du kobler til med kode via en eldre agent, viser Renderer en tom avkrysningsboks for avbryting bare hvis appen ber om det. Du kan ikke tillate sletting på denne måten.

Sjekk **Server**, **Konto** og **Tillatelser** på gatewayen. Velg **Bekreft tilkoblingen**.

**Første melding for å sjekke tilkoblingen**

> Kan jeg bruke LuaLaTeX og TikZ på denne serveren? Sjekk dette før du kompilerer noe.

## Vedlegg og nedlastinger {#添付とダウンロード}

**ChatGPT** krever import via filenes URL-er. Med HTTPS henter Renderer vedleggene. Med agenten gjør gatewayen det.

Legg ved ett TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontroll (maksimalt 20 MiB). PDF-en og rapporten er tilgjengelige i én time fra mottaket er godkjent.

[Hent resultatet av en vedleggsimport](/no/docs/mcp/#添付の取り込み結果を確認する) / [Kontroller en PDF i ChatGPT](/no/docs/mcp/#chatgptに添付したpdfを検査する)

Innebygd filoverføring i **Claude** krever katalogoppføring, godkjent vert og en kvalifisert konto. En egendefinert kobling er ikke nok. Slå på filoverføring i Claude. Direkte opplasting er som standard av og krever en profil med `mcp:render` som gatewayen har godkjent.

Når overføring er aktivert, tar Claude imot ett ZIP-arkiv, 1–10 filer med innhold eller én PDF til kontroll per opplasting. Du kan laste ned opptil ti filer per svar.

Hvis du ikke kan legge ved filer, kan du laste opp et ZIP-arkiv i [Renderers nettapp](/no/docs/web/) eller [sende det i deler](/no/docs/mcp/#chunked-upload).

Som standard tillater Renderer 20 MiB per ZIP og totalt 100 MiB for inntil 500 utpakkede filer.

Eksempeloppsettet tillater totalt 20 MiB per import via agenten og 200 MiB per nedlasting. Grensene til klienten og serveren gjelder også. Åpne beskyttede PDF- og ZIP-lenker i nettleseren du brukte til godkjenning. Hold dem private. Be om en ny lenke ved utløp (normalt ti minutter). Bruk nettappen til Renderer for store filer.

## Administrer tilkoblinger {#接続を管理する}

Åpne [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i nettleseren du brukte til godkjenning. Koble til på nytt fra appen når tilgangen utløper (senest etter 30 dager).

- **Koble fra** — Avslutter denne tilgangen og beholder dokumentene. Fjern deretter oppføringen med **Glem tilkoblingen**.
- **Endre tilkoblingsmetode** — Bekreft den andre metoden med samme konto på samme installasjon. Du kan ikke utvide rettighetene eller forlenge tilgangen.
- **Logg inn på nytt** — Godkjenn de samme tillatelsene med den opprinnelige kontoen når HTTPS krever det. Velg **Bekreft innloggingen**.

Gatewayen lagrer tilkoblingsdata, konto-ID-er, visningsnavn hvis Renderer oppgir dem, godkjenninger og krypterte HTTPS-opplysninger. Agentens private nøkkel blir på serveren din. Gatewayen videresender kildefiler, vedlegg og resultater uten å lagre dem permanent. Les også personvernerklæringen til KI-tjenesten.

## Feilsøking {#接続できないとき}

- Hvis to like bekreftelsessider åpnes samtidig etter innlogging via HTTPS, bekrefter du tilkoblingen på bare én av dem.
- **Kunne ikke bekrefte tilkoblingen til Renderer** — Kontroller den offentlige HTTPS-adressen, Renderer-versjonen og innstillingene for videresending, og prøv igjen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Be administratoren oppdatere agenten og Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Import er slått av. Be administratoren slå den på. [Vedlegg i ChatGPT](/no/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Sjekk om filens opprinnelse er tillatt. [Vedlegg i ChatGPT](/no/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Hvis en lenke er utløpt, sjekk om importen lyktes før du legger ved de samme filene igjen. [Hent resultatet av en vedleggsimport](/no/docs/mcp/#添付の取り込み結果を確認する)
- Vent `retryAfterSeconds` sekunder ved `gateway_busy`. Hvis svaret uteblir, sjekk resultatet før du gjentar en skriveoperasjon.
- `SVG_NOT_RETRYABLE` — Prøv SVG på nytt bare hvis PDF-en ble opprettet og SVG mislyktes.
- `RETENTION_CONFLICT` — Sjekk lagringsmodus og gjeldende beskyttelse. Fest bare ubeskyttede resultater i individuell modus. Fjern bare eksisterende beskyttelse. Endre utløpstiden bare for tilgjengelige, ubeskyttede resultater som ikke lenger er i bruk.
- Ved `invalid_client`, sjekk adressen og registrer appen på nytt.
- Start på nytt ved ugyldig kode. Be administratoren sjekke agenten ved **Frakoblet fra nettverket**.
- Vent ved **Under vedlikehold** eller `429`. Sjekk jobben etter avbrudd før du sender den på nytt.

## Serveradministrasjon {#管理者向けの操作}

- [Koble Renderer til den offentlige gatewayen](/no/docs/self-hosting/#ai-relay)
- [Vedlegg i ChatGPT](/no/docs/self-hosting/#chatgpt-attachments)
- [Drift av egen offentlig gateway](/no/docs/self-hosting/#public-mcp-gateway)
