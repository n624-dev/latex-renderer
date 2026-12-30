---
slug: ai-connections
category: AI og MCP
title: AI-forbindelser (Egen server)
description: Slut ChatGPT eller Claude til din egen Renderer, og administrer adgang.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "497aa4fdcf1a"
translatedFrom: "c8b74e2519c7"
---

Brug denne vejledning til at oprette forbindelse til din egen server via den offentlige gateway. [AI-forbindelser (Dette websted)](/da/docs/mcp/)

Den centrale gateway videresender forespørgsler. Dokumenterne behandles på din egen LaTeX Renderer. Du skal have en konto der, og AI-forbindelser skal være aktiveret. Din Renderer gemmer dokumenter, job og resultater.

## Tilføj appen {#アプリを追加する}

Administratoren skal kun aktivere HTTPS-relæet eller agenten én gang. Ved HTTPS angiver du din egen serveradresse på gatewayens side bagefter.

**Det offentlige katalog i Claude**

Åbn `Connectors` → `Discover`, og vælg `LaTeX Renderer`. Vælg `Connect` eller `Install` for at oprette forbindelse.

**Alternativ i Claude**

1. Vælg `Add` → `Custom` → `Web` på siden med forbindelser for at tilføje en brugerdefineret forbindelse.
2. Angiv et navn og den offentlige gateways URL `https://latex-mcp.n624.jp/mcp`, og vælg `Continue`.
3. Behold de registrerede OAuth-indstillinger. Vælg `Use Claude’s published identity (Recommended)` under `OAuth client`. Vælg `Add` uden at tilføje ekstra HTTP-headere.

LaTeX Renderer findes endnu ikke i ChatGPTs katalog. Brug tabellen til manuel opsætning i ChatGPT eller til en brugerdefineret forbindelse i Claude.

| Felt | ChatGPT | Claude |
| --- | --- | --- |
| Første trin | Slå udviklertilstand til i appindstillingerne på nettet, og opret en app. | Vælg `Add` → `Custom` → `Web` på siden med forbindelser for at tilføje en brugerdefineret forbindelse. |
| Navn | Et navn, du ikke har brugt før | Valgfrit navn |
| MCP-serverens URL | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Godkendelse | OAuth | OAuth (registreres automatisk) |
| Klient-id og klienthemmelighed | Lad begge felter stå tomme | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Ekstra HTTP-headere | — | Ingen |

Tjek abonnementet og arbejdsområdets indstillinger.

## Vælg forbindelsesmetode {#renderer-への接続方式を選ぶ}

Kontrollér, hvem der beder om adgang, og hvor browseren vender tilbage til. Hvis domænerne er ens, vises domænet kun én gang. Stol ikke alene på **Navn oplyst af appen (ikke verificeret)**. Vælg **Annuller** ved en uventet anmodning eller en uventet omdirigering til en lokal app.

### HTTPS {#https}

Hvis administratoren har konfigureret offentlig HTTPS på port 443, skal du angive et værtsnavn som `latex.example.com` under **Din adresse til LaTeX Renderer** eller indsætte sidens adresse fra browseren. Vælg **Fortsæt**, log ind på Renderer. Tjek kontoen øverst til højre, før du godkender.

### Agent {#エージェント}

Tjek, at du kan åbne Renderer, f.eks. via lokalnettet eller VPN.

1. Til en privat server skal administratoren registrere og starte en agent, som opretter forbindelse til gatewayen. Vælg **Hent en forbindelseskode**.
2. Log ind på Renderer, og åbn **AI-forbindelser** i kontomenuen. Hvis punktet mangler, skal du tilføje `/oauth/relay` sidst i serveradressen og åbne den. Angiv de otte cifre under **Forbindelseskode**, og vælg **Fortsæt**. Som standard har du fem minutter til at godkende, fra du åbner godkendelsessiden. Derefter udløber koden.
3. Kontrollér app og tilladelser. Vælg **Tillad adgang** og derefter **Tjek godkendelsen** i den oprindelige browser.

### Tilladelser {#権限}

Standardvalgene er `mcp:read` og `mcp:render`.

- **Se dokumenter og resultater** (`mcp:read`) — Appen kan også læse logfiler og indstillinger og hente filer.
- **Opret, rediger og konverter dokumenter** (`mcp:render`) — Appen kan også tilføje og fjerne filer i dokumentet.
- **Tillad at stoppe konverteringer** (`mcp:cancel`) — Appen kan stoppe både ventende og igangværende konverteringer.
- **Tillad sletning af projekter og konverteringsresultater** (`mcp:delete`) — Appen kan også slette revisioner, ændre hvor længe resultaterne gemmes og vælge den endelige version.
- **Tillad hentning og registrering af personlige skrifttyper** (`mcp:fonts:prepare`) — Appen må kun hente og registrere dine egne skrifttyper. Hvis du ikke markerer feltet, vises de tilhørende værktøjer ikke på listen. Som standard er feltet ikke markeret. Denne version gemmer kun dit valg. Den henter eller registrerer ingen skrifttyper. [Ændrede tilladelser siden v1.12.2 Stable](/da/docs/updates/#permission-changes)

Vælg separat i Renderer, om appen må annullere job eller slette gemte projekter og resultater. Begge valg er slået fra som standard. Sletning kræver adgang til læsning eller rendering, som du kan give samtidig. Opret forbindelse igen for at tilføje tilladelser. Kun tilladte værktøjer vises. Opdater listen i appen, hvis den er forældet.

Med ældre Renderer via HTTPS viser gatewayen kun et tomt afkrydsningsfelt til annullering, hvis appen beder om det. Sletning kræver en udtrykkelig anmodning og tidligere læse- eller gengivelsesadgang.

Hvis du bliver bedt om at vælge en tilladelse, skal du gå tilbage og vælge en. Når du opretter forbindelse med kode via en ældre agent, viser Renderer kun et tomt afkrydsningsfelt for annullering, hvis appen beder om det. Du kan ikke tillade sletning på denne måde.

Kontrollér **Server**, **Konto** og **Tilladelser** på gatewayen. Vælg **Bekræft forbindelsen**.

**Første besked til at kontrollere forbindelsen**

> Kan jeg bruge LuaLaTeX og TikZ på denne server? Tjek det, før du kompilerer noget.

## Vedhæftede filer og downloads {#添付とダウンロード}

**ChatGPT** kræver import via filernes URL’er. Med HTTPS henter Renderer filerne. Med agenten gør gatewayen det.

Vedhæft ét TeX-arkiv i ZIP-format, 2–100 enkeltfiler eller én PDF til kontrol (højst 20 MiB). PDF og rapport er tilgængelige i en time fra godkendt import.

[Find resultatet af import af vedhæftninger](/da/docs/mcp/#添付の取り込み結果を確認する) / [Kontrollér en PDF i ChatGPT](/da/docs/mcp/#chatgptに添付したpdfを検査する)

Indbygget filoverførsel i **Claude** kræver optagelse i kataloget, en godkendt vært og en berettiget konto. En brugerdefineret forbindelse er ikke nok. Slå filoverførsel til i Claude. Direkte upload er som standard slået fra og kræver en profil med `mcp:render`, som gatewayen har godkendt.

Når overførsel er aktiveret, accepterer Claude ét ZIP-arkiv, 1–10 filer med indhold eller én PDF til kontrol pr. upload. Du kan hente op til ti filer pr. svar.

Kan du ikke vedhæfte filer, kan du uploade et ZIP-arkiv i [Renderers webapp](/da/docs/web/) eller [sende det i dele](/da/docs/mcp/#chunked-upload).

Som standard tillader Renderer 20 MiB pr. ZIP og i alt 100 MiB for højst 500 udpakkede filer.

Eksempelopsætningen tillader i alt 20 MiB pr. import via agenten og 200 MiB pr. download. Klientens og serverens grænser gælder også. Åbn beskyttede PDF- og ZIP-links i den browser, du brugte til godkendelse. Del dem ikke. Bed om et nyt link ved udløb (normalt ti minutter). Brug Renderers webapp til store filer.

## Administrer forbindelser {#接続を管理する}

Åbn [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i den browser, du brugte til godkendelse. Opret forbindelse igen fra appen, når adgangen udløber (senest efter 30 dage).

- **Afbryd forbindelsen** — Afbryder denne adgang og bevarer dokumenterne. Fjern derefter posten med **Glem forbindelsen**.
- **Skift forbindelsesmetode** — Bekræft den anden metode med samme konto på samme installation. Du kan ikke udvide rettighederne eller forlænge adgangen.
- **Log ind igen** — Godkend de samme tilladelser med den oprindelige konto, når HTTPS kræver det. Vælg **Bekræft login**.

Gatewayen gemmer forbindelsesdata, konto-id’er, eventuelle visningsnavne fra Renderer, godkendelser og krypterede HTTPS-legitimationsoplysninger. Agentens private nøgle bliver på din server. Gatewayen videresender kilder, bilag og resultater uden at gemme dem permanent. Læs også AI-tjenestens privatlivspolitik.

## Fejlfinding {#接続できないとき}

- Hvis to ens bekræftelsessider åbnes samtidig, når du logger ind via HTTPS, skal du kun bekræfte forbindelsen på den ene.
- **Forbindelsen til Renderer kunne ikke verificeres** — Kontrollér den offentlige HTTPS-adresse, Renderer-versionen og indstillingerne for videresendelse, og prøv igen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Bed administratoren opdatere agenten og Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Import er slået fra. Bed administratoren slå den til. [Vedhæftede filer i ChatGPT](/da/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Tjek, om filens oprindelse er tilladt. [Vedhæftede filer i ChatGPT](/da/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Hvis et link er udløbet, så tjek, om importen lykkedes, før du vedhæfter de samme filer igen. [Find resultatet af import af vedhæftninger](/da/docs/mcp/#添付の取り込み結果を確認する)
- Vent `retryAfterSeconds` sekunder ved `gateway_busy`. Hvis svaret udebliver, så tjek resultatet, før du gentager en skrivehandling.
- `SVG_NOT_RETRYABLE` — Prøv kun SVG igen, hvis PDF’en blev oprettet, og SVG mislykkedes.
- `RETENTION_CONFLICT` — Tjek lagringstilstanden og den aktuelle beskyttelse. Fastgør kun ubeskyttede resultater i individuel tilstand. Fjern kun eksisterende beskyttelse. Skift kun udløb for tilgængelige, ubeskyttede resultater, der ikke længere er i brug.
- Ved `invalid_client` skal du tjekke adressen og registrere appen igen.
- Start forfra ved ugyldig kode. Bed administratoren kontrollere agenten ved **Offline**.
- Vent ved **Under vedligeholdelse** eller `429`. Tjek jobbet efter en afbrydelse, inden du sender det igen.

## Serveradministration {#管理者向けの操作}

- [Forbind Renderer med den offentlige gateway](/da/docs/self-hosting/#ai-relay)
- [Vedhæftede filer i ChatGPT](/da/docs/self-hosting/#chatgpt-attachments)
- [Drift af din egen offentlige gateway](/da/docs/self-hosting/#public-mcp-gateway)
