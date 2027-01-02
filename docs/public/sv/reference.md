---
slug: reference
category: Drift och utveckling
title: Referens för drift och utveckling
description: Läs om lagring och återställning i klienten, MCP-autentisering och migreringsprocedurer.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "4241e47696ed"
translatedFrom: "568277fbfeac"
---

## Lagra och återställ resultat {#成果物の保存-復旧の仕様}

> [!DETAILS] Specifikationer och procedurer
>
> - **Atomärt katalogbyte.** CLI och Local MCP bevarar sökvägar som `.render/result.pdf`, `job.json` och förhandsvisningarna. Alla filers angivna storlek och SHA-256 verifieras före bytet till den fullständiga katalogen. Under bytet kan katalogen saknas ett ögonblick. Externa program bör läsa den först när kommandot avslutats.
> - **Automatisk återställning.** En katalog med namnet `<output-name>.latex-renderer-state` bredvid utdatamappen sparar återställningstillstånd och utesluts när indata samlas in. Vid normalt avslut rensas tillfälliga data. Efter ett påtvingat avslut återställer nästa hämtning den tidigare uppsättningen om bytet inte bekräftats. Hade det bekräftats behålls den nya och den tidigare rensas. Ta inte bort tillståndskatalogen under åtgärden eller före återställningen.
> - **Låsning och avvikelser.** Samtidig skrivning till samma mål stoppas med `OUTPUT_BUSY`. Enbart förfluten tid tränger inte undan en aktiv process. Vid återanvändning av PID stoppas åtgärden av försiktighetsskäl. Skadade metadata, okända filer eller externa länkar måste granskas före borttagning.
> - **Användarfiler och gränser.** Vanliga användarfiler kopieras till den nya uppsättningen. Om en ändring märks under hämtningen avbryts publiceringen och ändringen bevaras. Använd helst en separat målkatalog. Varje uppsättning får vara högst 1 GiB och innehålla 10 000 poster. Det ska finnas utrymme för båda samt tillfälliga data. Bara lokala filsystem stöds. Sökvägar med symboliska länkar, hårda länkar eller monteringar från andra filsystem avvisas. Låsning på nätverksenheter och full atomicitet vid strömavbrott garanteras inte. Om en öppen fil blockerar bytet i Windows behålls den tidigare uppsättningen.

## Webbautentiseringens gränser {#web認証の境界}

> [!DETAILS] Specifikationer och procedurer
>
> Serversessioner skyddar `/app/`, `/admin/` och deras API:er. De ingår inte i det publika sökindexet. Vanliga användare använder `/app/` och endast administratörer och ägare kommer åt `/admin/`. Identiteten bestäms av `issuer + subject` från den externa leverantören eller `login name` vid lösenordsautentisering. E-post och visningsnamn är inte autentiseringsnycklar. ZIP-uppladdningar, jobb, utdatafiler och TeX-kompilering går via serverns renderare.
>
> > [!NOTE]
> > Webbläsaren lagrar inte kortlivade biljetter permanent. Serversessionen utfärdar nya vid behov. Dela inte sessionskakor, CSRF-token eller biljetter.

## Registrering och diagnostik för Remote MCP {#remote-mcpの登録-診断}

> [!DETAILS] Specifikationer och procedurer
>
> - **Dynamisk klientregistrering (DCR).** Oavslutade eller inaktiva registreringar rensas normalt efter 30 dagar. Registreringar som giltiga auktoriseringskoder eller tokenfamiljer hänvisar till skyddas. Den globala gränsen är 10 000. Vid `invalid_client` efter rensning, registrera klienten på nytt. Standardförfrågningar för DCR utan klientnamn stöds, med fortsatt validering av namn och omdirigerings-URI.
> - **Tillfälliga auktoriseringsförfrågningar (schema 20).** Om en inloggning behövs på vägen sparas begäran med ett kort slumpmässigt ID så att den kan hämtas utan att lägga den långa OAuth-parametern `state` i returadressen. Den gäller i 10 minuter och kan användas en gång om den inloggade webbläsaren och den särskilda kakan matchar. Samtidiga flikar har olika ID:n. Gränsen är 1 000 begäranden totalt och högst 8 fortsättningskakor per webbläsare. Vid gränsen returneras `503` och befintliga förfrågningar behålls. I databasen sparas endast hashvärden för ID och kaka. Omstart eller återläsning av kopior förlänger inte giltigheten.
> - **IP-gränser och ursprungshuvuden.** DCR tillåter 10 registreringar per betrodd käll-IP under 15 minuter. Klienter bakom samma utgående proxy delar kvot. Från försök 11 returneras HTTP `429`, `temporarily_unavailable` och `Retry-After`. Ogiltiga metadata förbrukar inte kvot. Om IP-adressen saknas eller är ogiltig returneras `503` så att operatören kan kontrollera proxyn, utan att okända klienter grupperas. Behåll backend på loopbackgränssnittet och konfigurera proxyn att ersätta `X-Latex-Renderer-Client-IP` med den riktiga adressen. Godtyckliga `X-Forwarded-For`-värden ignoreras. På Cloudflare-vägar hanteras även `CF-Connecting-IP` inom förtroendegränsen.
> - **Administrativ anslutningskontroll.** Följande kommando kontrollerar publik tjänsteidentifiering och Bearer-utmaningen `401` utan att skicka inloggningsuppgifter, ändra inställningar, följa omdirigeringar eller visa svarsinnehåll, kakor eller hemligheter.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **Avgränsa felet per fas.** Ett korrekt `200` för identifiering och en riktig `401`-utmaning bekräftar bara de stegen. Jämför fas, tid och `X-Request-ID` med loggarna `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error` och `remote_mcp.rpc_result`. Lägg inte OAuth-koder, token, kakor, PKCE-verifierare, källor eller användar-ID:n i loggar eller ärenden.
> - **Autentiseringen fungerar men åtgärderna hittas inte.** Kontrollera `initialize`, initialiseringsmeddelandet och `tools/list` separat efter tokenutfärdandet. HTTP `200` kan förekomma även med ett `error` från JSON-RPC. `remote_mcp.rpc_result` loggar HTTP-status, resultatklass, protokollversion, antal verktyg, svarsstorlek i byte och listans grundstruktur. Granskningsbufferten begränsas till 256 KiB. Över den gränsen registreras bara `inspection_limited` och svaret förblir oförändrat. Ett SSE-svar eller en `GET`-förfrågan som returnerar `405` räcker inte för att konstatera ett fel. Kontrollera `Accept`, `Content-Type`, protokollförhandlingen och om anropen når fram från proxyn. Verifiera separat extern OIDC, Cloudflare-regler och ett riktigt ChatGPT-konto i produktion.

## MCP-resultat och resurser {#mcpの結果とresource}

> [!DETAILS] Specifikationer och procedurer
>
> Remote MCP:s svar har tre lager.
> 1. **Vanligt `content`.** Innehåller ID för underlag och jobb, status, offset, markör, tillgänglighet och begränsad diagnostik för beslut och nästa verktygsanrop. Även klienter utan `structuredContent` eller egna resurser kan skapa, rätta och rendera på nytt.
> 2. **`structuredContent`.** Innehåller hela det validerade objektet för maskinell behandling.
> 3. **MCP-resurser (`latex-renderer://jobs/...`).** Innehåller stora datamängder som PDF, hela `compile.log`, rå JSON, `svg/manifest.json` och `svg/objects/*.svg`. Endast samma OAuth-ägare får läsa dem. Samma storleks- och lagringsgränser gäller som för vanliga filer. Alla lager utelämnar API-nycklar, OAuth-token, biljetter, källtext och rå base64.

## Väntetider och nya försök i CLI {#cliの待機と再試行}

> [!DETAILS] Specifikationer och procedurer
>
> Om en statusfråga får ett tillfälligt HTTP-fel `502`, `503`, `504` eller ogiltig JSON, upprepar CLI endast frågan om samma jobb **högst 5 gånger** med väntetiderna 1, 2, 4, 8 och 8 sekunder utan att förlänga den totala väntetiden. Skapande av jobb, uppladdning, tokenförnyelse och filverifiering upprepas inte automatiskt. Autentiserings- och behörighetsfel returneras omedelbart. Att CLI slutar vänta betyder inte att jobbet har stoppats på servern.
>
> När ett jobb väntar på serverresurser kontrolleras statusen mer sällan. Normalt kontrollerar CLI och Local MCP varje sekund och webbsidor var 1–4 sekund. Under väntan på resurser sker kontrollen var 3–5 sekund, och när väntan överstiger 2 minuter var 10–15 sekund. Intervallet varierar inom respektive område. En dold webbsida använder nästa längre område och en dold redigerare pausar kontrollerna. Därför kan det ta upp till 5 sekunder innan bearbetningens början eller slut visas, eller upp till 15 sekunder efter 2 minuters väntan eller på en dold sida som väntar på resurser. När en statusändring har upptäckts återgår kontrollen till normalt intervall. När du visar sidan igen, uppdaterar den eller avbryter jobbet kontrolleras statusen direkt. Tidsgränserna ändras inte. Remote MCP väntar inte utan returnerar aktuell status vid varje anrop.

## CLI:s JSON-format {#cliのjson形式}

> [!DETAILS] Specifikationer och procedurer
>
> Med `--json` används följande format på standardutdata. API-nyckeln, `uploadTicket` och `jobTicket` utelämnas.
>
> - **Lyckat resultat (slutkod `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **CLI- eller API-fel (slutkod `1`)**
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
>   När det är oklart om jobbet togs emot innehåller renderingsfel `admissionUncertain` och `idempotencyKey` samt id för det aktuella underlaget, den sparade versionen eller jobbet som körs om. När ett jobb-id finns kan du fortsätta följa jobbet med `jobId` och `lastStatus`. Om `lastStatus` är null har klienten ännu inte läst statusen.
> - **Jobbet slutfört med fel, till exempel ett LaTeX-fel (slutkod `2`).** `result` innehåller jobbdata och sparade sökvägar. Svaret innehåller `success: false`.

## Migrering och återställning av tidigare versioner {#旧版からの移行と特殊復旧}

Vid uppgradering från v1.7.4 till och med v1.7.8 ska du först köra förkontrollen och uppgradera Updater. [Före uppgraderingen](/sv/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Migrera en äldre uppdaterare och åtgärda uppackningsfel
>
> ### Förberedelser inför uppdatering från äldre versioner (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Guiden täcker inte uppgradering på samma värd från v1.0.0–v1.1.6 / v1.3.0. Behåll den gamla servern och dess data och [konfigurera en separat server](/sv/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> Ange ett befintligt konto utan rootbehörighet för `UPDATE_DEPLOY_USER` i `/etc/latex-renderer/update-manager.env`. Kontot ska ha inloggningsuppgifter för distribution och ett annat UID än `latex-renderer-update`.
>
> Vid installation av v1.3.3–v1.3.4 måste distributionskontot kunna köra `$HOME/.local/share/pnpm/bin/pnpm` i version `11.24.0`.
>
> **v1.2.x / v1.3.1–v1.3.9** — Installera dessa paket före den första uppdateringen. v1.7.3 kräver `/usr/bin/bsdtar`.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Skapa och verifiera säkerhetskopian med kommandona nedan i stället för via administrationsgränssnittet.
>
> Spara lagringsinnehåll och konfiguration separat före varje steg. Kontrollera det nya arkivet från `BACKUP_DIRECTORY` med den betrodda installerade versionen. Vänta på `restore_test.completed`. v1.2.x säkerhetskopierar bara SQLite.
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
> Använd [serverdistributionen för v1.3.3](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3) för denna engångsmigrering. Följ som vanlig användare [Hämta och verifiera distributionen](/sv/docs/self-hosting/#v1-6-9をダウンロードして検証) och ändra första raden `version=` till `version=1.3.3`. Anpassa `asset=` efter `version=` (`asset="latex-renderer-server-$version.tar.gz"`). Använd samma terminal så att `bundle_root` från verifieringen och uppackningen finns kvar.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Uppdateringar → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> Webben och API:t får inte sudo-rättigheter eller GitHub-token.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Uppdateringar](/sv/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/sv/docs/updates/#update-preflight)
>
> ### GNU tar avbryter uppackningen med Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Om GNU `tar` använder `openat2` i Ubuntu kan uppdaterarens begränsning `RestrictSUIDSGID=true` stoppa uppackning av arkiv med undermappar med `ENOSYS` (Function not implemented). Den korrigerade uppdateraren behåller granskningen med GNU `tar` och signaturverifieringen. Endast uppackningen flyttas till `/usr/bin/bsdtar` i en tom privat tillfällig katalog, utan att överta ägaruppgifter, ACL:er eller utökade attribut. `RestrictSUIDSGID` och systemets `tar` behålls.
>
> Den gamla uppdateraren kan också misslyckas med att packa upp sin egen rättning. Kontrollera att inga åtgärder pågår, att applikationen och databasen fungerar och att en krypterad kopia har verifierats. Använd installerat `bootstrap-v1` för att **först endast uppdatera den separata uppdateraren** till en publicerad version med rättningen. Den här kontrollen och en tillåten återgång till v1.7.4 kräver en version av `/usr/local/bin/gh` som stöds och är en vanlig körbar fil som ägs av root.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Kontrollera den nya uppdaterarversionen samt `ready` och `pending=false`. Installera sedan samma applikationsversion via webben eller vanliga `update apply` i administrationsverktyget.
>
> Uppdateraren `v1.4.0-rc.3` har ett känt problem där roots kopia av paketet behåller ägaren utan root-behörighet och installationen misslyckas med `Release extraction requires a private regular bundle`. Behåll kontrollerna och uppdatera först uppdateraren till en publicerad version med rättat ägarskap och sedan applikationen. Du kan testa uppackningen under root och systemd separat med `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs`.

> [!DETAILS] Undersök lås vid uppdatering eller TeX-ändringar
>
> ### Ändringslåset används {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` förhindrar att en applikationsuppdatering och en TeX-ändring överlappar. Vänta tills pågående åtgärd avslutats. **Radera aldrig filen `/run/latex-renderer/mutation.lock`.** Då kan två oberoende lås användas samtidigt. Om felet uppstår vid intern återställning av en TeX-miljö under uppdateringen kan åtgärden konkurrera med sig själv. Kontrollera loggar och stoppade tjänster innan du försöker igen.
>
> Endast om ingen åtgärd pågår och loggen bekräftar att den föregående avslutats, stoppa båda hanterarna och undersök processen som håller låset.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Avsluta processen och starta om hanterarna endast om du bekräftat att det är en kvarlämnad låshjälpprocess från en avslutad åtgärd.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Renderaridentitet i tidigare versionskandidater {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　Versionskandidater för v1.3.4
>
> Uppdateringen från `v1.3.4-rc.3` till `v1.3.4-rc.4` misslyckades före tjänstebytet när antalet filer i renderarens identitetshash ökade från 5 till 6. Använd `v1.3.4-rc.5` för den migreringen. Där ingår även tidigare kompatibilitetsdata. Hela paketets kontrollsumma och härkomstsignatur verifierar även den tillagda filen.

## Uppdaterarens körmiljöer {#updaterの実行領域}

> [!DETAILS] Specifikationer och procedurer
>
> Update Manager skiljer strikt på det root-ägda trädet `verified` med verifierad distribution, `build` utan root för beroenden och bygge samt root-ägt `assembly` med tillåtna resultat. Driftsättningsskript som körs med root använder alltid den verifierade kopian från `assembly`. För steg som publicering till Cloudflare med driftsättningsanvändaren används en tillfällig kopia `deployment-build` efter roots kontroller. Samma sak gäller vid återgång.

## Installationssökvägar och skydd i Windows {#windowsの配置と保護}

> [!DETAILS] Specifikationer och procedurer
>
> Om installationsplatsen ändras i Windows blir undermappen `bin` standardkatalog för kommandon. Om `LATEX_RENDER_BIN_DIRECTORY` anges placeras hanterade startfiler där och användarens PATH och Local MCP använder samma sökväg. Alternativa startfiler behålls. `setup repair` kan korrigera en tidigare registrerad sökväg. Den gamla PATH-posten behålls för andra program. Använd absoluta sökvägar utan semikolon, citattecken eller styrtecken. Om `--open` eller det grafiska gränssnittet inte kan öppna webbläsaren eller visaren behålls den sparade PDF-filen.

## Delade projekt och lagring {#保存プロジェクトの共有-保持}

> [!DETAILS] Regler för delning och lagring
>
> - Webbappen (`/app/`), CLI, det publika API:t, Local MCP och Remote MCP delar varje användares projekt och historik med oföränderliga versioner. Flera API-nycklar eller tjänstekonton för samma användare kan visa och uppdatera dem. Du kan även använda tillfälliga underlag och jobb utan att spara dem i ett projekt.
> - Kombinationen av underlag, huvuddokument, motor och utdataformat identifierar versionen. Versioner med olika utdata kan dela underlag. De format du väljer i **Konvertera igen** gäller endast den körningen. Välj ursprungliga inställningar för att använda versionens sparade utdata.
> - **Ta bort ett projekt.** När borttagningen är genomförd försvinner projektet. Samma transaktion tar bort utkastet, ändringsbeskrivningar, anteckningar från PDF-granskningar och dokumentvillkor som ingen ändring eller granskning hänvisar till. Texten i villkor med hänvisningar samt poster för versioner, granskningar och loggning bevaras. För projekt som togs bort före migrering 034 gör schemalagd rensning samma sak för upp till 100 projekt per körning.
> - **Underlagsfiler och kvot.** ZIP-filer som används av aktiva versioner, utkast eller sparade jobb kan bevaras efter att deras tid har löpt ut. Efter utgångstiden kan automatisk rensning ta bort ZIP-filen när aktiva hänvisningar och skydd för säkerhetskopiering upphör. Om en administratör begär en tillåten borttagning av ett underlag, tar rensningen bort filen. Projektmetadata ingår inte i kvoten. Underlagets storlek räknas med tills filen har tagits bort.
> - **Databasrader för underlag.** Som standard kan raden rensas 30 dagar efter att filen har tagits bort (`SOURCE_HISTORY_RETENTION_DAYS`). Rensningen tar bort upp till 1 000 rader per körning. Hänvisningar från versioner i borttagna projekt eller giltiga poster för upprepade anrop gör att raden bevaras. Rader vars filer har tagits bort belastar inte kvoten.
> - **Återställning.** Användare kan inte ångra borttagningen av ett projekt. Äldre säkerhetskopior kan innehålla uppgifterna som fanns när de skapades så länge kopiorna bevaras. [Skapa, verifiera och återställ säkerhetskopior](/sv/docs/backups/)

## Gränssnittsspråk {#表示言語}

Redigeraren sparar **Visningsspråk** på kontot. Saknas inställningen prövas webbläsarens språk i ordning. Om inget stöds används engelska. Dokumentets motor och teckenkodning ställs in separat.

| Område | Översättningens omfattning |
| --- | --- |
| Webb och konfiguration | Åtgärder, körstatus, bekräftelser och diagnostik. |
| CLI och MCP | CLI-hjälp och frågor använder terminalens språk. Fjärranslutna MCP-beskrivningar använder kontots språk. |
| Redigerare | Redigering, sök och ersätt, sparande och konflikter, kompileringsstatus och förhandsvisningskontroller finns på 18 språk. |
| Publika guider | Alla guider finns på de 18 språken nedan. Byt språk via menyn högst upp på sidan. |

Redigeraren stöder engelska, japanska, förenklad kinesiska, koreanska, spanska, portugisiska, franska, tyska, italienska, ryska, turkiska, polska, tjeckiska, nederländska, svenska, norskt bokmål, danska och finska. Loggar från TeX och externa paket behåller originaltexten för diagnostik.

## Granskningslogg {#監査ログ}

Administrationen visar aktör, mål och resultat för varje åtgärd. Detaljerna visar båda tiderna. Ett saknat resultat betyder inte att ett fel inträffat.

Som ägare kan du filtrera granskningsloggen på misslyckade säkerhetskopieringar. Om servern har bekräftat att datamängden ökade under säkerhetskopieringen visas orsaken bredvid resultatet.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Lyckades (`succeeded`), Misslyckades (`failed`), Pågår (`in_progress`), Inget resultat sparat (`no_result`)

## Återställ granskningsloggar {#監査ログの復旧}

Efter databasåterställning kan exportpositionen (`export_database_id`, radsekvensen `export_sequence` och `export_token`) avvika från databasens tillstånd. Då stoppas export och rensning för att skydda uppgifterna.

1. Stoppa tjänster och timers för export och rensning under utredning och återställning.
2. Spara den återställda databasen, befintliga krypterade exporter och alla nuvarande och äldre kontrollpunktsfiler separat. Verifiera den återställda databasens integritet, främmande nycklar och migreringstillstånd.
3. Om det inte finns en kompatibel kontrollpunkt och du väljer att exportera de tillgängliga raderna igen, flytta kontrollpunktsfilerna utanför de aktiva sökvägarna. Kontrollera även sökvägen för `AUDIT_EXPORT_CHECKPOINT` om den är inställd. Behåll granskningsrader, SQLite-sekvenser och `export.lock`.
4. Kör manuell export med produktionstjänstens inloggningsuppgifter. Kontrollera att resultatet kan dekrypteras och att en ny kontrollpunkt i format 3 har skapats innan du startar om timrarna.

Endast rader som finns i den återställda databasen exporteras på nytt. Identifiera dubbletter genom att kombinera `export_database_id`, `export_sequence` och `export_token`. Datum och tid räcker inte för att identifiera en rad.

## Signeringsnycklar för biljetter {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Använd standardmappen ticket-keys utan TICKET_SIGNING_KEY_FILE. Rotera nyckeln i serverinställningarna. `sudo n624-latex server ticket-keys status --format text`
