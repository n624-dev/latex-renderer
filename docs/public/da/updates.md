---
slug: updates
category: Egen server
title: Opdater serveren, eller gå tilbage til en tidligere version
description: Installér en stabil version, kontroller resultatet, og vælg en gendannelsesmetode ved fejl.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Før opdatering {#更新する前に}

| Hvad vil du ændre? | Hvor? |
| --- | --- |
| Serverapplikationen | **Administration → Opdateringer** |
| TeX Live-version eller sprog | **Administration → TeX-miljø**. Se [Skift TeX-miljø](/da/docs/self-hosting/#tex環境の初期設定). |
| Lokal APT-pakke `n624-latex` | [Opdater APT-pakken](/da/docs/client/#apt-版の更新) |

[≤ v1.6.9](/da/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Opret og verificer en krypteret sikkerhedskopi](/da/docs/backups/#手動で作成する).
2. Vælg et tidspunkt med få aktive konverteringsjob.
3. Lad vedligeholdelsestilstanden stå på `normal`. Opdateringsværktøjet stopper og starter de nødvendige tjenester og udfører en testkonvertering.

## Før opgradering (v1.7.4–v1.7.8) {#update-preflight}

1. Installer [`n624-latex`](/da/docs/client/#debian-ubuntu-の-apt-パッケージ) fra det signerede APT-arkiv. Installationen af pakken alene ændrer intet på serveren. [Klargør serveren](/da/docs/self-hosting/#準備するもの)
2. Kør `sudo /usr/bin/n624-latex server update-preflight` og derefter `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Erstat `VERSION` med den ønskede udgivne version.
3. Når Updater er aktiv, skal du anvende samme [`VERSION`](#正式版を適用する) på programmet. **Tjek og giv kun besked** forbliver valgt, indtil du slår automatisk anvendelse til igen.

Forhåndskontrollen registrerer automatisk separat installerede værktøjer, hvis den eksekverbare Node.js-fil og hele Corepack-pakken svarer til de angivne officielle arkiver. Bruger du andre understøttede versioner, eller er serveren offline, skal du [registrere de verificerede værktøjer manuelt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) og køre kontrollen igen. Hvis forhåndskontrollen ikke kan genbruge den krævede version af GitHub CLI, skal serveren have adgang til GitHub Releases for at hente den.

## Ældre versioner

Kontrollér den aktive Updater efter hvert trin.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Gem en kopi · v1.7.2](/da/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [trinnene ovenfor](#update-preflight)

## Hvis opdateringen stopper {#更新が失敗した場合}

Kontroller handlings-ID og fejlfasen i den detaljerede log.

- Viser den gamle side `Release vX has no latex-renderer-server-X.tar.gz asset`, kræves en forhåndskontrol. Har du forsøgt at anvende versionen, skal du først sikre dig, at søgningen efter opdateringer lykkes.
- `Update preflight paused.` Hvis kontrollen stopper, skal du afslutte igangværende arbejde eller den krævede gendannelse og gentage kontrollen. Reparer eller geninstaller det angivne værktøj fra en pålidelig pakke, og prøv igen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontroller, om der udføres vedligeholdelse, og skift tilbage til tilstanden `normal`, før du starter opdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Følg [Kontroller gendannelsespunktet efter en fejl](/da/docs/backups/#更新失敗後の復旧点を確認する).

## Installér en stabil version {#正式版を適用する}

1. Log ind som ejer, og åbn **Administration → Opdateringer** (`/admin/updates/`).
2. Angiv den præcise målversion ved hver opdatering, og vælg **Søg efter opdateringer**. Indtast versionen igen lige før installationen, og kontrollér den i dialogboksen.
3. Vælg **Hent, bekræft og opdater**, angiv årsagen til ændringen, og vælg **Start opdatering**.
4. Notér **handlings-ID'et**, og kontroller, at status viser, at handlingen blev gennemført.
   - Hvis applikationen allerede er ajour, men opdateringsværktøjet mangler at blive opdateret, skal du se resultatet af samme handling og oplysningerne om opdateringsværktøjet.
   - Handlingen fortsætter, selvom du lukker browseren. Vises `502` under en genstart, så vent, til grænsefladen opretter forbindelse igen.
5. Log ind i en anden browser eller et privat vindue. Konvertér et repræsentativt dokument, test PDF-download, og kontroller applikationens og opdateringsværktøjets version.

## Meddelelser og automatiske opdateringer {#通知と自動更新}

I opdateringspolitikken kan du vælge kontrol med meddelelse (standard) eller automatisk installation efter verificering.

- Kun stabile versioner installeres automatisk.
- For at prøve en udgivelseskandidat i et særskilt testmiljø skal du angive det offentliggjorte tag på formen `vX.Y.Z-rc.N`.

## Gå tilbage til forrige version {#前の版へ戻す}

I denne version kan du ikke nøjes med at rulle programmet tilbage. Gendan databasen og hele lageret fra det verificerede gendannelsespunkt før opdateringen sammen med den attesterede version i gendannelsespunktets manifest. [Gendan data](/da/docs/backups/#データを復旧する場合)

Den højeste værdi af `schema_migrations.version` skal svare til nummeret på den sidste fil i versionens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Disse versioner understøtter signerede sikkerhedsmeddelelser for TeX. Fjern eventuelle resterende Runtime-tilsidesættelser til v1.7.2, og lad Image Manager ophæve en eventuel pause efter en ny kontrol. Pausen kan fortsætte, indtil kataloget over sikkerhedsmeddelelser er udgivet. I så fald ophører den efter udgivelsen, eller når du opdaterer til v1.8 eller nyere.

Kun ved tilbagevenden til **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** skal du bevare Runtime med tilsidesættelser og gemme outputtet fra `--record-recovery-pause` i gendannelsesloggen.

Se [Migrering og gendannelse af tidligere versioner](/da/docs/reference/#旧版からの移行と特殊復旧) og [specifikationen og opbevaringspolitikken for opdateringsværktøjet](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
