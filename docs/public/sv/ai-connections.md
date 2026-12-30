---
slug: ai-connections
category: AI och MCP
title: AI-anslutningar (Egen server)
description: Anslut ChatGPT eller Claude till din egen Renderer och hantera åtkomsten.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "9a37f5bc2efd"
translatedFrom: "c8b74e2519c7"
---

Använd den här guiden för att ansluta till din egen server via den offentliga gatewayen. [AI-anslutningar (Den här webbplatsen)](/sv/docs/mcp/)

Den centrala gatewayen vidarebefordrar förfrågningar. För att bearbeta dokument behöver du ett konto på en egen installation av LaTeX Renderer med AI-anslutningar aktiverade. Din Renderer sparar dokument, jobb och resultat.

## Lägg till appen {#アプリを追加する}

Administratören behöver bara aktivera HTTPS-reläet eller agenten en gång. Vid HTTPS anger du sedan din egen serveradress på gatewayens sida.

**Den offentliga katalogen i Claude**

Öppna `Connectors` → `Discover` och välj `LaTeX Renderer`. Välj `Connect` eller `Install` för att ansluta.

**Alternativ i Claude**

1. Välj `Add` → `Custom` → `Web` på sidan för anslutningar för att lägga till en anpassad anslutning.
2. Ange ett namn och den offentliga gatewayens URL `https://latex-mcp.n624.jp/mcp` och välj `Continue`.
3. Behåll de automatiskt identifierade OAuth-inställningarna. Välj `Use Claude’s published identity (Recommended)` under `OAuth client`. Välj `Add` utan att lägga till extra rubrikfält.

LaTeX Renderer finns ännu inte i ChatGPT:s katalog. Använd tabellen för att konfigurera ChatGPT eller en anpassad anslutning i Claude manuellt.

| Fält | ChatGPT | Claude |
| --- | --- | --- |
| Första steget | Aktivera utvecklarläget i appinställningarna på webben och skapa en app. | Välj `Add` → `Custom` → `Web` på sidan för anslutningar för att lägga till en anpassad anslutning. |
| Namn | Ett namn som du inte har använt tidigare | Valfritt namn |
| MCP-serverns URL | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Autentisering | OAuth | OAuth (identifieras automatiskt) |
| Klient-ID och klienthemlighet | Lämna båda fälten tomma | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Extra rubrikfält | — | Inga |

Kontrollera abonnemang och arbetsytans inställningar.

## Välj anslutningssätt {#renderer-への接続方式を選ぶ}

Kontrollera vem som begär åtkomst och vart webbläsaren återvänder. Om domänerna är samma visas domänen bara en gång. Lita inte enbart på **Namn som appen har angett (inte verifierat)**. Välj **Avbryt** vid oväntade förfrågningar eller om du oväntat skickas till en lokal app.

### HTTPS {#https}

Om administratören har aktiverat offentlig HTTPS på port 443 anger du ett värdnamn som `latex.example.com` under **Din adress till LaTeX Renderer** eller klistrar in sidans adress från webbläsaren. Välj **Fortsätt**, logga in i Renderer. Kontrollera kontot uppe till höger innan du godkänner.

### Agent {#エージェント}

Se till att du kan nå Renderer, till exempel via LAN eller VPN.

1. För en privat server måste administratören registrera och starta en agent som ansluter till gatewayen. Välj **Hämta en anslutningskod**.
2. Logga in i Renderer och öppna **AI-anslutningar** i kontomenyn. Om alternativet saknas lägger du till `/oauth/relay` i slutet av serveradressen och öppnar den. Ange de åtta siffrorna under **Anslutningskod** och välj **Fortsätt**. Som standard har du fem minuter på dig att godkänna åtkomsten från det att du öppnar sidan för samtycke. Därefter upphör koden att gälla.
3. Kontrollera app och behörigheter. Välj **Tillåt åtkomst** och sedan **Kontrollera godkännandet** i den ursprungliga webbläsaren.

### Behörigheter {#権限}

Standardvalen är `mcp:read` och `mcp:render`.

- **Visa dokument och resultat** (`mcp:read`) — Appen kan också läsa loggar och inställningar och hämta filer.
- **Skapa, redigera och konvertera dokument** (`mcp:render`) — Appen kan också lägga till och ta bort filer i dokumentet.
- **Tillåt att appen stoppar konverteringar** (`mcp:cancel`) — Appen kan stoppa både köade och pågående konverteringar.
- **Tillåt radering av projekt och konverteringsresultat** (`mcp:delete`) — Appen kan även radera revisioner, ändra hur länge resultaten sparas och välja slutversion.
- **Tillåt hämtning och registrering av personliga typsnitt** (`mcp:fonts:prepare`) — Appen får bara hämta och registrera dina egna typsnitt. Om du inte markerar rutan visas inte de tillhörande verktygen i listan. Av som standard. Den här versionen sparar bara ditt val. Den hämtar eller registrerar inga typsnitt. [Ändrade behörigheter sedan v1.12.2 Stable](/sv/docs/updates/#permission-changes)

I Renderer väljer du separat om appen får avbryta jobb eller ta bort sparade projekt och resultat. Båda valen är avstängda från början. För att ta bort krävs läs- eller renderingsbehörighet som du kan ge samtidigt. Anslut igen för att lägga till behörigheter. Bara tillåtna verktyg visas. Uppdatera listan i appen om den är inaktuell.

Med äldre Renderer via HTTPS visas en omarkerad ruta för avbrytning på gatewayen endast om appen begär det. Radering kräver en uttrycklig begäran och tidigare läs- eller renderingsbehörighet.

Om du uppmanas att välja en behörighet går du tillbaka och väljer en. När du ansluter med kod via en äldre agent visar Renderer en omarkerad ruta för att avbryta jobb bara om appen begär det. Du kan inte tillåta radering på det här sättet.

Kontrollera **Server**, **Konto** och **Behörigheter** på gatewayen. Välj **Bekräfta anslutningen**.

**Första meddelandet för att kontrollera anslutningen**

> Kan jag använda LuaLaTeX och TikZ på den här servern? Kontrollera det innan du kompilerar något.

## Bilagor och hämtningar {#添付とダウンロード}

**ChatGPT** kräver import via filernas URL:er. Vid HTTPS hämtar Renderer bilagorna. Med agenten gör gatewayen det.

Bifoga ett TeX-arkiv i ZIP-format, 2–100 separata filer eller en PDF för granskning (högst 20 MiB). PDF och rapport är tillgängliga i en timme efter godkänd import.

[Hämta resultatet av en bilageimport](/sv/docs/mcp/#添付の取り込み結果を確認する) / [Granska en PDF i ChatGPT](/sv/docs/mcp/#chatgptに添付したpdfを検査する)

Inbyggd filöverföring i **Claude** kräver en katalogpost, godkänd värd och ett behörigt konto. En anpassad anslutning räcker inte. Aktivera filöverföring i Claude. Direktuppladdning är avstängd som standard och kräver en profil med `mcp:render` som gatewayen har godkänt.

När funktionen är aktiv tar Claude emot ett ZIP-arkiv, 1–10 icke-tomma filer eller en PDF för granskning per uppladdning. Du kan hämta högst tio filer per svar.

Om du inte kan bifoga filer kan du ladda upp en ZIP-fil i [Renderers webbapp](/sv/docs/web/) eller [skicka den i delar](/sv/docs/mcp/#chunked-upload).

Som standard tillåter Renderer 20 MiB per ZIP och totalt 100 MiB för högst 500 uppackade filer.

Exempelinställningarna tillåter totalt 20 MiB per agentimport och 200 MiB per hämtning. Även klientens och serverns gränser gäller. Öppna skyddade PDF- och ZIP-länkar i webbläsaren där du godkände åtkomsten. Dela dem inte. Begär en ny länk när den gamla löpt ut (normalt tio minuter). Använd Renderers webbapp för stora filer.

## Hantera anslutningar {#接続を管理する}

Öppna [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) i webbläsaren där du godkände åtkomsten. Anslut igen från appen när tiden löpt ut (högst 30 dagar).

- **Koppla från** — Avslutar anslutningen och behåller dokumenten. Ta sedan bort posten med **Glöm anslutningen**.
- **Ändra anslutningssätt** — Bekräfta det andra sättet på samma installation och konto. Du kan inte utöka behörigheterna eller förlänga giltighetstiden.
- **Logga in igen** — Godkänn vid behov samma HTTPS-behörigheter med det ursprungliga kontot och välj **Bekräfta inloggningen**.

Gatewayen sparar anslutningsuppgifter, konto-ID, visningsnamn om Renderer anger dem, godkännanden och krypterade HTTPS-uppgifter. Agentens privata nyckel stannar på servern. Gatewayen förmedlar källfiler, bilagor och resultat utan att lagra dem permanent. Läs även AI-tjänstens integritetspolicy.

## Felsökning {#接続できないとき}

- Om två likadana bekräftelsesidor öppnas samtidigt efter inloggning via HTTPS behöver du bara bekräfta anslutningen på den ena.
- **Anslutningen till Renderer kunde inte verifieras** — Kontrollera den publika HTTPS-adressen, Renderer-versionen och reläinställningarna och försök igen.
- `agent_upgrade_required` / `renderer_upgrade_required` — Be administratören uppdatera agenten och Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Importen är avstängd. Be administratören aktivera den. [Bilagor i ChatGPT](/sv/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Kontrollera om filens ursprung är tillåtet. [Bilagor i ChatGPT](/sv/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Om en länk har gått ut, kontrollera om importen lyckades innan du bifogar samma filer igen. [Hämta resultatet av en bilageimport](/sv/docs/mcp/#添付の取り込み結果を確認する)
- Vänta `retryAfterSeconds` sekunder vid `gateway_busy`. Kontrollera resultatet innan du upprepar en skrivning om svaret uteblir.
- `SVG_NOT_RETRYABLE` — Försök bara skapa SVG igen om PDF-filen skapades och SVG misslyckades.
- `RETENTION_CONFLICT` — Kontrollera lagringsläge och aktuella skydd. Fäst bara oskyddade resultat i individuellt läge. Ta bara bort befintliga skydd. Ändra utgångstiden bara för tillgängliga, oskyddade resultat som inte längre används.
- Vid `invalid_client`, kontrollera adressen och registrera appen igen.
- Börja om vid ogiltig kod. Be administratören kontrollera agenten vid **Frånkopplad från nätet**.
- Vänta vid **Under underhåll** eller `429`. Kontrollera jobbet efter ett avbrott innan du skickar det igen.

## Serveradministration {#管理者向けの操作}

- [Anslut Renderer till den offentliga gatewayen](/sv/docs/self-hosting/#ai-relay)
- [Bilagor i ChatGPT](/sv/docs/self-hosting/#chatgpt-attachments)
- [Driva en egen offentlig gateway](/sv/docs/self-hosting/#public-mcp-gateway)
