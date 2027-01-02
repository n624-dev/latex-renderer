---
slug: troubleshooting
category: Problemen oplossen en beveiliging
title: Problemen oplossen
description: Achterhaal de oorzaak van problemen met inloggen, installeren, converteren en downloaden.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "2e59672c82f4"
translatedFrom: "ff0af188ed88"
---

## Waar begin je? {#確認する順序}

1. **Controleer de [servicestatus](/status/)** op een algemene storing of onderhoud.
2. **Controleer de bestaande taak.** Als de conversie al gestart is, open dan dezelfde taak onder **Geschiedenis** of voer `n624-latex jobs get <jobId>` uit in de CLI.
3. **Bekijk diagnostische informatie en logboeken.** Open op het web de diagnostiek op de resultatenpagina. Bekijk in de CLI `.render/errors.json` en het gedetailleerde logbestand `.render/compile.log`. Bij fouten in gegenereerde bestanden corrigeer je het bronbestand dat in de diagnose staat.

Open [Meldingen](/admin/notifications/) in het beheermenu voor openstaande problemen en de geschiedenis. Het getal geeft aan hoeveel openstaande meldingen ongelezen zijn. Volg de link in de melding om het probleem te onderzoeken. Als u de melding voor iedereen als gelezen markeert, blijft het probleem open.

Alleen eigenaren zien meldingen over lettertypen. Tijdelijke fouten van de laatste 24 uur staan los van bevestigde schade. Licentie- en beveiligingsmeldingen vereisen beoordeling. Schade en gewijzigde compatibiliteit vereisen een geslaagde hercontrole. Na een automatische fout is een geslaagde poging of gerichte ingreep nodig.

Beheerders kunnen `n624-latex admin notifications list` uitvoeren of `notifications` kiezen in het menu `n624-latex admin`. Voeg `--all` toe voor de geschiedenis. `n624-latex admin notifications get ID` toont de details. `n624-latex admin notifications seen ID --yes` markeert de melding voor iedereen als gelezen. Na herstel sluit de melding automatisch. Alleen eigenaars zien meldingen over back-ups.

[Meldingen versturen](/nl/docs/server-setup/#notification-delivery) — De server meldt het begin en einde van een probleem en doet maximaal vijf pogingen. Eigenaren kunnen fouten en de wachtrij controleren, de instellingen aanpassen en een test versturen.

## Veelvoorkomende problemen {#代表的な問題}

### Installeren en inloggen {#インストール-ログイン}

- **`n624-latex` wordt niet gevonden.**
  Open een nieuwe terminal of een nieuw PowerShell-venster. Blijft het probleem bestaan, controleer dan [PATH op Linux of macOS](/nl/docs/client/#linux-macos) of de [installatie-instructies voor Windows](/nl/docs/windows/#インストール).
- **Je kunt niet inloggen bij de webapp.**
  Gebruik je geregistreerde account en de methode die de beheerder aangeeft (wachtwoord, OIDC of Cloudflare Access). Zie [De Remote MCP-verbinding controleren](/nl/docs/mcp/#chatgptなどの接続を確認する) als een verbinding vanuit ChatGPT of Claude vastloopt.
- **De CLI geeft `401` of `403` terug.**
  Voer `n624-latex auth status` uit om de opgeslagen sleutel te controleren. Vraag de beheerder of de sleutel actief is en de rechten `render:create` en `render:read:own` heeft. [Sla de sleutel zo nodig opnieuw op](/nl/docs/cli/#認証). Controleer bij een eigen server ook de [server-URL (`LATEX_RENDER_BASE_URL`)](/nl/docs/cli/#接続先サーバー).

### Uploaden en converteren {#アップロード-変換}

- **Het hoofddocument wordt niet gevonden in de ZIP.**
  De standaardinvoer is `main.tex` in de hoofdmap. Controleer of je de bovenliggende map hebt ingepakt of geef het relatieve pad naar het document op. Zie [De ZIP voorbereiden](/nl/docs/projects/#構成).
- **Een bestand wordt geweigerd vanwege de grootte of extensie.**
  Verwijder onnodige gegenereerde bestanden en niet-ondersteunde bestanden of stel `.latexrenderignore` in. Controleer de [ondersteunde bestanden en limieten](/nl/docs/projects/#制限).
- **De conversie blijft in de wachtrij of de verbinding valt weg.**
  De server kan nog bezig zijn. Open dezelfde resultatenpagina opnieuw of controleer hetzelfde taak-ID voordat je een nieuwe taak aanmaakt.
- **Er ontbreken pakketten of lettertypen, of de tijdslimiet is verstreken.**
  Zoek de beschikbare namen in de [renderomgeving](/app/environment/). Onderzoek bij een time-out complexe macro's, grote afbeeldingen en TikZ-tekeningen rond de plaats waar het logbestand eindigt.

### Bestanden downloaden {#成果物の取得}

- **Er is wel een PDF maar geen SVG.**
  Zie je **Gedeeltelijk geslaagd**, sla dan eerst de PDF op en kies **Alleen SVG opnieuw proberen**. Zie [De SVG-extractie opnieuw uitvoeren](/nl/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **Het PNG-voorbeeld wordt nog voorbereid.**
  Wacht even of open dezelfde pagina opnieuw. De definitieve PDF is al te downloaden.
- **De bestemming is in gebruik of je ziet `OUTPUT_BUSY`.**
  Sluit de viewer waarin de PDF geopend is of wacht tot het proces dat in de map schrijft klaar is. Probeer de download daarna opnieuw.
- **Het resultaat is verlopen of er is te weinig opslagruimte.**
  Converteer bij een verlopen resultaat de opgeslagen revisie of de lokale bestanden opnieuw. Heb je je quotum bereikt, verwijder dan voltooide taken die je niet meer nodig hebt. Is de serverschijf vol, waarschuw de beheerder. Je kunt ook [opgeslagen revisies plannen en verwijderen](/nl/docs/cli/#revision-cleanup) die je niet meer nodig hebt.

## Opslag van renderuitvoer op een zelfgehoste server {#output-storage}

Open **Systeem → Status** in het webbeheer of voer `n624-latex admin system status --json` uit. Vergelijk **Ingestelde uitvoermodus** met **Actieve uitvoermodus** en controleer daarna **Uitvoerbescherming**, de twee limieten en **Laatste uitvoercontrole**. Is de oorzaak bekend, dan staat die onder **Reden voor terugval of fout**. Dezelfde gegevens staan in het overzicht van de configuratie, in `sudo n624-latex server config status` en in `sudo /usr/bin/n624-latex server setup --plan`.

- **De automatische modus toont Bewaking.** Het renderen kan doorgaan. De worker stopt een taak zodra die te veel uitvoer vaststelt, maar het gebruik kan de limiet daarvoor al overschrijden. Controleer of de host bruikbare loop-apparaten heeft, of een bestaand ext4- of XFS-bestandssysteem met afgedwongen projectquota. Sommige LXC-gasten bieden geen van beide. Houd Docker rootless en gebruik de modus die de host kan controleren.
- **Een zelf gekozen modus toont Niet beschikbaar of de laatste controle is mislukt.** Lees de oorzaak en de logboeken van de uitvoer- en workerservice. Controleer bij voorbereide opslag of die is gekoppeld en beschrijfbaar is, en of de worker en de toegewezen container-UID het werkgebied kunnen bereiken. Herstel de gekozen modus of kies een andere in de serverconfiguratie. De worker verlaat een zelf gekozen modus niet uit zichzelf.
- **ZFS, Btrfs of externe opslag toont Gedeeltelijk of Alleen bewaking.** Controleer de vermelde gedeelde limieten en of ze voor de ingestelde hoeveelheid uitvoer worden afgedwongen. Door een te grote toewijzing, asynchrone projectadministratie in ZFS of quotagegevens die de containerhost verbergt, kan bewaking tijdens het schrijven de enige controle zijn.
- **tmpfs waarschuwt voor te weinig geheugen of een groot document mislukt.** De voorafgaande controle telt de tmpfs-uitvoerruimte op bij zowel de geheugenlimiet van TeX als de startdrempel en vergelijkt beide met de geheugenlimiet van de host. Met **Automatisch (aanbevolen)** wordt renderuitvoer niet in tmpfs geplaatst.

Voer deze opdrachten uit als root zodra de host aan de voorwaarden voldoet. Het hulpscript stopt de activeringssocket vóór de worker en start daarna de worker of de socket, afhankelijk van de ingestelde modus.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Controleer de actieve modus en het resultaat opnieuw. Wisselen van modus en de voorwaarden staan in [Opslag van renderuitvoer](/nl/docs/self-hosting/#output-storage).

## Een service start opnieuw door de geheugenlimiet {#service-memory-limits}

Voer `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` uit en lees het journaal van de service met `journalctl -u UNIT`. De openbare MCP-gateway schrijft naar een eigen journaalnaamruimte. Voeg daarvoor `--namespace=latex-renderer-mcp-gateway` toe.

- **`Result=oom-kill`.** De kernel heeft een proces van de unit beëindigd. Geheugentekort op de hele host kan dit veroorzaken, ook als de unit onder `MemoryMax` zit.
- **Het journaal toont `Reached heap limit` of `JavaScript heap out of memory`.** Node.js had geen JavaScript-heap meer over. `MemoryHigh` begrenst die heap. Het proces stopt zelf, waardoor `Result` `core-dump` of `signal` toont in plaats van `oom-kill`.
- **De service wordt trager zonder opnieuw te starten.** Het geheugengebruik blijft boven `MemoryHigh` en de kernel vordert geheugen terug.

Vergelijk bij een beëindiging door geheugentekort de wijzigingen in `/sys/fs/cgroup/system.slice/<unit>/memory.events` met het kernellogboek (`journalctl -k`) rond de herstart. De teller `oom_kill` telt slachtoffers van beide soorten geheugentekort. Een stijging van `max` wijst op druk op de harde limiet van de unit. Tellers kunnen op nul worden gezet als de cgroup opnieuw wordt gemaakt.

- Staat er `Memory cgroup out of memory` in het logboek, controleer dan of de begrensde cgroup de unit zelf is. Verhoog `MemoryHigh` en `MemoryMax` alleen met een drop-in als de unit de eigen limiet overschreed en de host genoeg vrij RAM heeft.
- Staat er een algemene `Out of memory`, verlaag dan de belasting of voeg RAM toe. Een hogere limiet voor de unit helpt niet.

Controleer bij de openbare MCP-gateway en de agent ook of `GATEWAY_MAX_*` of `RENDERER_RELAY_MAX_*` is verhoogd. Zie [Geheugenlimieten van services](/nl/docs/self-hosting/#service-memory-limits).

## Taken wachten op serverbronnen {#resource-wait}

Een taak die op serverbronnen wacht, blijft in de wachtrij en start automatisch zodra aan de voorwaarden is voldaan. Door het wachten alleen mislukt de taak niet. Je kunt de taak annuleren als je die niet meer nodig hebt.

Als de Worker in rust is en er geen taken wachten, is een oudere meting normaal. Voor de volgende conversie worden de beschikbare middelen opnieuw gemeten.

Beheerders zien de voorwaarden waaraan niet is voldaan, de gemeten en vereiste waarden en het tijdstip van de meting onder **Startvoorwaarde** op de [pagina Systeem](/admin/system/) of in `rendering.admission` van `n624-latex admin system status --json`. Onderzoek de host met deze opdrachten.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Er is weinig vrij RAM.** Stop services die je niet nodig hebt of voeg RAM toe. Als het vereiste vrije RAM groter is dan het RAM van de host, kan geen enkele taak starten. Je ziet dan een waarschuwing en kunt de instelling het beste herzien.
- **De druk is hoog.** Zoek met `vmstat 5` naar back-ups, grote kopieeracties en swapgebruik. Zoek eerst de oorzaak voordat je een limiet verhoogt.
- **Een meting mislukt.** Als PSI niet kan worden gelezen, wachten taken maximaal 30 seconden en starten ze daarna zonder die controle. De pagina toont **Geen meting**.

## Hulp vragen {#問い合わせ}

- **Serverbeheerder.** Vermeld het tijdstip, de bewerking die vastliep, de foutcode en indien beschikbaar het taak-ID (`job_...`).
- **Meld een fout of stel een verbetering voor** in de [openbare issuetracker](https://github.com/n624-dev/latex-renderer/issues). Beschrijf wat je deed, de stappen en omstandigheden om het probleem na te bootsen en de eventuele foutcode. Verwijder gevoelige gegevens.
- **Voor vertrouwelijke hulp bij de officiële ChatGPT-plugin** mail je naar [contact@n624.jp](mailto:contact@n624.jp). Gebruik dit adres ook voor privacyvragen of verzoeken om verbindingsgegevens te verwijderen. Beschrijf in het eerste bericht de handeling en vermeld de foutcode als je die hebt.

Zet geen API-sleutels, cookies, oorspronkelijke documenten, PDF’s of volledige onbewerkte logboeken in openbare meldingen of in de eerste e-mail.
