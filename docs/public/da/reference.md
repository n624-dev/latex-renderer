---
slug: reference
category: Drift og udvikling
title: Reference til drift og udvikling
description: Find oplysninger om lagring og gendannelse af klientoutput, MCP-godkendelse og migrering.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "3d2934a84fa3"
translatedFrom: "568277fbfeac"
---

## Gem og gendan resultater {#成果物の保存-復旧の仕様}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> - **Atomisk mappeudskiftning.** CLI og Local MCP bevarer stier som `.render/result.pdf`, `job.json` og forhåndsvisningerne. De kontrollerer den oplyste størrelse og SHA-256 for alle filer og udskifter først mappen, når sættet er komplet. Mappen kan mangle et øjeblik under skiftet. Eksterne programmer bør først læse den, når kommandoen er afsluttet.
> - **Automatisk gendannelse.** En mappe med navnet `<output-name>.latex-renderer-state` ved siden af outputmappen gemmer gendannelsestilstanden og udelades ved indsamling af input. Ved normal afslutning ryddes midlertidige data. Ved tvungen afslutning gendanner næste download det gamle sæt, hvis skiftet ikke var bekræftet. Var det bekræftet, bevares det nye, og det gamle ryddes. Slet ikke tilstandsmappen under handlingen eller før gendannelse.
> - **Låsning og afvigelser.** Samtidig skrivning til samme destination stoppes med `OUTPUT_BUSY`. Den forløbne tid alene fortrænger ikke en aktiv proces. Ved genbrug af PID stoppes handlingen af forsigtighedshensyn. Beskadigede metadata, ukendte filer og links ud af mappen skal undersøges før sletning.
> - **Brugerfiler og grænser.** Almindelige brugerfiler kopieres til det nye sæt. Opdages en ændring under download, afbrydes offentliggørelsen, og ændringen bevares. Brug helst en særskilt destination. Hvert sæt må indeholde højst 1 GiB og 10.000 poster. Der skal være plads til begge sæt og midlertidige data. Kun lokale filsystemer understøttes. Stier med symbolske links, hårde links eller monteringer fra andre filsystemer afvises. Låsning på netværksdrev og fuld atomicitet ved strømsvigt er ikke garanteret. I Windows bevares det tidligere sæt, hvis en åben fil blokerer udskiftningen.

## Grænser for webgodkendelse {#web認証の境界}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Serversessioner beskytter `/app/`, `/admin/` og deres API'er. De indgår ikke i det offentlige søgeindeks. Almindelige brugere anvender `/app/`, mens kun administratorer og ejere kan tilgå `/admin/`. Identiteten bestemmes af `issuer + subject` fra den eksterne udbyder eller `login name` ved adgangskodelogin. Mailadresse og vist navn er ikke godkendelsesnøgler. ZIP-uploads, job, outputfiler og TeX-kompilering går gennem serverens renderer.
>
> > [!NOTE]
> > Browseren gemmer ikke kortlivede billetter permanent. Serversessionen udsteder nye efter behov. Del ikke sessionscookies, CSRF-tokens eller billetter.

## Registrering og diagnostik for Remote MCP {#remote-mcpの登録-診断}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> - **Dynamisk klientregistrering (DCR).** Ufuldstændige eller inaktive registreringer ryddes normalt efter 30 dage. Registreringer med referencer fra gyldige autorisationskoder eller tokenfamilier er beskyttede. Den globale grænse er 10.000. Vises `invalid_client` efter oprydning, skal du registrere klienten igen. Almindelige DCR-anmodninger uden klientnavn understøttes, og navn samt omdirigerings-URI valideres fortsat.
> - **Midlertidige autorisationsanmodninger (skema 20).** Hvis der skal logges ind undervejs, gemmes anmodningen med et kort tilfældigt ID, så den kan hentes uden at sætte den lange OAuth-værdi `state` i retur-URL'en. Den er gyldig i 10 minutter og kan bruges én gang, hvis den indloggede browser og den særlige cookie stemmer overens. Samtidige faner har forskellige ID'er. Der er en global grænse på 1.000 anmodninger og højst 8 fortsættelsescookies per browser. Ved grænsen returneres `503`, mens eksisterende anmodninger bevares. Databasen gemmer kun hashværdier af ID og cookie. Genstart og gendannelse fra kopi forlænger ikke gyldigheden.
> - **IP-grænser og oprindelsesheadere.** DCR tillader 10 registreringer per betroet kilde-IP på 15 minutter. Klienter med samme udgående proxy deler kvoten. Fra det 11. forsøg returneres HTTP `429`, `temporarily_unavailable` og `Retry-After`. Ugyldige metadata bruger ikke kvote. Hvis IP'en mangler eller er ugyldig, returneres `503`, så operatøren kan tjekke proxyen, uden at uidentificerede klienter slås sammen. Hold backend på loopback-grænsefladen, og lad proxyen erstatte `X-Latex-Renderer-Client-IP` med den faktiske adresse. Vilkårlige `X-Forwarded-For`-værdier ignoreres. På Cloudflare-ruter behandles også `CF-Connecting-IP` inden for tillidsgrænsen.
> - **Administrativ forbindelseskontrol.** Følgende kommando kontrollerer offentlig tjenesteopdagelse og Bearer-udfordringen `401` uden at sende loginoplysninger, ændre opsætning, følge omdirigeringer eller vise svarindhold, cookies eller hemmeligheder.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **Isoler fejlen efter fase.** Et korrekt `200` for tjenesteopdagelse og en gyldig `401`-udfordring bekræfter kun disse faser. Sammenlign fase, tidspunkt og `X-Request-ID` med loggene `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error` og `remote_mcp.rpc_result`. Hold OAuth-koder, tokens, cookies, PKCE-verifikatorer, kilder og bruger-ID'er ude af logfiler og sager.
> - **Godkendelsen virker, men handlingerne bliver ikke fundet.** Kontroller `initialize`, initialiseringsmeddelelsen og `tools/list` særskilt efter tokenudstedelsen. HTTP `200` kan også ledsage en JSON-RPC-`error`. `remote_mcp.rpc_result` logger HTTP-status, resultatklasse, protokolversion, antal værktøjer, svarstørrelse i byte og listens grundstruktur. Inspektionsbufferen har en grænse på 256 KiB. Overskrides den, logges kun `inspection_limited`, og svaret forbliver uændret. Et SSE-svar eller en `GET`-anmodning, der returnerer `405`, er ikke i sig selv nok til at fastslå en fejl. Kontroller `Accept`, `Content-Type`, protokolforhandlingen og om forespørgslerne når frem fra proxyen. Kontroller ekstern OIDC, Cloudflare-politikker og en reel ChatGPT-konto særskilt i produktion.

## MCP-resultater og ressourcer {#mcpの結果とresource}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Svar fra Remote MCP består af tre lag.
> 1. **Almindeligt `content`.** Indeholder input- og job-ID, status, forskydning, markør, tilgængelighed og afgrænset diagnostik til at træffe beslutninger og kalde næste værktøj. Selv klienter uden `structuredContent` eller særlige ressourcer kan oprette og rette input og rendere igen.
> 2. **`structuredContent`.** Indeholder hele det validerede objekt til maskinel behandling.
> 3. **MCP-ressourcer (`latex-renderer://jobs/...`).** Indeholder store datamængder som PDF, fuld `compile.log`, rå JSON, `svg/manifest.json` og `svg/objects/*.svg`. De kan kun læses af samme OAuth-ejer. Der gælder samme størrelses- og opbevaringsgrænser som for almindelige filer. Alle lag udelader API-nøgler, OAuth-tokens, billetter, kildetekst og rå base64.

## Ventetid og nye forsøg i CLI {#cliの待機と再試行}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Hvis en statusforespørgsel får en forbigående HTTP-fejl `502`, `503`, `504` eller ugyldig JSON, gentager CLI kun statuskontrollen for det samme job **højst 5 gange** med 1, 2, 4, 8 og 8 sekunders ventetid uden at forlænge den samlede ventetid. Oprettelse af job, upload, tokenfornyelse og filverifikation gentages ikke automatisk. Godkendelses- og rettighedsfejl returneres straks. Når CLI holder op med at vente, kan jobbet stadig køre på serveren.
>
> Mens et job venter på serverressourcer, kontrolleres status sjældnere. Normalt kontrollerer CLI og Local MCP hvert sekund og websider hvert 1.–4. sekund. Under ventetid på ressourcer sker det hvert 3.–5. sekund, og når ventetiden overstiger 2 minutter, hvert 10.–15. sekund. Intervallet varierer inden for hvert område. En skjult webside bruger det næste, længere område, og en skjult editor sætter kontrollerne på pause. Der kan derfor gå op til 5 sekunder, før behandlingens start eller afslutning vises, eller op til 15 sekunder efter 2 minutters ventetid eller på en skjult side, der venter på ressourcer. Når en statusændring er registreret, bruges det normale interval igen. Når du viser siden igen, opdaterer den eller annullerer jobbet, kontrolleres status straks. Tidsfristerne ændres ikke. Remote MCP venter ikke, men returnerer den aktuelle status ved hvert kald.

## CLI's JSON-format {#cliのjson形式}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Med `--json` bruges følgende formater på standardoutput. API-nøglen, `uploadTicket` og `jobTicket` udelades.
>
> - **Succes (afslutningskode `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **CLI- eller API-fejl (afslutningskode `1`)**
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
>   Når det er uklart, om jobbet blev accepteret, indeholder renderingsfejl `admissionUncertain` og `idempotencyKey` samt id’et for det relevante input, den gemte version eller det gentagne job. Når et job-id er kendt, kan du fortsat følge jobbet med `jobId` og `lastStatus`. Hvis `lastStatus` er null, har klienten endnu ikke læst status.
> - **Job afsluttet med fejl, f.eks. en LaTeX-fejl (afslutningskode `2`).** `result` indeholder jobdata og gemte stier. Svaret indeholder `success: false`.

## Migrering og gendannelse af tidligere versioner {#旧版からの移行と特殊復旧}

Ved opgradering fra v1.7.4 til og med v1.7.8 skal du først køre forhåndskontrollen og opgradere Updater. [Før opgradering](/da/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Migrer et ældre opdateringsværktøj, og løs udpakningsfejl
>
> ### Forberedelse til opdatering fra ældre versioner (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Denne vejledning dækker ikke direkte opgradering fra v1.0.0–v1.1.6 / v1.3.0. Bevar den gamle server og dens data, og [konfigurer en separat server](/da/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> Angiv i `/etc/latex-renderer/update-manager.env` en eksisterende konto uden root-rettigheder for `UPDATE_DEPLOY_USER`. Den skal have adgang til udrulning og et andet UID end `latex-renderer-update`.
>
> Ved installation af v1.3.3–v1.3.4 skal udrulningskontoen kunne køre `$HOME/.local/share/pnpm/bin/pnpm` i version `11.24.0`.
>
> **v1.2.x / v1.3.1–v1.3.9** — Installer disse pakker før den første opdatering. v1.7.3 kræver `/usr/bin/bsdtar`.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Brug kommandoerne nedenfor til at oprette og kontrollere sikkerhedskopien i stedet for at bruge administrationssiden.
>
> Gem lagerindhold og konfiguration separat før hvert trin. Kontrollér det nye arkiv fra `BACKUP_DIRECTORY` med den installerede version, du har tillid til. Vent på `restore_test.completed`. v1.2.x sikkerhedskopierer kun SQLite.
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
> Brug [serverdistributionen v1.3.3](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3) til denne engangsmigrering. Følg som almindelig bruger [Hent og verificer distributionen](/da/docs/self-hosting/#v1-6-9をダウンロードして検証), og skift den første linje `version=` til `version=1.3.3`. Tilpas `asset=` til `version=` (`asset="latex-renderer-server-$version.tar.gz"`). Brug samme terminal for at bevare `bundle_root` fra verificeringen og udpakningen.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Opdateringer → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> Webappen og API'et får ikke sudo-rettigheder eller GitHub-tokens.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Opdateringer](/da/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/da/docs/updates/#update-preflight)
>
> ### GNU tar stopper udpakningen med Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Hvis GNU `tar` på Ubuntu bruger `openat2`, kan opdateringsværktøjets begrænsning `RestrictSUIDSGID=true` stoppe udpakning af arkiver med undermapper med `ENOSYS` (Function not implemented). Det rettede værktøj bevarer kontrollen med GNU `tar` og verifikationen af signaturen. Kun udpakning flyttes til `/usr/bin/bsdtar` i en tom privat, midlertidig mappe uden at overtage ejere, ACL'er eller udvidede attributter. `RestrictSUIDSGID` og systemets `tar` bevares.
>
> Det gamle opdateringsværktøj kan også fejle under udpakning af sin egen rettelse. Kontroller, at ingen handlinger er i gang, at applikationen og databasen fungerer, og at en krypteret kopi er verificeret. Brug det installerede `bootstrap-v1` til **først udelukkende at opdatere det separate opdateringsværktøj** til en offentliggjort version med rettelsen. Denne kontrol og en eventuel tilladt tilbagerulning til v1.7.4 kræver en understøttet version af `/usr/local/bin/gh` som en almindelig kørbar fil ejet af root.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Kontroller værktøjets nye version samt `ready` og `pending=false`. Installér derefter samme applikationsversion via web eller den almindelige kommando `update apply` i administrations-CLI.
>
> I opdateringsværktøjet `v1.4.0-rc.3` findes en kendt fejl, hvor root-kopieringen af pakken bevarer den uprivilegerede ejer og fejler med `Release extraction requires a private regular bundle`. Bevar kontrollerne, opdater først værktøjet til en offentliggjort version med rettet ejerskab, og installer derefter applikationen. Du kan afprøve udpakningen under root og systemd særskilt med `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs`.

> [!DETAILS] Undersøg låse ved opdateringer eller TeX-ændringer
>
> ### Ændringslåsen er i brug {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` forhindrer en applikationsopdatering og en TeX-ændring i at overlappe. Vent på den aktive handling. **Slet aldrig filen `/run/latex-renderer/mutation.lock`.** Ellers kan to uafhængige låse eksistere samtidig. Opstår det ved intern gendannelse af et TeX-miljø under opdatering, kan handlingen konkurrere med sig selv. Kontroller logge og stoppede tjenester før næste forsøg.
>
> Kun hvis ingen handlinger kører, og loggen bekræfter, at den tidligere er afsluttet, skal du stoppe begge administrationstjenester og undersøge den proces, som holder låsen.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Afslut kun processen og genstart tjenesterne, hvis du har bekræftet, at den er en efterladt låsehjælpeproces fra en afsluttet handling.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Rendereridentitet i tidligere udgivelseskandidater {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　Kandidater til v1.3.4
>
> Opdateringen fra `v1.3.4-rc.3` til `v1.3.4-rc.4` fejlede før skiftet af tjenester, da antallet af filer i rendererens identitetshash steg fra 5 til 6. Brug `v1.3.4-rc.5` til denne migrering. Den indeholder også de tidligere kompatibilitetsdata. Kontrolsummen for hele pakken og oprindelsessignaturen verificerer også den tilføjede fil.

## Opdateringsværktøjets kørselsmiljøer {#updaterの実行領域}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Update Manager adskiller det root-ejede træ `verified` med den verificerede distribution, `build` uden root til afhængigheder og bygning og det root-ejede `assembly` med tilladte resultater. Udrulningsscripts, som kører under root, bruger altid den verificerede kopi fra `assembly`. Til trin som offentliggørelse på Cloudflare med udrulningsbrugeren bruges en midlertidig kopi `deployment-build` efter roots kontroller. Det gælder også ved tilbagerulning.

## Installationsstier og beskyttelse i Windows {#windowsの配置と保護}

> [!DETAILS] Specifikationer og fremgangsmåder
>
> Ved ændring af installationsstedet i Windows bliver undermappen `bin` standardkommandomappe. Angiver du `LATEX_RENDER_BIN_DIRECTORY`, placeres de administrerede startfiler dér, og brugerens PATH og Local MCP bruger samme sti. Alternative startfiler bevares. `setup repair` kan rette den tidligere registrerede sti. Den gamle PATH-post bevares til andre programmer. Brug absolutte stier uden semikoloner, anførselstegn eller kontroltegn. Hvis `--open` eller den grafiske grænseflade ikke kan åbne en browser eller fremviser, bevares den gemte PDF-fil.

## Deling af projekter og opbevaring {#保存プロジェクトの共有-保持}

> [!DETAILS] Regler for deling og opbevaring
>
> - Webappen (`/app/`), CLI, det offentlige API, Local MCP og Remote MCP deler hver brugers projekter og historik med uforanderlige versioner. Flere API-nøgler eller tjenestekonti for samme bruger kan læse og opdatere dem. Du kan også bruge midlertidige input og job uden at gemme dem i et projekt.
> - Kombinationen af input, hoveddokument, motor og outputformater identificerer versionen. Versioner med forskelligt output kan dele input. Formater valgt under **Konverter igen** gælder kun for den pågældende kørsel. Vælg de oprindelige indstillinger for at bruge versionens gemte output.
> - **Sletning af projekt.** Når sletningen er gennemført, forsvinder projektet. Samme transaktion sletter kladden, rydder ændringsbeskrivelser og PDF-gennemgangsnoter og fjerner dokumentbetingelser, som ingen ændring eller gennemgang henviser til. Teksten i refererede betingelser samt versions-, gennemgangs- og auditposter bevares. For projekter slettet før migrering 034 behandler planlagt oprydning op til 100 projekter pr. kørsel på samme måde.
> - **Inputfiler og kvote.** ZIP-filer, som aktive versioner, kladder eller bevarede job bruger, kan bevares efter deres udløb. Efter udløb kan automatisk oprydning fjerne en ZIP-fil, når aktive referencer og backupbeskyttelse ophører. Ved en tilladt sletteanmodning fra en administrator fjerner oprydningen filen. Projektmetadata tæller ikke med i kvoten. Inputfilens størrelse tæller med, indtil filen er slettet.
> - **Databaserækker for input.** Som standard kan en række fjernes 30 dage efter filsletning (`SOURCE_HISTORY_RETENTION_DAYS`). Oprydning sletter op til 1.000 rækker pr. kørsel. Referencer fra versioner af slettede projekter eller stadig gyldige poster for gentagne anmodninger bevarer rækken. Rækker med slettede filer bruger ingen kvote.
> - **Gendannelse.** Brugere kan ikke fortryde en projektsletning. Tidligere sikkerhedskopier kan indeholde de data, der fandtes ved kopieringen, så længe kopierne beholdes. [Opret, verificer og gendan sikkerhedskopier](/da/docs/backups/)

## Grænsefladesprog {#表示言語}

Editoren gemmer **Visningssprog** på kontoen. Hvis der ikke er valgt et sprog, prøves browserens sprog i rækkefølge med engelsk som reserve, hvis ingen understøttes. Dokumentets motor og tegnkodning konfigureres separat.

| Område | Oversættelsesdækning |
| --- | --- |
| Web og opsætning | Handlinger, kørselsstatus, bekræftelser og diagnostik. |
| CLI og MCP | CLI-hjælp og spørgsmål bruger terminalens sprog. Fjern-MCP-beskrivelser bruger kontoens sprog. |
| Editor | Redigering, søgning og erstatning, lagring og konflikter, kompileringsstatus og betjening af forhåndsvisninger findes på 18 sprog. |
| Offentlige vejledninger | Alle vejledninger findes på de 18 sprog nedenfor. Skift sprog med menuen øverst på siden. |

Editoren understøtter engelsk, japansk, forenklet kinesisk, koreansk, spansk, portugisisk, fransk, tysk, italiensk, russisk, tyrkisk, polsk, tjekkisk, nederlandsk, svensk, norsk bokmål, dansk og finsk. Logfiler fra TeX og eksterne pakker bevarer originalteksten til fejlfinding.

## Revisionslog {#監査ログ}

Administration viser aktør, mål og resultat for hver handling. Detaljerne viser begge tidspunkter. Manglende resultat betyder ikke fejl.

Som ejer kan du filtrere revisionsloggen efter mislykkede sikkerhedskopieringer. Hvis serveren har bekræftet, at datamængden voksede under sikkerhedskopieringen, vises årsagen ved siden af resultatet.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Lykkedes (`succeeded`), Mislykkedes (`failed`), I gang (`in_progress`), Intet resultat registreret (`no_result`)

## Gendan revisionslogge {#監査ログの復旧}

Efter gendannelse af databasen kan eksportpositionen (`export_database_id`, rækkefølgen af rækker `export_sequence` og `export_token`) afvige fra dens tilstand. I så fald standses eksport og oprydning for at beskytte data.

1. Stop tjenester og timere for eksport og oprydning under undersøgelsen og gendannelsen.
2. Bevar den gendannede database, eksisterende krypterede eksporter og alle nuværende og ældre kontrolpunktfiler separat. Kontroller integritet, fremmednøgler og migreringstilstand i den gendannede database.
3. Hvis der ikke findes et kompatibelt kontrolpunkt, og du vil eksportere de tilgængelige rækker igen, skal du flytte kontrolpunktfilerne væk fra de aktive stier. Kontroller også stien til `AUDIT_EXPORT_CHECKPOINT`, hvis den er angivet. Bevar versionsrækkerne, SQLite-sekvenserne og `export.lock`.
4. Udfør en manuel eksport med produktionstjenestens loginoplysninger. Kontroller, at outputtet kan dekrypteres, og at et nyt kontrolpunkt i format 3 er oprettet, før du genstarter timerne.

Kun rækker, som er til stede i den gendannede database, bliver eksporteret igen. Brug `export_database_id`, `export_sequence` og `export_token` sammen for at identificere dubletter. Dato og klokkeslæt identificerer ikke alene en række.

## Signeringsnøgler til billetter {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Brug standardmappen ticket-keys uden TICKET_SIGNING_KEY_FILE. Rotér nøglen i serveropsætningen. `sudo n624-latex server ticket-keys status --format text`
