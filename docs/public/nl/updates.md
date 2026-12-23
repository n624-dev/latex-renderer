---
slug: updates
category: Eigen server
title: De server bijwerken of een vorige versie terugzetten
description: Installeer een stabiele versie, controleer het resultaat en kies een herstelprocedure als het misgaat.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Voor het bijwerken {#更新する前に}

| Wat wil je wijzigen? | Waar? |
| --- | --- |
| Serverapplicatie | **Beheer → Updates** |
| Versie of talen van TeX Live | **Beheer → TeX-omgeving**. Zie [De TeX-omgeving wijzigen](/nl/docs/self-hosting/#tex環境の初期設定). |
| Lokaal APT-pakket `n624-latex` | [Het APT-pakket bijwerken](/nl/docs/client/#apt-版の更新) |

[≤ v1.6.9](/nl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Maak een versleutelde back-up en verifieer deze](/nl/docs/backups/#手動で作成する).
2. Kies een moment met weinig actieve conversietaken.
3. Laat de onderhoudsmodus op `normal` staan. De updater stopt en start de benodigde diensten en voert een testconversie uit.

## Vóór de upgrade (v1.7.4–v1.7.8) {#update-preflight}

1. Installeer [`n624-latex`](/nl/docs/client/#debian-ubuntu-の-apt-パッケージ) uit de ondertekende APT-repository. Alleen het pakket installeren verandert niets aan de server. [De server voorbereiden](/nl/docs/self-hosting/#準備するもの)
2. Voer eerst `sudo /usr/bin/n624-latex server update-preflight` uit en daarna `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Vervang `VERSION` door de gewenste gepubliceerde versie.
3. Pas zodra de Updater actief is dezelfde [`VERSION`](#正式版を適用する) toe op de toepassing. **Alleen controleren en melden** blijft geselecteerd totdat je automatisch toepassen weer inschakelt.

De voorafgaande controle registreert apart geïnstalleerde hulpmiddelen automatisch als het uitvoerbare bestand van Node.js en het volledige Corepack-pakket overeenkomen met de opgegeven officiële archieven. Gebruik je andere ondersteunde versies of is de server offline? [Registreer de geverifieerde hulpmiddelen dan handmatig](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) en voer de controle opnieuw uit. Als de voorafgaande controle de vereiste versie van GitHub CLI niet kan hergebruiken, heeft de server toegang tot GitHub Releases nodig om die versie te downloaden.

## Oudere versies

Controleer na elke stap de actieve Updater-versie.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopie bewaren · v1.7.2](/nl/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [bovenstaande stappen](#update-preflight)

## Als de update stopt {#更新が失敗した場合}

Controleer het bewerkings-ID en de fase waarin het misging in het gedetailleerde logboek.

- De melding `Release vX has no latex-renderer-server-X.tar.gz asset` op de oude pagina betekent dat de voorcontrole nodig is. Heb je al geprobeerd de versie toe te passen, controleer dan eerst of het zoeken naar updates lukt.
- `Update preflight paused.` Stopt de voorcontrole, rond dan lopende taken of het gevraagde herstel af en herhaal de controle. Herstel of herinstalleer het genoemde hulpmiddel vanuit een vertrouwd pakket en probeer het opnieuw.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Controleer of er onderhoud gaande is en herstel de modus `normal` voordat je gaat bijwerken.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Volg [Een herstelpunt na een fout beoordelen](/nl/docs/backups/#更新失敗後の復旧点を確認する).

## Een stabiele versie installeren {#正式版を適用する}

1. Meld je aan als eigenaar en open **Beheer → Updates** (`/admin/updates/`).
2. Voer bij elke update de exacte doelversie in en kies **Controleren op updates**. Voer die versie vlak voor het toepassen opnieuw in en controleer deze in het dialoogvenster.
3. Kies **Downloaden, verifiëren en bijwerken**, voer de reden van de wijziging in en kies **Update starten**.
4. Noteer het **bewerkings-ID** en controleer of de status aangeeft dat de bewerking geslaagd is.
   - Is de applicatie al bijgewerkt maar de updater nog niet, controleer dan het resultaat van dezelfde bewerking en de details van de updater.
   - De bewerking gaat door als je de browser sluit. Verschijnt er tijdens een herstart een `502`, wacht dan tot de interface opnieuw verbinding maakt.
5. Meld je aan in een andere browser of een privévenster. Converteer een representatief document, controleer de PDF-download en verifieer de versies van de applicatie en de updater.

## Meldingen en automatische updates {#通知と自動更新}

In het updatebeleid kun je kiezen tussen controleren en melden (standaard) of automatisch installeren na verificatie.

- Alleen stabiele versies worden automatisch geïnstalleerd.
- Om een release candidate in een aparte testomgeving te proberen, geef je de gepubliceerde tag op in de vorm `vX.Y.Z-rc.N`.

## De vorige versie terugzetten {#前の版へ戻す}

Bij deze release kun je de toepassing niet afzonderlijk terugzetten. Herstel de database en alle opslag vanuit het geverifieerde herstelpunt van vóór de update, samen met de in het manifest van het herstelpunt vermelde release waarvan de herkomst is geverifieerd. [gegevensherstel](/nl/docs/backups/#データを復旧する場合)

De hoogste waarde van `schema_migrations.version` moet gelijk zijn aan het nummer van het laatste bestand in `deploy/migrations` van die release (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Deze versies ondersteunen ondertekende TeX-beveiligingsadviezen. Verwijder eventuele resterende Runtime-overrides voor v1.7.2 en laat Image Manager een eventuele pauze na een nieuwe controle opheffen. De pauze kan voortduren zolang er geen catalogus met beveiligingsadviezen is gepubliceerd. In dat geval eindigt ze na de publicatie of na een update naar v1.8 of nieuwer.

Alleen bij terugkeer naar **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** behoud je de Runtime met overrides en bewaar je de uitvoer van `--record-recovery-pause` in het herstellogboek.

Zie [Migratie en herstel van eerdere versies](/nl/docs/reference/#旧版からの移行と特殊復旧) en de [specificatie en het bewaarbeleid van de updater](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
