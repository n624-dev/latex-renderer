---
slug: backups
category: Egen server
title: Opret, verificer og gendan sikkerhedskopier
description: Sammenlign periodiske sikkerhedskopier og gendannelsespunkter ved opdatering, verificer et arkiv, og gendan data.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "6222826b08db"
translatedFrom: "264d62cac203"
---

## Hvad gemmes? {#何が保存されるか}

Planlagte sikkerhedskopier indeholder langtidsopbevarede PDF- og SVG-originaler. Slettede filer findes i eksisterende sikkerhedskopier, indtil de udløber.

| Type | Indhold | Formål |
| --- | --- | --- |
| **Periodisk sikkerhedskopi** | SQLite-databasen og de input-ZIP'er, som aktive versioner, kladder og igangværende forhåndsvisninger henviser til, PDF- og SVG-filer gemt uden udløb i projekter | Beskytte databasen, projekter og dokumenter under redigering |
| **Gendannelsespunkt før opdatering** | SQLite umiddelbart før opdateringen, hele applikationslageret og tidligere versionsoplysninger | Undersøge fejl og gendanne den tidligere tilstand |
| **Særskilt kopi af værtskonfigurationen** | Filer som `/etc/latex-renderer/`, private nøgler, TLS-certifikater og Akebi-tilstand | Genopbygge værten efter nedbrud |

- I forhåndsvisningen af gendannelsen tæller `finalFiles` hver fil én gang.
- Når du har gendannet en periodisk kopi, kan du åbne projektet i editoren og gendanne forhåndsvisningen. Midlertidige jobresultater og arbejdscacher er ikke med.
- Beskyt konfigurationen, certifikaterne og dekrypteringsnøglen (age-identiteten) separat. **Opbevar krypterede kopier og nøglen på forskellige sikre steder, så en enkelt hændelse ikke ødelægger begge.**

## Opret en sikkerhedskopi manuelt {#手動で作成する}

1. Log ind som ejer, og åbn **[Administration → Sikkerhedskopier](/admin/backups/)**.
2. Vælg **Opret sikkerhedskopi**, og bekræft. Tjek tidspunkt og størrelse under **Seneste sikkerhedskopi**.
3. Som standard kontrollerer serveren hver ny kopi automatisk, hvis den har dekrypteringsnøglen. Vælg **Bekræft seneste sikkerhedskopi** for at kontrollere igen. Se tidspunktet under **Seneste vellykkede kontrol**. Find oprettelsesdatoen på rækken **Bekræftet** under **Gemte sikkerhedskopier**.
4. Se datoerne for de kopier, der skal slettes, under **Næste oprydning**. Kontrollér datoerne under **Sikkerhedskopier, der slettes** og **Sikkerhedskopier, der beholdes**, før du gemmer nye grænser.

### Opret og verificer fra kommandolinjen {#コマンドで作成-検証する}

Konfigurer en ejers Admin API-nøgle på din klient, og anmod derefter om sikkerhedskopien.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Administrationssiden og terminalen viser tidspunkterne for næste sikkerhedskopiering, kontrol og systemoprydning fra systemd. [Ændrede tilladelser siden v1.12.2 Stable](/da/docs/updates/#permission-changes)

Ejere ser årsagen på siden med sikkerhedskopier og i åbne beskeder. Fejlen vises, mens næste kørsel venter eller er i gang. Den forsvinder efter en vellykket kørsel. Næste automatiske start vises kun, hvis tidspunktet er kendt.

| Felt | Betydning |
| --- | --- |
| `insufficient_space` | Der var ikke nok ledig plads. |
| `timeout` | Tidsfristen for sikkerhedskopieringen udløb. |
| `mismatch` | Sammenligningen viste en forskel. |
| `key` | Der var et problem med nøglen til sikkerhedskopien. |
| `conflict` | En anden handling var i konflikt med sikkerhedskopieringen. |
| `data_growth` | Datamængden voksede under sikkerhedskopieringen. |
| `other` | Sikkerhedskopieringen mislykkedes af en anden grund. |

Kør `n624-latex admin backup verify` for at kontrollere igen. Brug `n624-latex admin backup status` til at kontrollere filnavn og tidspunkt i `latestVerification`. Serveren gemmer kopien i `BACKUP_DIRECTORY`, som standard `/var/lib/latex-renderer/backups`. På ældre klienter uden kommandoen `backup` skal du bruge administrationssiden ovenfor.

Under **Kapacitets- og tidsbegrænsninger** i serveropsætningen kan du vælge dagligt kl. 02:15 (standard), hver 12. time kl. 02:15 og 14:15 eller ugentligt søndag kl. 02:15. Alle tider følger serverens tidszone.

Ved den første installation kan guiden oprette den første sikkerhedskopi og foreslå grænser for opbevaring ud fra dens størrelse og den ledige plads. Gennemgå og bekræft grænserne og sletningslisten for at slå oprydning til. Du kan også afslutte opsætningen og vende tilbage til trinnet senere. Ved ikke-interaktiv installation skal du bruge [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` viser den valgte tidsplan, foreslåede grænser og den aktuelle lokale opbevaringsplan. Angiv `--max-age-days`, `--max-generations` og `--max-total-bytes` sammen for at se sletningslisten og advarsler på forhånd. Brug derefter `backup retention set` med de samme grænser, det returnerede `previewToken` i `--preview-token`, `--reason` og `--yes`. Efter en opgradering venter eksisterende politikker også på denne bekræftelse. Bekræftelsen rydder op med det samme og derefter efter hver vellykket sikkerhedskopiering. Det nyeste arkiv og det nyeste arkiv med verificeret gendannelse er beskyttet. Uploadede kopier følger deres egen opbevaringspolitik.

Hvis der skal være ledig plads til andre opgaver, skal du i serveropsætningen åbne **Kapacitets- og tidsbegrænsninger** → **Avancerede indstillinger** og angive reserverne for sikkerhedskopiernes arbejdsområde og destination i byte. Begge er som standard `0` og lægges til den anslåede plads. Hvis begge placeringer ligger på samme filsystem, lægger kontrollen de to overslag sammen og bruger den største reserve. Indstillingerne gælder fra næste sikkerhedskopi. De tilsvarende indstillinger for `sudo n624-latex server config` findes i [referencen til serverkonfiguration](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verificer på en anden vært {#別のホストで検証する}

1. Kopiér arkivet `.tar.age` til en Linux-vært til verificering. Klargør GNU `tar`, `age`, en understøttet version af Node.js (24 eller 26) med `node:sqlite` og dekrypteringsnøglen. Opbevar arkivet og nøglen separat ved langtidsopbevaring.
2. [Hent, verificer og udpak serverdistributionen](/da/docs/self-hosting/#v1-6-9をダウンロードして検証) for den version, der oprettede kopien. Tilpas `asset=` til `version=`. Angiv versionen i det første `version=`, sæt `release_dir` til den udpakkede mappe, og kør distributionens script.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Meddelelsen `restore_test.completed` betyder, at verificeringen er færdig. Testen kontrollerer SQLite-databasens konsistens og de input-ZIP'er, som er udpakket på midlertidig lagerplads. I nyere sikkerhedskopier angiver `application.version` og `application.commit` den version, der oprettede kopien. For ældre kopier med `application: null` skal du finde den daværende version i dine egne optegnelser. Du kan også verificere en ekstern kopi ved at hente den fra opbevaringsstedet.

- `projectFinalArtifactCount` — PDF- og SVG-filer gemt uden udløb i projekter

## v1.7.2 Gem en kopi {#save-172}

Efter første opdatering til v1.7.3 skal du kopiere det verificerede gendannelsespunkt for v1.7.2 uden for automatisk oprydning, før du fortsætter. Som standard gemmes to punkter. Erstat `POINT_ID` med ID’et for `release.version = 1.7.2`.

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

## Kontroller gendannelsespunktet efter en fejl {#更新失敗後の復旧点を確認する}

Hvis `RECOVERY_REVIEW_REQUIRED` vises efter en mislykket opdatering, skal du kontrollere gendannelsespunktets status med administratorrettigheder.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Kontroller status i tidligere versioner
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Før forhåndskontrollen)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Sammenlign punktets ID (`POINT_ID`), applikationens og opdateringsværktøjets version, databaseskemaet og de kørende tjenester. Skal du gendanne data, så gem først arkivet og den aktuelle konfiguration et andet sted.
2. Kør først `acknowledge`, når du har undersøgt fejlen og bekræftet, at data ikke skal gendannes, og at punktets beskyttelse kan ophæves.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Før forhåndskontrollen)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` afslutter gennemgangen og genoptager tjenesterne, hvis betingelserne er opfyldt. Skal du gendanne data, så behold punktet beskyttet, og følg næste fremgangsmåde.

## Gendan data {#データを復旧する場合}

**Gendan sikkerhedskopi**

`sudo n624-latex server setup --cui`

Brug kun et lokalt arkiv fra en placering, du har tillid til. Dekryptering med `age` og kontrol af integriteten beviser ikke, hvem der har oprettet arkivet.

Erstatter database, konti, job og input. Senere ændringer og filer uden for kopien går tabt. Angiv navnet på en lokal kopi fra samme version på serveren. Tjek `lostOrChanged`, og erstat `ID` med værdien af `approval`. Kør `recover` efter afbrydelse. Kontrollér adgang før oplåsning.

`server restore` erstatter `storage/fonts/` med kontrollerede registrerede skrifttyper fra samme sikkerhedskopi som databasen. Ved en ældre kopi uden skrifttyper viser forhåndsvisningen `restoreFonts: false`, og de nuværende skrifttyper bevares.

Hvis resultatet viser `fontsourcePaused: true`, kan der mangle oplysninger fra den første kontrol. Kun download og opdateringer fra Fontsource er sat på pause. Du kan stadig bruge gendannede skrifttyper og dokumenter.

Poster oprettet efter sikkerhedskopieringen kan mangle. Hvis der ikke er en post tilbage for en filversion, tæller den næste download, der består kontrollen, som den første. Alle gemte hashværdier skal stadig stemme overens.

Åbn [Skrifttyper](/admin/fonts/) i administrationen, og kontrollér de gemte filer, eller kør `n624-latex admin system preview-fontsource`. Bekræft én gang i samme grænseflade efter en vellykket kontrol. Brug `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` med det modtagne token på kommandolinjen. Afvigelser forhindrer bekræftelse.

`BACKUP_INPUT_UNAVAILABLE` — Jobbet blev annulleret, fordi sikkerhedskopien manglede inputtet.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Ændringer efter sikkerhedskopien går tabt. I denne version kan du ikke nøjes med at rulle programmet tilbage. Afprøv gendannelsen på en testvært før brug i produktion.

1. **Fastlæg målet, og bevar den aktuelle tilstand.** Find kopien og en applikationsversion, som understøtter dens skema. Gem den nuværende database, lager og konfiguration separat før indgreb i produktion.
2. **Stop tjenesterne.** Tag den fælles administrationslås, og stop alle tjenester og timere, som skriver til databasen eller lageret, så opdateringer eller oprydning ikke kan kollidere med gendannelsen.
3. **Udpak og verificer.** Dekrypter og udpak arkivet i en tom privat mappe, og kontroller integriteten. For et opdateringspunkt skal du også sammenligne den root-administrerede `summary.json` med det interne manifest.
4. **Gendan til samme tidspunkt.** SQLite og lageret for input og resultater skal svare til **samme gendannelsespunkt**. Ved en periodisk kopi skal hver ZIP placeres på den verificerede `storage_key`-placering i den gendannede database. Brug de tilhørende versioner, konfigurationsfiler, ejere og rettigheder. Gendan hver fil fra `projectFinalArtifacts` på den kontrollerede sti `storagePath` under lagerets rodmappe.
5. **Gendan registrerede skrifttyper.** Gendan hver skrifttype i `manifest.fonts` på den kontrollerede sti `storagePath` i forhold til lagerets rodmappe. Brug samme ejer og rettigheder som for de øvrige filer på lageret. Lad `storage/fonts/` være uændret ved ældre sikkerhedskopier uden skrifttyper.
6. **Start og kontroller.** Kontroller login, konvertering af et gemt projekt, download af resultater og oprettelse af en ny kopi. Stopper eksporten af revisionsloggen på grund af en afvigende position, så følg [Gendan revisionslogge](/da/docs/reference/#監査ログの復旧).

Se [Format og kontroller for driftskopier](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) og [udformningen af gendannelsespunkter ved opdatering](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Signeringsnøgler til billetter {#ticket-keys}

Gendannelsen bevarer målserverens nøgler og den seneste udløbsdato for tilbagekaldelsen fra de to databaser.
