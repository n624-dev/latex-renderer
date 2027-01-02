---
slug: reference
category: Beheer en ontwikkeling
title: Naslag voor beheerders en ontwikkelaars
description: Lees hoe de client resultaten opslaat en herstelt, hoe MCP-authenticatie werkt en hoe je versies migreert.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "3f9329b9fbd7"
translatedFrom: "568277fbfeac"
---

## Resultaten opslaan en herstellen {#成果物の保存-復旧の仕様}

> [!DETAILS] Specificaties en procedures
>
> - **Atomaire mapwisseling.** De CLI en Local MCP behouden paden zoals `.render/result.pdf`, `job.json` en de voorbeelden. Ze controleren de opgegeven grootte en SHA-256 van alle bestanden en wisselen de map pas als de set compleet is. Tijdens de wisseling kan de map even ontbreken. Laat externe programma's deze pas lezen nadat de opdracht is voltooid.
> - **Automatisch herstel.** Een map met de naam `<output-name>.latex-renderer-state` naast de uitvoermap bewaart de herstelstatus en wordt uitgesloten van de invoer. Bij normaal afsluiten worden tijdelijke gegevens opgeruimd. Na gedwongen afsluiten herstelt de volgende download de vorige set als de wisseling nog niet bevestigd was. Was dat wel zo, dan blijft de nieuwe set staan en wordt de oude opgeruimd. Verwijder de statusmap niet tijdens de bewerking of vóór herstel.
> - **Uitsluiting en afwijkingen.** Gelijktijdig schrijven naar dezelfde bestemming wordt gestopt met `OUTPUT_BUSY`. Alleen tijdsverloop verdringt geen actief proces. Bij hergebruik van een PID stopt de bewerking uit voorzorg. Onderzoek beschadigde metadata, onbekende bestanden of koppelingen naar buiten voordat je iets verwijdert.
> - **Gebruikersbestanden en limieten.** Gewone gebruikersbestanden worden naar de nieuwe set gekopieerd. Wordt tijdens het downloaden een wijziging gedetecteerd, dan wordt publicatie afgebroken en blijft de wijziging behouden. Gebruik bij voorkeur een afzonderlijke bestemming. Per set geldt maximaal 1 GiB en 10.000 items. Er moet ruimte zijn voor beide sets en tijdelijke gegevens. Alleen lokale bestandssystemen worden ondersteund. Paden met symbolische koppelingen, harde koppelingen of koppelingen naar andere aangekoppelde bestandssystemen worden geweigerd. Vergrendeling op netwerkschijven en volledige atomiciteit bij stroomuitval vallen buiten de garanties. Blokkeert een open bestand de wisseling op Windows, dan blijft de vorige set bewaard.

## Grenzen van webauthenticatie {#web認証の境界}

> [!DETAILS] Specificaties en procedures
>
> Serversessies beschermen `/app/`, `/admin/` en de bijbehorende API's. Deze staan niet in de openbare zoekindex. Gewone gebruikers werken met `/app/` en alleen beheerders en eigenaren kunnen bij `/admin/`. De identiteit volgt uit `issuer + subject` van de externe provider of `login name` bij een wachtwoordaanmelding. Het e-mailadres en de weergavenaam zijn geen authenticatiesleutels. ZIP-uploads, taken, uitvoerbestanden en TeX-compilatie verlopen via de renderer op de server.
>
> > [!NOTE]
> > De browser bewaart kortlevende tickets niet permanent. De serversessie geeft zo nodig nieuwe tickets uit. Deel geen sessiecookies, CSRF-tokens of tickets.

## Registratie en diagnostiek van Remote MCP {#remote-mcpの登録-診断}

> [!DETAILS] Specificaties en procedures
>
> - **Dynamische clientregistratie (DCR).** Onvoltooide of inactieve registraties worden doorgaans na 30 dagen opgeruimd. Registraties waarnaar geldige autorisatiecodes of tokenfamilies verwijzen, zijn beschermd. De globale limiet is 10.000. Krijg je na opschoning `invalid_client`, registreer de client dan opnieuw. Standaard-DCR-verzoeken zonder clientnaam worden geaccepteerd. Validatie van de naam en de omleidings-URI blijft van kracht.
> - **Tijdelijke autorisatieverzoeken (schema 20).** Is tussentijds inloggen nodig, dan bewaart de dienst het verzoek onder een kort willekeurig ID. Zo kan het worden hervat zonder de lange OAuth-`state` in de terugkeer-URL. Het blijft 10 minuten geldig en kan één keer worden gebruikt bij een overeenkomst tussen de aangemelde browser en de specifieke cookie. Gelijktijdige tabbladen hebben afzonderlijke ID's. De globale limiet is 1.000 verzoeken en per browser zijn er maximaal 8 hervattingscookies. Bij de limiet wordt `503` geretourneerd, met behoud van bestaande verzoeken. De database bevat alleen hashes van ID en cookie. Herstarten of terugzetten van een back-up verlengt de geldigheid niet.
> - **IP-limieten en bronheaders.** DCR staat 10 registraties per vertrouwd bron-IP per 15 minuten toe. Clients achter dezelfde uitgaande proxy delen de limiet. Vanaf de 11e poging volgen HTTP `429`, `temporarily_unavailable` en `Retry-After`. Ongeldige metadata tellen niet mee. Bij een ontbrekend of ongeldig IP wordt `503` geretourneerd zodat de beheerder de proxy controleert, zonder onbekende clients samen te voegen. Houd de backend op de loopbackinterface en laat de proxy `X-Latex-Renderer-Client-IP` overschrijven met het daadwerkelijke adres. Willekeurige waarden van `X-Forwarded-For` worden genegeerd. Bij Cloudflare-routes wordt binnen de vertrouwensgrens ook `CF-Connecting-IP` verwerkt.
> - **Verbindingscontrole voor beheerders.** De volgende opdracht controleert openbare servicedetectie en de Bearer-challenge `401` zonder inloggegevens te versturen, instellingen te wijzigen, omleidingen te volgen of inhoud, cookies en geheimen te tonen.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **De fout per fase onderzoeken.** Een correcte `200` voor detectie en een geldige `401`-challenge bevestigen alleen die fasen. Vergelijk fase, tijd en `X-Request-ID` met logboeken `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error` en `remote_mcp.rpc_result`. Houd OAuth-codes, tokens, cookies, PKCE-verifiers, bronnen en gebruikers-ID's uit logboeken en issues.
> - **Authenticatie werkt maar het vinden van acties mislukt.** Controleer na uitgifte van het token afzonderlijk `initialize`, de initialisatiemelding en `tools/list`. HTTP `200` kan samengaan met een JSON-RPC-`error`. `remote_mcp.rpc_result` registreert HTTP-status, resultaatcategorie, protocolversie, aantal tools, antwoordgrootte in bytes en de basisstructuur van de lijst. De inspectiebuffer is beperkt tot 256 KiB. Boven die limiet wordt alleen `inspection_limited` geregistreerd en blijft het antwoord intact. Een SSE-antwoord of een `GET`-verzoek met antwoord `405` is op zich onvoldoende om een fout vast te stellen. Controleer `Accept`, `Content-Type`, de protocolonderhandeling en de doorgifte van verzoeken door de proxy. Controleer externe OIDC, Cloudflare-beleid en een echt ChatGPT-account afzonderlijk in productie.

## MCP-resultaten en -resources {#mcpの結果とresource}

> [!DETAILS] Specificaties en procedures
>
> Antwoorden van Remote MCP hebben drie lagen.
> 1. **Standaard-`content`.** Bevat invoer- en taak-ID, status, offset, cursor, beschikbaarheid en begrensde diagnostiek voor beslissingen en de volgende toolaanroep. Ook clients zonder `structuredContent` of eigen resources kunnen invoer maken, corrigeren en opnieuw renderen.
> 2. **`structuredContent`.** Bevat het volledige gevalideerde object voor automatische verwerking.
> 3. **MCP-resources (`latex-renderer://jobs/...`).** Bevatten omvangrijke gegevens zoals de PDF, het volledige `compile.log`, onbewerkte JSON, `svg/manifest.json` en `svg/objects/*.svg`. Alleen dezelfde OAuth-eigenaar mag deze lezen. Dezelfde grootte- en bewaarlimieten gelden als voor gewone bestanden. Geen van de lagen bevat API-sleutels, OAuth-tokens, tickets, brontekst of onbewerkte base64.

## Wachttijden en nieuwe pogingen in de CLI {#cliの待機と再試行}

> [!DETAILS] Specificaties en procedures
>
> Geeft een statusverzoek een tijdelijke HTTP `502`, `503`, `504` of ongeldige JSON terug, dan herhaalt de CLI uitsluitend de statuscontrole voor dezelfde taak, **maximaal 5 keer**, na 1, 2, 4, 8 en 8 seconden zonder de totale wachttijd te verlengen. Het aanmaken van taken, uploaden, vernieuwen van tokens en verifiëren van bestanden worden niet automatisch herhaald. Authenticatie- en rechtenfouten worden onmiddellijk teruggegeven. Als de CLI stopt met wachten, kan de server nog doorwerken.
>
> Zolang een taak op serverbronnen wacht, wordt de status minder vaak opgevraagd. Normaal vragen de CLI en Local MCP de status elke seconde op en webpagina’s elke 1–4 seconden. Tijdens het wachten op bronnen gebeurt dat elke 3–5 seconden, en als het wachten langer dan 2 minuten duurt elke 10–15 seconden. De tussentijd varieert binnen elk bereik. Een verborgen webpagina gebruikt het volgende, langere bereik en een verborgen editor onderbreekt de controles. Het begin of einde van de verwerking kan daardoor tot 5 seconden later verschijnen, of tot 15 seconden later na 2 minuten wachten of op een verborgen pagina die op bronnen wacht. Zodra een statuswijziging is gezien, geldt weer de normale tussentijd. Als u de pagina weer toont, vernieuwt of de taak annuleert, wordt de status direct opgevraagd. Tijdslimieten veranderen niet. Remote MCP wacht niet en geeft bij elke aanroep de huidige status terug.

## JSON-formaat van de CLI {#cliのjson形式}

> [!DETAILS] Specificaties en procedures
>
> Met `--json` heeft de standaarduitvoer de volgende formaten. API-sleutel, `uploadTicket` en `jobTicket` worden weggelaten.
>
> - **Geslaagd (afsluitcode `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **CLI- of API-fout (afsluitcode `1`)**
>   ```json
>   {
>     "success": false,
>     "command": "auth.login",
>     "error": {
>       "code": "INVALID_API_KEY",
>       "message": "Input is not a render API key",
>       "status": 400
>     }
>   }
>   ```
>   Is onzeker of de taak is geaccepteerd, dan bevatten renderfouten `admissionUncertain` en `idempotencyKey`, plus de ID van de betreffende invoer, opgeslagen revisie of te herhalen taak. Is er een taak-ID, dan kun je de taak met `jobId` en `lastStatus` blijven volgen. Is `lastStatus` null, dan heeft de client de status nog niet gelezen.
> - **Taak voltooid met een fout, bijvoorbeeld een LaTeX-fout (afsluitcode `2`).** `result` bevat de taakgegevens en opgeslagen paden. Het antwoord bevat `success: false`.

## Migratie en herstel van eerdere versies {#旧版からの移行と特殊復旧}

Voer bij een upgrade vanaf v1.7.4 t/m v1.7.8 eerst de voorcontrole uit en werk de Updater bij. [Vóór de upgrade](/nl/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Een verouderde updater migreren en uitpakfouten oplossen
>
> ### Voorbereiding op een update vanaf een oudere versie (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Deze handleiding behandelt geen upgrade op dezelfde host vanaf v1.0.0–v1.1.6 / v1.3.0. Bewaar de oude server met alle gegevens en [richt een aparte server in](/nl/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> Stel `UPDATE_DEPLOY_USER` in `/etc/latex-renderer/update-manager.env` in op een bestaand account zonder rootrechten met de inloggegevens voor implementatie en een andere UID dan `latex-renderer-update`.
>
> Bij de uitrol van v1.3.3–v1.3.4 moet het implementatieaccount `$HOME/.local/share/pnpm/bin/pnpm` in versie `11.24.0` kunnen uitvoeren.
>
> **v1.2.x / v1.3.1–v1.3.9** — Installeer deze pakketten vóór de eerste update. Voor v1.7.3 is `/usr/bin/bsdtar` vereist.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Maak en controleer de back-up met de onderstaande opdrachten in plaats van via het beheerpaneel.
>
> Bewaar vóór elke stap de inhoud van de opslag en de configuratie apart. Controleer het nieuwe archief uit `BACKUP_DIRECTORY` met de vertrouwde geïnstalleerde versie. Wacht op `restore_test.completed`. v1.2.x maakt alleen een back-up van SQLite.
>
> ```bash
> sudo systemctl start latex-renderer-backup.service
> sudo journalctl -u latex-renderer-backup.service -n 10 -o cat
> ARCHIVE=/path/to/backup.tar.age  # backup.completed → file
> sudo BACKUP_AGE_IDENTITY_FILE=/etc/latex-renderer/secrets/backup-age-identity \
>   /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/restore-test.mjs "$ARCHIVE"
> ```
>
> **v1.2.x (User=root) → v1.3.3**
>
> Gebruik voor deze eenmalige migratie de [serverdistributie van v1.3.3](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3). Volg als gewone gebruiker [De distributie downloaden en verifiëren](/nl/docs/self-hosting/#v1-6-9をダウンロードして検証) en vervang de eerste regel `version=` door `version=1.3.3`. Stem `asset=` af op `version=` (`asset="latex-renderer-server-$version.tar.gz"`). Blijf in dezelfde terminal zodat de bij verificatie en uitpakken verkregen `bundle_root` behouden blijft.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Updates → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> De webapp en de API krijgen geen sudo-rechten of GitHub-tokens.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Updates](/nl/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/nl/docs/updates/#update-preflight)
>
> ### GNU tar stopt bij het uitpakken met Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Gebruikt GNU `tar` op Ubuntu `openat2`, dan kan de updaterbeperking `RestrictSUIDSGID=true` het uitpakken van archieven met submappen stoppen met `ENOSYS` (Function not implemented). De gecorrigeerde updater behoudt de inspectie door GNU `tar` en de handtekeningcontrole. Alleen het uitpakken gebeurt met `/usr/bin/bsdtar` in een lege afgeschermde tijdelijke map, zonder eigenaar, ACL's of uitgebreide attributen over te nemen. De beperking `RestrictSUIDSGID` en de systeemversie van `tar` blijven behouden.
>
> De oude updater kan ook zijn eigen reparatie mogelijk niet uitpakken. Controleer of er geen bewerkingen lopen, de applicatie en database gezond zijn en een versleutelde back-up is geverifieerd. Gebruik de geïnstalleerde `bootstrap-v1` om **eerst uitsluitend de afzonderlijke updater bij te werken** naar een gepubliceerde versie met de reparatie. Voor deze controle en voor een toegestane terugkeer naar v1.7.4 moet `/usr/local/bin/gh` een ondersteunde versie zijn, als regulier uitvoerbaar bestand van root.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Controleer de nieuwe updaterversie en de waarden van `ready` en `pending=false`. Installeer daarna dezelfde applicatieversie via de webapp of de normale opdracht `update apply` van de Admin CLI.
>
> De updater `v1.4.0-rc.3` heeft een bekend probleem. Wanneer root het pakket kopieert, blijft de onbevoorrechte eigenaar behouden en mislukt de bewerking met `Release extraction requires a private regular bundle`. Laat de controles actief en werk eerst de updater bij naar een gepubliceerde versie die het eigendom corrigeert. Pas daarna de applicatie toe. Los daarvan kun je het uitpakken onder root en systemd testen met `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs`.

> [!DETAILS] Sloten bij updates of TeX-wijzigingen onderzoeken
>
> ### Het wijzigingsslot is in gebruik {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` voorkomt dat een applicatie-update en een TeX-wijziging samenvallen. Wacht op de actieve bewerking. **Verwijder nooit het bestand `/run/latex-renderer/mutation.lock`.** Er kunnen anders twee onafhankelijke sloten tegelijk bestaan. Gebeurt dit bij intern herstel van de TeX-omgeving tijdens een update, dan concurreert de bewerking mogelijk met zichzelf. Controleer logboeken en gestopte diensten voordat je het opnieuw probeert.
>
> Stop alleen als er geen bewerking loopt en het logboek de vorige als voltooid vermeldt beide beheerders en onderzoek het proces dat het slot vasthoudt.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Beëindig dat proces en herstart de beheerders alleen als je hebt bevestigd dat het een achtergebleven slothulpproces van een voltooide bewerking is.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Renderer-identiteit in vroegere release candidates {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　Release candidates van v1.3.4
>
> De update van `v1.3.4-rc.3` naar `v1.3.4-rc.4` mislukte vóór de omschakeling van diensten doordat het aantal bestanden in de identiteitshash van de renderer van 5 naar 6 ging. Gebruik voor die migratie `v1.3.4-rc.5`, die ook de eerdere compatibiliteitsgegevens bevat. De controlesom van het complete pakket en de herkomsthandtekening verifiëren ook het toegevoegde bestand.

## Uitvoeringsomgevingen van de updater {#updaterの実行領域}

> [!DETAILS] Specificaties en procedures
>
> Update Manager scheidt strikt de boom `verified` van root met de geverifieerde distributie, `build` zonder rootrechten voor de installatie van afhankelijkheden en het bouwen en `assembly` van root met de toegestane resultaten. Implementatiescripts die als root draaien, gebruiken altijd de geverifieerde kopie uit `assembly`. Stappen zoals publiceren naar Cloudflare door de implementatiegebruiker gebruiken na de rootcontroles een tijdelijke kopie `deployment-build`. Dit geldt ook bij terugzetten.

## Installatiepaden en bescherming in Windows {#windowsの配置と保護}

> [!DETAILS] Specificaties en procedures
>
> Als je de installatielocatie op Windows verandert, wordt de submap `bin` daarvan de standaardopdrachtmap. Stel je `LATEX_RENDER_BIN_DIRECTORY` in, dan komen de beheerde starters daarin en gebruiken het gebruikers-PATH en Local MCP hetzelfde pad. Alternatieve starters blijven behouden. `setup repair` kan het eerder geregistreerde pad herstellen. De oude PATH-vermelding blijft voor andere toepassingen beschikbaar. Gebruik absolute paden zonder puntkomma's, aanhalingstekens of controletekens. Kan `--open` of de grafische interface geen browser of viewer openen, dan blijft de opgeslagen PDF behouden.

## Gedeelde projecten en bewaartermijnen {#保存プロジェクトの共有-保持}

> [!DETAILS] Regels voor delen en bewaren
>
> - De webapp (`/app/`), CLI, openbare API, Local MCP en Remote MCP delen de projecten en de onveranderlijke revisiegeschiedenis van iedere gebruiker. Verschillende API-sleutels of serviceaccounts van dezelfde gebruiker kunnen ze lezen en bijwerken. Tijdelijke invoer en taken kun je ook zonder opslag in een project gebruiken.
> - De combinatie van invoer, hoofddocument, engine en uitvoerformaten bepaalt de revisie. Revisies met verschillende uitvoer kunnen invoer delen. De bij **Opnieuw converteren** gekozen formaten gelden alleen voor die uitvoering. Kies de oorspronkelijke instellingen om de bij de revisie opgeslagen formaten te gebruiken.
> - **Project verwijderen.** Zodra de verwijdering is vastgelegd, verdwijnt het project. Dezelfde transactie verwijdert het concept, wijzigingsbeschrijvingen, PDF-beoordelingsnotities en documentvoorwaarden waarnaar geen wijziging of beoordeling verwijst. De tekst van voorwaarden waarnaar wordt verwezen en revisie-, beoordelings- en auditgegevens blijven bewaard. Geplande opschoning verwerkt projecten die vóór migratie 034 zijn verwijderd op dezelfde manier, met maximaal 100 projecten per uitvoering.
> - **Invoerbestanden en quotum.** ZIP-bestanden die actieve revisies, concepten of bewaarde taken gebruiken, kunnen na hun vervaltijd blijven bestaan. Na het verstrijken daarvan kan automatische opschoning een ZIP-bestand verwijderen zodra actieve verwijzingen en back-upbescherming vervallen. Als een beheerder om een toegestane verwijdering van invoer vraagt, verwijdert de opschoning het bestand. Projectmetadata vallen buiten het quotum. De invoergrootte telt mee totdat het bestand is verwijderd.
> - **Databaserijen voor invoer.** Een rij komt standaard 30 dagen na bestandsverwijdering in aanmerking voor opschoning (`SOURCE_HISTORY_RETENTION_DAYS`). Per uitvoering worden maximaal 1.000 rijen verwijderd. Verwijzingen vanuit revisies van verwijderde projecten en geldige registraties voor herhaalde verzoeken houden de rij in stand. Rijen waarvan het bestand is verwijderd tellen niet mee voor het quotum.
> - **Herstel.** Gebruikers kunnen het verwijderen van een project niet ongedaan maken. Eerdere back-ups kunnen de data van het moment van vastleggen bevatten zolang die back-ups worden bewaard. [Back-ups maken, verifiëren en terugzetten](/nl/docs/backups/)

## Interfacetaal {#表示言語}

De editor slaat **Weergavetaal** op in het account. Ontbreekt een instelling, dan doorloopt de editor de talen van de browser en gebruikt Engels als geen ervan wordt ondersteund. De engine en documentcodering stel je afzonderlijk in.

| Onderdeel | Vertaaldekking |
| --- | --- |
| Web en configuratie | Acties, uitvoeringsstatus, bevestigingen en diagnostiek. |
| CLI en MCP | CLI-help en invoerprompts gebruiken de terminaltaal. Beschrijvingen voor externe MCP gebruiken de accounttaal. |
| Editor | Bewerken, zoeken en vervangen, opslaan en conflicten, compilatiestatussen en voorbeeldbediening zijn in 18 talen beschikbaar. |
| Openbare handleidingen | Alle handleidingen zijn beschikbaar in de 18 talen hieronder. Wijzig de taal via het menu bovenaan de pagina. |

De editor ondersteunt Engels, Japans, vereenvoudigd Chinees, Koreaans, Spaans, Portugees, Frans, Duits, Italiaans, Russisch, Turks, Pools, Tsjechisch, Nederlands, Zweeds, Noors Bokmål, Deens en Fins. Logboeken van TeX en externe pakketten behouden voor de diagnostiek de oorspronkelijke tekst.

## Auditlogboek {#監査ログ}

Beheer toont per bewerking de uitvoerder, het doel en het resultaat. Details tonen beide tijdstippen. Een ontbrekend resultaat betekent geen fout.

Filter als eigenaar het auditlogboek op mislukte back-upverzoeken. Als de server heeft bevestigd dat de hoeveelheid gegevens tijdens de back-up toenam, staat de reden naast het resultaat.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Geslaagd (`succeeded`), Mislukt (`failed`), Bezig (`in_progress`), Geen resultaat vastgelegd (`no_result`)

## Auditlogboeken herstellen {#監査ログの復旧}

Na herstel van de database kan de exportpositie (`export_database_id`, rijvolgorde `export_sequence` en `export_token`) afwijken van de toestand van de database. De export en opschoning stoppen dan om de gegevens te beschermen.

1. Stop de diensten en timers voor export en opschoning tijdens het onderzoek en herstel.
2. Bewaar de herstelde database, bestaande versleutelde exports en alle huidige en eerdere controlepuntbestanden afzonderlijk. Verifieer de integriteit, refererende sleutels en migratiestatus van de herstelde database.
3. Is er geen passend controlepunt en kies je ervoor de aanwezige records opnieuw te exporteren, verplaats de controlepuntbestanden dan buiten de actieve paden. Controleer ook het pad van `AUDIT_EXPORT_CHECKPOINT` als dat is ingesteld. Behoud de auditrijen, SQLite-reeksen en `export.lock`.
4. Voer een handmatige export uit met de toegangsgegevens van de productiedienst. Controleer of de uitvoer kan worden ontsleuteld en of een nieuw controlepunt in formaat 3 is gemaakt voordat je de timers opnieuw start.

Alleen rijen die daadwerkelijk in de herstelde database staan, worden opnieuw geëxporteerd. Vergelijk voor het herkennen van duplicaten `export_database_id`, `export_sequence` en `export_token` samen. Alleen het tijdstip identificeert een rij niet.

## Ondertekeningssleutels voor tickets {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Gebruik de standaardmap ticket-keys zonder TICKET_SIGNING_KEY_FILE. Roteer de sleutel in de serverconfiguratie. `sudo n624-latex server ticket-keys status --format text`
