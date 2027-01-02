---
slug: ai-connections
category: AI en MCP
title: AI-verbindingen (Je eigen server)
description: Verbind ChatGPT of Claude met je eigen Renderer en beheer de toegang.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "3afa89f08519"
translatedFrom: "dfd0754ec736"
---

Gebruik deze handleiding om via de openbare gateway verbinding te maken met je eigen server. [AI-verbindingen (Deze site)](/nl/docs/mcp/)

De beheerde gateway stuurt verzoeken door. Voor de verwerking heb je een account nodig op een zelf gehoste LaTeX Renderer waarop AI-verbindingen zijn ingeschakeld. Je Renderer bewaart de documenten, taken en resultaten.

## De app toevoegen {#アプリを追加する}

De beheerder hoeft de HTTPS-relay of de agent maar één keer in te schakelen.

### Toevoegen vanuit de Claude-directory {#claude-のディレクトリから追加する}

1. Open [LaTeX Renderer in de Claude-directory](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) en voeg het toe. Er zit een skill bij die Claude uitlegt hoe het werkt.
2. Verbind de meegeleverde connector. Ga verder met [Een verbinding met Renderer kiezen](#renderer-への接続方式を選ぶ) zodra de gatewaypagina opent.

### Handmatig registreren {#手動で登録する}

Registreer voor ChatGPT, of als je de Claude-directory niet kunt gebruiken, de URL van de openbare gateway. Bij HTTPS vul je daarna op de gatewaypagina je eigen serveradres in.

| Veld | ChatGPT | Claude |
| --- | --- | --- |
| Eerste stap | Schakel in de appinstellingen op het web de ontwikkelaarsmodus in en maak een app. | Open bij de plug-ins het menu om er een toe te voegen en kies een aangepaste connector. |
| Naam | Een naam die je nog niet hebt gebruikt | Een naam naar keuze |
| URL van de MCP-server | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Authenticatie | OAuth | OAuth (automatisch herkend) |
| Client-ID en clientgeheim | Laat beide velden leeg | — |
| OAuth-client | — | `Claude's OAuth client (CIMD)` |
| Extra headers | — | Geen |

De integratie staat nog niet in de ChatGPT-directory. Controleer je abonnement en de instellingen van je werkruimte.

## Een verbinding met Renderer kiezen {#renderer-への接続方式を選ぶ}

Controleer wie toegang vraagt en waar je browser naartoe terugkeert. Als de domeinen hetzelfde zijn, zie je het domein maar één keer. Ga niet alleen af op **Naam opgegeven door de app (niet geverifieerd)**. Kies **Annuleren** bij een onverwacht verzoek of een onverwachte terugkeer naar een lokale app.

### HTTPS {#https}

Heeft de beheerder openbare HTTPS-toegang op poort 443 ingesteld? Vul dan bij **Je LaTeX Renderer-adres** een hostnaam in, zoals `latex.example.com`, of plak het adres van de pagina uit je browser. Kies **Doorgaan**, meld je aan bij Renderer. Controleer voor je toestemming geeft het account rechtsboven.

### Agent {#エージェント}

Controleer of je Renderer kunt bereiken, bijvoorbeeld via je lokale netwerk of VPN.

1. Voor een besloten server moet de beheerder een agent registreren en starten die verbinding maakt met de gateway. Kies **Verbindingscode aanvragen**.
2. Meld je aan bij Renderer en open **AI-verbindingen** in je accountmenu. Ontbreekt die optie, voeg dan `/oauth/relay` toe aan het einde van het serveradres en open dat adres. Vul bij **Verbindingscode** de acht cijfers in en kies **Doorgaan**. Vanaf het openen van de toestemmingspagina heb je standaard vijf minuten om toegang te verlenen. Daarna verloopt de code.
3. Controleer de app en rechten. Kies **Toegang toestaan** en ga terug naar de oorspronkelijke browser voor **Goedkeuring controleren**.

### Machtigingen {#権限}

Standaard gelden `mcp:read` en `mcp:render`.

- **Documenten en resultaten bekijken** (`mcp:read`) — De app kan ook logboeken en instellingen lezen en bestanden downloaden.
- **Documenten maken, bewerken en converteren** (`mcp:render`) — De app kan ook bestanden aan een document toevoegen en eruit verwijderen.
- **De app toestaan conversies te stoppen** (`mcp:cancel`) — De app kan wachtende en lopende conversies stoppen.
- **Verwijderen van projecten en conversieresultaten toestaan** (`mcp:delete`) — De app kan ook revisies verwijderen, de bewaartermijn van resultaten wijzigen en de definitieve versie kiezen.
- **Persoonlijke lettertypen downloaden en registreren toestaan** (`mcp:fonts:prepare`) — De app mag alleen uw eigen lettertypen downloaden en registreren. Als u dit vakje niet aanvinkt, verschijnen de bijbehorende hulpmiddelen niet in de lijst. Standaard uitgeschakeld. Deze versie bewaart alleen uw keuze en downloadt of registreert geen lettertypen. [Gewijzigde rechten sinds v1.12.2 Stable](/nl/docs/updates/#permission-changes)

Kies in Renderer apart of de app taken mag annuleren of opgeslagen projecten en resultaten mag verwijderen. Beide opties staan standaard uit. Voor verwijderen is lees- of rendertoegang nodig. Die kun je tegelijk geven. Maak opnieuw verbinding om rechten toe te voegen. Je ziet alleen toegestane tools. Vernieuw de lijst in de app als die verouderd is.

Bij oudere Renderers via HTTPS toont de gateway het lege selectievakje voor annuleren alleen als de app daarom vraagt. Verwijderen vereist een uitdrukkelijk verzoek en eerder verleende lees- of renderrechten.

Ga terug en kies een machtiging als daarom wordt gevraagd. Bij verbinding met een code via een oudere agent toont Renderer het standaard uitgeschakelde vakje voor annuleren alleen als de app daarom vraagt. U kunt zo geen toestemming geven om te verwijderen.

Controleer **Server**, **Account** en **Machtigingen** op de gateway. Ontbreekt het adres of de accountnaam? Klap de vermelding uit om de ID te controleren. Kies **Verbinding toestaan** als alles klopt.

**Eerste bericht om de verbinding te controleren**

> Kan ik LuaLaTeX en TikZ op deze server gebruiken? Controleer dit voordat je iets compileert.

## Bijlagen en downloads {#添付とダウンロード}

Voor **ChatGPT** moet import via bestands-URL’s aanstaan. Bij HTTPS haalt Renderer de bijlagen op. Bij de agent doet de gateway dat.

Voeg één TeX-zipbestand, 2–100 losse bestanden of één te controleren pdf toe (maximaal 20 MiB). De pdf en het rapport blijven na acceptatie een uur toegankelijk.

[Het resultaat van een bijlage-import ophalen](/nl/docs/mcp/#添付の取り込み結果を確認する) / [Een pdf-bijlage in ChatGPT controleren](/nl/docs/mcp/#chatgptに添付したpdfを検査する)

Voor rechtstreekse bestandsoverdracht in **Claude** zijn een vermelding in de catalogus, een goedgekeurde host en een geschikt account nodig. Een aangepaste connector alleen volstaat niet. Zet bestandsoverdracht aan in Claude. Rechtstreekse uploads staan standaard uit en vereisen een door de gateway toegelaten profiel met `mcp:render`.

Indien ingeschakeld accepteert Claude per upload één zipbestand, 1–10 niet-lege bestanden of één pdf ter controle en biedt het maximaal tien downloads per antwoord.

Kun je geen bestanden meesturen, upload dan een ZIP in [de webapp van Renderer](/nl/docs/web/) of [stuur die in delen](/nl/docs/mcp/#chunked-upload).

Standaard staat Renderer 20 MiB per zipbestand toe en na uitpakken in totaal 100 MiB voor maximaal 500 bestanden.

De voorbeeldconfiguratie staat in totaal 20 MiB per import via de agent en 200 MiB per download toe. Ook de limieten van client en server gelden. Open beveiligde pdf- en ziplinks in de browser waarin je toestemming gaf. Deel ze niet. Vraag na afloop (standaard tien minuten) een nieuwe link aan. Gebruik voor grote bestanden de webapp van Renderer.

## Verbindingen beheren {#接続を管理する}

Open [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) in de browser waarin je toestemming gaf. Maak na afloop (uiterlijk na 30 dagen) opnieuw verbinding vanuit de app.

- **Verbinding verbreken** — Stopt deze toegang en behoudt je documenten. Verwijder daarna de vermelding met **Verbinding vergeten**.
- **Verbindingsmethode wijzigen** — Bevestig de andere methode op dezelfde installatie met hetzelfde account. Je kunt de rechten niet uitbreiden of de looptijd verlengen.
- **Opnieuw aanmelden** — Geef bij een HTTPS-verzoek opnieuw dezelfde rechten met het oorspronkelijke account en kies **Aanmelding bevestigen**.

De gateway bewaart verbindingsgegevens, account-ID’s, eventuele weergavenamen van Renderer, toestemmingen en versleutelde HTTPS-inloggegevens. De privésleutel van de agent blijft lokaal. De gateway stuurt bronbestanden, bijlagen en resultaten door zonder ze blijvend op te slaan. Lees ook het privacybeleid van de AI-dienst.

## Problemen oplossen {#接続できないとき}

- Als na het aanmelden via HTTPS twee identieke bevestigingspagina’s tegelijk openen, bevestig de verbinding dan op één van beide pagina’s.
- **De verbinding met Renderer kon niet worden geverifieerd** — Controleer de openbare HTTPS-URL, de Renderer-versie en de relayinstellingen en probeer het opnieuw.
- `agent_upgrade_required` / `renderer_upgrade_required` — Vraag de beheerder de agent en Renderer bij te werken.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Importeren staat uit. Vraag de beheerder om het aan te zetten. [Bijlagen in ChatGPT](/nl/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Controleer of de oorsprong van het bestand is toegestaan. [Bijlagen in ChatGPT](/nl/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Kijk bij een verlopen link eerst of de import gelukt is voordat je dezelfde bestanden opnieuw toevoegt. [Het resultaat van een bijlage-import ophalen](/nl/docs/mcp/#添付の取り込み結果を確認する)
- Wacht bij `gateway_busy` `retryAfterSeconds` seconden. Controleer bij een ontbrekend antwoord het resultaat voordat je een schrijfactie herhaalt.
- `SVG_NOT_RETRYABLE` — Probeer SVG alleen opnieuw als de PDF is gemaakt en SVG is mislukt.
- `RETENTION_CONFLICT` — Controleer de opslagmodus en bestaande beveiligingen. Alleen in de individuele modus kun je onbeveiligde resultaten vastzetten. Hef alleen bestaande beveiligingen op. Wijzig de vervaldatum alleen voor beschikbare, onbeveiligde resultaten die niet meer in gebruik zijn.
- Controleer bij `invalid_client` het adres en registreer de app opnieuw.
- Begin opnieuw bij een ongeldige code. Laat bij **Offline** de agent controleren.
- Wacht bij **In onderhoud** of `429`. Controleer na een onderbreking de taak voordat je deze opnieuw indient.

## Serverbeheer {#管理者向けの操作}

- [Renderer verbinden met de openbare gateway](/nl/docs/self-hosting/#ai-relay)
- [Bijlagen in ChatGPT](/nl/docs/self-hosting/#chatgpt-attachments)
- [Je eigen openbare gateway beheren](/nl/docs/self-hosting/#public-mcp-gateway)
