---
slug: updates
category: Egen server
title: Uppdatera servern eller återgå till föregående version
description: Installera en stabil version, verifiera resultatet och välj en återställningsmetod vid fel.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Före uppdateringen {#更新する前に}

| Vad vill du ändra? | Var? |
| --- | --- |
| Serverapplikationen | **Administration → Uppdateringar** |
| Version eller språk i TeX Live | **Administration → TeX-miljö**. Se [Byt TeX-miljö](/sv/docs/self-hosting/#tex環境の初期設定). |
| Lokalt APT-paket `n624-latex` | [Uppdatera APT-paketet](/sv/docs/client/#apt-版の更新) |

[≤ v1.6.9](/sv/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Skapa och verifiera en krypterad säkerhetskopia](/sv/docs/backups/#手動で作成する).
2. Välj en tid då få konverteringsjobb pågår.
3. Lämna underhållsläget på `normal`. Uppdateraren stoppar och startar de tjänster som behövs och kör en testkonvertering.

## Före uppgraderingen (v1.7.4–v1.7.8) {#update-preflight}

1. Installera [`n624-latex`](/sv/docs/client/#debian-ubuntu-の-apt-パッケージ) från det signerade APT-arkivet. Att enbart installera paketet ändrar inget på servern. [Förbered servern](/sv/docs/self-hosting/#準備するもの)
2. Kör `sudo /usr/bin/n624-latex server update-preflight` och sedan `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Ersätt `VERSION` med den publicerade version du vill installera.
3. När Updater är aktiv installerar du samma [`VERSION`](#正式版を適用する) av programmet. **Kontrollera och meddela endast** förblir valt tills du aktiverar automatisk tillämpning igen.

Förhandskontrollen registrerar separat installerade verktyg automatiskt om den körbara Node.js-filen och hela Corepack-paketet stämmer överens med de angivna officiella arkiven. Om du använder andra versioner som stöds eller om servern är offline ska du [registrera de verifierade verktygen manuellt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) och köra kontrollen igen. Om förhandskontrollen inte kan återanvända den version av GitHub CLI som krävs behöver servern åtkomst till GitHub Releases för att hämta den.

## Äldre versioner

Kontrollera aktiv Updater-version efter varje steg.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Spara en kopia · v1.7.2](/sv/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [stegen ovan](#update-preflight)

## Om uppdateringen stannar {#更新が失敗した場合}

Kontrollera åtgärds-ID och fasen där felet uppstod i den detaljerade loggen.

- Visas `Release vX has no latex-renderer-server-X.tar.gz asset` på den gamla sidan behövs förkontrollen. Om du försökte installera versionen ska du först se till att sökningen efter uppdateringar lyckas.
- `Update preflight paused.` Om kontrollen avbryts slutför du pågående arbete eller den återställning som krävs och kör kontrollen igen. Reparera eller installera om det angivna verktyget från ett betrott paket innan du försöker igen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontrollera om underhåll pågår och återgå till läge `normal` innan du startar uppdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Följ [Granska återställningspunkten efter ett fel](/sv/docs/backups/#更新失敗後の復旧点を確認する).

## Installera en stabil version {#正式版を適用する}

1. Logga in som ägare och öppna **Administration → Uppdateringar** (`/admin/updates/`).
2. Ange exakt målversion vid varje uppdatering och välj **Sök efter uppdateringar**. Skriv in versionen igen precis före installationen och kontrollera den i dialogrutan.
3. Välj **Hämta, verifiera och uppdatera**, ange orsaken till ändringen och välj **Starta uppdatering**.
4. Anteckna **åtgärds-ID:t** och kontrollera att statusen visar att åtgärden slutfördes.
   - Är applikationen redan uppdaterad men uppdateraren behöver ändras, kontrollera resultatet för samma åtgärd och informationen om uppdateraren.
   - Åtgärden fortsätter om du stänger webbläsaren. Om `502` visas under en omstart, vänta tills gränssnittet återansluter.
5. Logga in i en annan webbläsare eller ett privat fönster. Konvertera ett representativt dokument, kontrollera PDF-nedladdningen och verifiera applikationens och uppdaterarens versioner.

## Aviseringar och automatiska uppdateringar {#通知と自動更新}

I uppdateringspolicyn kan du välja mellan att kontrollera och avisera (standard) eller installera automatiskt efter verifiering.

- Automatisk installation gäller bara stabila versioner.
- För att testa en versionskandidat i en separat testmiljö anger du den publicerade taggen i formatet `vX.Y.Z-rc.N`.

## Återgå till föregående version {#前の版へ戻す}

I den här versionen går det inte att återställa enbart programmet. Återställ databasen och hela lagringsutrymmet från den verifierade återställningspunkten före uppdateringen tillsammans med den attesterade version som anges i återställningspunktens manifest. [Återställ data](/sv/docs/backups/#データを復旧する場合)

Det högsta värdet för `schema_migrations.version` måste motsvara numret på den sista filen i versionens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Dessa versioner stöder signerade säkerhetsmeddelanden för TeX. Ta bort eventuella kvarvarande Runtime-åsidosättningar för v1.7.2 och låt Image Manager avsluta en eventuell paus efter en ny kontroll. Pausen kan fortsätta tills katalogen med säkerhetsmeddelanden har publicerats. I så fall upphör den efter publiceringen eller när du uppdaterar till v1.8 eller senare.

Bara när du återgår till **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** ska du bevara Runtime med åsidosättningar och spara utdata från `--record-recovery-pause` i återställningsloggen.

Se [Migrering och återställning av tidigare versioner](/sv/docs/reference/#旧版からの移行と特殊復旧) och [specifikationen och lagringspolicyn för uppdateraren](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
