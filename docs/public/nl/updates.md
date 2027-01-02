---
slug: updates
category: Eigen server
title: De server bijwerken of een vorige versie terugzetten
description: Installeer een stabiele versie, controleer het resultaat en kies een herstelprocedure als het misgaat.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "af07fadf16c3"
translatedFrom: "e1c0e639383b"
---

## Gewijzigde rechten sinds v1.12.2 Stable {#permission-changes}

Updates, opnieuw verbinden en sleutelrotatie geven bestaande verbindingen, API-sleutels en eerdere `mcp`-machtigingen geen extra rechten.

Je kunt alleen lettertypen voor jezelf toevoegen. Downloaden vereist toestemming van de beheerder en je uitdrukkelijke keuze. Beide rechten staan standaard uit.

- Maak voor Remote MCP en openbare MCP opnieuw verbinding, vink **Persoonlijke lettertypen downloaden en registreren toestaan** (`mcp:fonts:prepare`) aan op de toestemmingspagina van Renderer, geef toestemming en vernieuw de lijst met hulpmiddelen.
- Nieuwe rendersleutel voor Local MCP — **Mijn lettertypen zoeken en toevoegen** (`render:fonts:prepare`) + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`

Beheerders kunnen het tijdstip van de volgende automatische back-up bekijken. Bij oudere instellingen kan dit ontbreken.

[Instellingen en vereisten voor lettertypen](/nl/docs/server-setup/#font-status)

## Voor het bijwerken {#更新する前に}

| Wat wil je wijzigen? | Waar? |
| --- | --- |
| Serverapplicatie | **Beheer → Software-updates** |
| Versie of talen van TeX Live | **Beheer → TeX-omgeving**. Zie [De TeX-omgeving wijzigen](/nl/docs/self-hosting/#tex環境の初期設定). |
| Lokaal APT-pakket `n624-latex` | [Het APT-pakket bijwerken](/nl/docs/client/#apt-版の更新) |

[Bijwerken vanaf v1.6.9 of ouder](/nl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)

1. [Maak een versleutelde back-up en verifieer deze](/nl/docs/backups/#手動で作成する).
2. Kies een moment met weinig actieve conversietaken.
3. Laat de onderhoudsmodus op `normal` staan. De updater stopt en start de benodigde diensten en voert een testconversie uit.

## Vóór de upgrade (v1.7.4–v1.7.8) {#update-preflight}

1. Installeer [`n624-latex`](/nl/docs/client/#debian-ubuntu-の-apt-パッケージ) uit de ondertekende APT-repository. Alleen het pakket installeren verandert niets aan de server. [De server voorbereiden](/nl/docs/self-hosting/#準備するもの)
2. Voer eerst `sudo /usr/bin/n624-latex server update-preflight` uit en daarna `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Vervang `VERSION` door de gewenste gepubliceerde versie.
3. Pas zodra de Updater actief is dezelfde [`VERSION`](#正式版を適用する) toe op de toepassing. Als automatische updates aanstonden, onderbreekt de voorafgaande controle ze totdat de toepassing en de Updater zijn bijgewerkt. Als je het beleid opslaat of handmatig teruggaat naar een vorige versie, vervalt de automatische hervatting.

De voorafgaande controle registreert apart geïnstalleerde hulpmiddelen automatisch als het uitvoerbare bestand van Node.js en het volledige Corepack-pakket overeenkomen met de opgegeven officiële archieven. Gebruik je andere ondersteunde versies of is de server offline? [Registreer de geverifieerde hulpmiddelen dan handmatig](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) en voer de controle opnieuw uit. Als de voorafgaande controle de vereiste versie van GitHub CLI niet kan hergebruiken, heeft de server toegang tot GitHub Releases nodig om die versie te downloaden.

## Oudere versies {#旧版からの更新}

Controleer na elke stap de actieve Updater-versie.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopie bewaren, v1.7.2](/nl/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [bovenstaande stappen](#update-preflight)

## Als de update stopt {#更新が失敗した場合}

De pagina toont **Mislukte stap** of **Laatst bevestigde stap**, de oorzaak, de huidige versie en wat u daarna kunt doen. Onder **Gedetailleerd logboek** kunt u het bewerkings-ID, de technische fout en het logboek bekijken en kopiëren.

- De melding `Release vX has no latex-renderer-server-X.tar.gz asset` op de oude pagina betekent dat de voorcontrole nodig is. Heb je al geprobeerd de versie toe te passen, controleer dan eerst of het zoeken naar updates lukt.
- `Update preflight paused.` Stopt de voorcontrole, rond dan lopende taken of het gevraagde herstel af en herhaal de controle. Herstel of herinstalleer het genoemde hulpmiddel vanuit een vertrouwd pakket en probeer het opnieuw.
- Als de wisseling van het updateprogramma is onderbroken, voer dan deze herstelopdracht uit en probeer het opnieuw.

  ```sh
  sudo /usr/bin/n624-latex server updater-bootstrap recover
  ```

- **`UPDATE_MAINTENANCE_ACTIVE`.** Controleer of er onderhoud gaande is en herstel de modus `normal` voordat je gaat bijwerken.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Volg [Een herstelpunt na een fout beoordelen](/nl/docs/backups/#更新失敗後の復旧点を確認する).

## Een stabiele versie installeren {#正式版を適用する}

1. Meld je aan als eigenaar en open **Beheer → Software-updates** (`/admin/updates/`).
2. Kies **Controleren op updates**. Controleren zoekt alleen naar een nieuwere versie. Het vernieuwen van de lijst kan een automatische update starten.
3. Kies de aangeboden versie of voer via **Versie opgeven** de exacte versie in en controleer die. Controleer de doelversie, geef een reden en kies **Downloaden, verifiëren en bijwerken**.
4. Volg de stappen en de verstreken tijd tot de status **Voltooid** is.
   - Is de applicatie al bijgewerkt maar de updater nog niet, controleer dan het resultaat van dezelfde bewerking en de details van de updater.
   - De bewerking gaat door als je de browser sluit. Verschijnt er tijdens een herstart een `502`, wacht dan tot de interface opnieuw verbinding maakt. Tot die tijd toont de pagina de laatst bevestigde voortgang.
   - Als de updater die de bewerking uitvoert nog geen stappen vastlegt, ziet u alleen de status en het logboek. Updates en terugzettingen van de TeX-omgeving in het beheer tonen de voortgang op dezelfde manier.
   - Als het antwoord uitbleef, kan een andere eigenaar of de automatische updater de getoonde bewerking hebben gestart. Controleer de huidige versie en het logboek voordat je het opnieuw probeert.
5. Meld je aan in een andere browser of een privévenster. Converteer een representatief document, controleer de PDF-download en verifieer de versies van de applicatie en de updater.

Als **Node.js, Corepack** meldt dat de vorige versies zijn hersteld, bekijk dan de serverlogboeken van de vermelde services rond het getoonde tijdstip. Controleer de compatibiliteit van de voorgestelde update apart.

Voer `n624-latex admin update status --json` uit om in `toolchain.node` te zien welke Node.js-versie de actieve Updater gebruikt en welke hoofdversies worden ondersteund. `toolchain.corepack` toont de geïnstalleerde Corepack-versie, of `null` als die niet kan worden bepaald.

### Zelfstandige reverse proxy’s bij het bijwerken vanaf v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

De Updater van de applicatie laat geïnstalleerde proxyregels ongemoeid. De bijgewerkte Renderer API stuurt aanvragen voor de omgeving, PDF-vergelijking en eenmalige Source-downloads, die proxy’s van v1.7.2 nog naar poort 3100 sturen, door naar de zelfstandige Gateway. Via deze route zijn per clientadres 120 aanvragen per minuut met een burst van 20 toegestaan. Daarna volgt HTTP `429`.

Met proxyregels tot en met v1.10.x stuurt de Renderer-API ook aanvragen voor lettertypen door. Behoud `Content-Length` bij uploads.

Meldt het dashboard of het systeemscherm van het webbeheer, `n624-latex admin system status` of de systeemstatus van de Admin API dat **de configuratie van de reverse proxy is verouderd**, werk dan de regels bij. Beheert de installatiewizard de toegang, ook bij Akebi LAN HTTPS, voer dan `sudo /usr/bin/n624-latex server setup --web --ingress` opnieuw uit en pas de gecontroleerde instellingen toe.

Beheer je Nginx, Caddy of Apache zelf, neem dan de bijbehorende regels over uit het voorbeeld in `deploy/reverse-proxy/` van de nieuwe versie, valideer de configuratie en laad de proxy opnieuw. De nieuwe regels sturen `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` en `/api/v1/sources/downloads/*` rechtstreeks naar `127.0.0.1:3105`. Behoud de hostnaam, TLS-instellingen en toegangscontrole.

## Meldingen en automatische updates {#通知と自動更新}

In het updatebeleid kun je kiezen tussen controleren en melden (standaard) of automatisch installeren na verificatie.

- Alleen stabiele versies worden automatisch geïnstalleerd.
- Wanneer een automatische update start, wacht de bijbehorende systemd-service tot die klaar is. De service slaagt zodra de applicatie en de Updater zijn overgeschakeld en registreert een fout als de update stopt of mislukt.
- Om een release candidate in een aparte testomgeving te proberen, geef je de gepubliceerde tag op in de vorm `vX.Y.Z-rc.N`.

## Instellingen en vereisten voor lettertypen {#font-updates}

Kies in [Beheer](/admin/fonts/) de bronnen en bekijk de gedeelde lettertypen en het resultaat van de laatste update. Bekijk je opslaggebruik bij [Lettertypen](/app/fonts/).

Wekelijkse updates gelden alleen voor lettertypen van beheerders en servereigenaren. Een beheerder staat downloads uit de bron toe. De eigenaar schakelt het doel en de normale wekelijkse updates in. Veiligheidscontroles verlopen automatisch. Vastgezette versies en pauzes na herstel blijven gelden.

Een oude versie mag pas weg na 30 opeenvolgende dagen zonder verwijzingen en nadat de server heeft bevestigd dat de back-up van de huidige installatie is voltooid en gecontroleerd.

Verwijdering wacht niet tot de upload klaar is. U krijgt nog steeds bericht als de upload mislukt.

Bekijk uw updatedoelen en geschiedenis (`admin:system:read`).

```sh
n624-latex admin system font-updates --format text
```

Schakel alleen wekelijkse updates in. Vervang de ID, revisie en reden. Opslaan start geen update (`admin:system:write`).

```sh
n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes
```

## De vorige versie terugzetten {#前の版へ戻す}

Bij deze release kun je de toepassing niet afzonderlijk terugzetten. Herstel de database en alle opslag vanuit het geverifieerde herstelpunt van vóór de update, samen met de in het manifest van het herstelpunt vermelde release waarvan de herkomst is geverifieerd. [gegevensherstel](/nl/docs/backups/#データを復旧する場合)

De hoogste waarde van `schema_migrations.version` moet gelijk zijn aan het nummer van het laatste bestand in `deploy/migrations` van die release (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Deze versies ondersteunen ondertekende TeX-beveiligingsadviezen. Verwijder eventuele resterende Runtime-overrides voor v1.7.2 en laat Image Manager een eventuele pauze na een nieuwe controle opheffen. De pauze kan voortduren zolang er geen catalogus met beveiligingsadviezen is gepubliceerd. In dat geval eindigt ze na de publicatie of na een update naar v1.8 of nieuwer.

Alleen bij terugkeer naar **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** behoud je de Runtime met overrides en bewaar je de uitvoer van `--record-recovery-pause` in het herstellogboek.

Zolang v1.7.2 actief is, zijn de controle van ondertekende TeX-beveiligingsadviezen, de bescherming bij activering, automatische herstelacties en nieuwe pogingen en de automatische controle van images onderbroken. Vermijd **Controleren op de nieuwste versie**, **Wijzigingen toepassen** en het terugzetten van de TeX-omgeving. Deze handmatige acties kunnen de Runtime vervangen zonder ondertekende controle.

Herstel de bescherming door bij te werken naar v1.8 of nieuwer. Op v1.7.3–v1.7.8 kan de onderbreking duren totdat een adviescatalogus is gepubliceerd. Het resultaat van de nieuwe controle staat onder **Beheer → TeX-omgeving**. Image Manager vergelijkt de actieve Runtime met het huidige ondertekende controlepunt. Kan een getroffen Runtime niet veilig worden vervangen, dan gaat het omzetten door en verschijnt een waarschuwing. Automatische beveiligingsupdates proberen het opnieuw als ze zijn ingeschakeld.

Bij het bouwen en uitvoeren van TeX-Runtimes worden het workeraccount en de bijbehorende rootless Docker-daemon vertrouwd. Ook het omzetten gebruikt die daemon. Als het account of de daemon is gecompromitteerd, is het bewijs van ondertekende correcties dat Image Manager daaruit heeft vastgelegd dus ook niet meer betrouwbaar. Een builder in eigendom van Image Manager is gepland in [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Zie [Migratie en herstel van eerdere versies](/nl/docs/reference/#旧版からの移行と特殊復旧) en de [specificatie en het bewaarbeleid van de updater](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
