---
slug: server-setup
category: Egen server
title: Guiden för serverkonfiguration
description: Ställ in autentisering, HTTPS och körningsgränser på en förberedd server via webbläsaren eller terminalen.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "893d69f9c2f8"
translatedFrom: "8f4209d9a7de"
---

## Välj metod {#どの手順を使うか}

För en ny installation, [förbered servern](/sv/docs/self-hosting/#準備するもの) och öppna guiden i en **webbläsare**. På en befintlig installation kan samma guide ändra inloggning och körningsgränser.

- Kör `sudo /usr/bin/n624-latex server setup --plan` på servern för att kontrollera nödvändiga paket och ledigt utrymme. Åtgärda bristerna som visas och kör kontrollen på nytt.
- Den första konfigurationen har fem steg. Kontrollera sedan status i översikten och tillämpa en grupp inställningar i taget. Använd `--ingress` för att öppna nätverk och HTTPS direkt. Automatiska kontroller förlänger inte sessionen. Den stängs efter 10 minuters inaktivitet eller totalt 30 minuter.
- Om Docker rapporterar saknade kärnmoduler på en minimal värd, följ anvisningarna och försök igen. Om till exempel `nf_tables` krävs behöver en administratör köra `sudo modprobe nf_tables`.

## Öppna i en webbläsare {#ブラウザで開く}

Anslut via SSH med driftsättningskontot utan root-behörighet och kör följande. **Håll terminalen öppen tills konfigurationen är klar.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Vid den första installationen, granska förberedelserna och skriv `PREPARE` för att fortsätta. Vänta tills den signerade versionen hämtats, tjänsterna förberetts och den första TeX-miljön skapats och verifierats.
2. Leta upp engångsadressen i terminalen. Den är giltig i **5 minuter**.
3. Öppna den på servern eller använd **portvidarebefordran via SSH** för att nå samma port från din dator. Om porten är `41234`, kör följande i en annan lokal terminal och öppna adressen från guiden i webbläsaren.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Dela inte konfigurationsadressen och exponera inte porten på internet eller via en omvänd proxy.

## Granska och tillämpa inställningarna {#プレビューから適用まで}

1. **Välj åtkomstväg och inloggningsmetod.** Ställ in HTTPS och den första ägaren vid nyinstallation. Ange lösenord och OIDC-klienthemligheter i fälten med dold inmatning.
2. **Granska förhandsvisningen.** Kontrollera den publika adressen och åtkomstvägen. Vid byte av metod, förbered ägarens identitet för den nya metoden medan du fortfarande kan logga in.
3. **Tillämpa ändringarna.** Vänta tills tjänsterna har startats eller startats om.
4. **Logga in och skapa en PDF.** Använd ett annat webbläsarfönster för att [verifiera installationen](/sv/docs/self-hosting/#導入完了の確認).

Om du aktiverar både lösenord och OIDC vid nyinstallation, registrera först ägaren med lösenord och lägg sedan till OIDC-värdena `issuer` och `subject` på kontot. Bland körningsgränserna anger starttröskeln hur mycket RAM som måste vara ledigt innan jobbet startar. Körningsgränsen anger hur mycket RAM containern får använda.

På som standard för Access och av för OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Endast verifierad identitet länkas vid godkännande. Begäran kräver samma ursprung och skapar ingen session.

Kontrollera resultatet av åtgärden om guiden varnar för att det inte gick att skriva till granskningsloggen. Skrivfelet återställer inte ändringar som redan har genomförts.

På en befintlig fristående server öppnar du **Uppdatera HTTPS-konfigurationen som guiden hanterar** i webbläsarens översikt eller terminalmenyn. När hanteringen av den separata Nginx-konfigurationen har verifierats kan du stänga av och återaktivera uppdateringar. En äldre fil utan hanteringspost kräver en exakt matchning och en engångsbekräftelse av administratören. Bekräfta inte om du hanterar filen själv. Valet gäller framtida uppdateringar. Den aktiva Nginx-konfigurationen ändras inte.

[Admin Web](/admin/system/) — **Hantering av HTTPS-inställningar**

`n624-latex admin system status --json` visar status för HTTPS-hanteringen. Om uppdateringstjänsten inte kan verifiera aktuell status visas `unavailable`. Enbart `managed` tillåter inte automatiska uppdateringar. Fortsätt att hantera din egen proxy separat.

- Kontrollera policyn på servern — `sudo n624-latex server config ingress-policy status --format text`
- Kontrollera efter avbruten konfiguration — `sudo n624-latex server config status`
- Endast om konfigurationen kräver återställning — `sudo n624-latex server config recover`

Om en omladdning väntar eller uppgifterna inte stämmer överens ska du avbryta och spara dem för lokal granskning.

## Granska en avbruten ändring {#中断した変更を確認する}

- Om anslutningen bryts när inställningar redan börjat tillämpas, kontrollera först resultatet för samma åtgärd.
- Om guidens process avslutats, starta den för samma mål igen och välj **Recover** på webben eller **`RECOVER`** i terminalen. Om ägaren redan registrerats använder guiden den posten och fortsätter till bekräftelsen. Den här konfigurationsåterställningen återläser ingen tidigare databaskopia.
- Återställningsfiler kan innehålla TLS- eller OIDC-hemligheter. Undvik manuell redigering. Ange bara visad felkod och fas om du ber om hjälp.

## Öppna i en terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Öppna en kategori och välj de inställningar du vill ändra. Tryck på Retur för att behålla ett värde. Gå tillbaka till menyn för att granska ändringarna. Automatiskt HTTPS i det lokala nätet finns i kategorin för nätverk och HTTPS.

Första installationen visar krav och ledigt utrymme. Du kan registrera agenten eller hoppa över steget. Kontrollera status och återställning efter uppdateringar på en installerad server, hantera agenten eller välj lokal återställning. Kontrollera målet innan du skriver `APPLY`. Om alla externa nycklar återkallas slutar även renderingsnycklarna fungera. Välj `tex` → `history` i `n624-latex admin` för orsaker och resultat.

I terminalen kan du utelämna `--approval` för `config apply`, ändringar av HTTPS-reläet och byte eller borttagning av biljettnycklar. Granska planen och skriv `y` för att tillämpa den. Ange säkerhetskopians exakta namn för `restore apply`.

Om återställningen avbryts väljer du `RECOVER` i återställningsmenyn och skriver `RECOVER` för att bekräfta, även om listan inte kan läsas in.

### Icke-interaktiv konfiguration {#non-interactive-server-settings}

Använd kommandona vid första installationen med egen HTTPS eller Cloudflare och för att ändra autentisering, publicering, gränser och inaktivitet. Kontrollera schemat och granska ändringar och konsekvenser. Spara det återgivna ID:t i `approval` och upprepa samma ändring.

Utelämna `--reason` vid [första konfigurationen](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`). Exemplet ändrar kögränsen på en befintlig server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Standardformatet är JSON. Använd `--format text` för tabeller. Returkoderna är 0 för framgång, 2 för ogiltiga indata eller godkännande, 3 för autentisering eller behörighet, 4 vid fel och 5 när återställning krävs. Efter ett avbrott, kontrollera `server config status` och använd vid behov `server config recover`. Förbered ägaren med `server auth prepare-owner` före metodbytet. Ange hemligheter via standardindata eller privata filer. [Första installationen, privata indata och JSON-format](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interaktiv återställning av inloggning {#interactive-auth-recovery}

Kontrollera OIDC med `server auth oidc status`. Använd `server auth oidc confirm --owner-id ID` i terminalen för att bekräfta en ny inloggning av ägaren eller `server auth oidc discard` för att ta bort den tidigare lokala kopian. Spärra en läckt hemlighet omedelbart hos leverantören. Ta bort den sparade lokala kopian.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Använd en privat rootterminal utan inspelning. För OIDC ska du först stänga av loggning av innehåll, frågeparametrar, rubriker och svar på kantservrarna. Skriv `POLICY` för den tidigare inloggningspolicyn eller `RETAINED` för den bekräftade tidigare OIDC-hemligheten. Inmatningen döljs. `Ctrl+C` avbryter före godkännandet.

**OIDC**  Öppna `/login/recovery/` på den betrodda offentliga webbplatsen i ett privat fönster. Kontrollera HTTPS-värd och port innan du anger engångskoden. Kontrollera leverantörens adress innan du loggar in.

### Ändra kögränsen på en server i drift {#稼働中のキュー上限を変更する}

`system config` visar varje inställnings gällande värde, källa, värdens standardvärde, enhet och tillåtna intervall. Kör till exempel dessa kommandon för att begränsa alla oavslutade jobb, både köade och pågående, till 50.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Det här kommandot tar bort åsidosättningen och återställer värdens standardvärde.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Inställningar](/admin/settings/) → **Maximal kölängd** → **Redigera**. Ta bort åsidosättningen genom att välja **Återställ värdens standardvärde**, ange en orsak och bekräfta. Att ange eller ta bort en åsidosättning kräver skrivåtkomst till Admin API. Endast en ägare kan höja en gräns.

Öppna **Användning och gränser** under Administration → Användare. Där visas använt lagringsutrymme, oavslutade jobb, gränser och var de anges. Endast ägare får höja gränser, även vid återställning. Filer och mottagna jobb finns kvar när gränsen sänks. Användare ser sina gränser under Lagring eller med `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Villkor för att starta en rendering {#start-conditions}

Innan en rendering startar kontrollerar Worker ledigt RAM, minnestryck, tryck på disk-I/O och ledigt lagringsutrymme. Så länge ett villkor inte är uppfyllt ligger nya jobb kvar i kön. De startar automatiskt när alla villkor är uppfyllda. Pågående jobb fortsätter. Kontrollerna reserverar inget minne och ändrar inte minnesgränsen för en pågående rendering.

Tryck (PSI i Linux) är den andel av de senaste 10 sekunderna då alla aktiva processer stod stilla i väntan på minne eller disk-I/O. Standardgränserna är 10 % för minne och 50 % för disk-I/O. Ange en procentsats över 0 och högst 100, eller `off` för att hoppa över kontrollen. Kontrollen av ledigt RAM gäller fortfarande.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Nyckeln för minnestryck är `renderer_memory_psi_limit_percent`. Med en hög gräns eller `off` kan arbete starta medan värden har ont om minne eller lagringen är överbelastad. Renderingen kan då göra andra tjänster långsammare eller få slut på minne. Endast en Owner kan höja en gräns eller stänga av en kontroll. På värdar utan PSI hoppas dessa kontroller över.

Schemalagda säkerhetskopieringar, schemalagda TeX-uppdateringar, automatisk rensning av avbildningar och extra rensning av utgångna filer kontrollerar också denna belastning innan de startar. En säkerhetskopiering och arbete med avbildningar undviker även att starta samtidigt. En schemalagd säkerhetskopiering väntar i högst 30 minuter. TeX-uppdateringar och rensning av avbildningar väntar i högst 24 timmar. Därefter startar de även under belastning, men en TeX-uppdatering rapporterar ett fel om det fortfarande finns för lite ledigt lagringsutrymme. Extra rensning av filer lämnas till rensningen varje timme, som alltid körs. Säkerhetsuppdateringar, återställning, programuppdateringar och uppgifter som du startar manuellt väntar inte. [Systemsidan](/admin/system/) visar väntande uppgifter och orsakerna.

### Driftstatus och mätvärden {#operating-states}

Panelen **Driftstatus** på administrationens systemsida och `health` i `n624-latex admin system status --json` visar tjänsterna, Worker, Docker, mottagningen av nya jobb och starten av renderingar var för sig.

- Vänteläge är ett normalt stopp. Nästa begäran eller jobb startar tjänsten.
- Så länge värden saknar resurser väntar renderingar och startar av sig själva när det åter finns tillräckligt. Det är inget fel och ingen tjänst behöver startas om.
- **Inte kontrollerad** betyder att det saknas aktuell information. Docker kontrolleras bara när Worker använder det.

Servern kan också lämna Prometheus-mätvärden till ett övervakningssystem. De är avstängda som standard. När de har slagits på kan bara administratörer av den här värden läsa dem via en lokal socket. De är inte tillgängliga på webbplatsen eller via API:et. Servern sparar ingen historik och skickar inget ut. När inställningen tillämpas startas Worker om.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Se [driftstatus och mätvärden (på engelska)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) för vad varje värde betyder, ett exempel för Prometheus node exporter och begränsningarna.

### Bygg med Image Manager {#runtime-builder}

Av som standard. Förbered byggaren innan du aktiverar den. Aktiv Runtime fortsätter att användas. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Behåll äldre renderingsavbilder för förhandsvisningar {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Stäng av för att spara utrymme. Om den ursprungliga avbilden saknas används den aktuella avbilden och nya förhandsvisningar kan se annorlunda ut. Sparade PDF-filer och befintliga förhandsvisningar ändras inte.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Begränsa nya jobb under en lång resursbrist {#shortage-limit}

Som standard fortsätter servern att ta emot jobb under en resursbrist och låter dem vänta. Du kan också låta den sluta ta emot nya jobb när inget jobb har kunnat starta på ett angivet antal minuter i följd. Ange 5 till 1440 minuter. Standardvärdet `0` stänger av detta.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Medan begränsningen är aktiv returnerar nya jobb, nya förhandsvisningar av utkast och nya försök `503 RESOURCE_SHORTAGE`. Mottagna jobb fortsätter att vänta, och du kan fortfarande kontrollera och avbryta jobb och hämta resultat. Begränsningen upphör när en mätning visar att arbete kan starta, när resurserna inte kan läsas eller när ingen mätning har gjorts på två minuter. Den blir aktiv igen först när hela tiden har gått på nytt. Underhållslägen är oberoende och begränsningen ändrar dem aldrig.

[Sidan System](/admin/system/) visar om begränsningen är aktiv. Bara en ägare kan ange en längre tid eller stänga av begränsningen. De 30 minuterna ovan är ett exempel och inte en uppmätt rekommendation. Följ **Väntetid** på sidan och välj en tid som är längre än de vanliga perioderna av resursbrist på din värd.

### Lagring av resultat och underlag {#render-retention-controls}

**Tillämpa lagringstiden på befintliga data** — `POST /system/retention`, `admin:jobs:write`

- **Data att ändra** — Resultat (`outputs`) / Indatafiler (`sources`)
- **Gäller för** — En användare (`--user <user-id>`) / Alla användare

I administrationen kan du hoppa över en sida utan att ändra den. Bara de tidsfrister som räknats med på den här sidan förkortas. Om uppgifterna ändras ska du granska samma sida igen och bekräfta den nya planen.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Ange timmar och långtidslagring under användargränser. Bara ägaren får förlänga historikens lagringstid, även vid återställning.

- Nästa rensning — Lagring av indatahistorik (`source_history_retention_days`), Lagring av granskningslogg (`audit_log_retention_days`).
- Nya projekt (`project_output_mode`) — Tidsbegränsad `timed`, Endast slutversion `final`, Valda konverteringar `individual`, Senaste lyckade konverteringen `latest`, Alla lyckade konverteringar `all`
- Tillåt att konverteringsresultat sparas utan tidsgräns (`allow_project_artifact_pinning`) — Ja `allow`, Nej `deny`

Om servern eller kontot inte tillåter lagring utan tidsgräns får resultaten i nya projekt en tidsgräns oavsett standardval.

Ange en användargräns inom serverns gräns med `--user`. Sätt `allow_project_artifact_pinning` till `deny` för att stoppa ny långtidslagring. Befintlig lagring påverkas inte. Endast en ägare kan häva spärren.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Öppna [Inställningar i administrationen](/admin/settings/) för att se gällande inställningar och förhandsgranska ändringar. Det går också att använda `n624-latex admin system config preview <key> [value]`. Ställ in lagring separat för fristående resultat, projektresultat och fristående underlag. Nya jobb sparar värdena när de tas emot. Lagringsinställningarna sparas också när en begäran om förhandsvisning av ett utkast tas emot. Gäller nya godkända jobb. Vid rensning av äldre poster utan sparade värden används värdens standardvärden. Se [lagring och skydd av pågående hämtningar](/sv/docs/api/#render-retention).

### Tidigare versioner och manuella installationer {#旧版-手動配置の場合}

> [!DETAILS] Kör server-setup.mjs direkt
>
> Om du förberett servern utan APT med en särskild användare, Node.js och rootlös Docker, och lagt en verifierad distribution i `/opt/latex-renderer/current`, kör `server-setup.mjs` direkt. För en ny värd, följ de [manuella anvisningarna](/sv/docs/self-hosting/#現在の提供状況).
>
> | Uppgift                                             | Startargument | Villkor                                                                                      |
> | --------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------- |
> | Ändra befintlig autentisering eller körningsgränser | `--existing`  | Registrerad ägare och fungerande tjänster                                                    |
> | Konfigurera och registrera första ägaren            | `--initial`   | Förberedd distribution och miljö, ingen driftskonfiguration eller tidigare databas           |
> | Ändra hanterad dedikerad HTTPS                      | `--ingress`   | Dedikerad standalone-HTTPS. Migrering från en delad Nginx-installation är en separat åtgärd. |
>
> - **Terminalgränssnitt**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Webbläsargränssnitt**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Se [specifikationen för guidens indata och återställning](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Signeringsnycklar för biljetter {#ticket-keys}

Rotera nyckeln i serverinställningarna. `server setup --web` / `server setup --cui`. Räkna med några minuter för att starta om API:erna. Pågående renderingar fortsätter. Ta normalt bort den gamla nyckeln efter 35 minuter. Vid en läcka ska ägaren genast återkalla den under Administration → System. Dess öppna biljetter slutar gälla.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Återställning väntar — `sudo n624-latex server config recover`

## Inställningar och krav för typsnitt {#font-status}

På en installerad server visar **Inställningar och krav för typsnitt** i terminalmenyn hur du kontrollerar uppdateringar.

**Logga in som administratör → [Typsnitt](/admin/fonts/) → Hämta externa teckensnitt**

Hämtning och åtkomst för vanliga användare är avstängda som standard även på befintliga servrar. Endast Google Fonts är förvalt. Inga hämtningar eller automatiska uppdateringar startar när du sparar. Du kan lägga till filer även när hämtning är avstängd.

Välj källor, tillåt hämtning och spara. Ge vanliga användare åtkomst separat.

En administratör tillåter hämtning från källan. Ägaren aktiverar målet och vanliga veckovisa uppdateringar. Säkerheten kontrolleras automatiskt. Låsta versioner och pauser efter återställning behålls.

Äldre versioner skyddas tills det har gått 30 dagar utan referenser. Servern kontrollerar att arkivet har skapats, granskats och publicerats och att säkerhetskopieringen har läst klart teckensnitten. Samma arkiv måste ha verifierats i den aktuella generationen.

Borttagningen väntar inte på att uppladdningen ska slutföras. Du får fortfarande en avisering om uppladdningen misslyckas.

Visa dina egna uppdateringsmål och historik med det här kommandot. Använd din egen administratörsnyckel med behörighet att läsa systeminformation `admin:system:read`. Det fasta värdet för borttagning av gamla versioner visar inte om borttagningen är aktiv.

`n624-latex admin system font-updates --format text`

## Skicka aviseringar {#notification-delivery}

Utskick är avstängda som standard. Efter installationen kan serverägaren välja händelser per mål i webbläsaren eller terminalen, spara och skicka ett test. Använd HTTPS med en HMAC-nyckel på minst 32 tecken eller SMTP. För SMTP väljer du TLS från start (oftast port 465) eller STARTTLS (oftast port 587).

Välj varje teckensnittshändelse separat. Namn på personliga teckensnitt, filer, dokument och projekt skickas inte.

Välj händelser. Lämna alla målfält tomma för att behålla målet. Om du ändrar eller stänger av målet raderas väntande meddelanden. Om du behåller målet tas bara väntande meddelanden för bortvalda händelser bort.

Testet skickas till det sparade målet. Tillämpa först ändringarna för kanalen. Kontrollera ID:t innan du bekräftar. Det ändras när du ersätter målet och visar ingen adress.

När testet ligger i kö har servern accepterat det. Kontrollera att det har kommit fram hos mottagaren. Om det är oklart om testet accepterades, kontrollera leveransstatus under aviseringar i Admin Web innan du försöker igen.

Om det sparade målet eller de valda händelserna för kanalen ändras under granskningen avbryts sparandet, inaktiveringen eller testet. Öppna inställningarna för att skicka aviseringar igen och kontrollera de aktuella värdena.

Servern meddelar när ett problem uppstår och löses och gör upp till fem försök. Ägare kan kontrollera fel och kölängd, korrigera inställningarna och skicka ett test.

**Webhook (JSON)**

| Fält | Betydelse |
| --- | --- |
| `id` | Händelse-ID |
| `kind` | Aviseringstyp |
| `state` | Status |
| `severity` | Allvarlighetsgrad |
| `time` | Tidpunkt |
| `text` | Meddelande |
| `link` | Länk till aviseringar |
| `backupFailure` | [Felorsak (valfri)](/sv/docs/backups/). Exempel — `data_growth` (Datamängden ökade under säkerhetskopieringen) |
| `nextBackupAt` | Nästa automatiska säkerhetskopiering (UTC, valfri) |

Bara `backup_failed` med status `opened` kan innehålla de två sista fälten.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
