---
slug: updates
category: Vlastní server
title: Aktualizace serveru a návrat k předchozí verzi
description: Použijte stabilní vydání, ověřte výsledek a zvolte postup obnovy při selhání.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Před aktualizací {#更新する前に}

| Co chcete změnit | Kde |
| --- | --- |
| Serverová aplikace | **Správa → Aktualizace** |
| Verze nebo jazyky TeX Live | **Správa → Prostředí TeX**. Viz [Změna prostředí TeX](/cs/docs/self-hosting/#tex環境の初期設定). |
| Místní balíček APT `n624-latex` | [Aktualizace balíčku APT](/cs/docs/client/#apt-版の更新) |

[≤ v1.6.9](/cs/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Vytvořte a ověřte šifrovanou zálohu](/cs/docs/backups/#手動で作成する).
2. Zvolte dobu, kdy běží málo převodních úloh.
3. Režim údržby ponechte na `normal`. Aktualizační nástroj zastaví a spustí příslušné služby a provede zkušební převod.

## Před aktualizací (v1.7.4–v1.7.8) {#update-preflight}

1. Nainstalujte [`n624-latex`](/cs/docs/client/#debian-ubuntu-の-apt-パッケージ) z podepsaného repozitáře APT. Samotná instalace balíčku server nezmění. [Příprava serveru](/cs/docs/self-hosting/#準備するもの)
2. Spusťte `sudo /usr/bin/n624-latex server update-preflight` a poté `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Místo `VERSION` uveďte požadovanou vydanou verzi.
3. Po aktivaci nástroje Updater nainstalujte stejnou verzi [`VERSION`](#正式版を適用する) aplikace. Volba **Pouze zkontrolovat a upozornit** zůstane aktivní, dokud znovu nezapnete automatickou instalaci.

Pokud spustitelný soubor Node.js a celý balíček Corepack odpovídají určeným oficiálním archivům, vstupní kontrola tyto samostatně nainstalované nástroje automaticky zaregistruje. U jiných podporovaných verzí nebo bez připojení k internetu [zaregistrujte ověřené nástroje ručně](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) a kontrolu zopakujte. Pokud vstupní kontrola nemůže použít již nainstalovanou požadovanou verzi GitHub CLI, potřebuje ke stažení přístup ke službě GitHub Releases.

## Starší verze

Po každém kroku ověřte aktivní verzi Updateru.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Uložit kopii · v1.7.2](/cs/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [postup výše](#update-preflight)

## Když se aktualizace zastaví {#更新が失敗した場合}

V podrobném protokolu zkontrolujte ID operace a fázi selhání.

- Hlášení `Release vX has no latex-renderer-server-X.tar.gz asset` na původní stránce znamená, že je nutná vstupní kontrola. Pokud jste už zkusili verzi nainstalovat, ověřte nejprve, že vyhledání aktualizací proběhne úspěšně.
- `Update preflight paused.` Pokud se kontrola pozastaví, dokončete probíhající úlohy nebo požadovanou obnovu a kontrolu zopakujte. Uvedený nástroj opravte nebo přeinstalujte z důvěryhodného balíčku a zkuste to znovu.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Zkontrolujte, zda probíhá údržba, a před zahájením aktualizace obnovte režim `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Postupujte podle [kontroly bodu obnovení po selhání](/cs/docs/backups/#更新失敗後の復旧点を確認する).

## Použití stabilního vydání {#正式版を適用する}

1. Přihlaste se jako vlastník a otevřete **Správa → Aktualizace** (`/admin/updates/`).
2. Při každé aktualizaci zadejte přesnou cílovou verzi a zvolte **Zkontrolovat aktualizace**. Těsně před instalací ji zadejte znovu a zkontrolujte v dialogu.
3. Vyberte **Stáhnout, ověřit a aktualizovat**, zadejte důvod změny a vyberte **Spustit aktualizaci**.
4. Poznamenejte si **ID operace** a zkontrolujte, že stav označuje úspěšné dokončení.
   - Je-li aplikace již aktuální, ale zbývá změnit aktualizační nástroj, podívejte se na výsledek stejné operace a podrobnosti nástroje.
   - Operace pokračuje i po zavření prohlížeče. Pokud se při restartu objeví `502`, vyčkejte na opětovné připojení rozhraní.
5. Přihlaste se v jiném prohlížeči nebo anonymním okně. Převeďte typický dokument, zkontrolujte stažení PDF a ověřte verze aplikace a aktualizačního nástroje.

## Oznámení a automatické aktualizace {#通知と自動更新}

V zásadách aktualizací lze zvolit kontrolu s oznámením (výchozí nastavení) nebo automatické použití po ověření.

- Automaticky se používají pouze stabilní vydání.
- Chcete-li vyzkoušet kandidáta na vydání v odděleném testovacím prostředí, zadejte jeho zveřejněnou značku ve tvaru `vX.Y.Z-rc.N`.

## Návrat k předchozí verzi {#前の版へ戻す}

Tato verze neumožňuje návrat samotné aplikace. Z ověřeného bodu obnovení před aktualizací obnovte databázi a celé úložiště spolu s ověřenou verzí uvedenou v manifestu bodu obnovení. [obnovy dat](/cs/docs/backups/#データを復旧する場合)

Nejvyšší hodnota `schema_migrations.version` musí odpovídat číslu posledního souboru v `deploy/migrations` dané verze (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Tyto verze podporují podepsaná bezpečnostní upozornění pro TeX. Odstraňte případná zbývající přepsání Runtime pro v1.7.2 a nechte Image Manager po nové kontrole zrušit případné pozastavení ochrany. Dokud není zveřejněn katalog upozornění, může pozastavení trvat. V takovém případě skončí po zveřejnění katalogu nebo po aktualizaci na v1.8 či novější.

Pouze při návratu k **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** zachovejte Runtime pomocí přepsání nastavení a výstup příkazu `--record-recovery-pause` uložte do záznamu o obnově.

Viz [Migrace a obnova starších verzí](/cs/docs/reference/#旧版からの移行と特殊復旧) a [specifikace aktualizačního nástroje a uchovávání dat](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
