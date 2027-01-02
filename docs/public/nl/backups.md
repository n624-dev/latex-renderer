---
slug: backups
category: Eigen server
title: Back-ups maken, verifiëren en terugzetten
description: Vergelijk periodieke back-ups en herstelpunten bij updates, verifieer een archief en herstel je gegevens.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "38c213e10c9f"
translatedFrom: "264d62cac203"
---

## Wat wordt bewaard? {#何が保存されるか}

Geplande back-ups bevatten de originele PDF- en SVG-bestanden die langdurig worden bewaard. Na verwijdering blijven ze in bestaande back-ups staan tot die verlopen.

| Type | Inhoud | Doel |
| --- | --- | --- |
| **Periodieke back-up** | SQLite-database en invoer-ZIP's waarnaar actieve revisies, concepten en lopende voorbeelden verwijzen, langdurig bewaarde PDF- en SVG-bestanden van projecten | Database, projecten en documenten in bewerking beschermen |
| **Herstelpunt vóór een update** | SQLite vlak vóór de update, de volledige applicatieopslag en de vorige versiegegevens | Storingen onderzoeken en de vorige toestand herstellen |
| **Aparte back-up van de hostconfiguratie** | Bestanden zoals `/etc/latex-renderer/`, privésleutels, TLS-certificaten en de Akebi-status | De host opnieuw opbouwen na een storing |

- In het herstelvoorbeeld telt `finalFiles` elk bestand één keer.
- Open na het terugzetten van een periodieke back-up het project in de editor om het voorbeeld opnieuw te genereren. Resultaten van tijdelijke taken en werkcaches zitten niet in de back-up.
- Bescherm configuratie, certificaten en de ontsleutelingssleutel (age-identiteit) afzonderlijk. **Bewaar de versleutelde back-ups en de sleutel op verschillende veilige locaties, zodat je ze niet door hetzelfde incident kwijtraakt.**

## Handmatig een back-up maken {#手動で作成する}

1. Meld je aan als eigenaar en open **[Beheer → Back-ups](/admin/backups/)**.
2. Kies **Back-up maken** en bevestig. Controleer het tijdstip en de grootte onder **Nieuwste back-up**.
3. Standaard controleert de server elke nieuwe back-up automatisch als de ontsleutelingssleutel aanwezig is. Kies voor een nieuwe controle **Nieuwste back-up verifiëren**. Bekijk het tijdstip onder **Laatste geslaagde controle**. Controleer onder **Opgeslagen back-ups** de aanmaakdatum van de back-up met de status **Geverifieerd**.
4. Bekijk onder **Volgende opruimbeurt** de datums van de te verwijderen back-ups. Controleer de datums onder **Te verwijderen back-ups** en **Te bewaren back-ups** voordat u de limieten opslaat.

### Back-ups maken en verifiëren via de opdrachtregel {#コマンドで作成-検証する}

Stel op je client de Admin API-sleutel van een eigenaar in en vraag daarna de back-up aan.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

De beheerpagina en de terminal tonen wanneer systemd de volgende back-up, controle en systeemopschoning heeft gepland. [Gewijzigde rechten sinds v1.12.2 Stable](/nl/docs/updates/#permission-changes)

Eigenaars zien de oorzaak op de back-uppagina en in open meldingen. De fout blijft zichtbaar tijdens het wachten en de volgende back-up. Na een geslaagde back-up verdwijnt de fout. De volgende automatische starttijd verschijnt alleen als die bekend is.

| Veld | Betekenis |
| --- | --- |
| `insufficient_space` | Er was te weinig vrije ruimte. |
| `timeout` | De tijd voor de back-up was verstreken. |
| `mismatch` | De vergelijking liet een verschil zien. |
| `key` | Er was een probleem met de back-upsleutel. |
| `conflict` | Een andere bewerking veroorzaakte een conflict met de back-up. |
| `data_growth` | De hoeveelheid gegevens nam toe tijdens de back-up. |
| `other` | De back-up is om een andere reden mislukt. |

Voer voor een nieuwe controle `n624-latex admin backup verify` uit. Controleer met `n624-latex admin backup status` de bestandsnaam en tijd in `latestVerification`. De server bewaart de back-up in `BACKUP_DIRECTORY`, standaard `/var/lib/latex-renderer/backups`. Heeft een oudere client geen opdracht `backup`, gebruik dan de beheerpagina hierboven.

Kies in het onderdeel **Capaciteit en tijdslimieten** van de serverconfiguratie dagelijks om 02:15 (standaard), elke 12 uur om 02:15 en 14:15 of wekelijks op zondag om 02:15. Alle tijden gelden in de tijdzone van de server.

Bij de eerste installatie kan de wizard de eerste back-up maken en op basis van de grootte en vrije ruimte bewaarlimieten voorstellen. Controleer en bevestig de limieten en de verwijderlijst om opschonen in te schakelen. Je kunt de installatie ook afronden en later naar deze stap terugkeren. Gebruik bij een niet-interactieve installatie [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` toont het ingestelde schema, voorgestelde limieten en het huidige lokale bewaarplan. Geef `--max-age-days`, `--max-generations` en `--max-total-bytes` samen op om de verwijderlijst en waarschuwingen vooraf te bekijken. Gebruik daarna `backup retention set` met dezelfde limieten, de ontvangen `previewToken` in `--preview-token`, `--reason` en `--yes`. Na een upgrade wachten ook bestaande bewaarregels op deze bevestiging. Bij het bevestigen wordt direct opgeschoond en daarna na elke geslaagde back-up. Het nieuwste archief en het nieuwste archief met gecontroleerd herstel zijn beschermd. Geüploade kopieën volgen hun eigen bewaarbeleid.

Wil je ruimte vrijhouden voor andere taken, open dan in de serverconfiguratie **Capaciteit en tijdslimieten** → **Geavanceerde instellingen** en stel in bytes de reserves voor het werkgebied en de bestemming van back-ups in. Beide zijn standaard `0` en worden bij de geschatte ruimte opgeteld. Staan beide locaties op hetzelfde bestandssysteem, dan telt de controle de twee schattingen op en gebruikt die de grootste reserve. De instellingen gelden vanaf de volgende back-up. De bijbehorende instellingen voor `sudo n624-latex server config` staan in de [referentie voor serverconfiguratie](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Controleren op een andere host {#別のホストで検証する}

1. Kopieer het archief `.tar.age` naar een Linux-host voor verificatie. Zorg voor GNU `tar`, `age`, een ondersteunde versie van Node.js (24 of 26) met `node:sqlite` en de ontsleutelingssleutel. Bewaar archief en sleutel afzonderlijk voor langdurige opslag.
2. [Download, verifieer en pak de serverdistributie uit](/nl/docs/self-hosting/#v1-6-9をダウンロードして検証) voor de versie waarmee de back-up is gemaakt. Stem `asset=` af op `version=`. Geef die versie op in de eerste `version=`, stel `release_dir` in op de uitgepakte map en voer het script uit de distributie uit.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

De melding `restore_test.completed` betekent dat de verificatie voltooid is. De test controleert de samenhang van SQLite en de invoer-ZIP's in tijdelijke opslag. Bij recente back-ups geven `application.version` en `application.commit` aan met welke versie de back-up is gemaakt. Zoek bij oudere back-ups met `application: null` in je eigen administratie op welke versie toen in gebruik was. Je kunt ook een externe back-up verifiëren door deze weer op te halen uit de opslaglocatie.

- `projectFinalArtifactCount` — langdurig bewaarde PDF- en SVG-bestanden van projecten

## v1.7.2 Kopie bewaren {#save-172}

Kopieer na de eerste update naar v1.7.3 het gecontroleerde herstelpunt van v1.7.2 buiten de automatisch opgeschoonde map voordat je doorgaat. Standaard blijven twee punten bewaard. Vervang `POINT_ID` door de ID voor `release.version = 1.7.2`.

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

## Een herstelpunt na een fout beoordelen {#更新失敗後の復旧点を確認する}

Verschijnt `RECOVERY_REVIEW_REQUIRED` na een mislukte update, controleer dan met beheerdersrechten de status van het herstelpunt.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　De status in eerdere versies controleren
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Vóór de voorafgaande controle)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Vergelijk het herstelpunt-ID (`POINT_ID`), de versies van applicatie en updater, het databaseschema en de actieve diensten. Moet je gegevens herstellen, stel dan eerst het archief en de huidige configuratie elders veilig.
2. Voer `acknowledge` alleen uit nadat je hebt vastgesteld dat er geen gegevens hoeven te worden hersteld en de bescherming van het herstelpunt kan worden opgeheven.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Vóór de voorafgaande controle)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` voltooit de beoordeling en hervat de diensten als aan de voorwaarden is voldaan. Wil je gegevens herstellen, houd het herstelpunt dan beschermd en volg de procedure hieronder.

## Gegevens herstellen {#データを復旧する場合}

**Back-up terugzetten**

`sudo n624-latex server setup --cui`

Gebruik alleen een lokaal archief van een vertrouwde locatie. Ontsleuteling met `age` en de integriteitscontrole bewijzen niet wie het archief heeft gemaakt.

Vervangt de database, accounts, taken en invoer. Latere wijzigingen en bestanden buiten de back-up gaan verloren. Gebruik op de server de naam van een lokale back-up van dezelfde versie. Controleer `lostOrChanged` en vervang `ID` door de waarde van `approval`. Voer na onderbreking `recover` uit. Controleer de toegang voordat u de blokkering opheft.

`server restore` vervangt `storage/fonts/` door gecontroleerde geregistreerde lettertypen uit dezelfde back-up als de database. Bij een oudere back-up zonder lettertypen toont het voorbeeld `restoreFonts: false` en blijven de huidige lettertypen behouden.

Als het resultaat `fontsourcePaused: true` toont, ontbreken mogelijk gegevens van de eerste controle. Alleen downloads en updates van Fontsource zijn gepauzeerd. Herstelde lettertypen en documenten blijven bruikbaar.

Gegevens die na de back-up zijn vastgelegd, kunnen ontbreken. Als er geen registratie van een bestandsversie meer is, telt de volgende goedgekeurde download als de eerste. Alle bewaarde hashes moeten nog steeds overeenkomen.

Open [Lettertypen](/admin/fonts/) in Beheer en controleer de opgeslagen bestanden of voer `n624-latex admin system preview-fontsource` uit. Bevestig na een geslaagde controle eenmaal in dezelfde interface. Gebruik in de CLI `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` met het ontvangen token. Bij een afwijking is bevestigen niet mogelijk.

`BACKUP_INPUT_UNAVAILABLE` — De taak is geannuleerd omdat de invoer in de back-up ontbrak.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Wijzigingen sinds de back-up gaan verloren. Bij deze release kun je de toepassing niet afzonderlijk terugzetten. Oefen het gegevensherstel op een testhost voordat je productiegegevens terugzet.

1. **Bepaal het hersteldoel en bewaar de huidige toestand.** Zoek de back-up en de applicatieversie die het databaseschema ondersteunt. Bewaar de huidige database, opslag en configuratie apart voordat je de productieomgeving wijzigt.
2. **Stop de diensten.** Gebruik het gedeelde beheerslot en stop alle diensten en timers die naar de database of opslag schrijven, zodat er geen conflict ontstaat met updates of opschoning.
3. **Pak uit en verifieer.** Ontsleutel het archief, pak het uit in een lege afgeschermde map en controleer de integriteit. Vergelijk bij een herstelpunt voor een update ook de door root beheerde `summary.json` met het interne manifest.
4. **Herstel alles naar hetzelfde tijdstip.** SQLite en de opslag voor invoer en resultaten moeten van **hetzelfde herstelpunt** afkomstig zijn. Zet voor een periodieke back-up elke ZIP op de geverifieerde locatie `storage_key` die de herstelde database aangeeft. Gebruik de bijbehorende versies, configuratiebestanden, eigenaren en rechten. Herstel elk bestand uit `projectFinalArtifacts` op het gecontroleerde pad `storagePath` onder de hoofdmap van de opslag.
5. **Herstel de geregistreerde lettertypen.** Zet elk lettertype uit `manifest.fonts` terug op het gecontroleerde pad `storagePath` ten opzichte van de hoofdmap van de opslag. Gebruik dezelfde eigenaar en rechten als voor de andere bestanden in de opslag. Laat `storage/fonts/` ongewijzigd bij oudere back-ups zonder lettertypen.
6. **Start de diensten en controleer de werking.** Test inloggen, een opgeslagen project converteren, resultaten downloaden en een nieuwe back-up maken. Stopt de auditexport wegens een afwijkende positie, volg dan [Auditlogboeken herstellen](/nl/docs/reference/#監査ログの復旧).

Zie het [formaat en de controles voor operationele back-ups](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) en het [ontwerp van herstelpunten voor updates](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Ondertekeningssleutels voor tickets {#ticket-keys}

Bij herstel blijven de sleutels van de doelserver en de langste intrekkingstermijn uit beide databases behouden.
