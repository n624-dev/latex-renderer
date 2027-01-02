---
slug: backups
category: Egen server
title: Skapa, verifiera och återställ säkerhetskopior
description: Jämför regelbundna säkerhetskopior och återställningspunkter vid uppdatering, verifiera ett arkiv och återställ data.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "82bcbe8c4451"
translatedFrom: "264d62cac203"
---

## Vad ingår? {#何が保存されるか}

Schemalagda säkerhetskopior innehåller långtidslagrade PDF- och SVG-original. Raderade filer finns kvar i befintliga säkerhetskopior tills de löper ut.

| Typ | Innehåll | Användning |
| --- | --- | --- |
| **Regelbunden säkerhetskopia** | SQLite-databasen och indataarkiv som aktiva versioner, utkast och pågående förhandsvisningar hänvisar till, PDF- och SVG-filer som sparas utan tidsgräns i projekt | Skydda databas, projekt och dokument under redigering |
| **Återställningspunkt vid uppdatering** | SQLite omedelbart före uppdateringen, all applikationslagring och föregående versionsinformation | Undersöka fel och återställa tidigare tillstånd |
| **Separat kopia av värdens konfiguration** | Filer som `/etc/latex-renderer/`, privata nycklar, TLS-certifikat och Akebis tillstånd | Återskapa värden efter ett haveri |

- I förhandsgranskningen av återställningen räknar `finalFiles` varje fil en gång.
- Öppna projektet i redigeraren efter återställning av en regelbunden kopia för att skapa förhandsvisningen på nytt. Tillfälliga jobbresultat och arbetscachar ingår inte.
- Skydda konfiguration, certifikat och dekrypteringsnyckel (age-identiteten) separat. **Förvara krypterade kopior och nyckeln på olika säkra platser så att en enskild händelse inte förstör båda.**

## Skapa en säkerhetskopia manuellt {#手動で作成する}

1. Logga in som ägare och öppna **[Administration → Säkerhetskopior](/admin/backups/)**.
2. Välj **Skapa säkerhetskopia** och bekräfta. Kontrollera tid och storlek under **Senaste säkerhetskopia**.
3. Som standard verifierar servern varje ny säkerhetskopia automatiskt om den har dekrypteringsnyckeln. För att verifiera igen väljer du **Verifiera senaste säkerhetskopian**. Se tidpunkten under **Senaste lyckade kontroll**. Kontrollera när kopian med statusen **Verifierad** skapades under **Sparade säkerhetskopior**.
4. Under **Nästa rensning** ser du datumen för de kopior som ska tas bort. Kontrollera datumen under **Säkerhetskopior som tas bort** och **Säkerhetskopior som sparas** innan du sparar gränserna.

### Skapa och verifiera från kommandoraden {#コマンドで作成-検証する}

Ställ in en ägares Admin API-nyckel i klienten och begär sedan säkerhetskopian.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Administrationssidan och terminalen visar tiderna för nästa säkerhetskopiering, verifiering och systemrensning enligt systemd. [Ändrade behörigheter sedan v1.12.2 Stable](/sv/docs/updates/#permission-changes)

Ägare ser orsaken på sidan för säkerhetskopior och i öppna aviseringar. Felet visas medan nästa körning väntar eller pågår. Det försvinner efter en lyckad körning. Nästa automatiska start visas bara om tiden är känd.

| Fält | Betydelse |
| --- | --- |
| `insufficient_space` | Det fanns inte tillräckligt med ledigt utrymme. |
| `timeout` | Tidsgränsen för säkerhetskopieringen överskreds. |
| `mismatch` | Jämförelsen visade en skillnad. |
| `key` | Det uppstod ett problem med säkerhetskopians nyckel. |
| `conflict` | En annan åtgärd krockade med säkerhetskopieringen. |
| `data_growth` | Datamängden ökade under säkerhetskopieringen. |
| `other` | Säkerhetskopieringen misslyckades av en annan anledning. |

För att verifiera igen kör du `n624-latex admin backup verify`. Kontrollera med `n624-latex admin backup status` filnamn och tidpunkt i `latestVerification`. Servern sparar kopian i `BACKUP_DIRECTORY`, som standard `/var/lib/latex-renderer/backups`. I äldre klienter utan kommandot `backup` använder du administrationssidan ovan.

Under **Kapacitets- och tidsbegränsningar** i serverkonfigurationen väljer du dagligen kl. 02:15 (standard), var tolfte timme kl. 02:15 och 14:15 eller varje söndag kl. 02:15. Alla tider följer serverns tidszon.

Vid första installationen kan guiden skapa den första säkerhetskopian och föreslå gränser för lagring utifrån dess storlek och ledigt utrymme. Granska och bekräfta gränserna och listan över det som tas bort för att aktivera rensningen. Du kan också slutföra konfigurationen och återkomma till steget senare. Vid icke-interaktiv installation använder du [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` visar inställt schema, föreslagna gränser och den aktuella lokala lagringsplanen. Ange `--max-age-days`, `--max-generations` och `--max-total-bytes` tillsammans för att förhandsgranska borttagningslistan och varningar. Använd sedan `backup retention set` med samma gränser, det returnerade `previewToken` i `--preview-token`, `--reason` och `--yes`. Efter en uppgradering väntar även befintliga regler på denna bekräftelse. Bekräftelsen rensar direkt och därefter efter varje lyckad säkerhetskopiering. Det senaste arkivet och det senaste arkivet med verifierad återställning är skyddade. Uppladdade kopior följer sina egna lagringsregler.

Om du vill lämna plats åt andra uppgifter öppnar du **Kapacitets- och tidsbegränsningar** → **Avancerade inställningar** i serverkonfigurationen och anger reserverna för säkerhetskopieringens arbetsyta och målplats i byte. Båda är `0` som standard och läggs till det uppskattade utrymmet. Om båda platserna ligger på samma filsystem summerar kontrollen de två uppskattningarna och använder den större reserven. Inställningarna gäller från nästa säkerhetskopia. Motsvarande inställningar för `sudo n624-latex server config` finns i [referensen för serverkonfiguration](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verifiera på en annan värd {#別のホストで検証する}

1. Kopiera arkivet `.tar.age` till en Linuxvärd för verifiering. Förbered GNU `tar`, `age`, en version av Node.js som stöds (24 eller 26) med `node:sqlite` samt dekrypteringsnyckeln. Förvara arkiv och nyckel separat vid långtidslagring.
2. [Hämta, verifiera och packa upp serverdistributionen](/sv/docs/self-hosting/#v1-6-9をダウンロードして検証) som motsvarar versionen som skapade kopian. Anpassa `asset=` efter `version=`. Ange versionen i det första `version=`, sätt `release_dir` till den uppackade mappen och kör distributionens skript.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Meddelandet `restore_test.completed` anger att verifieringen är klar. Testet kontrollerar SQLite-databasens konsistens och ZIP-indata som packats upp i tillfälligt utrymme. I nyare säkerhetskopior anger `application.version` och `application.commit` vilken version som skapade kopian. För äldre kopior med `application: null` får du leta upp den dåvarande versionen i dina egna anteckningar. Du kan även verifiera en extern kopia genom att hämta den från lagringsplatsen.

- `projectFinalArtifactCount` — PDF- och SVG-filer som sparas utan tidsgräns i projekt

## v1.7.2 Spara en kopia {#save-172}

Efter den första uppdateringen till v1.7.3 kopierar du den verifierade återställningspunkten för v1.7.2 utanför katalogen som rensas automatiskt innan du fortsätter. Som standard sparas två punkter. Ersätt `POINT_ID` med ID:t för `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Granska återställningspunkten efter ett fel {#更新失敗後の復旧点を確認する}

Om `RECOVERY_REVIEW_REQUIRED` visas efter en misslyckad uppdatering, kontrollera återställningspunktens status med administratörsrättigheter.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Kontrollera status i tidigare versioner
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Före förhandskontrollen)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Jämför punktens ID (`POINT_ID`), applikationens och uppdaterarens versioner, databasschemat och tjänsterna som körs. Behöver data återställas, spara först arkivet och den nuvarande konfigurationen på en annan plats.
2. Kör `acknowledge` först när du har undersökt läget och bekräftat att data inte behöver återställas och att skyddet av punkten kan släppas.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Före förhandskontrollen)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` avslutar granskningen och återupptar tjänsterna om villkoren är uppfyllda. Ska du återställa data, behåll punktens skydd och fortsätt enligt följande.

## Återställ data {#データを復旧する場合}

**Återställ säkerhetskopia**

`sudo n624-latex server setup --cui`

Använd bara ett lokalt arkiv från en betrodd plats. Dekryptering med `age` och kontroll av integriteten bevisar inte vem som skapade arkivet.

Ersätter databas, konton, jobb och indata. Senare ändringar och filer utanför kopian går förlorade. Ange namnet på en lokal kopia från samma version på servern. Kontrollera `lostOrChanged` och ersätt `ID` med värdet för `approval`. Kör `recover` efter avbrott. Kontrollera åtkomsten innan du låser upp.

`server restore` ersätter `storage/fonts/` med kontrollerade registrerade teckensnitt från samma säkerhetskopia som databasen. För äldre kopior utan teckensnitt visar förhandsgranskningen `restoreFonts: false` och de nuvarande teckensnitten behålls.

Om resultatet visar `fontsourcePaused: true` kan uppgifter från den första kontrollen saknas. Bara hämtningar och uppdateringar från Fontsource pausas. Du kan fortfarande använda återställda teckensnitt och dokument.

Poster som skapades efter säkerhetskopieringen kan saknas. Om ingen post finns kvar för en filversion räknas nästa hämtning som klarar kontrollen som den första. Alla sparade hashvärden måste fortfarande stämma.

Öppna [Typsnitt](/admin/fonts/) i administrationen och kontrollera de sparade filerna eller kör `n624-latex admin system preview-fontsource`. Bekräfta en gång i samma gränssnitt när kontrollen har lyckats. På kommandoraden använder du `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` med den token du fick. Avvikelser hindrar bekräftelse.

`BACKUP_INPUT_UNAVAILABLE` — Jobbet avbröts eftersom indata saknades i säkerhetskopian.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Ändringar som gjorts efter kopian går förlorade. I den här versionen går det inte att återställa enbart programmet. Öva dataåterställningen på en testvärd innan du utför den i produktion.

1. **Fastställ målet och bevara nuläget.** Leta fram kopian och en applikationsversion som stöder dess schema. Spara nuvarande databas, lagring och konfiguration separat före ingrepp i produktion.
2. **Stoppa tjänsterna.** Ta det gemensamma administrationslåset och stoppa alla tjänster och timers som skriver till databasen eller lagringen för att undvika kollision med uppdatering eller rensning.
3. **Packa upp och verifiera.** Dekryptera och packa upp arkivet i en tom privat mapp och kontrollera integriteten. För en uppdateringspunkt, jämför även den root-hanterade `summary.json` med manifestet i arkivet.
4. **Återställ till samma tidpunkt.** SQLite och lagringen för indata och resultat måste komma från **samma återställningspunkt**. För en regelbunden kopia, placera varje ZIP på den verifierade `storage_key`-plats som den återställda databasen anger. Använd tillhörande versioner, konfigurationsfiler, ägare och behörigheter. Återställ varje fil i `projectFinalArtifacts` på den verifierade sökvägen `storagePath` under lagringens rotkatalog.
5. **Återställ registrerade teckensnitt.** Återställ varje teckensnitt i `manifest.fonts` på den verifierade sökvägen `storagePath` relativt lagringens rotkatalog. Använd samma ägare och behörigheter som för övriga lagrade filer. Lämna `storage/fonts/` oförändrad för äldre säkerhetskopior utan teckensnitt.
6. **Starta och kontrollera.** Testa inloggning, konvertering av ett sparat projekt, nedladdning av resultat och skapande av en ny kopia. Stoppar granskningsloggarnas export på grund av olika positioner, följ [Återställ granskningsloggar](/sv/docs/reference/#監査ログの復旧).

Se [Format och kontroller för driftskopior](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) och [utformningen av återställningspunkter vid uppdatering](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Signeringsnycklar för biljetter {#ticket-keys}

Återställningen behåller målserverns nycklar och den senaste sluttiden för återkallelse från de två databaserna.
