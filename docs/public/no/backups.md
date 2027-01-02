---
slug: backups
category: Egen server
title: Opprett, kontroller og gjenopprett sikkerhetskopier
description: Sammenlign regelmessige sikkerhetskopier med gjenopprettingspunkter ved oppdatering, kontroller et arkiv og gjenopprett data.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "93b7a0c517fc"
translatedFrom: "225ea26d73c0"
---

## Hva tas det kopi av? {#何が保存されるか}

Planlagte sikkerhetskopier inneholder langtidslagrede PDF- og SVG-originaler. Slettede filer blir i eksisterende sikkerhetskopier til de utløper.

| Type | Innhold | Bruksområde |
| --- | --- | --- |
| **Regelmessig sikkerhetskopi** | SQLite-databasen og ZIP-inndata som aktive versjoner, utkast og pågående forhåndsvisninger viser til, PDF- og SVG-filer som beholdes uten tidsgrense i prosjekter | Beskytte databasen, prosjekter og dokumenter under redigering |
| **Gjenopprettingspunkt for oppdatering** | SQLite rett før oppdatering, hele applikasjonslageret og tidligere versjonsinformasjon | Undersøke feil og gjenopprette tidligere tilstand |
| **Separat kopi av vertsoppsett** | Filer som `/etc/latex-renderer/`, private nøkler, TLS-sertifikater og Akebi-tilstand | Bygge opp verten etter havari |

- I forhåndsvisningen av gjenopprettingen teller `finalFiles` hver fil én gang.
- Etter gjenoppretting fra en regelmessig kopi kan du åpne prosjektet i redigeringsverktøyet og opprette forhåndsvisningen på nytt. Resultater fra midlertidige jobber og arbeidsbuffere er ikke med.
- Sikre oppsett, sertifikater og dekrypteringsnøkkelen (age-identiteten) separat. **Oppbevar krypterte kopier og nøkkelen på forskjellige sikre steder, slik at én hendelse ikke ødelegger begge.**

## Opprett en sikkerhetskopi manuelt {#手動で作成する}

1. Logg inn som eier og åpne **[Administrasjon → Sikkerhetskopier](/admin/backups/)**.
2. Velg **Opprett sikkerhetskopi** og bekreft. Sjekk tidspunkt og størrelse under **Nyeste sikkerhetskopi**.
3. Som standard kontrollerer serveren hver nye kopi automatisk hvis den har dekrypteringsnøkkelen. Velg **Bekreft nyeste sikkerhetskopi** for å kontrollere på nytt. Se tidspunktet under **Siste vellykkede kontroll**. Sjekk opprettelsesdatoen for kopien merket **Bekreftet** under **Lagrede sikkerhetskopier**.
4. Se datoene for kopiene som skal slettes, under **Neste opprydding**. Kontroller datoene under **Sikkerhetskopier som slettes** og **Sikkerhetskopier som beholdes** før du lagrer grensene.

### Opprett og kontroller fra kommandolinjen {#コマンドで作成-検証する}

Sett opp en eiers Admin API-nøkkel på klienten, og be deretter om sikkerhetskopien.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Administrasjonssiden og terminalen viser tidene for neste sikkerhetskopiering, kontroll og systemopprydding fra systemd. [Endrede tillatelser siden v1.12.2 Stable](/no/docs/updates/#permission-changes)

Eiere ser årsaken på siden for sikkerhetskopier og i åpne varsler. Feilen vises mens neste kjøring venter eller pågår. Den forsvinner etter en vellykket kjøring. Neste automatiske start vises bare hvis tidspunktet er kjent.

| Felt | Betydning |
| --- | --- |
| `insufficient_space` | Det var ikke nok ledig plass. |
| `timeout` | Tidsfristen for sikkerhetskopieringen utløp. |
| `mismatch` | Sammenligningen viste et avvik. |
| `key` | Det var et problem med nøkkelen til sikkerhetskopien. |
| `conflict` | En annen operasjon kom i konflikt med sikkerhetskopieringen. |
| `data_growth` | Datamengden økte under sikkerhetskopieringen. |
| `other` | Sikkerhetskopieringen mislyktes av en annen grunn. |

Kjør `n624-latex admin backup verify` for å kontrollere på nytt. Bruk `n624-latex admin backup status` for å kontrollere filnavn og tidspunkt i `latestVerification`. Serveren lagrer kopien i `BACKUP_DIRECTORY`, som standard `/var/lib/latex-renderer/backups`. På eldre klienter uten kommandoen `backup` bruker du administrasjonssiden ovenfor.

Under **Kapasitet og tidsbegrensninger** i serveroppsettet velger du daglig kl. 02:15 (standard), hver 12. time kl. 02:15 og 14:15 eller ukentlig søndag kl. 02:15. Alle tidspunkter følger serverens tidssone.

Ved første installasjon kan veiviseren opprette den første sikkerhetskopien og foreslå oppbevaringsgrenser ut fra størrelsen og ledig plass. Gå gjennom og bekreft grensene og slettelisten for å slå på opprydding. Du kan også fullføre oppsettet og komme tilbake til dette trinnet senere. Ved ikke-interaktiv installasjon bruker du [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` viser den valgte tidsplanen, foreslåtte grenser og gjeldende lokale oppbevaringsplan. Oppgi `--max-age-days`, `--max-generations` og `--max-total-bytes` sammen for å forhåndsvise slettelisten og advarsler. Bruk deretter `backup retention set` med de samme grensene, det returnerte `previewToken` i `--preview-token`, `--reason` og `--yes`. Etter en oppgradering venter også eksisterende regler på denne bekreftelsen. Bekreftelsen rydder umiddelbart og deretter etter hver vellykket sikkerhetskopiering. Det nyeste arkivet og det nyeste arkivet med verifisert gjenoppretting er beskyttet. Opplastede kopier følger sine egne oppbevaringsregler.

Hvis du vil holde av plass til andre oppgaver, åpner du **Kapasitet og tidsbegrensninger** → **Utviklede innstillinger** i serveroppsettet og angir reservene for arbeidsområdet og målet for sikkerhetskopier i byte. Begge er `0` som standard og legges til den beregnede plassen. Hvis begge ligger på samme filsystem, legger kontrollen sammen de to anslagene og bruker den største reserven. Innstillingene gjelder fra neste sikkerhetskopi. Tilsvarende innstillinger for `sudo n624-latex server config` finnes i [referansen for serverkonfigurasjon](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verifiser på en annen vert {#別のホストで検証する}

1. Kopier arkivet `.tar.age` til en Linux-vert for verifisering. Ha GNU `tar`, `age`, en støttet versjon av Node.js (24 eller 26) med `node:sqlite` og dekrypteringsnøkkelen tilgjengelig. Ved langtidslagring oppbevarer du arkivet og nøkkelen separat.
2. [Last ned, verifiser og pakk ut serverdistribusjonen](/no/docs/self-hosting/#v1-6-9をダウンロードして検証) som svarer til versjonen som opprettet kopien. Tilpass `asset=` til `version=`. Oppgi versjonen i den første `version=`, sett `release_dir` til den utpakkede mappen og kjør skriptet fra distribusjonen.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Meldingen `restore_test.completed` betyr at kontrollen er fullført. Testen kontrollerer konsistensen i SQLite og ZIP-inndataene som ble pakket ut på midlertidig lagringsplass. I nyere sikkerhetskopier viser `application.version` og `application.commit` hvilken versjon som opprettet kopien. For eldre kopier med `application: null` finner du versjonen som var i bruk, i dine egne notater. Du kan også verifisere en ekstern kopi ved å hente den fra lagringsstedet.

- `projectFinalArtifactCount` — PDF- og SVG-filer som beholdes uten tidsgrense i prosjekter

## v1.7.2 Lagre en kopi {#save-172}

Etter første oppdatering til v1.7.3 må du kopiere det verifiserte gjenopprettingspunktet for v1.7.2 utenfor området for automatisk opprydding før du fortsetter. Som standard beholdes to punkter. Erstatt `POINT_ID` med ID-en for `release.version = 1.7.2`.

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

## Kontroller gjenopprettingspunktet etter feil {#更新失敗後の復旧点を確認する}

Hvis `RECOVERY_REVIEW_REQUIRED` vises etter en mislykket oppdatering, kontroller statusen for gjenopprettingspunktet med administratorrettigheter.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Kontroller status i eldre versjoner
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Før forhåndskontrollen)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Sammenlign punktets ID (`POINT_ID`), versjonene til applikasjonen og oppdateringsverktøyet, databaseskjemaet og kjørende tjenester. Hvis du må gjenopprette data, ta først vare på arkivet og gjeldende konfigurasjon et annet sted.
2. Kjør `acknowledge` først etter at du har undersøkt feilen og bekreftet at data ikke må gjenopprettes, og at beskyttelsen av punktet kan oppheves.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Før forhåndskontrollen)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` avslutter gjennomgangen og gjenopptar tjenestene hvis vilkårene er oppfylt. Skal du gjenopprette data, la punktet være beskyttet og fortsett med neste fremgangsmåte.

## Gjenopprett data {#データを復旧する場合}

**Gjenopprett sikkerhetskopi**

`sudo n624-latex server setup --cui`

Bruk bare et lokalt arkiv fra et sted du stoler på. Dekryptering med `age` og kontroll av integriteten beviser ikke hvem som opprettet arkivet.

Erstatter database, kontoer, jobber og inndata. Senere endringer og filer utenfor kopien går tapt. Oppgi navnet på en lokal kopi fra samme versjon på serveren. Sjekk `lostOrChanged` og erstatt `ID` med verdien av `approval`. Kjør `recover` etter avbrudd. Sjekk tilgang før du låser opp.

`server restore` erstatter `storage/fonts/` med kontrollerte registrerte skrifter fra samme sikkerhetskopi som databasen. For eldre kopier uten skrifter viser forhåndsvisningen `restoreFonts: false`, og de nåværende skriftene beholdes.

Hvis resultatet viser `fontsourcePaused: true`, kan opplysninger fra første kontroll mangle. Bare nedlastinger og oppdateringer fra Fontsource er satt på pause. Du kan fortsatt bruke gjenopprettede skrifter og dokumenter.

Oppføringer som ble laget etter sikkerhetskopieringen, kan mangle. Hvis det ikke finnes noen oppføring for en filversjon, regnes den neste nedlastingen som består kontrollen, som den første. Alle bevarte hashverdier må fortsatt stemme.

Åpne [Skrifter](/admin/fonts/) i administrasjonen og kontroller de lagrede filene, eller kjør `n624-latex admin system preview-fontsource`. Bekreft én gang i samme grensesnitt når kontrollen er bestått. På kommandolinjen bruker du `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` med tokenet du fikk. Avvik hindrer bekreftelse.

`BACKUP_INPUT_UNAVAILABLE` — Jobben ble avbrutt fordi inndataene manglet i sikkerhetskopien.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Endringer etter sikkerhetskopien går tapt. I denne versjonen kan du ikke rulle tilbake bare programmet. Prøv gjenopprettingen på en testvert før du utfører den i produksjon.

1. **Finn målet og ta vare på nåtilstanden.** Finn kopien og en applikasjonsversjon som støtter skjemaet. Bevar nåværende database, lagring og konfigurasjon separat før du endrer produksjonsmiljøet.
2. **Stopp tjenestene.** Bruk den felles administrasjonslåsen og stopp alle tjenester og tidsur som skriver til databasen eller lageret for å unngå konflikt med oppdatering eller opprydding.
3. **Pakk ut og verifiser.** Dekrypter og pakk ut arkivet i en tom, privat mappe og kontroller integriteten. For et oppdateringspunkt, sammenlign også den root-administrerte `summary.json` med det interne manifestet.
4. **Gjenopprett til samme tidspunkt.** SQLite og lagringen for inndata og resultater må stamme fra **samme gjenopprettingspunkt**. For en regelmessig kopi plasserer du hver ZIP på den verifiserte `storage_key`-plasseringen i den gjenopprettede databasen. Bruk tilhørende versjoner, konfigurasjonsfiler, eiere og rettigheter. Gjenopprett hver fil i `projectFinalArtifacts` på den bekreftede stien `storagePath` under lagringens rotmappe.
5. **Gjenopprett registrerte skrifter.** Gjenopprett hver skrift i `manifest.fonts` på den kontrollerte stien `storagePath` relativt til rotmappen for lagringen. Bruk samme eier og tillatelser som for de andre lagrede filene. La `storage/fonts/` være uendret for eldre sikkerhetskopier uten skrifter.
6. **Start og kontroller.** Test innlogging, konvertering av et lagret prosjekt, nedlasting av resultater og oppretting av en ny kopi. Stopper eksporten av revisjonslogger på grunn av avvikende posisjon, se [Gjenopprett revisjonslogger](/no/docs/reference/#監査ログの復旧).

Se [Format og kontroller for driftskopier](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) og [utformingen av gjenopprettingspunkter for oppdatering](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Signeringsnøkler for billetter {#ticket-keys}

Gjenopprettingen beholder målserverens nøkler og den seneste utløpsdatoen for tilbakekallingen fra de to databasene.
