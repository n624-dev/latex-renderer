---
slug: server-setup
category: Eigen server
title: De installatiewizard voor de server
description: Stel authenticatie, HTTPS en uitvoeringslimieten in op een voorbereide server via de browser of terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "aff16f7b84f5"
translatedFrom: "8f4209d9a7de"
---

## Een werkwijze kiezen {#どの手順を使うか}

[Bereid de server voor](/nl/docs/self-hosting/#準備するもの) bij een nieuwe installatie en open de wizard in een **browser**. Bij een bestaande installatie kun je met dezelfde wizard de aanmeldmethode en uitvoeringslimieten wijzigen.

- Voer `sudo /usr/bin/n624-latex server setup --plan` uit op de server om de vereiste pakketten en vrije ruimte te controleren. Verhelp gemelde tekorten en herhaal de controle.
- De eerste installatie bestaat uit vijf stappen. Bekijk daarna de status in het overzicht en pas één groep instellingen tegelijk toe. Met `--ingress` opent u Netwerk en HTTPS rechtstreeks. Automatische controles verlengen de sessie niet. Deze eindigt na 10 minuten inactiviteit of 30 minuten in totaal.
- Meldt Docker op een minimale host dat er kernelmodules ontbreken, volg dan de aanwijzingen en probeer het opnieuw. Is bijvoorbeeld `nf_tables` vereist, dan moet een beheerder `sudo modprobe nf_tables` uitvoeren.

## Openen in een browser {#ブラウザで開く}

Maak via SSH verbinding met het implementatieaccount zonder rootrechten en voer de volgende opdracht uit. **Houd de terminal open tot de configuratie is voltooid.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Bekijk bij de eerste installatie de voorbereidende stappen en typ `PREPARE` om door te gaan. Wacht tot het ondertekende pakket is gedownload, de diensten zijn voorbereid en de eerste TeX-omgeving is gebouwd en geverifieerd.
2. Zoek de eenmalige URL in de terminal. Deze is **5 minuten** geldig.
3. Open de URL op de server of gebruik **SSH-poortdoorsturing** om dezelfde poort vanaf je eigen computer te bereiken. Is de weergegeven poort `41234`, voer dan de volgende opdracht uit in een tweede lokale terminal en open de URL van de wizard in de browser.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Deel de configuratie-URL niet en stel de poort niet bloot aan internet of via een reverse proxy.

## Instellingen controleren en toepassen {#プレビューから適用まで}

1. **Kies de toegangsroute en de aanmeldmethode.** Stel bij een nieuwe installatie HTTPS en de eerste eigenaar in. Voer wachtwoorden en OIDC-clientgeheimen in de afgeschermde velden in.
2. **Controleer het overzicht.** Controleer de openbare URL en toegangsroute. Verander je de aanmeldmethode, bereid dan de eigenaarsidentiteit voor de nieuwe methode voor terwijl je nog kunt inloggen.
3. **Pas de wijzigingen toe.** Wacht tot de diensten gestart of opnieuw gestart zijn.
4. **Meld je aan en maak een PDF.** [Controleer de installatie](/nl/docs/self-hosting/#導入完了の確認) in een ander browservenster.

Schakel je bij een nieuwe installatie wachtwoorden en OIDC in, registreer de eigenaar dan eerst met een wachtwoord en voeg `issuer` en `subject` van OIDC toe aan dat account. Bij uitvoeringslimieten geeft de startdrempel aan hoeveel RAM vrij moet zijn voor de taak start. De limiet tijdens uitvoering bepaalt hoeveel RAM de container mag gebruiken.

Standaard aan voor Access en uit voor OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Goedkeuring koppelt alleen de gecontroleerde identiteit. Het verzoek vereist dezelfde oorsprong en maakt geen sessie aan.

Als de wizard meldt dat schrijven naar het auditlogboek is mislukt, controleer dan het resultaat van de bewerking. Een schrijffout maakt een toegepaste wijziging niet ongedaan.

Open op een bestaande zelfstandige server **De HTTPS-configuratie van de installatiewizard bijwerken** in het browseroverzicht of het terminalmenu. Als het beheer van de aparte Nginx-configuratie is geverifieerd, kunt u updates uit- of weer inschakelen. Een ouder bestand zonder registratie vereist een exacte overeenkomst en eenmalige bevestiging door een beheerder. Bevestig niet als u het bestand zelf beheert. Deze keuze geldt voor toekomstige updates. De actieve Nginx-configuratie blijft gelijk.

[Admin Web](/admin/system/) — **Beheer van HTTPS-configuratie**

`n624-latex admin system status --json` toont de status van het HTTPS-beheer. Als de updateservice de huidige status niet kan controleren, verschijnt `unavailable`. `managed` alleen geeft geen toestemming voor automatische updates. Blijf uw eigen proxy afzonderlijk beheren.

- Beleid op de server controleren — `sudo n624-latex server config ingress-policy status --format text`
- Controleren na onderbroken installatie — `sudo n624-latex server config status`
- Alleen als de installatie herstel vereist — `sudo n624-latex server config recover`

Bij een openstaande herlaadactie of tegenstrijdige gegevens stopt u en bewaart u de gegevens voor lokale controle.

## Een onderbroken wijziging controleren {#中断した変更を確認する}

- Valt de verbinding weg nadat het toepassen van wijzigingen is gestart, controleer dan eerst het resultaat van dezelfde bewerking.
- Is de wizard afgesloten, start hem dan opnieuw voor hetzelfde doel en kies **Recover** op het web of **`RECOVER`** in de terminal. Als de eigenaar al geregistreerd is, gebruikt de wizard de bestaande registratie en gaat door naar de bevestiging. Met dit configuratieherstel wordt geen eerdere databaseback-up teruggezet.
- Herstelbestanden kunnen TLS- of OIDC-geheimen bevatten. Bewerk ze niet handmatig. Vermeld bij een hulpvraag alleen de weergegeven foutcode en de fase.

## Openen in een terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Open een categorie en selecteer de instellingen die je wilt wijzigen. Druk op Enter om een waarde te behouden. Ga terug naar het menu om de wijzigingen te controleren. Automatische HTTPS op het LAN stel je in bij netwerk en HTTPS.

Bij de eerste installatie ziet u de vereisten en vrije ruimte. U kunt de agent registreren of overslaan. Controleer op een geïnstalleerde server de status en het herstel na updates, beheer de agent of kies lokaal herstel. Controleer het doel voordat u `APPLY` typt. Alle externe sleutels intrekken schakelt ook rendersleutels uit. Kies in `n624-latex admin` de optie `tex` → `history` voor redenen en resultaten.

In de terminal kunt u `--approval` weglaten bij `config apply`, wijzigingen aan het HTTPS-relais en het vervangen of verwijderen van ticketsleutels. Controleer het plan en typ `y` om het toe te passen. Typ bij `restore apply` de exacte naam van de back-up.

Als het herstel wordt onderbroken, kiest u `RECOVER` in het herstelmenu en typt u `RECOVER` ter bevestiging, ook als de lijst niet laadt.

### Niet-interactieve installatie {#non-interactive-server-settings}

Gebruik deze opdrachten voor de eerste installatie met eigen HTTPS of Cloudflare en om aanmelding, publicatie, limieten of inactiviteit te wijzigen. Bekijk het schema en controleer wijzigingen en gevolgen. Zet `approval` op de ontvangen ID en herhaal dezelfde wijziging.

Laat `--reason` weg bij de [eerste configuratie](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`). Dit voorbeeld wijzigt de wachtrijlimiet op een bestaande server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

De standaarduitvoer is JSON. Gebruik `--format text` voor tabellen. Afsluitcodes zijn 0 bij succes, 2 voor ongeldige invoer of goedkeuring, 3 voor authenticatie of rechten, 4 bij een fout en 5 als herstel nodig is. Controleer na een onderbreking `server config status` en gebruik zo nodig `server config recover`. Bereid de eigenaar voor met `server auth prepare-owner` voordat je van aanmeldmethode wisselt. Geef geheimen door via de standaardinvoer of privébestanden. [Eerste installatie, privé-invoer en JSON-specificatie](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Aanmelding interactief herstellen {#interactive-auth-recovery}

Controleer OIDC met `server auth oidc status`. Gebruik in de terminal `server auth oidc confirm --owner-id ID` om een nieuwe aanmelding van de eigenaar te bevestigen of `server auth oidc discard` om de vorige lokale kopie te verwijderen. Trek een gelekt geheim onmiddellijk in bij de provider. Verwijder de bewaarde lokale kopie.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Gebruik een afgeschermde rootterminal zonder opname. Schakel voor OIDC eerst de registratie van inhoud, query’s, headers en antwoorden op de randservers uit. Typ `POLICY` voor het vorige aanmeldbeleid of `RETAINED` voor het bevestigde vorige OIDC-geheim. De invoer blijft verborgen. Met `Ctrl+C` annuleert u vóór goedkeuring.

**OIDC**  Open `/login/recovery/` op de vertrouwde openbare site in een privévenster. Controleer de HTTPS-host en poort voordat u de eenmalige code invoert. Controleer het adres van de provider voordat u zich aanmeldt.

### De wachtrijlimiet op een draaiende server wijzigen {#稼働中のキュー上限を変更する}

`system config` toont per instelling de actieve waarde, de bron, de hoststandaard, de eenheid en het toegestane bereik. Voer bijvoorbeeld deze opdrachten uit om alle onvoltooide taken, in de wachtrij en actief, tot 50 te beperken.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Met deze opdracht hef je de aanpassing op en herstel je de hoststandaard.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Instellingen](/admin/settings/) → **Maximale wachtrijlengte** → **Bewerken**. Kies **Standaardwaarde van de host herstellen**, geef een reden op en bevestig om de aanpassing op te heffen. Instellen en opheffen vereist schrijftoegang tot de Admin API. Alleen een eigenaar kan een limiet verhogen.

Open **Gebruik en limieten** onder Beheer → Gebruikers. U ziet de gebruikte opslag, openstaande taken, limieten en hun herkomst. Alleen eigenaren mogen limieten verhogen, ook bij het herstellen van de standaardwaarde. Bij verlaging blijven bestanden en geaccepteerde taken behouden. Gebruikers zien hun limieten onder Opslag of met `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Voorwaarden om een rendering te starten {#start-conditions}

Voor de start controleert de Worker het vrije RAM, de geheugendruk, de druk op schijf-I/O en de vrije opslagruimte. Zolang aan een voorwaarde niet is voldaan, blijven nieuwe taken in de wachtrij. Ze starten automatisch zodra aan alle voorwaarden is voldaan. Lopende taken gaan door. De controles reserveren geen geheugen en veranderen de geheugenlimiet van een lopende rendering niet.

Druk (PSI in Linux) is het deel van de laatste 10 seconden waarin alle actieve processen stilstonden omdat ze op geheugen of schijf-I/O wachtten. De standaardlimieten zijn 10% voor geheugen en 50% voor schijf-I/O. Geef een percentage boven 0 en tot en met 100 op, of `off` om die controle over te slaan. De controle van het vrije RAM blijft gelden.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

De sleutel voor geheugendruk is `renderer_memory_psi_limit_percent`. Bij een hoge limiet of `off` kan werk starten terwijl de host weinig geheugen heeft of de opslag overbelast is. Het renderen kan dan andere diensten vertragen of zonder geheugen komen te zitten. Alleen een Owner kan een limiet verhogen of een controle uitschakelen. Op hosts zonder PSI worden deze controles overgeslagen.

Geplande back-ups, geplande TeX-updates, de automatische opschoning van images en extra opschoning van verlopen bestanden controleren deze belasting ook voordat ze starten. Een back-up en werk aan images starten bovendien niet tegelijk. Een geplande back-up wacht maximaal 30 minuten. TeX-updates en de opschoning van images wachten maximaal 24 uur. Daarna starten ze ook onder belasting, maar een TeX-update meldt een fout als er nog steeds te weinig vrije opslagruimte is. Extra opschoning van bestanden wordt overgelaten aan de opschoning die elk uur altijd wordt uitgevoerd. Beveiligingsupdates, herstel, applicatie-updates en taken die u handmatig start, wachten niet. De [systeempagina](/admin/system/) toont wachtende taken en de redenen.

### Bedrijfsstatus en meetwaarden {#operating-states}

Het paneel **Bedrijfsstatus** op de systeempagina van het beheer en `health` in `n624-latex admin system status --json` tonen de diensten, de Worker, Docker, het aannemen van nieuwe taken en het starten van renders afzonderlijk.

- Stand-by is een normale stop. Het volgende verzoek of de volgende taak start de dienst.
- Zolang de host te weinig middelen heeft, wachten renders. Ze starten vanzelf zodra er weer genoeg is. Dit is geen storing en geen enkele dienst hoeft opnieuw te worden gestart.
- **Niet gecontroleerd** betekent dat er geen actuele informatie is. Docker wordt alleen gecontroleerd wanneer de Worker het gebruikt.

De server kan ook Prometheus-meetwaarden leveren aan een monitoringsysteem. Ze staan standaard uit. Na het inschakelen kunnen alleen beheerders van deze host ze lezen via een lokale socket. Ze zijn niet beschikbaar op de website of via de API. De server bewaart geen geschiedenis en verstuurt niets naar buiten. Bij het toepassen van de instelling wordt de Worker opnieuw gestart.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Zie [bedrijfsstatus en meetwaarden (Engels)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) voor de betekenis van elke waarde, een voorbeeld voor de Prometheus node exporter en de beperkingen.

### Bouwen met Image Manager {#runtime-builder}

Standaard uit. Bereid de builder voor voordat u deze inschakelt. De actieve Runtime blijft in gebruik. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Oude renderimages voor voorvertoningen bewaren {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Schakel dit uit om ruimte te besparen. Als de oorspronkelijke image ontbreekt, gebruiken nieuwe voorvertoningen de huidige image en kunnen ze er anders uitzien. Opgeslagen pdf’s en bestaande voorvertoningen blijven ongewijzigd.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Nieuwe taken beperken bij een langdurig tekort aan bronnen {#shortage-limit}

Standaard blijft de server bij een tekort aan bronnen taken aannemen en laat hij ze wachten. Je kunt ook instellen dat hij geen nieuwe taken meer aanneemt zodra er een bepaald aantal minuten achter elkaar geen taak kon starten. Geef 5 tot en met 1440 minuten op. De standaardwaarde `0` zet dit uit.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Zolang de limiet actief is, geven nieuwe taken, nieuwe conceptvoorbeelden en nieuwe pogingen `503 RESOURCE_SHORTAGE` terug. Aangenomen taken blijven wachten en je kunt taken nog steeds bekijken en annuleren en resultaten downloaden. De limiet eindigt als uit een meting blijkt dat werk kan starten, als de bronnen niet kunnen worden gelezen of als er twee minuten geen meting is geweest. Hij wordt pas weer actief nadat de volledige tijd opnieuw is verstreken. Onderhoudsmodi staan hier los van en worden nooit door de limiet gewijzigd.

De [pagina Systeem](/admin/system/) laat zien of de limiet actief is. Alleen een eigenaar kan een langere tijd instellen of de limiet uitzetten. De 30 minuten hierboven zijn een voorbeeld en geen gemeten aanbeveling. Bekijk de **Wachttijd** op die pagina en kies een tijd die langer is dan de gebruikelijke tekorten op je host.

### Bewaartermijnen voor resultaten en bronnen {#render-retention-controls}

**Bewaartermijn toepassen op bestaande gegevens** — `POST /system/retention`, `admin:jobs:write`

- **Te wijzigen gegevens** — Resultaten (`outputs`) / Invoerbestanden (`sources`)
- **Geldt voor** — Eén gebruiker (`--user <user-id>`) / Alle gebruikers

In het beheer kunt u een pagina ongewijzigd overslaan. Alleen de meegetelde termijnen op deze pagina worden verkort. Als de gegevens veranderen, controleert u dezelfde pagina opnieuw en bevestigt u het nieuwe plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Stel de uren en langdurige opslag in bij de gebruikerslimieten. Alleen de eigenaar kan de bewaartijd van de geschiedenis verlengen, ook bij herstel van de standaardwaarde.

- Volgende opschoning — Bewaartermijn invoergeschiedenis (`source_history_retention_days`), Bewaartermijn auditlogboek (`audit_log_retention_days`).
- Nieuwe projecten (`project_output_mode`) — Tijdelijk `timed`, Alleen eindversie `final`, Geselecteerde conversies `individual`, Laatste geslaagde conversie `latest`, Alle geslaagde conversies `all`
- Conversieresultaten zonder vervaldatum laten bewaren (`allow_project_artifact_pinning`) — Ja `allow`, Nee `deny`

Als de server of het account onbeperkte opslag verbiedt, verlopen de resultaten van nieuwe projecten ongeacht de standaardinstelling.

Gebruik `--user` voor een gebruikerslimiet binnen de serverlimiet. Met `allow_project_artifact_pinning` op `deny` blokkeer je nieuwe langdurige opslag. Bestaande opslag blijft behouden. Alleen een eigenaar kan dit opheffen.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Via [Instellingen in het beheergedeelte](/admin/settings/) kun je de huidige instellingen en het effect van wijzigingen bekijken. Via de CLI kan dat met `n624-latex admin system config preview <key> [value]`. Stel de bewaartermijn apart in voor losse resultaten, projectresultaten en losse bronnen. Bij acceptatie worden de geldende bewaartermijnen vastgelegd voor nieuwe opdrachten en voorvertoningen van concepten. Geldt voor nieuw geaccepteerde taken. Bij het opruimen van oudere items zonder vastgelegde waarde geldt de standaardwaarde van de host. Zie [bewaartermijnen en bescherming van downloads](/nl/docs/api/#render-retention).

### Eerdere versies en handmatige installaties {#旧版-手動配置の場合}

> [!DETAILS] server-setup.mjs rechtstreeks starten
>
> Heb je zonder APT een server voorbereid met een afzonderlijke gebruiker, Node.js en rootless Docker, en een geverifieerde distributie in `/opt/latex-renderer/current` geplaatst, start dan rechtstreeks `server-setup.mjs`. Voor een nieuwe host zie je de [handmatige instructies](/nl/docs/self-hosting/#現在の提供状況).
>
> | Taak                                         | Startargument | Voorwaarden                                                                                    |
> | -------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------- |
> | Bestaande authenticatie of limieten wijzigen | `--existing`  | Geregistreerde eigenaar en werkende diensten                                                   |
> | Eerste eigenaar instellen en registreren     | `--initial`   | Distributie en omgeving voorbereid, nog geen operationele configuratie of bestaande database   |
> | Beheerde eigen HTTPS wijzigen                | `--ingress`   | Eigen standalone-HTTPS. Migratie vanaf een gedeelde Nginx-installatie is een aparte bewerking. |
>
> - **Terminalinterface**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Browserinterface**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Zie de [specificatie voor invoer en herstel van de wizard](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Ondertekeningssleutels voor tickets {#ticket-keys}

Roteer de sleutel in de serverconfiguratie. `server setup --web` / `server setup --cui`. Reken op enkele minuten voor de herstart van de API’s. Lopende rendertaken gaan door. Verwijder de oude sleutel normaal gesproken na 35 minuten. Bij een lek moet de eigenaar de sleutel direct intrekken via Beheer → Systeem. Openstaande tickets met die sleutel vervallen.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Herstel in afwachting — `sudo n624-latex server config recover`

## Instellingen en vereisten voor lettertypen {#font-status}

Op een geïnstalleerde server staat onder **Instellingen en vereisten voor lettertypen** in het terminalmenu hoe u updates controleert.

**Meld je aan als beheerder → [Lettertypen](/admin/fonts/) → Externe lettertypen downloaden**

Downloads en toegang voor gewone gebruikers staan standaard uit, ook op bestaande servers. Alleen Google Fonts is vooraf geselecteerd. Opslaan start geen downloads of automatische updates. U kunt bestanden toevoegen als downloads zijn uitgeschakeld.

Kies de bronnen, sta downloads toe en sla de instellingen op. Geef gewone gebruikers apart toestemming.

Een beheerder staat downloads uit de bron toe. De eigenaar schakelt het doel en de normale wekelijkse updates in. Veiligheidscontroles verlopen automatisch. Vastgezette versies en pauzes na herstel blijven gelden.

Oude versies blijven beschermd totdat er 30 dagen zonder verwijzingen zijn verstreken. De server controleert of het archief is gemaakt, gecontroleerd en beschikbaar gesteld en of het back-upproces klaar is met het lezen van de lettertypen. Hetzelfde archief moet in de huidige generatie met succes zijn geverifieerd.

Verwijdering wacht niet tot de upload klaar is. U krijgt nog steeds bericht als de upload mislukt.

Bekijk uw eigen updatedoelen en geschiedenis met deze opdracht. Gebruik uw eigen beheerderssleutel met toestemming om systeeminformatie te lezen `admin:system:read`. De vaste waarde voor het verwijderen van oude versies geeft niet aan of dit actief is.

`n624-latex admin system font-updates --format text`

## Meldingen versturen {#notification-delivery}

Versturen staat standaard uit. Na installatie kan de servereigenaar in de browser of terminal gebeurtenissen per doel kiezen, opslaan en een test versturen. Gebruik HTTPS met een HMAC-sleutel van minimaal 32 tekens of SMTP. Kies voor SMTP tussen TLS vanaf het begin (meestal poort 465) en STARTTLS (meestal poort 587).

Kies elke gebeurtenis voor lettertypen apart. Namen van persoonlijke lettertypen, bestanden, documenten en projecten worden weggelaten.

Kies gebeurtenissen. Laat alle doelvelden leeg om het doel te behouden. Wijzigen of uitschakelen wist wachtende berichten. Als je de bestemming behoudt, verdwijnen alleen berichten voor uitgevinkte gebeurtenissen uit de wachtrij.

Tests gaan naar de opgeslagen bestemming. Pas eerst de wijzigingen voor dit kanaal toe. Controleer de ID voordat je bevestigt. De ID verandert als je de bestemming vervangt en geeft geen adres prijs.

Als de test in de wachtrij staat, heeft de server deze geaccepteerd. Controleer de ontvangst op de bestemming. Is de acceptatie onzeker, controleer dan de bezorgstatus bij de meldingen in Admin Web voordat je het opnieuw probeert.

Als de opgeslagen bestemming of de gekozen gebeurtenissen voor dit kanaal tijdens de controle veranderen, annuleert de wizard het opslaan, uitschakelen of testen. Open de instellingen voor het verzenden van meldingen opnieuw en controleer de huidige waarden.

De server meldt het begin en einde van een probleem en doet maximaal vijf pogingen. Eigenaren kunnen fouten en de wachtrij controleren, de instellingen aanpassen en een test versturen.

**Webhook (JSON)**

| Veld | Betekenis |
| --- | --- |
| `id` | Gebeurtenis-ID |
| `kind` | Soort melding |
| `state` | Status |
| `severity` | Ernst |
| `time` | Tijdstip |
| `text` | Bericht |
| `link` | Link naar meldingen |
| `backupFailure` | [Oorzaak (optioneel)](/nl/docs/backups/). Voorbeeld — `data_growth` (De hoeveelheid gegevens nam toe tijdens de back-up) |
| `nextBackupAt` | Volgende automatische back-up (UTC, optioneel) |

Alleen bij `backup_failed` met de status `opened` kunnen de laatste twee velden voorkomen.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
