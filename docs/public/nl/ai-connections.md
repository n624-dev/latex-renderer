---
slug: ai-connections
category: AI en MCP
title: AI-verbindingen (Je eigen server)
description: Verbind ChatGPT of Claude met je eigen Renderer en beheer de toegang.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "af0819606207"
translatedFrom: "73262aaff6c1"
---

Gebruik deze handleiding om via de openbare gateway verbinding te maken met je eigen server. [AI-verbindingen (Deze site)](/nl/docs/mcp/)

De beheerde gateway stuurt verzoeken door. Voor de verwerking heb je een account nodig op een zelf gehoste LaTeX Renderer waarop AI-verbindingen zijn ingeschakeld. Je Renderer bewaart de documenten, taken en resultaten.

## De app toevoegen {#アプリを追加する}

De beheerder hoeft de HTTPS-relay of de agent maar één keer in te schakelen. De URL in beide tabellen hoort bij de **openbare gateway**.

**ChatGPT** — Schakel in de appinstellingen op het web de ontwikkelaarsmodus in en maak een app.

| Veld | Waarde |
| --- | --- |
| Naam | Een naam die je nog niet hebt gebruikt |
| URL van de MCP-server | `https://latex-mcp.n624.jp/mcp` |
| Authenticatie | OAuth |
| Client-ID en clientgeheim | Laat beide velden leeg |

**Claude** — Open bij de plug-ins het menu om er een toe te voegen en kies een aangepaste connector.

| Veld | Waarde |
| --- | --- |
| Server-URL | `https://latex-mcp.n624.jp/mcp` |
| Naam | Een naam naar keuze |
| Aanmeldmethode | OAuth (automatisch herkend) |
| OAuth-client | `Claude's OAuth client (CIMD)` |
| Extra headers | Geen |

De koppeling staat nog in geen van beide catalogi. Controleer je abonnement en de instellingen van je werkruimte.

Bij beide apps vraagt de gateway vervolgens om **het adres van je eigen LaTeX Renderer**, bijvoorbeeld `latex.example.com`. Meld je aan met je LaTeX Renderer-account. Gebruik voor een besloten server een verbindingscode.

Controleer wie toegang vraagt en waar je browser naartoe terugkeert. Als de domeinen hetzelfde zijn, zie je het domein maar één keer. Ga niet alleen af op **Naam opgegeven door de app (niet geverifieerd)**. Kies **Annuleren** bij een onverwacht verzoek of een onverwachte terugkeer naar een lokale app.

## Een verbinding met Renderer kiezen {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Heeft de beheerder openbare HTTPS-toegang op poort 443 ingesteld? Vul dan bij **Je LaTeX Renderer-adres** een hostnaam in, zoals `latex.example.com`, of plak het adres van de pagina uit je browser. Kies **Doorgaan**, meld je aan bij Renderer en geef toestemming.

### Agent {#エージェント}

Controleer of je Renderer kunt bereiken, bijvoorbeeld via je lokale netwerk of VPN.

1. Voor een besloten server moet de beheerder een agent registreren en starten die verbinding maakt met de gateway. Kies **Mijn server is niet bereikbaar via internet** → **Verbindingscode aanvragen**.
2. Meld je aan bij Renderer en open **AI-verbindingen** in je accountmenu. Ontbreekt die optie, voeg dan `/oauth/relay` toe aan het einde van het serveradres en open dat adres. Vul bij **Verbindingscode** de acht cijfers in en kies **Doorgaan**. Vanaf het openen van de toestemmingspagina heb je standaard vijf minuten om toegang te verlenen. Daarna verloopt de code.
3. Controleer de app en rechten. Kies **Toegang toestaan** en ga terug naar de oorspronkelijke browser voor **Goedkeuring controleren**.

### Machtigingen {#権限}

Standaard gelden `mcp:read` en `mcp:render`. Kies in Renderer apart of de app taken mag annuleren of opgeslagen projecten en resultaten mag verwijderen. Beide opties staan standaard uit. Voor verwijderen is lees- of rendertoegang nodig. Die kun je tegelijk geven. Maak opnieuw verbinding om rechten toe te voegen. Je ziet alleen toegestane tools. Vernieuw de lijst in de app als die verouderd is.

- **Documenten en resultaten bekijken** (`mcp:read`) — De app kan ook logboeken en instellingen lezen en bestanden downloaden.
- **Documenten maken, bewerken en converteren** (`mcp:render`) — De app kan ook bestanden aan een document toevoegen en eruit verwijderen.
- **De app toestaan conversies te stoppen** (`mcp:cancel`) — De app kan wachtende en lopende conversies stoppen.
- **Verwijderen van projecten en conversieresultaten toestaan** (`mcp:delete`) — De app kan ook revisies verwijderen, de bewaartermijn van resultaten wijzigen en de definitieve versie kiezen.

Bij oudere Renderers via HTTPS toont de gateway het lege selectievakje voor annuleren alleen als de app daarom vraagt. Verwijderen vereist een uitdrukkelijk verzoek en eerder verleende lees- of renderrechten.

Ga terug en kies een machtiging als daarom wordt gevraagd. Bij verbinding met een code via een oudere agent toont Renderer het standaard uitgeschakelde vakje voor annuleren alleen als de app daarom vraagt. U kunt zo geen toestemming geven om te verwijderen.

Controleer **Server**, **Account** en **Machtigingen** op de gateway. Kies **Verbinding bevestigen**.

**Eerste bericht om de verbinding te controleren**

> Kan ik LuaLaTeX en TikZ op deze server gebruiken? Controleer dit voordat je iets compileert.

## Bijlagen en downloads {#添付とダウンロード}

Als importeren vanuit ChatGPT is ingeschakeld, voeg je één TeX-zipbestand, 2–100 losse bestanden of één te controleren pdf toe (maximaal 20 MiB). De pdf en het rapport blijven na acceptatie een uur toegankelijk.

Standaard staat Renderer 20 MiB per zipbestand toe en na uitpakken in totaal 100 MiB voor maximaal 500 bestanden.

Bij HTTPS haalt Renderer de bijlagen op. Bij de agent doet de gateway dat.

Voor rechtstreekse bestandsoverdracht in Claude zijn een vermelding in de catalogus, een goedgekeurde host en een geschikt account nodig. Indien ingeschakeld accepteert Claude per upload één zipbestand, 1–10 niet-lege bestanden of één pdf ter controle en biedt het maximaal tien downloads per antwoord.

De voorbeeldconfiguratie staat in totaal 20 MiB per import via de agent en 200 MiB per download toe. Ook de limieten van client en server gelden. Open beveiligde pdf- en ziplinks in de browser waarin je toestemming gaf. Deel ze niet. Vraag na afloop (standaard tien minuten) een nieuwe link aan. Gebruik voor grote bestanden de webapp van Renderer.

## Verbindingen beheren {#接続を管理する}

Open [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) in de browser waarin je toestemming gaf. Maak na afloop (uiterlijk na 30 dagen) opnieuw verbinding vanuit de app.

- **Verbinding verbreken** — Stopt deze toegang en behoudt je documenten. Verwijder daarna de vermelding met **Verbinding vergeten**.
- **Verbindingsmethode wijzigen** — Bevestig de andere methode op dezelfde installatie met hetzelfde account. Je kunt de rechten niet uitbreiden of de looptijd verlengen.
- **Opnieuw aanmelden** — Geef bij een HTTPS-verzoek opnieuw dezelfde rechten met het oorspronkelijke account en kies **Aanmelding bevestigen**.

De gateway bewaart verbindingsgegevens, account-ID’s, eventuele weergavenamen van Renderer, toestemmingen en versleutelde HTTPS-inloggegevens. De privésleutel van de agent blijft lokaal. De gateway stuurt bronbestanden, bijlagen en resultaten door zonder ze blijvend op te slaan. Lees ook het privacybeleid van de AI-dienst.

## Problemen oplossen {#接続できないとき}

- **De verbinding met Renderer kon niet worden geverifieerd** — Controleer de openbare HTTPS-URL, de Renderer-versie en de relayinstellingen en probeer het opnieuw.
- `agent_upgrade_required` / `renderer_upgrade_required` — Vraag de beheerder de agent en Renderer bij te werken.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Vraag de beheerder de importinstellingen te controleren. Kijk bij een verlopen link eerst of de import gelukt is voordat je dezelfde bestanden opnieuw toevoegt.
- Controleer bij `invalid_client` het adres en registreer de app opnieuw.
- Begin opnieuw bij een ongeldige code. Laat bij **Offline** de agent controleren.
- Wacht bij **In onderhoud** of `429`. Controleer na een onderbreking de taak voordat je deze opnieuw indient.

## Serverbeheer {#管理者向けの操作}

Open **HTTPS-relay** in de serverinstellingen om het openbare adres te controleren. `/mcp` en `/.well-known/oauth-protected-resource/mcp` moeten via HTTPS op poort 443 bereikbaar zijn.

Je kunt de status ook opvragen met `sudo n624-latex server ai https status --json`. Bekijk de wijziging met `sudo n624-latex server ai https enable` of `sudo n624-latex server ai https disable` en herhaal de opdracht met `--approval ID` om te bevestigen. Normaal start Remote MCP opnieuw. Als de service is gestopt of uitgevallen, wordt de uitschakeling opgeslagen zonder de service te starten. Bij de volgende start blijft de relay uit. Bij uitschakelen blijft de gedeelde sleutel voor de agent behouden.

`server ai` accepteert ook de oude naam `server chatgpt`. Stel de configuratie uit met `--skip`. Registreer de agent met `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Configureer en start de dienst apart en controleer deze met `sudo n624-latex server ai --status`.

`--stop` stopt de dienst en schakelt deze uit. `--retire-key` trekt eerst de sleutel in, stopt daarna de dienst en schakelt deze uit. Voeg `--rotate-agent-key` toe aan de registratieopdracht om de sleutel te roteren. Start de agentservice opnieuw zodra de sleutel is geroteerd. Als je na `--retire-key` opnieuw registreert, voer dan in plaats daarvan `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` uit.
