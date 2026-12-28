---
slug: ai-connections
category: AI og MCP
title: AI-forbindelser (Egen server)
description: Slut ChatGPT eller Claude til din egen Renderer, og administrer adgang.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "9461115d7d7e"
translatedFrom: "73262aaff6c1"
---

Brug denne vejledning til at oprette forbindelse til din egen server via den offentlige gateway. [AI-forbindelser (Dette websted)](/da/docs/mcp/)

Den centrale gateway videresender forespørgsler. Dokumenterne behandles på din egen LaTeX Renderer. Du skal have en konto der, og AI-forbindelser skal være aktiveret. Din Renderer gemmer dokumenter, job og resultater.

## Tilføj appen {#アプリを追加する}

Administratoren skal kun aktivere HTTPS-relæet eller agenten én gang. Adressen i begge tabeller tilhører **den offentlige gateway**.

**ChatGPT** — Slå udviklertilstand til i appindstillingerne på nettet, og opret en app.

| Felt | Værdi |
| --- | --- |
| Navn | Et navn, du ikke har brugt før |
| MCP-serverens URL | `https://latex-mcp.n624.jp/mcp` |
| Godkendelse | OAuth |
| Klient-id og klienthemmelighed | Lad begge felter stå tomme |

**Claude** — Åbn menuen for at tilføje en udvidelse, og vælg en brugerdefineret forbindelse.

| Felt | Værdi |
| --- | --- |
| Serverens URL | `https://latex-mcp.n624.jp/mcp` |
| Navn | Valgfrit navn |
| Loginmetode | OAuth (registreres automatisk) |
| OAuth-klient | `Claude's OAuth client (CIMD)` |
| Ekstra HTTP-headere | Ingen |

Integrationen står endnu ikke i nogen af katalogerne. Tjek abonnementet og arbejdsområdets indstillinger.

For begge apps skal du derefter angive **adressen på din egen LaTeX Renderer** på gatewayens side, f.eks. `latex.example.com`. Log ind med din LaTeX Renderer-konto. Brug en forbindelseskode til en privat server.

Kontrollér, hvem der beder om adgang, og hvor browseren vender tilbage til. Hvis domænerne er ens, vises domænet kun én gang. Stol ikke alene på **Navn oplyst af appen (ikke verificeret)**. Vælg **Annuller** ved en uventet anmodning eller en uventet omdirigering til en lokal app.

## Vælg forbindelsesmetode {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Hvis administratoren har konfigureret offentlig HTTPS på port 443, skal du angive et værtsnavn som `latex.example.com` under **Din adresse til LaTeX Renderer** eller indsætte sidens adresse fra browseren. Vælg **Fortsæt**, log ind på Renderer, og godkend adgangen.

### Agent {#エージェント}

Tjek, at du kan åbne Renderer, f.eks. via lokalnettet eller VPN.

1. Til en privat server skal administratoren registrere og starte en agent, som opretter forbindelse til gatewayen. Vælg **Min server kan ikke nås fra internettet** → **Hent en forbindelseskode**.
2. Log ind på Renderer, og åbn **AI-forbindelser** i kontomenuen. Hvis punktet mangler, skal du tilføje `/oauth/relay` sidst i serveradressen og åbne den. Angiv de otte cifre under **Forbindelseskode**, og vælg **Fortsæt**. Som standard har du fem minutter til at godkende, fra du åbner godkendelsessiden. Derefter udløber koden.
3. Kontrollér app og tilladelser. Vælg **Tillad adgang** og derefter **Tjek godkendelsen** i den oprindelige browser.

### Tilladelser {#権限}

Standardvalgene er `mcp:read` og `mcp:render`. Vælg separat i Renderer, om appen må annullere job eller slette gemte projekter og resultater. Begge valg er slået fra som standard. Sletning kræver adgang til læsning eller rendering, som du kan give samtidig. Opret forbindelse igen for at tilføje tilladelser. Kun tilladte værktøjer vises. Opdater listen i appen, hvis den er forældet.

- **Se dokumenter og resultater** (`mcp:read`) — Appen kan også læse logfiler og indstillinger og hente filer.
- **Opret, rediger og konverter dokumenter** (`mcp:render`) — Appen kan også tilføje og fjerne filer i dokumentet.
- **Tillad at stoppe konverteringer** (`mcp:cancel`) — Appen kan stoppe både ventende og igangværende konverteringer.
- **Tillad sletning af projekter og konverteringsresultater** (`mcp:delete`) — Appen kan også slette revisioner, ændre hvor længe resultaterne gemmes og vælge den endelige version.

Med ældre Renderer via HTTPS viser gatewayen kun et tomt afkrydsningsfelt til annullering, hvis appen beder om det. Sletning kræver en udtrykkelig anmodning og tidligere læse- eller gengivelsesadgang.

Hvis du bliver bedt om at vælge en tilladelse, skal du gå tilbage og vælge en. Når du opretter forbindelse med kode via en ældre agent, viser Renderer kun et tomt afkrydsningsfelt for annullering, hvis appen beder om det. Du kan ikke tillade sletning på denne måde.

Kontrollér **Server**, **Konto** og **Tilladelser** på gatewayen. Vælg **Bekræft forbindelsen**.

**Første besked til at kontrollere forbindelsen**

> Kan jeg bruge LuaLaTeX og TikZ på denne server? Tjek det, før du kompilerer noget.

## Vedhæftede filer og downloads {#添付とダウンロード}

Hvis import fra ChatGPT er aktiveret, kan du vedhæfte ét TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontrol (højst 20 MiB). PDF og rapport er tilgængelige i en time fra godkendt import.

Som standard tillader Renderer 20 MiB pr. ZIP og i alt 100 MiB for højst 500 udpakkede filer.

Med HTTPS henter Renderer filerne. Med agenten gør gatewayen det.

Indbygget filoverførsel i Claude kræver optagelse i kataloget, en godkendt vært og en berettiget konto. Når overførsel er aktiveret, accepterer Claude ét ZIP-arkiv, 1–10 filer med indhold eller én PDF til kontrol pr. upload. Du kan hente op til ti filer pr. svar.

Eksempelopsætningen tillader i alt 20 MiB pr. import via agenten og 200 MiB pr. download. Klientens og serverens grænser gælder også. Åbn beskyttede PDF- og ZIP-links i den browser, du brugte til godkendelse. Del dem ikke. Bed om et nyt link ved udløb (normalt ti minutter). Brug Renderers webapp til store filer.

## Administrer forbindelser {#接続を管理する}

Åbn [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i den browser, du brugte til godkendelse. Opret forbindelse igen fra appen, når adgangen udløber (senest efter 30 dage).

- **Afbryd forbindelsen** — Afbryder denne adgang og bevarer dokumenterne. Fjern derefter posten med **Glem forbindelsen**.
- **Skift forbindelsesmetode** — Bekræft den anden metode med samme konto på samme installation. Du kan ikke udvide rettighederne eller forlænge adgangen.
- **Log ind igen** — Godkend de samme tilladelser med den oprindelige konto, når HTTPS kræver det. Vælg **Bekræft login**.

Gatewayen gemmer forbindelsesdata, konto-id’er, eventuelle visningsnavne fra Renderer, godkendelser og krypterede HTTPS-legitimationsoplysninger. Agentens private nøgle bliver på din server. Gatewayen videresender kilder, bilag og resultater uden at gemme dem permanent. Læs også AI-tjenestens privatlivspolitik.

## Fejlfinding {#接続できないとき}

- **Forbindelsen til Renderer kunne ikke verificeres** — Kontrollér den offentlige HTTPS-adresse, Renderer-versionen og indstillingerne for videresendelse, og prøv igen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Bed administratoren opdatere agenten og Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Bed administratoren tjekke importindstillingerne. Hvis et link er udløbet, så tjek, om importen lykkedes, før du vedhæfter de samme filer igen.
- Ved `invalid_client` skal du tjekke adressen og registrere appen igen.
- Start forfra ved ugyldig kode. Bed administratoren kontrollere agenten ved **Offline**.
- Vent ved **Under vedligeholdelse** eller `429`. Tjek jobbet efter en afbrydelse, inden du sender det igen.

## Serveradministration {#管理者向けの操作}

Åbn **HTTPS-relæ** i serveropsætningen for at kontrollere den offentlige adresse. `/mcp` og `/.well-known/oauth-protected-resource/mcp` skal være tilgængelige via HTTPS på port 443.

Du kan også se status med `sudo n624-latex server ai https status --json`. Gennemse ændringen med `sudo n624-latex server ai https enable` eller `sudo n624-latex server ai https disable`, og gentag kommandoen med `--approval ID` for at godkende. Normalt genstarter Remote MCP. Hvis tjenesten er stoppet eller gået ned, gemmes indstillingen uden at starte tjenesten. Relæet er stadig slået fra ved næste start. Den fælles nøgle til agenten bevares, når du slår relæet fra.

`server ai` accepterer også det gamle navn `server chatgpt`. Udskyd opsætningen med `--skip`. Registrer agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, konfigurer og start tjenesten separat. Tjek status med `sudo n624-latex server ai --status`.

`--stop` stopper og deaktiverer tjenesten. `--retire-key` tilbagekalder først nøglen og stopper og deaktiverer derefter tjenesten. Føj `--rotate-agent-key` til registreringskommandoen for at rotere nøglen. Genstart agenttjenesten, når nøglen er roteret. Hvis du registrerer igen efter `--retire-key`, skal du i stedet køre `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
