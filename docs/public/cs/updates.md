---
slug: updates
category: Vlastní server
title: Aktualizace serveru a návrat k předchozí verzi
description: Použijte stabilní vydání, ověřte výsledek a zvolte postup obnovy při selhání.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "5454ca984849"
translatedFrom: "ca25b516d907"
---

## Změny oprávnění od v1.12.2 Stable {#permission-changes}

Dvě volitelná oprávnění platí pouze pro stažení a registraci vlastních soukromých písem. Nevztahují se na sdílená ani cizí písma. Obě jsou ve výchozím stavu vypnutá. Aktualizace, opětovné připojení ani výměna klíče je automaticky nepřidají ke stávajícím souhlasům, starším oprávněním `mcp` ani klíčům.

- Pro Remote MCP a veřejné MCP se znovu připojte, na stránce souhlasu v Rendereru zaškrtněte **Povolit stahování a registraci osobních písem** (`mcp:fonts:prepare`), potvrďte a obnovte seznam nástrojů.
- `render:fonts:prepare` — Local MCP bude stahovat a registrovat pouze soukromá písma vlastníka klíče. Bez této volby se nástroj v seznamu nezobrazí. Dokud nebude nástroj dostupný, toto oprávnění se ve webovém formuláři pro vydání klíče nezobrazí. Nástroj vyžaduje také `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Výměna klíče, aktualizace ani opětovné připojení toto oprávnění ke stávajícím klíčům nepřidá.

Bez oprávnění zůstane nástroj skrytý i po vydání. Ukládá se jen vaše volba.

Správci mohou uložit všechna nastavení externích písem jediným požadavkem na rozhraní API pro správu. Stahování a přístup běžných uživatelů jsou ve výchozím stavu vypnuté i na stávajících serverech. Předem je vybrána pouze služba Google Fonts. Uložením se nespustí stahování ani automatické aktualizace.

Aby správci serveru viděli čas příští automatické zálohy, pouze `backup request` nově smí číst čtyři vlastnosti časovače `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`). Nemůže měnit časovače, číst jiné časovače ani vypisovat úlohy. Se staršími pravidly může čas chybět.

Po spuštění ověří `latex-renderer-ingress-completion.service` obnovu HTTPS. Jedinou výjimkou pro zápis je `/etc/latex-renderer/installation-transaction`. Uživatelé nezískají další práva.

## Před aktualizací {#更新する前に}

Ve [správě](/admin/fonts/) vyberte zdroje a zkontrolujte sdílená písma a výsledek poslední aktualizace. Využití úložiště najdete v části [Písma](/app/fonts/).

Chcete-li sdílené písmo zakázat nebo odstranit, otevřete nabídku na konci řádku. Rozbalením názvu písma zjistíte, proč jsou automatické aktualizace vypnuté. Ručně přidaná písma se automaticky neaktualizují.

Soubory můžete přidat i při vypnutém stahování. Využití účtu zahrnuje rezervace. Zbývající kvóta nezaručuje volné místo na disku.

Správce povolí stahování ze zdroje. Vlastník zapne cíl a běžné týdenní aktualizace. Bezpečnost se kontroluje automaticky. Pevné verze a pozastavení po obnově zůstávají v platnosti.

Pokud byla aktualizace zrušena kvůli změně umístění úložiště, uvidíte tento důvod v historii operací.

Úspěšná aktualizace zůstane v historii. Pokud byla verze odstraněna, historie uvádí, že se k ní nelze vrátit.

Staré verze jsou chráněny, dokud neuplyne 30 dní bez odkazů. Server ověří dokončení vytvoření, kontroly a zveřejnění archivu i to, že proces zálohování dočetl písma. Stejný archiv musí projít ověřením v aktuální generaci.

Odebrání nečeká na dokončení přenosu. Na chyby přenosu budete nadále upozorněni.

I při zkrácené historii se u každého cíle může zobrazit poslední zaznamenaný důvod odkladu a čas kontroly. Aktuální stav zálohování není znám. Chybějící záznam nedokládá odklad ani bezpečnost vyřazení.

Příkaz zobrazí až 10 cílů a posledních 10 operací pro každý cíl. Pevná hodnota pro odstraňování starých verzí neuvádí, zda je odstraňování aktivní.

`n624-latex admin system font-updates --format text`

Vyberte vlastní existující cíl. Příklad zapne cíl a běžné týdenní aktualizace a vypne bezpečnostní aktualizace. Všechny tři možnosti jsou ve výchozím stavu vypnuté. Nahraďte ID, revizi a důvod. Při konfliktu údaje znovu načtěte. Uložení nespustí aktualizace. Automaticky mohou probíhat jen běžné týdenní aktualizace. K uložení potřebujete `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Co chcete změnit | Kde |
| --- | --- |
| Serverová aplikace | **Správa → Aktualizace softwaru** |
| Verze nebo jazyky TeX Live | **Správa → Prostředí TeX**. Viz [Změna prostředí TeX](/cs/docs/self-hosting/#tex環境の初期設定). |
| Místní balíček APT `n624-latex` | [Aktualizace balíčku APT](/cs/docs/client/#apt-版の更新) |

[≤ v1.6.9](/cs/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Vytvořte a ověřte šifrovanou zálohu](/cs/docs/backups/#手動で作成する).
2. Zvolte dobu, kdy běží málo převodních úloh.
3. Režim údržby ponechte na `normal`. Aktualizační nástroj zastaví a spustí příslušné služby a provede zkušební převod.

## Před aktualizací (v1.7.4–v1.7.8) {#update-preflight}

1. Nainstalujte [`n624-latex`](/cs/docs/client/#debian-ubuntu-の-apt-パッケージ) z podepsaného repozitáře APT. Samotná instalace balíčku server nezmění. [Příprava serveru](/cs/docs/self-hosting/#準備するもの)
2. Spusťte `sudo /usr/bin/n624-latex server update-preflight` a poté `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Místo `VERSION` uveďte požadovanou vydanou verzi.
3. Po aktivaci nástroje Updater nainstalujte stejnou verzi [`VERSION`](#正式版を適用する) aplikace. Pokud byly automatické aktualizace zapnuté, předběžná kontrola je pozastaví až do úspěšné aktualizace aplikace i nástroje Updater. Uložením zásad nebo ručním návratem k předchozí verzi automatické obnovení zrušíte.

Pokud spustitelný soubor Node.js a celý balíček Corepack odpovídají určeným oficiálním archivům, vstupní kontrola tyto samostatně nainstalované nástroje automaticky zaregistruje. U jiných podporovaných verzí nebo bez připojení k internetu [zaregistrujte ověřené nástroje ručně](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) a kontrolu zopakujte. Pokud vstupní kontrola nemůže použít již nainstalovanou požadovanou verzi GitHub CLI, potřebuje ke stažení přístup ke službě GitHub Releases.

## Starší verze {#旧版からの更新}

Po každém kroku ověřte aktivní verzi Updateru.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Uložit kopii, v1.7.2](/cs/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [postup výše](#update-preflight)

## Když se aktualizace zastaví {#更新が失敗した場合}

Stránka zobrazí **Neúspěšný krok** nebo **Poslední potvrzený krok**, příčinu, aktuální verzi a další možný postup. ID operace, technickou chybu a protokol najdete a zkopírujete v části **Podrobný protokol**.

- Hlášení `Release vX has no latex-renderer-server-X.tar.gz asset` na původní stránce znamená, že je nutná vstupní kontrola. Pokud jste už zkusili verzi nainstalovat, ověřte nejprve, že vyhledání aktualizací proběhne úspěšně.
- `Update preflight paused.` Pokud se kontrola pozastaví, dokončete probíhající úlohy nebo požadovanou obnovu a kontrolu zopakujte. Uvedený nástroj opravte nebo přeinstalujte z důvěryhodného balíčku a zkuste to znovu.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Zkontrolujte, zda probíhá údržba, a před zahájením aktualizace obnovte režim `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Postupujte podle [kontroly bodu obnovení po selhání](/cs/docs/backups/#更新失敗後の復旧点を確認する).

## Použití stabilního vydání {#正式版を適用する}

1. Přihlaste se jako vlastník a otevřete **Správa → Aktualizace softwaru** (`/admin/updates/`).
2. Vyberte **Zkontrolovat aktualizace**. Kontrola pouze hledá novější verzi. Obnovení seznamu může spustit automatickou aktualizaci.
3. Vyberte nabízenou verzi nebo přes **Zadat verzi** zadejte a ověřte přesnou verzi. Zkontrolujte cíl, uveďte důvod a zvolte **Stáhnout, ověřit a aktualizovat**.
4. Sledujte kroky a uplynulý čas, dokud stav nebude **Úspěšně dokončeno**. ID operace je vedle uplynulého času.
   - Je-li aplikace již aktuální, ale zbývá změnit aktualizační nástroj, podívejte se na výsledek stejné operace a podrobnosti nástroje.
   - Operace pokračuje i po zavření prohlížeče. Pokud se při restartu objeví `502`, vyčkejte na opětovné připojení rozhraní. Do opětovného připojení stránka ukazuje poslední potvrzený průběh.
   - Pokud aktualizační nástroj, který operaci provádí, ještě kroky nezaznamenává, zobrazí se jen stav a protokol. Stejně se zobrazuje i průběh aktualizací a návratů prostředí TeXu ve správě.
   - Pokud odpověď nedorazila, zobrazenou operaci mohl spustit jiný vlastník nebo automatická aktualizace. Před dalším pokusem zkontrolujte aktuální verzi a protokol.
5. Přihlaste se v jiném prohlížeči nebo anonymním okně. Převeďte typický dokument, zkontrolujte stažení PDF a ověřte verze aplikace a aktualizačního nástroje.

Příkaz `n624-latex admin update status --json` zobrazí v `toolchain.node` verzi Node.js, kterou používá běžící Updater, a podporované hlavní verze. `toolchain.corepack` obsahuje nainstalovanou verzi Corepack, nebo `null`, pokud ji nelze zjistit.

### Samostatné reverzní proxy při aktualizaci z v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Updater aplikace ponechává nainstalovaná pravidla proxy beze změny. Aktualizované Renderer API předává samostatné bráně požadavky na prostředí, porovnání PDF a jednorázové stažení Source, které proxy z v1.7.2 stále posílají na port 3100. Pro každou klientskou adresu je na této cestě povoleno 120 požadavků za minutu s nárazem 20, poté následuje HTTP `429`.

S pravidly proxy až do verze v1.10.x včetně předává Renderer API také požadavky na písma. Při nahrávání zachovejte `Content-Length`.

Pokud přehled nebo obrazovka systému ve webové správě, `n624-latex admin system status` nebo stav systému v Admin API hlásí **konfigurace reverzního proxy je zastaralá**, pravidla obnovte. Spravuje-li přístup průvodce nastavením, včetně Akebi LAN HTTPS, spusťte znovu `sudo /usr/bin/n624-latex server setup --web --ingress` a použijte zkontrolovaná nastavení.

Pokud spravujete Nginx, Caddy nebo Apache sami, převezměte odpovídající pravidla z příkladu v `deploy/reverse-proxy/` nové verze, ověřte konfiguraci a proxy znovu načtěte. Nová pravidla posílají `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` a `/api/v1/sources/downloads/*` přímo na `127.0.0.1:3105`. Zachovejte název hostitele, nastavení TLS a řízení přístupu.

## Oznámení a automatické aktualizace {#通知と自動更新}

V zásadách aktualizací lze zvolit kontrolu s oznámením (výchozí nastavení) nebo automatické použití po ověření.

- Automaticky se používají pouze stabilní vydání.
- Po spuštění automatické aktualizace čeká její služba systemd na dokončení. Úspěch hlásí po přepnutí aplikace i Updateru, chybu tehdy, když se aktualizace zastaví nebo selže.
- Chcete-li vyzkoušet kandidáta na vydání v odděleném testovacím prostředí, zadejte jeho zveřejněnou značku ve tvaru `vX.Y.Z-rc.N`.

## Návrat k předchozí verzi {#前の版へ戻す}

Tato verze neumožňuje návrat samotné aplikace. Z ověřeného bodu obnovení před aktualizací obnovte databázi a celé úložiště spolu s ověřenou verzí uvedenou v manifestu bodu obnovení. [obnovy dat](/cs/docs/backups/#データを復旧する場合)

Nejvyšší hodnota `schema_migrations.version` musí odpovídat číslu posledního souboru v `deploy/migrations` dané verze (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Tyto verze podporují podepsaná bezpečnostní upozornění pro TeX. Odstraňte případná zbývající přepsání Runtime pro v1.7.2 a nechte Image Manager po nové kontrole zrušit případné pozastavení ochrany. Dokud není zveřejněn katalog upozornění, může pozastavení trvat. V takovém případě skončí po zveřejnění katalogu nebo po aktualizaci na v1.8 či novější.

Pouze při návratu k **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** zachovejte Runtime pomocí přepsání nastavení a výstup příkazu `--record-recovery-pause` uložte do záznamu o obnově.

Dokud je aktivní v1.7.2, jsou pozastaveny kontroly podepsaných bezpečnostních upozornění pro TeX, ochrana při aktivaci, automatické opravy a opakování i automatická kontrola obrazů. Nepoužívejte **Zkontrolovat nejnovější verzi**, **Použít změny** ani návrat prostředí TeX k předchozí verzi. Tyto ruční operace mohou vyměnit Runtime bez kontroly podepsaných upozornění.

Ochranu obnovíte aktualizací na v1.8 nebo novější. Ve verzích v1.7.3–v1.7.8 může pozastavení trvat, dokud nebude zveřejněn katalog upozornění. Výsledek nové kontroly najdete v **Správa → Prostředí TeX**. Image Manager porovná aktivní Runtime s aktuálním podepsaným kontrolním bodem. Pokud dotčené Runtime nedokáže bezpečně nahradit, převody pokračují a zobrazí se varování. Jsou-li zapnuté automatické bezpečnostní aktualizace, pokus se zopakuje.

Při sestavování a spouštění TeX Runtime se důvěřuje účtu workeru a jeho rootless démonu Docker. Stejný démon používají i převody, takže při narušení účtu nebo démona přestávají být spolehlivé i záznamy o podepsaných opravách, které z něj Image Manager získal. Builder vlastněný správcem obrazů je plánován v [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Viz [Migrace a obnova starších verzí](/cs/docs/reference/#旧版からの移行と特殊復旧) a [specifikace aktualizačního nástroje a uchovávání dat](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
