---
slug: updates
category: Egen server
title: Uppdatera servern eller återgå till föregående version
description: Installera en stabil version, verifiera resultatet och välj en återställningsmetod vid fel.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "9a494ce4a9dd"
translatedFrom: "5a02f5715f50"
---

## Ändrade behörigheter sedan v1.12.2 Stable {#permission-changes}

Två valfria behörigheter gäller bara hämtning och registrering av dina egna privata teckensnitt. Delade teckensnitt och andras teckensnitt ingår inte. Båda är avstängda som standard. Uppdateringar, återanslutning och nyckelbyten lägger inte automatiskt till dem i befintliga samtycken, äldre `mcp`-behörigheter eller nycklar.

- För Remote MCP och offentlig MCP ansluter du igen, markerar **Tillåt hämtning och registrering av personliga typsnitt** (`mcp:fonts:prepare`) på Renderers samtyckessida, godkänner och uppdaterar verktygslistan.
- `render:fonts:prepare` — Local MCP får bara hämta och registrera nyckelägarens privata teckensnitt. Utan detta val visas inte verktyget i listan. Tills verktyget blir tillgängligt visas inte den här behörigheten i webbformuläret för att utfärda nycklar. Även `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` krävs. Befintliga nycklar får inte behörigheten vid nyckelbyte, uppdatering eller återanslutning.

Utan behörigheten förblir verktyget dolt även efter lanseringen. Bara ditt val sparas.

Administratörer kan spara alla inställningar för externa teckensnitt med en enda begäran till administrations-API:t. Hämtning och åtkomst för vanliga användare är avstängda som standard även på befintliga servrar. Endast Google Fonts är förvalt. Inga hämtningar eller automatiska uppdateringar startar när du sparar.

För serveradministratörer får bara `backup request` läsåtkomst till fyra egenskaper för `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) för att visa tiden för nästa automatiska säkerhetskopiering. Den kan inte ändra tidtagare, läsa andra tidtagare eller lista jobb. Med äldre regler kan tiden saknas.

Efter start kontrollerar `latex-renderer-ingress-completion.service` HTTPS-återställningen. Det enda undantaget för skrivåtkomst är `/etc/latex-renderer/installation-transaction`. Användarna får inga nya behörigheter.

## Före uppdateringen {#更新する前に}

Välj källor och kontrollera delade typsnitt och resultatet av den senaste uppdateringen i [Administration](/admin/fonts/). Se din lagringsanvändning under [Typsnitt](/app/fonts/).

Öppna menyn i slutet av raden för att inaktivera eller ta bort ett delat typsnitt. Fäll ut namnet för att se varför automatiska uppdateringar är avstängda. Manuellt tillagda typsnitt uppdateras inte automatiskt.

Du kan lägga till filer även när hämtning är avstängd. Kontots användning inkluderar reservationer. Återstående kvot garanterar inte ledigt diskutrymme.

En administratör tillåter hämtning från källan. Ägaren aktiverar målet och vanliga veckovisa uppdateringar. Säkerheten kontrolleras automatiskt. Låsta versioner och pauser efter återställning behålls.

Om en uppdatering avbröts för att lagringsplatsen ändrades visas orsaken i historiken.

En lyckad uppdatering finns kvar i historiken. Om versionen har tagits bort visar historiken att det inte går att gå tillbaka till den.

Äldre versioner skyddas tills det har gått 30 dagar utan referenser. Servern kontrollerar att arkivet har skapats, granskats och publicerats och att säkerhetskopieringen har läst klart teckensnitten. Samma arkiv måste ha verifierats i den aktuella generationen.

Borttagningen väntar inte på att uppladdningen ska slutföras. Du får fortfarande en avisering om uppladdningen misslyckas.

Även med förkortad historik kan varje mål visa den senast registrerade orsaken till uppskov och kontrolltiden. Aktuell status för säkerhetskopiering är okänd. En saknad post visar varken att borttagningen sköts upp eller att den är säker.

Kommandot visar upp till 10 mål och de senaste 10 åtgärderna per mål. Det fasta värdet för borttagning av gamla versioner visar inte om borttagningen är aktiv.

`n624-latex admin system font-updates --format text`

Välj ett befintligt mål som du äger. Exemplet aktiverar målet och vanliga veckovisa uppdateringar och stänger av säkerhetsuppdateringar. Alla tre är avstängda som standard. Byt ut id, revision och orsak. Kontrollera igen vid konflikt. Inga uppdateringar startar när du sparar. Endast vanliga veckovisa uppdateringar kan köras automatiskt. För att spara krävs `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Vad vill du ändra? | Var? |
| --- | --- |
| Serverapplikationen | **Administration → Programuppdateringar** |
| Version eller språk i TeX Live | **Administration → TeX-miljö**. Se [Byt TeX-miljö](/sv/docs/self-hosting/#tex環境の初期設定). |
| Lokalt APT-paket `n624-latex` | [Uppdatera APT-paketet](/sv/docs/client/#apt-版の更新) |

[≤ v1.6.9](/sv/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Skapa och verifiera en krypterad säkerhetskopia](/sv/docs/backups/#手動で作成する).
2. Välj en tid då få konverteringsjobb pågår.
3. Lämna underhållsläget på `normal`. Uppdateraren stoppar och startar de tjänster som behövs och kör en testkonvertering.

## Före uppgraderingen (v1.7.4–v1.7.8) {#update-preflight}

1. Installera [`n624-latex`](/sv/docs/client/#debian-ubuntu-の-apt-パッケージ) från det signerade APT-arkivet. Att enbart installera paketet ändrar inget på servern. [Förbered servern](/sv/docs/self-hosting/#準備するもの)
2. Kör `sudo /usr/bin/n624-latex server update-preflight` och sedan `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Ersätt `VERSION` med den publicerade version du vill installera.
3. När Updater är aktiv installerar du samma [`VERSION`](#正式版を適用する) av programmet. Förkontrollen pausar tidigare aktiverade automatiska uppdateringar tills både programmet och Updater har uppdaterats. Om du sparar policyn eller återställer manuellt avbryts den automatiska återgången.

Förhandskontrollen registrerar separat installerade verktyg automatiskt om den körbara Node.js-filen och hela Corepack-paketet stämmer överens med de angivna officiella arkiven. Om du använder andra versioner som stöds eller om servern är offline ska du [registrera de verifierade verktygen manuellt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) och köra kontrollen igen. Om förhandskontrollen inte kan återanvända den version av GitHub CLI som krävs behöver servern åtkomst till GitHub Releases för att hämta den.

## Äldre versioner {#旧版からの更新}

Kontrollera aktiv Updater-version efter varje steg.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Spara en kopia, v1.7.2](/sv/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [stegen ovan](#update-preflight)

## Om uppdateringen stannar {#更新が失敗した場合}

Sidan visar **Misslyckat steg** eller **Senast bekräftade steg**, orsaken, den aktuella versionen och vad du kan göra härnäst. Under **Detaljerad logg** kan du se och kopiera åtgärds-ID, tekniskt fel och logg.

- Visas `Release vX has no latex-renderer-server-X.tar.gz asset` på den gamla sidan behövs förkontrollen. Om du försökte installera versionen ska du först se till att sökningen efter uppdateringar lyckas.
- `Update preflight paused.` Om kontrollen avbryts slutför du pågående arbete eller den återställning som krävs och kör kontrollen igen. Reparera eller installera om det angivna verktyget från ett betrott paket innan du försöker igen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontrollera om underhåll pågår och återgå till läge `normal` innan du startar uppdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Följ [Granska återställningspunkten efter ett fel](/sv/docs/backups/#更新失敗後の復旧点を確認する).

## Installera en stabil version {#正式版を適用する}

1. Logga in som ägare och öppna **Administration → Programuppdateringar** (`/admin/updates/`).
2. Välj **Sök efter uppdateringar**. Kontrollen söker bara efter en nyare version. En uppdatering av listan kan starta en automatisk uppdatering.
3. Välj den föreslagna versionen eller ange och kontrollera exakt version med **Ange version**. Kontrollera målversionen, ange ett skäl och välj **Hämta, verifiera och uppdatera**.
4. Följ stegen och den förflutna tiden tills statusen är **Slutfört**. Åtgärdens ID visas bredvid tiden som har gått.
   - Är applikationen redan uppdaterad men uppdateraren behöver ändras, kontrollera resultatet för samma åtgärd och informationen om uppdateraren.
   - Åtgärden fortsätter om du stänger webbläsaren. Om `502` visas under en omstart, vänta tills gränssnittet återansluter. Till dess visar sidan det senast bekräftade förloppet.
   - Om uppdateraren som utför åtgärden ännu inte registrerar steg visas bara status och logg. Uppdateringar och återställningar av TeX-miljön i administrationen visar förloppet på samma sätt.
   - Om svaret försvann kan en annan ägare eller den automatiska uppdateringen ha startat åtgärden som visas. Kontrollera aktuell version och loggen innan du försöker igen.
5. Logga in i en annan webbläsare eller ett privat fönster. Konvertera ett representativt dokument, kontrollera PDF-nedladdningen och verifiera applikationens och uppdaterarens versioner.

Kör `n624-latex admin update status --json` för att i `toolchain.node` se vilken Node.js-version den aktiva Updater använder och vilka huvudversioner som stöds. `toolchain.corepack` visar den installerade Corepack-versionen, eller `null` om den inte kan fastställas.

### Fristående omvända proxyer vid uppdatering från v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Programmets Updater lämnar installerade proxyregler orörda. Den uppdaterade Renderer API vidarebefordrar förfrågningar om miljö, PDF-jämförelse och enstaka Source-nedladdning, som proxyer från v1.7.2 fortfarande skickar till port 3100, till den fristående gatewayen. Vägen tillåter 120 förfrågningar per minut med en skur på 20 per klientadress och svarar därefter med HTTP `429`.

Med proxyregler till och med v1.10.x vidarebefordrar Renderer API även förfrågningar om teckensnitt. Behåll `Content-Length` vid uppladdning.

Om översikten eller systemsidan i webbadministrationen, `n624-latex admin system status` eller systemstatusen i Admin API meddelar att **konfigurationen för den omvända proxyn är föråldrad** ska du uppdatera reglerna. Om installationsguiden hanterar åtkomsten, även med Akebi LAN HTTPS, kör du `sudo /usr/bin/n624-latex server setup --web --ingress` igen och tillämpar de granskade inställningarna.

Om du själv hanterar Nginx, Caddy eller Apache för du in motsvarande regler från exemplet i den nya versionens `deploy/reverse-proxy/`, validerar konfigurationen och läser in proxyn på nytt. De nya reglerna skickar `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` och `/api/v1/sources/downloads/*` direkt till `127.0.0.1:3105`. Behåll värdnamn, TLS-inställningar och åtkomstkontroll.

## Aviseringar och automatiska uppdateringar {#通知と自動更新}

I uppdateringspolicyn kan du välja mellan att kontrollera och avisera (standard) eller installera automatiskt efter verifiering.

- Automatisk installation gäller bara stabila versioner.
- När en automatisk uppdatering startar väntar dess systemd-tjänst tills uppdateringen är klar. Den lyckas när både programmet och Updater har växlat och registrerar ett fel om uppdateringen stannar eller misslyckas.
- För att testa en versionskandidat i en separat testmiljö anger du den publicerade taggen i formatet `vX.Y.Z-rc.N`.

## Återgå till föregående version {#前の版へ戻す}

I den här versionen går det inte att återställa enbart programmet. Återställ databasen och hela lagringsutrymmet från den verifierade återställningspunkten före uppdateringen tillsammans med den attesterade version som anges i återställningspunktens manifest. [Återställ data](/sv/docs/backups/#データを復旧する場合)

Det högsta värdet för `schema_migrations.version` måste motsvara numret på den sista filen i versionens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Dessa versioner stöder signerade säkerhetsmeddelanden för TeX. Ta bort eventuella kvarvarande Runtime-åsidosättningar för v1.7.2 och låt Image Manager avsluta en eventuell paus efter en ny kontroll. Pausen kan fortsätta tills katalogen med säkerhetsmeddelanden har publicerats. I så fall upphör den efter publiceringen eller när du uppdaterar till v1.8 eller senare.

Bara när du återgår till **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** ska du bevara Runtime med åsidosättningar och spara utdata från `--record-recovery-pause` i återställningsloggen.

Så länge v1.7.2 är aktiv är kontrollen av signerade TeX-säkerhetsmeddelanden, skyddet vid aktivering, automatiska rättningar och nya försök samt den automatiska kontrollen av avbildningar pausade. Undvik **Sök efter senaste versionen**, **Tillämpa ändringar** och återställning av TeX-miljön. Dessa manuella åtgärder kan byta ut Runtime utan en signerad kontroll.

Skyddet återupptas när du uppdaterar till v1.8 eller senare. På v1.7.3–v1.7.8 kan pausen vara tills en katalog med meddelanden har publicerats. Resultatet av den nya kontrollen visas under **Administration → TeX-miljö**. Image Manager jämför aktiv Runtime med den aktuella signerade kontrollpunkten. Om en berörd Runtime inte kan bytas ut säkert fortsätter konverteringen och en varning visas. Automatiska säkerhetsuppdateringar försöker igen om de är aktiverade.

När TeX Runtimes byggs och körs litar systemet på worker-kontot och dess rootless Docker-demon. Konverteringen använder samma demon. Om kontot eller demonen komprometteras går det därför inte heller att lita på de bevis för signerade rättningar som Image Manager har hämtat från den. En builder som ägs av Image Manager planeras i [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Se [Migrering och återställning av tidigare versioner](/sv/docs/reference/#旧版からの移行と特殊復旧) och [specifikationen och lagringspolicyn för uppdateraren](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
