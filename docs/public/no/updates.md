---
slug: updates
category: Egen server
title: Oppdater serveren eller rull tilbake til forrige versjon
description: Installer en stabil versjon, kontroller resultatet og velg en gjenopprettingsmetode ved feil.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Før oppdatering {#更新する前に}

| Hva vil du endre? | Hvor? |
| --- | --- |
| Serverapplikasjonen | **Administrasjon → Oppdateringer** |
| TeX Live-versjon eller språk | **Administrasjon → TeX-miljø**. Se [Endre TeX-miljøet](/no/docs/self-hosting/#tex環境の初期設定). |
| Lokal APT-pakke `n624-latex` | [Oppdater APT-pakken](/no/docs/client/#apt-版の更新) |

[≤ v1.6.9](/no/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Opprett og kontroller en kryptert sikkerhetskopi](/no/docs/backups/#手動で作成する).
2. Velg et tidspunkt med få aktive konverteringsjobber.
3. La vedlikeholdsmodus stå på `normal`. Oppdateringsverktøyet stopper og starter de nødvendige tjenestene og kjører en testkonvertering.

## Før oppgradering (v1.7.4–v1.7.8) {#update-preflight}

1. Installer [`n624-latex`](/no/docs/client/#debian-ubuntu-の-apt-パッケージ) fra det signerte APT-arkivet. Selve pakkeinstallasjonen endrer ingenting på serveren. [Klargjør serveren](/no/docs/self-hosting/#準備するもの)
2. Kjør `sudo /usr/bin/n624-latex server update-preflight` og deretter `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Bytt ut `VERSION` med den publiserte versjonen du vil installere.
3. Når Updater er aktiv, installerer du samme [`VERSION`](#正式版を適用する) av programmet. **Bare sjekk og varsle** forblir valgt til du slår på automatisk oppdatering igjen.

Forhåndskontrollen registrerer automatisk separat installerte verktøy hvis den kjørbare Node.js-filen og hele Corepack-pakken samsvarer med de angitte offisielle arkivene. Hvis du bruker andre støttede versjoner eller serveren er frakoblet, må du [registrere de verifiserte verktøyene manuelt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) og kjøre kontrollen på nytt. Hvis forhåndskontrollen ikke kan bruke den nødvendige versjonen av GitHub CLI på nytt, må serveren ha tilgang til GitHub Releases for å laste den ned.

## Eldre versjoner

Sjekk aktiv Updater-versjon etter hvert trinn.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Lagre en kopi · v1.7.2](/no/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [trinnene ovenfor](#update-preflight)

## Hvis oppdateringen stopper {#更新が失敗した場合}

Kontroller operasjons-ID og fasen der feilen oppstod, i den detaljerte loggen.

- Viser den gamle siden `Release vX has no latex-renderer-server-X.tar.gz asset`, må du kjøre forhåndskontrollen. Har du prøvd å installere versjonen, må du først sjekke at søket etter oppdateringer lykkes.
- `Update preflight paused.` Hvis kontrollen stopper, fullfører du pågående arbeid eller nødvendig gjenoppretting og gjentar kontrollen. Reparer eller installer det oppgitte verktøyet på nytt fra en pålitelig pakke før du prøver igjen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontroller om vedlikehold pågår og gå tilbake til modus `normal` før du starter oppdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Følg [Kontroller gjenopprettingspunktet etter feil](/no/docs/backups/#更新失敗後の復旧点を確認する).

## Installer en stabil versjon {#正式版を適用する}

1. Logg inn som eier og åpne **Administrasjon → Oppdateringer** (`/admin/updates/`).
2. Angi nøyaktig målversjon ved hver oppdatering og velg **Se etter oppdateringer**. Skriv inn versjonen på nytt rett før installasjonen og kontroller den i dialogboksen.
3. Velg **Last ned, bekreft og oppdater**, oppgi årsaken til endringen og velg **Start oppdatering**.
4. Noter **operasjons-ID-en** og kontroller at statusen viser at operasjonen ble fullført.
   - Er applikasjonen allerede oppdatert, men oppdateringsverktøyet må endres, se resultatet av samme operasjon og detaljene om oppdateringsverktøyet.
   - Operasjonen fortsetter selv om du lukker nettleseren. Hvis `502` vises under omstart, vent til grensesnittet kobler til igjen.
5. Logg inn i en annen nettleser eller et privat vindu. Konverter et representativt dokument, test PDF-nedlastingen og kontroller versjonene til applikasjonen og oppdateringsverktøyet.

## Varsler og automatiske oppdateringer {#通知と自動更新}

I oppdateringspolicyen kan du velge mellom å sjekke og varsle (standard) eller å installere automatisk etter verifisering.

- Bare stabile versjoner installeres automatisk.
- Hvis du vil prøve en utgivelseskandidat i et separat testmiljø, oppgir du den publiserte taggen på formen `vX.Y.Z-rc.N`.

## Gå tilbake til forrige versjon {#前の版へ戻す}

I denne versjonen kan du ikke rulle tilbake bare programmet. Gjenopprett databasen og hele lagringsområdet fra det verifiserte gjenopprettingspunktet før oppdateringen sammen med den attesterte versjonen i manifestet til gjenopprettingspunktet. [Gjenopprett data](/no/docs/backups/#データを復旧する場合)

Den høyeste verdien av `schema_migrations.version` må samsvare med nummeret på den siste filen i versjonens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Disse versjonene støtter signerte sikkerhetsvarsler for TeX. Fjern eventuelle gjenværende Runtime-overstyringer for v1.7.2 og la Image Manager avslutte en eventuell pause etter en ny kontroll. Pausen kan fortsette til katalogen med sikkerhetsvarsler er publisert. I så fall avsluttes den etter publiseringen, eller når du oppdaterer til v1.8 eller nyere.

Bare når du går tilbake til **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, skal du beholde Runtime med overstyringer og lagre utdataene fra `--record-recovery-pause` i gjenopprettingsloggen.

Se [Migrering og gjenoppretting av eldre versjoner](/no/docs/reference/#旧版からの移行と特殊復旧) og [spesifikasjon og lagringsregler for oppdateringsverktøyet](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
