---
slug: security
category: Felsökning och säkerhet
title: Säkerhet för konton och dokument
description: Skydda inloggningsuppgifter och inskickade filer och förstå åtkomstgränserna för renderaren och administrationen.
navOrder: 71
updated: "2026-12-28"
since: "v1.0.0"
revision: "39eac7520821"
translatedFrom: "0b1f8af4afb9"
---

- Om en API-nyckel läcker, be genast administratören att återkalla den och utfärda en ny.
- Rapportera sårbarheter via [det privata formuläret på GitHub](https://github.com/n624-dev/latex-renderer/security/advisories/new). Publicera inte detaljerna i ett öppet ärende.

## Inloggningsuppgifter {#資格情報}

- Skriv inte API-nycklar i kommandoargument (synliga genom bland annat `ps`), webbadresser, Git-arkiv, loggar eller AI-konversationer.
- För lokal lagring använder du DPAPI i Windows eller en fil med läge `0600` som bara ägaren kan läsa i Linux och macOS.
- Använd webbläsarlösenord, OIDC-klienthemligheter och sessionskakor enbart för avsett ändamål. Håll dem skilda från CLI- och API-nycklar (`lrk_` och `lra_`).

## Projekt {#プロジェクト}

Alla LaTeX-källor och bilagor behandlas som otillförlitliga indata. Symboliska länkar, skalåtkomst från TeX, externa kommandon och nätverksanslutningar utanför containern är avstängda. Respektera isolering, tidsgränser och filgränser.

## Publika ytor och administration {#公開領域と管理領域}

**Behörighet att hämta indatafiler** — Kontrollera visningsnamnet eller nyckelns namn, ID och aktuell behörighet innan du tillåter hämtning av andra användares indatafiler. Endast ägare kan ge administratörer och API-nycklar för administration åtkomst var för sig. Åtkomst är avstängd som standard även för `admin:*`. Orsak och resultat loggas för varje hämtning via administrationen. Om åtkomsten ändras innan du bekräftar öppnar du fönstret igen och kontrollerar den aktuella inställningen. API-nyckeln återkallas inte när behörigheten tas bort.

Utan direkt lagring på disk kan du hämta högst 32 MiB. För större filer använder du en webbläsare med direkt lagring eller administratörens CLI med strömning och en separat godkänd nyckel.

En användare med rollen Administratör kan inte hämta indatafiler från ett konto med rollen Ägare, även om användaren har behörighet att hämta filer. Vid hämtning via administrationen måste även användaren som granskar filerna i webbläsaren eller kontot bakom API-nyckeln för administration ha rollen Ägare. Användaren i webbläsaren eller nyckeln som används måste ha fått separat behörighet att hämta filer.

Endast aktiva administratörer och ägare kan få åtkomst. Administratörsnyckeln måste vara giltig och tjänstekontot måste vara aktivt och tillhöra en av dessa användare. Du kan återkalla åtkomsten även efter att nyckeln har gått ut.

Administratörer kan utfärda eller rotera renderingsnycklar för tjänstekonton som tillhör användare utan rollen Ägare. För ägares tjänstekonton får bara ägare göra det. Med `render:read:own` kan den som utfärdar eller roterar nyckeln lista och läsa användarens indatafiler och läsa resultaten utan behörighet att hämta filer via administrationen. Lyckade utfärdanden och rotationer registreras i granskningsloggen.

Publika guider och nedladdningar, inloggningsskyddade sidor (`/app/` och `/admin/`) och renderings-API:t har separata sökvägar under ett och samma kanoniska HTTPS-ursprung.

- **Nätverksgräns.** I Cloudflare-profilen är Tunnel/Workers den enda ingången. I standalone-profilen är det en omvänd TLS-proxy. Alla applikationstjänster lyssnar på loopbackgränssnittet. Internt API, SQLite och administrationssocklar hålls privata. Inloggningsskyddade områden ingår inte i sökmotorernas index.
- **Autentisering och webbläsarsessioner.** Inloggning via extern identitetsleverantör kräver exakt matchning av `provider + issuer + subject`. E-post och visningsnamn kopplar inte automatiskt ihop konton. Servern kan återkalla en session omedelbart. Förfrågningar som ändrar tillstånd kräver exakt matchning av `Origin` och en sessionsbunden CSRF-token. Lösenord skyddas med `scrypt` och en extra hemlighet (pepper) som ägs av root. För publik drift behövs också begränsning av anslutningar och anropsfrekvens på proxyn samt DDoS-skydd hos leverantören. Endast verifierad identitet länkas vid godkännande. Begäran kräver samma ursprung och skapar ingen session.
- **Remote MCP.** `/mcp`, OAuth:s tokenändpunkt och metadata för tjänsteidentifiering är publikt tillgängliga. Verktygsanrop kräver en kortlivad Bearer-token med begränsad målgrupp och behörighet. Auktoriseringen använder webbläsarsessionen från `/app/` och knyter uttryckligen åtkomsten till en befintlig aktiv användare.
  - Standardsvaret (`content`) innehåller endast ägaravgränsade ID:n, status, markörer och begränsad diagnostik som krävs för nästa steg. Sökvägar och diagnostik med ursprung hos användaren returneras som otillförlitliga data, med styrtecken borttagna och gränser för längd och antal.
  - Standardinnehållet `content` och diagnostikloggarna utelämnar OAuth-token, API-nycklar, biljetter, rå base64, fullständiga källfiler och loggar, stackspår, Access-subjekt och interna serversökvägar. Fullständiga PDF-filer och loggar kan bara läsas som resurser efter förnyad ägarkontroll.

## Lokalt webbgränssnitt för inställningar {#local-setup-web-ui}

`n624-latex setup --gui` lyssnar endast på en slumpmässig port på `127.0.0.1` på den lokala datorn.

- Fragmentet (`#...`) i adressen som CLI öppnar innehåller en starttoken för engångsbruk. Webbläsaren tar genast bort den ur historiken och byter den mot en kortlivad session.
- Alla API-anrop kräver exakt matchning av `Origin`, en Bearer-session och en separat CSRF-token. CORS är avstängt, Host och klientens loopbackadress kontrolleras och gränssnittet tillämpar strikt CSP, `frame-ancestors 'none'` och `no-store`.
- Den angivna nyckeln lämnas bara till sparåtgärden och ingår inte i svar om status, diagnostik eller testkonvertering. Gränssnittet stängs efter 30 minuters inaktivitet eller 2 timmar från start.

## Signeringsnycklar för biljetter {#ticket-keys}

Rotera nyckeln i serverinställningarna. Ta normalt bort den gamla nyckeln efter 35 minuter. Vid en läcka ska ägaren genast återkalla den under Administration → System. Dess öppna biljetter slutar gälla. `n624-latex admin ticket-keys revoke --help`
