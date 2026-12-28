---
slug: security
category: Problemen oplossen en beveiliging
title: Beveiliging van accounts en documenten
description: Bescherm inloggegevens en ingezonden bestanden en lees hoe de toegang tot de renderer en het beheer is afgebakend.
navOrder: 71
updated: "2026-12-28"
since: "v1.0.0"
revision: "0e0585bebd11"
translatedFrom: "0b1f8af4afb9"
---

- Vraag de beheerder onmiddellijk om een gelekte API-sleutel in te trekken en een nieuwe uit te geven.
- Meld kwetsbaarheden via het [besloten formulier op GitHub](https://github.com/n624-dev/latex-renderer/security/advisories/new). Deel de details niet in een openbaar issue.

## Inloggegevens {#資格情報}

- Neem API-sleutels niet op in opdrachtargumenten (zichtbaar via onder andere `ps`), URL's, Git-repository's, logbestanden of gesprekken met AI-assistenten.
- Gebruik voor lokale opslag DPAPI op Windows of een bestand met modus `0600` dat alleen de eigenaar kan lezen op Linux en macOS.
- Gebruik browserwachtwoorden, OIDC-clientgeheimen en sessiecookies alleen voor het doel waarvoor ze zijn bedoeld. Houd ze gescheiden van CLI- en API-sleutels (`lrk_` en `lra_`).

## Projecten {#プロジェクト}

Alle LaTeX-bronnen en bijlagen gelden als onbetrouwbare invoer. Symbolische koppelingen, shelltoegang vanuit TeX, externe opdrachten en netwerkverbindingen buiten de container zijn uitgeschakeld. Houd je aan de isolatie, tijdslimieten en bestandslimieten.

## Openbare pagina's en beheer {#公開領域と管理領域}

**Toestemming om invoerbestanden te downloaden** — Controleer de weergavenaam of sleutelnaam, de ID en de huidige toestemming voordat je het downloaden van invoerbestanden van andere gebruikers toestaat. Alleen eigenaren kunnen beheerders en API-sleutels voor beheer afzonderlijk toegang geven. Toegang staat standaard uit, ook voor `admin:*`. Bij elke download via het beheer worden reden en resultaat vastgelegd. Als de toegang vóór de bevestiging verandert, open je het venster opnieuw en controleer je de huidige instelling. Als je de toestemming intrekt, wordt de API-sleutel niet ingetrokken.

Zonder rechtstreeks opslaan op schijf kunt u maximaal 32 MiB downloaden. Gebruik voor grotere bestanden een browser die rechtstreeks kan opslaan of de beheer-CLI met streaming en een afzonderlijk goedgekeurde sleutel.

Een gebruiker met de rol Beheerder kan ook met downloadtoestemming geen invoerbestanden downloaden van een account met de rol Eigenaar. Bij een download via de beheerfuncties moet ook de gebruiker die de bestanden in de browser controleert of het account dat bij de API-sleutel voor beheer hoort de rol Eigenaar hebben. De gebruiker in de browser of de gebruikte sleutel moet afzonderlijk toestemming hebben gekregen om te downloaden.

Alleen actieve beheerders en eigenaren kunnen toegang krijgen. De beheersleutel moet geldig zijn en het bijbehorende serviceaccount moet actief zijn en van een van deze gebruikers zijn. U kunt de toegang ook na het verlopen van de sleutel intrekken.

Beheerders kunnen rendersleutels uitgeven of roteren voor serviceaccounts van gebruikers zonder de rol Eigenaar. Bij serviceaccounts van eigenaren mogen alleen eigenaren dat doen. Met `render:read:own` kan degene die de sleutel uitgeeft of roteert de invoerbestanden van die gebruiker opvragen en lezen en diens resultaten bekijken, ook zonder downloadtoestemming voor beheer. Geslaagde uitgiften en rotaties worden in het auditlog vastgelegd.

Openbare documentatie en downloads, afgeschermde pagina's (`/app/` en `/admin/`) en de render-API gebruiken aparte paden op één canonieke HTTPS-origin.

- **Netwerkgrens.** In het Cloudflare-profiel vormen Tunnel/Workers de enige ingang. In het standalone-profiel is dit een reverse proxy met TLS. De applicatiediensten luisteren op de loopbackinterface. De interne API, SQLite en beheersockets blijven privé. Afgeschermde pagina's worden buiten zoekindexen gehouden.
- **Browserauthenticatie en sessies.** Aanmelden via een externe identiteitsprovider vereist een exacte overeenkomst van `provider + issuer + subject`. Accounts worden niet automatisch gekoppeld op basis van e-mail of weergavenaam. De server kan sessies direct intrekken. Verzoeken die de toestand wijzigen, vereisen een exacte overeenkomst van `Origin` en een sessiegebonden CSRF-token. Wachtwoorden worden beschermd met `scrypt` en een extra geheim (pepper) dat aan root toebehoort. Beperk bij openbare installaties ook verbindingen en verzoekfrequentie op de proxy en gebruik DDoS-bescherming van de provider. Goedkeuring koppelt alleen de gecontroleerde identiteit. Het verzoek vereist dezelfde oorsprong en maakt geen sessie aan.
- **Remote MCP.** `/mcp`, het OAuth-tokenendpoint en de metadata voor servicedetectie zijn openbaar bereikbaar. Tools vereisen een kortlevend Bearer-token met beperkte doelgroep en scopes. Autorisatie gebruikt de browsersessie van `/app/` en koppelt toegang expliciet aan een bestaande actieve gebruiker.
  - Het standaardantwoord (`content`) bevat alleen eigenaarsgebonden ID's, statussen, cursors en begrensde diagnostiek die nodig zijn voor een volgende stap. Paden en diagnostiek uit gebruikersinvoer worden als onbetrouwbare gegevens teruggegeven, zonder controletekens en met grenzen aan lengte en aantal.
  - De standaardinhoud `content` en diagnostische logboeken bevatten geen OAuth-tokens, API-sleutels, tickets, onbewerkte base64, volledige bronnen, complete logboeken, stacktraces, subject-ID's van Access of interne serverpaden. Volledige PDF's en logboeken zijn alleen beschikbaar door een resource te lezen, waarbij het eigendom opnieuw wordt gecontroleerd.

## Lokaal webscherm voor instellingen {#local-setup-web-ui}

`n624-latex setup --gui` luistert alleen op een willekeurige poort van `127.0.0.1` op de lokale computer.

- Het fragment (`#...`) van de URL die de CLI opent, bevat een eenmalig starttoken. De browser verwijdert het direct uit de geschiedenis en wisselt het in voor een kortdurende sessie.
- Elke API-bewerking vereist een exacte overeenkomst van `Origin`, een Bearer-sessie en een afzonderlijk CSRF-token. CORS is uitgeschakeld, de Host en het loopbackadres van de client worden gecontroleerd en er gelden een strikt CSP-beleid, `frame-ancestors 'none'` en `no-store`.
- De ingevoerde sleutel gaat uitsluitend naar de opslagbewerking en verschijnt niet in antwoorden over status, diagnostiek of testconversies. Het scherm sluit na 30 minuten inactiviteit of 2 uur na het starten.

## Ondertekeningssleutels voor tickets {#ticket-keys}

Roteer de sleutel in de serverconfiguratie. Verwijder de oude sleutel normaal gesproken na 35 minuten. Bij een lek moet de eigenaar de sleutel direct intrekken via Beheer → Systeem. Openstaande tickets met die sleutel vervallen. `n624-latex admin ticket-keys revoke --help`
