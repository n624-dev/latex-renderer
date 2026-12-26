---
slug: ai-connections
category: AI og MCP
title: AI-forbindelser
description: Slut ChatGPT eller Claude til din egen Renderer, og administrer adgang.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "ce83b9e5d509"
translatedFrom: "893d60f9aa8c"
---

Den centrale gateway videresender forespørgsler. Dokumenterne behandles på din egen LaTeX Renderer. Du skal have en konto der, og AI-forbindelser skal være aktiveret. Din Renderer gemmer dokumenter, job og resultater.

## Tilføj appen {#アプリを追加する}

- **ChatGPT** · Opret en brugerdefineret app i appindstillingerne på nettet. Aktivér om nødvendigt udviklertilstand.
- **Claude** · Tilføj en brugerdefineret forbindelse i indstillingerne for forbindelser.

Integrationen står endnu ikke i nogen af katalogerne. Tjek abonnementet og arbejdsområdets indstillinger. Angiv `https://latex-mcp.n624.jp/mcp` som MCP-server, og opret forbindelse med OAuth.

Kontrollér domænet ved **Efter godkendelse tilbage til** og eventuelt **Anmodet af**. Stol ikke alene på **Navn oplyst af appen (ikke verificeret)**. Vælg **Annuller** ved en uventet anmodning eller en uventet omdirigering til en lokal app.

## Vælg forbindelsesmetode {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Hvis administratoren har konfigureret offentlig HTTPS på port 443 til gatewayen, skal du angive serveradressen med `/mcp` til sidst under **HTTPS-adresse til Renderer**, f.eks. `https://renderer.example.com/mcp`. Vælg **Opret forbindelse via HTTPS**, log ind på Renderer, og godkend adgangen.

### Agent {#エージェント}

Tjek, at du kan åbne Renderer, f.eks. via lokalnettet eller VPN.

1. Til en privat server skal administratoren registrere og starte en agent, som opretter forbindelse til gatewayen. Vælg **Brug en forbindelseskode**.
2. Log ind på Renderer, og åbn **AI-forbindelser** på `/oauth/relay`. Angiv de otte cifre under **Forbindelseskode**, og vælg **Fortsæt**. Som standard har du fem minutter til at godkende, fra du åbner godkendelsessiden. Derefter udløber koden.
3. Kontrollér app og tilladelser. Vælg **Tillad adgang** og derefter **Tjek godkendelsen** i den oprindelige browser.

### Tilladelser {#権限}

Standardvalgene er **Læse dokumenter** og **Oprette, redigere og rendere dokumenter**. Markér **Tillad annullering af renderingsjob**, hvis muligheden findes og er nødvendig. **Slette gemt indhold** kræver særskilt godkendelse efter tilladelse til læsning eller gengivelse.

Kontrollér **Installation**, **Konto** og **Tilladelser** på gatewayen. Vælg **Bekræft forbindelsen**.

## Vedhæftede filer og downloads {#添付とダウンロード}

Hvis import fra ChatGPT er aktiveret, kan du vedhæfte ét TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontrol (højst 20 MiB). PDF og rapport er tilgængelige i en time fra godkendt import.

Som standard tillader Renderer 20 MiB pr. ZIP og i alt 100 MiB for højst 500 udpakkede filer.

Med HTTPS henter Renderer filerne. Med agenten gør gatewayen det.

Indbygget filoverførsel i Claude kræver optagelse i kataloget, en godkendt vært og en berettiget konto. Når overførsel er aktiveret, accepterer Claude ét ZIP-arkiv, 1–10 filer med indhold eller én PDF til kontrol pr. upload. Du kan hente op til ti filer pr. svar.

Eksempelopsætningen tillader i alt 20 MiB pr. import via agenten og 200 MiB pr. download. Klientens og serverens grænser gælder også. Åbn beskyttede PDF- og ZIP-links i den browser, du brugte til godkendelse. Del dem ikke. Bed om et nyt link ved udløb (normalt ti minutter). Brug Renderers webapp til store filer.

## Administrer forbindelser {#接続を管理する}

Åbn [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i den browser, du brugte til godkendelse. Opret forbindelse igen fra appen, når adgangen udløber (senest efter 30 dage).

- **Afbryd forbindelsen** · Afbryder denne adgang og bevarer dokumenterne. Fjern derefter posten med **Glem forbindelsen**.
- **Skift forbindelsesmetode** · Bekræft den anden metode med samme konto på samme installation. Du kan ikke udvide rettighederne eller forlænge adgangen.
- **Log ind igen** · Godkend de samme tilladelser med den oprindelige konto, når HTTPS kræver det. Vælg **Bekræft login**.

Gatewayen gemmer forbindelsesdata, konto-id’er, godkendelser og krypterede HTTPS-legitimationsoplysninger. Agentens private nøgle bliver på din server. Gatewayen videresender kilder, bilag og resultater uden at gemme dem permanent. Læs også AI-tjenestens privatlivspolitik.

## Fejlfinding {#接続できないとき}

- **Forbindelsen til Renderer kunne ikke verificeres** · Kontrollér den offentlige HTTPS-adresse, Renderer-versionen og indstillingerne for videresendelse, og prøv igen.
- `agent_upgrade_required` / `renderer_upgrade_required` · Bed administratoren opdatere agenten og Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Bed administratoren tjekke importindstillingerne. Hvis et link er udløbet, så tjek, om importen lykkedes, før du vedhæfter de samme filer igen.
- Ved `invalid_client` skal du tjekke adressen og registrere appen igen.
- Start forfra ved ugyldig kode. Bed administratoren kontrollere agenten ved **Offline**.
- Vent ved **Under vedligeholdelse** eller `429`. Tjek jobbet efter en afbrydelse, inden du sender det igen.

## Serveradministration {#管理者向けの操作}

`server ai` accepterer også det gamle navn `server chatgpt`. Udskyd opsætningen med `--skip`. Registrer agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, konfigurer og start tjenesten separat. Tjek status med `sudo n624-latex server ai --status`.

`--stop` stopper og deaktiverer tjenesten. `--retire-key` tilbagekalder først nøglen og stopper og deaktiverer derefter tjenesten. Føj `--rotate-agent-key` til registreringskommandoen for at skifte nøgle. Genstart agenttjenesten, når nøglen er udskiftet. Hvis du registrerer igen efter `--retire-key`, skal du i stedet køre `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
