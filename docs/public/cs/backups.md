---
slug: backups
category: Vlastní server
title: Vytváření, ověřování a obnova záloh
description: Porovnejte pravidelné zálohy s body obnovení při aktualizaci, ověřte archiv a obnovte data.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "905e9652be68"
translatedFrom: "225ea26d73c0"
---

## Co se zálohuje {#何が保存されるか}

Plánované zálohy obsahují originály dlouhodobě uložených PDF a SVG. Po smazání pracovních souborů zůstanou kopie v existujících zálohách až do vypršení platnosti.

| Typ | Obsah | Použití |
| --- | --- | --- |
| **Pravidelná záloha** | Databáze SQLite a vstupní ZIP odkazované aktivními revizemi, koncepty a právě vytvářenými náhledy, soubory PDF a SVG uložené v projektech bez časového omezení | Ochrana databáze, projektů a rozpracovaných dokumentů |
| **Bod obnovení aktualizace** | SQLite bezprostředně před aktualizací, celé úložiště aplikace a údaje o předchozích verzích | Vyšetření selhání a obnova předchozího stavu |
| **Samostatná záloha konfigurace hostitele** | Soubory jako `/etc/latex-renderer/`, soukromé klíče, certifikáty TLS a stav Akebi | Obnova hostitele po poruše |

- V náhledu obnovení započítá `finalFiles` každý soubor pouze jednou.
- Po obnovení pravidelné zálohy otevřete projekt v editoru a vytvořte nový náhled. Výsledky dočasných úloh a pracovní mezipaměti nejsou součástí zálohy.
- Zabezpečte samostatně konfiguraci, certifikáty a dešifrovací klíč (identitu age). **Šifrované zálohy a klíč uložte na oddělená bezpečná místa, aby při jedné události nedošlo ke ztrátě obou.**

## Ruční vytvoření zálohy {#手動で作成する}

1. Přihlaste se jako vlastník a otevřete **[Správa → Zálohy](/admin/backups/)**.
2. Vyberte **Vytvořit zálohu** a potvrďte. V části **Nejnovější záloha** zkontrolujte čas a velikost.
3. Pokud je na serveru dešifrovací klíč, server ve výchozím nastavení automaticky ověří každou novou zálohu. Pro další ověření vyberte **Ověřit nejnovější zálohu**. Čas ověření uvádí položka **Poslední úspěšné ověření**. V části **Uložené zálohy** zkontrolujte datum vytvoření řádku se stavem **Ověřeno**.
4. V části **Příští úklid** zkontrolujte data záloh ke smazání. Před uložením limitů zkontrolujte data v částech **Zálohy ke smazání** a **Zachované zálohy**.

### Vytvoření a ověření z příkazové řádky {#コマンドで作成-検証する}

V klientovi nastavte klíč Admin API vlastníka a poté si zálohu vyžádejte.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Stránka správy a terminál zobrazují časy další zálohy, ověření a úklidu systému podle systemd. [Změny oprávnění od v1.12.2 Stable](/cs/docs/updates/#permission-changes)

Vlastníci vidí důvod na stránce záloh a v otevřených oznámeních. Chyba zůstává viditelná během čekání i vytváření další zálohy. Po úspěchu zmizí. Čas dalšího automatického spuštění se zobrazí, jen když je známý.

| Pole | Význam |
| --- | --- |
| `insufficient_space` | Nebyl dostatek volného místa. |
| `timeout` | Vypršel časový limit pro zálohování. |
| `mismatch` | Při porovnání se zjistila neshoda. |
| `key` | Nastal problém s klíčem zálohy. |
| `conflict` | Zálohování bylo v konfliktu s jinou operací. |
| `data_growth` | Během zálohování přibylo dat. |
| `other` | Zálohování selhalo z jiného důvodu. |

Pro další ověření spusťte `n624-latex admin backup verify`. Pomocí `n624-latex admin backup status` zkontrolujte název souboru a čas v `latestVerification`. Server ukládá zálohu do `BACKUP_DIRECTORY`, ve výchozím nastavení `/var/lib/latex-renderer/backups`. U starších klientů bez příkazu `backup` použijte výše uvedenou stránku správy.

V části **Kapacita a lhůty** v nastavení serveru zvolte denně v 02:15 (výchozí), každých 12 hodin v 02:15 a 14:15 nebo týdně v neděli v 02:15. Všechny časy platí v časovém pásmu serveru.

Při první instalaci může průvodce vytvořit první zálohu a podle její velikosti a volného místa navrhnout limity uchování. Čištění zapnete kontrolou a potvrzením limitů a seznamu ke smazání. Nastavení můžete také dokončit a k tomuto kroku se vrátit později. Při neinteraktivní instalaci použijte [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` zobrazí nastavený plán, navržené limity a aktuální plán místního uchování. Zadejte společně `--max-age-days`, `--max-generations` a `--max-total-bytes`, abyste si prohlédli seznam ke smazání a varování. Po kontrole použijte `backup retention set` se stejnými limity, vráceným `previewToken` v `--preview-token`, `--reason` a `--yes`. Po upgradu čekají na toto potvrzení i dosavadní zásady. Potvrzení provede čištění ihned a zapne je po každé úspěšné záloze. Nejnovější archiv a nejnovější archiv s ověřenou obnovou jsou chráněné. Odeslané kopie se řídí vlastními zásadami uchování.

Chcete-li ponechat volné místo pro jiné úlohy, otevřete v nastavení serveru **Kapacita a lhůty** → **Pokročilé nastavení** a zadejte v bajtech rezervu pro pracovní oblast a cíl záloh. Obě mají výchozí hodnotu `0` a přičítají se k odhadovanému místu pro zálohu. Pokud jsou obě umístění na stejném souborovém systému, kontrola sečte oba odhady a použije větší rezervu. Nastavení platí od příští zálohy. Odpovídající volby `sudo n624-latex server config` najdete v [přehledu konfigurace serveru](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Ověření na jiném hostiteli {#別のホストで検証する}

1. Zkopírujte archiv `.tar.age` na ověřovací hostitel s Linuxem. Připravte GNU `tar`, `age`, podporovaný Node.js (24 nebo 26) s `node:sqlite` a dešifrovací klíč. Pro dlouhodobé uchování uložte archiv a klíč odděleně.
2. [Stáhněte, ověřte a rozbalte distribuci serveru](/cs/docs/self-hosting/#v1-6-9をダウンロードして検証) ve verzi použité k vytvoření zálohy. Přizpůsobte `asset=` hodnotě `version=`. Uveďte ji v prvním `version=`, nastavte `release_dir` na rozbalenou složku a spusťte skript z distribuce.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Zpráva `restore_test.completed` označuje dokončené ověření. Test kontroluje konzistenci SQLite a vstupních ZIP rozbalených v dočasném prostoru. U novějších záloh určují verzi, která zálohu vytvořila, hodnoty `application.version` a `application.commit`. U starších záloh s `application: null` zjistěte tehdy používanou verzi ze svých záznamů. Zálohu mimo server můžete ověřit také jejím stažením z úložiště.

- `projectFinalArtifactCount` — soubory PDF a SVG uložené v projektech bez časového omezení

## v1.7.2 Uložit kopii {#save-172}

Po první aktualizaci na v1.7.3 zkopírujte ověřený bod obnovy v1.7.2 mimo automatickou správu ještě před dalším krokem. Standardně se uchovávají dva body. `POINT_ID` nahraďte ID pro `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Kontrola bodu obnovení po selhání {#更新失敗後の復旧点を確認する}

Pokud se po selhání aktualizace zobrazí `RECOVERY_REVIEW_REQUIRED`, zkontrolujte stav bodu obnovení s oprávněním správce.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Kontrola stavu ve starších verzích
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Před vstupní kontrolou)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Porovnejte ID bodu (`POINT_ID`), verze aplikace a aktualizačního nástroje, schéma databáze a stav služeb. Potřebujete-li obnovit data, nejprve uchovejte archiv a současná nastavení na jiném místě.
2. `acknowledge` spusťte až po prověření situace a potvrzení, že obnova dat není potřeba a ochranu bodu lze zrušit.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Před vstupní kontrolou)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` dokončí kontrolu a při splnění podmínek obnoví provoz služeb. Při obnově dat nechte bod chráněný a pokračujte následujícím postupem.

## Obnova dat {#データを復旧する場合}

**Obnovit zálohu**

`sudo n624-latex server setup --cui`

Použijte pouze místní archiv z důvěryhodného umístění. Dešifrování pomocí `age` ani kontrola integrity neprokazují, kdo archiv vytvořil.

Nahradí databázi, účty, úlohy a vstupy. Pozdější změny a soubory mimo zálohu se ztratí. Na serveru zadejte název místní zálohy ze stejné verze. Zkontrolujte `lostOrChanged` a místo `ID` zadejte hodnotu `approval`. Po přerušení spusťte `recover`. Před odemčením zkontrolujte přístup.

`server restore` nahradí `storage/fonts/` ověřenými registrovanými písmy ze stejné zálohy jako databázi. U starší zálohy bez písem se v náhledu zobrazí `restoreFonts: false` a současná písma zůstanou zachována.

Pokud výsledek obnovy obsahuje `fontsourcePaused: true`, mohou chybět záznamy o první kontrole. Pozastaví se pouze stahování a aktualizace z Fontsource. Obnovená písma a dokumenty můžete dál používat.

Záznamy vytvořené po záloze mohou chybět. Pokud se pro určitou verzi souboru nedochoval záznam, příští stažení, které projde kontrolou, se počítá jako první. Všechny dochované otisky se stále musí shodovat.

Ve správě otevřete [Písma](/admin/fonts/) a zkontrolujte uložené soubory nebo spusťte `n624-latex admin system preview-fontsource`. Po úspěšné kontrole akci jednou potvrďte ve stejném rozhraní. Na příkazovém řádku použijte `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` s vráceným tokenem. Neshoda brání potvrzení.

`BACKUP_INPUT_UNAVAILABLE` — Úloha byla zrušena, protože záloha neobsahovala její vstup.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Změny provedené po záloze budou ztraceny. Tato verze neumožňuje návrat samotné aplikace. Než obnovíte data v produkci, vyzkoušejte postup na testovacím hostiteli.

1. **Určete cílový stav a uchovejte současný.** Najděte zálohu a verzi aplikace kompatibilní s jejím schématem. Před zásahem v produkci uložte současnou databázi, úložiště a konfiguraci zvlášť.
2. **Zastavte služby.** Pod společným zámkem správy zastavte všechny služby a časovače zapisující do databáze nebo úložiště, abyste vyloučili souběh s aktualizací či čištěním.
3. **Rozbalte a ověřte.** Dešifrujte a rozbalte archiv do prázdné neveřejné složky a zkontrolujte integritu. U bodu aktualizace porovnejte také `summary.json` spravovaný rootem s vnitřním manifestem.
4. **Obnovte data ze stejného okamžiku.** SQLite a úložiště vstupů i výsledků musí odpovídat **stejnému bodu obnovení**. U pravidelné zálohy umístěte každý ZIP na ověřené místo `storage_key` uvedené v obnovené databázi. Použijte odpovídající verze, konfigurační soubory, vlastníky a oprávnění. Každý soubor z `projectFinalArtifacts` obnovte na ověřenou cestu `storagePath` od kořenového adresáře úložiště.
5. **Obnovte registrovaná písma.** Každé písmo z `manifest.fonts` obnovte na ověřenou cestu `storagePath` vzhledem ke kořeni úložiště. Nastavte stejného vlastníka a oprávnění jako u ostatních souborů v úložišti. U starších záloh bez písem ponechte `storage/fonts/` beze změny.
6. **Spusťte a ověřte.** Zkontrolujte přihlášení, převod uloženého projektu, stažení výsledků a vytvoření nové zálohy. Pokud se kvůli neshodě pozice zastaví export auditu, pokračujte podle [obnovy auditních protokolů](/cs/docs/reference/#監査ログの復旧).

Viz [Formát a ověření provozních záloh](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) a [návrh bodů obnovení aktualizace](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Klíče pro podepisování tiketů {#ticket-keys}

Obnova zachová klíče cílového serveru a pozdější konec blokace z obou databází.
