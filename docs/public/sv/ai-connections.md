---
slug: ai-connections
category: AI och MCP
title: AI-anslutningar (Egen server)
description: Anslut ChatGPT eller Claude till din egen Renderer och hantera åtkomsten.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "afc5e4352888"
translatedFrom: "73262aaff6c1"
---

Använd den här guiden för att ansluta till din egen server via den offentliga gatewayen. [AI-anslutningar (Den här webbplatsen)](/sv/docs/mcp/)

Den centrala gatewayen vidarebefordrar förfrågningar. För att bearbeta dokument behöver du ett konto på en egen installation av LaTeX Renderer med AI-anslutningar aktiverade. Din Renderer sparar dokument, jobb och resultat.

## Lägg till appen {#アプリを追加する}

Administratören behöver bara aktivera HTTPS-reläet eller agenten en gång. Adressen i båda tabellerna går till **den offentliga gatewayen**.

**ChatGPT** — Aktivera utvecklarläget i appinställningarna på webben och skapa en app.

| Fält | Värde |
| --- | --- |
| Namn | Ett namn som du inte har använt tidigare |
| MCP-serverns URL | `https://latex-mcp.n624.jp/mcp` |
| Autentisering | OAuth |
| Klient-ID och klienthemlighet | Lämna båda fälten tomma |

**Claude** — Öppna menyn för att lägga till ett insticksprogram och välj en anpassad anslutning.

| Fält | Värde |
| --- | --- |
| Serverns URL | `https://latex-mcp.n624.jp/mcp` |
| Namn | Valfritt namn |
| Inloggningsmetod | OAuth (identifieras automatiskt) |
| OAuth-klient | `Claude's OAuth client (CIMD)` |
| Extra rubrikfält | Inga |

Integrationen finns ännu inte i någon av katalogerna. Kontrollera abonnemang och arbetsytans inställningar.

För båda apparna anger du sedan **adressen till din egen LaTeX Renderer** på gatewayens sida, till exempel `latex.example.com`. Logga in med ditt LaTeX Renderer-konto. Använd en anslutningskod för en privat server.

Kontrollera vem som begär åtkomst och vart webbläsaren återvänder. Om domänerna är samma visas domänen bara en gång. Lita inte enbart på **Namn som appen har angett (inte verifierat)**. Välj **Avbryt** vid oväntade förfrågningar eller om du oväntat skickas till en lokal app.

## Välj anslutningssätt {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Om administratören har aktiverat offentlig HTTPS på port 443 anger du ett värdnamn som `latex.example.com` under **Din adress till LaTeX Renderer** eller klistrar in sidans adress från webbläsaren. Välj **Fortsätt**, logga in i Renderer och godkänn åtkomsten.

### Agent {#エージェント}

Se till att du kan nå Renderer, till exempel via LAN eller VPN.

1. För en privat server måste administratören registrera och starta en agent som ansluter till gatewayen. Välj **Min server kan inte nås från internet** → **Hämta en anslutningskod**.
2. Logga in i Renderer och öppna **AI-anslutningar** i kontomenyn. Om alternativet saknas lägger du till `/oauth/relay` i slutet av serveradressen och öppnar den. Ange de åtta siffrorna under **Anslutningskod** och välj **Fortsätt**. Som standard har du fem minuter på dig att godkänna åtkomsten från det att du öppnar sidan för samtycke. Därefter upphör koden att gälla.
3. Kontrollera app och behörigheter. Välj **Tillåt åtkomst** och sedan **Kontrollera godkännandet** i den ursprungliga webbläsaren.

### Behörigheter {#権限}

Standardvalen är `mcp:read` och `mcp:render`. I Renderer väljer du separat om appen får avbryta jobb eller ta bort sparade projekt och resultat. Båda valen är avstängda från början. För att ta bort krävs läs- eller renderingsbehörighet som du kan ge samtidigt. Anslut igen för att lägga till behörigheter. Bara tillåtna verktyg visas. Uppdatera listan i appen om den är inaktuell.

- **Visa dokument och resultat** (`mcp:read`) — Appen kan också läsa loggar och inställningar och hämta filer.
- **Skapa, redigera och konvertera dokument** (`mcp:render`) — Appen kan också lägga till och ta bort filer i dokumentet.
- **Tillåt att appen stoppar konverteringar** (`mcp:cancel`) — Appen kan stoppa både köade och pågående konverteringar.
- **Tillåt radering av projekt och konverteringsresultat** (`mcp:delete`) — Appen kan även radera revisioner, ändra hur länge resultaten sparas och välja slutversion.

Med äldre Renderer via HTTPS visas en omarkerad ruta för avbrytning på gatewayen endast om appen begär det. Radering kräver en uttrycklig begäran och tidigare läs- eller renderingsbehörighet.

Om du uppmanas att välja en behörighet går du tillbaka och väljer en. När du ansluter med kod via en äldre agent visar Renderer en omarkerad ruta för att avbryta jobb bara om appen begär det. Du kan inte tillåta radering på det här sättet.

Kontrollera **Server**, **Konto** och **Behörigheter** på gatewayen. Välj **Bekräfta anslutningen**.

**Första meddelandet för att kontrollera anslutningen**

> Kan jag använda LuaLaTeX och TikZ på den här servern? Kontrollera det innan du kompilerar något.

## Bilagor och hämtningar {#添付とダウンロード}

Om import från ChatGPT är aktiverad kan du bifoga ett TeX-arkiv i ZIP-format, 2–100 separata filer eller en PDF för granskning (högst 20 MiB). PDF och rapport är tillgängliga i en timme efter godkänd import.

Som standard tillåter Renderer 20 MiB per ZIP och totalt 100 MiB för högst 500 uppackade filer.

Vid HTTPS hämtar Renderer bilagorna. Med agenten gör gatewayen det.

Inbyggd filöverföring i Claude kräver en katalogpost, godkänd värd och ett behörigt konto. När funktionen är aktiv tar Claude emot ett ZIP-arkiv, 1–10 icke-tomma filer eller en PDF för granskning per uppladdning. Du kan hämta högst tio filer per svar.

Exempelinställningarna tillåter totalt 20 MiB per agentimport och 200 MiB per hämtning. Även klientens och serverns gränser gäller. Öppna skyddade PDF- och ZIP-länkar i webbläsaren där du godkände åtkomsten. Dela dem inte. Begär en ny länk när den gamla löpt ut (normalt tio minuter). Använd Renderers webbapp för stora filer.

## Hantera anslutningar {#接続を管理する}

Öppna [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i webbläsaren där du godkände åtkomsten. Anslut igen från appen när tiden löpt ut (högst 30 dagar).

- **Koppla från** — Avslutar anslutningen och behåller dokumenten. Ta sedan bort posten med **Glöm anslutningen**.
- **Ändra anslutningssätt** — Bekräfta det andra sättet på samma installation och konto. Du kan inte utöka behörigheterna eller förlänga giltighetstiden.
- **Logga in igen** — Godkänn vid behov samma HTTPS-behörigheter med det ursprungliga kontot och välj **Bekräfta inloggningen**.

Gatewayen sparar anslutningsuppgifter, konto-ID, visningsnamn om Renderer anger dem, godkännanden och krypterade HTTPS-uppgifter. Agentens privata nyckel stannar på servern. Gatewayen förmedlar källfiler, bilagor och resultat utan att lagra dem permanent. Läs även AI-tjänstens integritetspolicy.

## Felsökning {#接続できないとき}

- **Anslutningen till Renderer kunde inte verifieras** — Kontrollera den publika HTTPS-adressen, Renderer-versionen och reläinställningarna och försök igen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Be administratören uppdatera agenten och Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Be administratören kontrollera importinställningarna. Om en länk har gått ut, kontrollera om importen lyckades innan du bifogar samma filer igen.
- Vid `invalid_client`, kontrollera adressen och registrera appen igen.
- Börja om vid ogiltig kod. Be administratören kontrollera agenten vid **Frånkopplad från nätet**.
- Vänta vid **Under underhåll** eller `429`. Kontrollera jobbet efter ett avbrott innan du skickar det igen.

## Serveradministration {#管理者向けの操作}

Öppna **HTTPS-relä** i serverinställningarna för att kontrollera den offentliga adressen. `/mcp` och `/.well-known/oauth-protected-resource/mcp` måste gå att nå via HTTPS på port 443.

Du kan också kontrollera status med `sudo n624-latex server ai https status --json`. Granska ändringen med `sudo n624-latex server ai https enable` eller `sudo n624-latex server ai https disable` och upprepa kommandot med `--approval ID` för att godkänna. Normalt startas Remote MCP om. Om tjänsten har stoppats eller kraschat sparas inställningen utan att tjänsten startas. Reläet förblir avstängt vid nästa start. Nyckeln som delas med agenten finns kvar när du stänger av reläet.

`server ai` godtar även det tidigare namnet `server chatgpt`. Skjut upp inställningen med `--skip`. Registrera agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Konfigurera och starta tjänsten separat och kontrollera den med `sudo n624-latex server ai --status`.

`--stop` stoppar och inaktiverar tjänsten. `--retire-key` återkallar först nyckeln och stoppar och inaktiverar sedan tjänsten. Lägg till `--rotate-agent-key` i registreringskommandot för att rotera nyckeln. Starta om agenttjänsten när nyckeln har roterats. Om du registrerar på nytt efter `--retire-key` kör du i stället `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
