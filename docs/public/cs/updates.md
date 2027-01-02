---
slug: updates
category: Vlastní server
title: Aktualizace serveru a návrat k předchozí verzi
description: Použijte stabilní vydání, ověřte výsledek a zvolte postup obnovy při selhání.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "5446daf62084"
translatedFrom: "e1c0e639383b"
---

## Změny oprávnění od v1.12.2 Stable {#permission-changes}

Aktualizace, opětovné připojení ani výměna klíčů nerozšiřují oprávnění stávajících připojení, klíčů API ani starších souhlasů `mcp`.

Písma můžete přidávat jen pro sebe. Stahování vyžaduje souhlas správce a vaši výslovnou volbu. Obě oprávnění jsou ve výchozím stavu vypnutá.

- Pro Remote MCP a veřejné MCP se znovu připojte, na stránce souhlasu v Rendereru zaškrtněte **Povolit stahování a registraci osobních písem** (`mcp:fonts:prepare`), potvrďte a obnovte seznam nástrojů.
- Nový klíč pro vykreslování v Local MCP — **Vyhledat a přidat moje písma** (`render:fonts:prepare`) + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`

Správci mohou zjistit čas další automatické zálohy. Při starším nastavení se nemusí zobrazit.

[Nastavení písem a požadavky](/cs/docs/server-setup/#font-status)

## Před aktualizací {#更新する前に}

| Co chcete změnit | Kde |
| --- | --- |
| Serverová aplikace | **Správa → Aktualizace softwaru** |
| Verze nebo jazyky TeX Live | **Správa → Prostředí TeX**. Viz [Změna prostředí TeX](/cs/docs/self-hosting/#tex環境の初期設定). |
| Místní balíček APT `n624-latex` | [Aktualizace balíčku APT](/cs/docs/client/#apt-版の更新) |

[Aktualizace z verze v1.6.9 nebo starší](/cs/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)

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
- Pokud se přechod na nový aktualizační program přerušil, před dalším pokusem spusťte tento příkaz pro obnovení.

  ```sh
  sudo /usr/bin/n624-latex server updater-bootstrap recover
  ```

- **`UPDATE_MAINTENANCE_ACTIVE`.** Zkontrolujte, zda probíhá údržba, a před zahájením aktualizace obnovte režim `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Postupujte podle [kontroly bodu obnovení po selhání](/cs/docs/backups/#更新失敗後の復旧点を確認する).

## Použití stabilního vydání {#正式版を適用する}

1. Přihlaste se jako vlastník a otevřete **Správa → Aktualizace softwaru** (`/admin/updates/`).
2. Vyberte **Zkontrolovat aktualizace**. Kontrola pouze hledá novější verzi. Obnovení seznamu může spustit automatickou aktualizaci.
3. Vyberte nabízenou verzi nebo přes **Zadat verzi** zadejte a ověřte přesnou verzi. Zkontrolujte cíl, uveďte důvod a zvolte **Stáhnout, ověřit a aktualizovat**.
4. Sledujte kroky a uplynulý čas, dokud stav nebude **Úspěšně dokončeno**.
   - Je-li aplikace již aktuální, ale zbývá změnit aktualizační nástroj, podívejte se na výsledek stejné operace a podrobnosti nástroje.
   - Operace pokračuje i po zavření prohlížeče. Pokud se při restartu objeví `502`, vyčkejte na opětovné připojení rozhraní. Do opětovného připojení stránka ukazuje poslední potvrzený průběh.
   - Pokud aktualizační nástroj, který operaci provádí, ještě kroky nezaznamenává, zobrazí se jen stav a protokol. Stejně se zobrazuje i průběh aktualizací a návratů prostředí TeXu ve správě.
   - Pokud odpověď nedorazila, zobrazenou operaci mohl spustit jiný vlastník nebo automatická aktualizace. Před dalším pokusem zkontrolujte aktuální verzi a protokol.
5. Přihlaste se v jiném prohlížeči nebo anonymním okně. Převeďte typický dokument, zkontrolujte stažení PDF a ověřte verze aplikace a aktualizačního nástroje.

Pokud část **Node.js, Corepack** uvádí obnovení předchozích verzí, zkontrolujte protokoly uvedených služeb na serveru v okolí zobrazeného času. Kompatibilitu aktuálního kandidáta ověřte zvlášť.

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

## Nastavení písem a požadavky {#font-updates}

Ve [správě](/admin/fonts/) vyberte zdroje a zkontrolujte sdílená písma a výsledek poslední aktualizace. Využití úložiště najdete v části [Písma](/app/fonts/).

Týdenní aktualizace se týkají pouze písem správců a vlastníků serveru. Správce povolí stahování ze zdroje. Vlastník zapne cíl a běžné týdenní aktualizace. Bezpečnost se kontroluje automaticky. Pevné verze a pozastavení po obnově zůstávají v platnosti.

Starou verzi lze odstranit až po 30 dnech bez jediného odkazu, jakmile server potvrdí také dokončení a ověření zálohy aktuální instalace.

Odebrání nečeká na dokončení přenosu. Na chyby přenosu budete nadále upozorněni.

Zkontrolujte své cíle aktualizací a historii (`admin:system:read`).

```sh
n624-latex admin system font-updates --format text
```

Zapněte jen týdenní aktualizace. Nahraďte ID, revizi a důvod. Uložení nespustí aktualizaci (`admin:system:write`).

```sh
n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes
```

## Návrat k předchozí verzi {#前の版へ戻す}

Tato verze neumožňuje návrat samotné aplikace. Z ověřeného bodu obnovení před aktualizací obnovte databázi a celé úložiště spolu s ověřenou verzí uvedenou v manifestu bodu obnovení. [obnovy dat](/cs/docs/backups/#データを復旧する場合)

Nejvyšší hodnota `schema_migrations.version` musí odpovídat číslu posledního souboru v `deploy/migrations` dané verze (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Tyto verze podporují podepsaná bezpečnostní upozornění pro TeX. Odstraňte případná zbývající přepsání Runtime pro v1.7.2 a nechte Image Manager po nové kontrole zrušit případné pozastavení ochrany. Dokud není zveřejněn katalog upozornění, může pozastavení trvat. V takovém případě skončí po zveřejnění katalogu nebo po aktualizaci na v1.8 či novější.

Pouze při návratu k **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** zachovejte Runtime pomocí přepsání nastavení a výstup příkazu `--record-recovery-pause` uložte do záznamu o obnově.

Dokud je aktivní v1.7.2, jsou pozastaveny kontroly podepsaných bezpečnostních upozornění pro TeX, ochrana při aktivaci, automatické opravy a opakování i automatická kontrola obrazů. Nepoužívejte **Zkontrolovat nejnovější verzi**, **Použít změny** ani návrat prostředí TeX k předchozí verzi. Tyto ruční operace mohou vyměnit Runtime bez kontroly podepsaných upozornění.

Ochranu obnovíte aktualizací na v1.8 nebo novější. Ve verzích v1.7.3–v1.7.8 může pozastavení trvat, dokud nebude zveřejněn katalog upozornění. Výsledek nové kontroly najdete v **Správa → Prostředí TeX**. Image Manager porovná aktivní Runtime s aktuálním podepsaným kontrolním bodem. Pokud dotčené Runtime nedokáže bezpečně nahradit, převody pokračují a zobrazí se varování. Jsou-li zapnuté automatické bezpečnostní aktualizace, pokus se zopakuje.

Při sestavování a spouštění TeX Runtime se důvěřuje účtu workeru a jeho rootless démonu Docker. Stejný démon používají i převody, takže při narušení účtu nebo démona přestávají být spolehlivé i záznamy o podepsaných opravách, které z něj Image Manager získal. Builder vlastněný správcem obrazů je plánován v [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Viz [Migrace a obnova starších verzí](/cs/docs/reference/#旧版からの移行と特殊復旧) a [specifikace aktualizačního nástroje a uchovávání dat](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
