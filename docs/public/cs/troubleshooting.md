---
slug: troubleshooting
category: Řešení potíží a zabezpečení
title: Řešení potíží
description: Najděte příčinu chyb přihlášení, instalace, převodu a stahování.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "87b7c6c2238b"
translatedFrom: "ff0af188ed88"
---

## Kde začít {#確認する順序}

1. **Zkontrolujte [stav služby](/status/)**, zda není hlášen výpadek nebo údržba.
2. **Zkontrolujte existující úlohu.** Pokud převod již začal, otevřete tutéž úlohu v **Historie** nebo v CLI spusťte `n624-latex jobs get <jobId>`.
3. **Přečtěte si diagnostiku a protokol.** Na webu otevřete diagnostiku na stránce výsledku. V CLI zkontrolujte `.render/errors.json` a podrobný protokol `.render/compile.log`. Při chybě ve vygenerovaném souboru opravte zdrojový soubor uvedený v diagnostice.

V nabídce správy otevřete [Oznámení](/admin/notifications/) a zobrazte otevřené problémy a historii. Číslo udává počet nepřečtených otevřených oznámení. Pro kontrolu použijte odkaz v oznámení. Označení za přečtené pro všechny problém neuzavře.

Oznámení o písmech vidí jen vlastníci. Dočasné chyby za posledních 24 hodin se zobrazují odděleně od potvrzených poškození. Licence a zabezpečení vyžadují posouzení. Poškození a změny kompatibility vyžadují úspěšnou opakovanou kontrolu. Po automatickém selhání je nutný úspěšný pokus nebo výslovný zásah.

Správci mohou spustit `n624-latex admin notifications list` nebo vybrat `notifications` v nabídce `n624-latex admin`. Pro historii přidejte `--all`. `n624-latex admin notifications get ID` zobrazí podrobnosti. `n624-latex admin notifications seen ID --yes` označí oznámení všem jako přečtené. Po odstranění problému se oznámení zavře. Upozornění na zálohy vidí jen vlastníci.

[Odesílání oznámení](/cs/docs/server-setup/#notification-delivery) — Server hlásí vznik i vyřešení problému a provede až pět pokusů. Vlastníci mohou zkontrolovat chyby a délku fronty, opravit nastavení a odeslat test.

## Časté potíže {#代表的な問題}

### Instalace a přihlášení {#インストール-ログイン}

- **Nelze najít `n624-latex`.**
  Otevřete nový terminál nebo okno PowerShellu. Pokud potíže trvají, zkontrolujte [PATH v Linuxu či macOS](/cs/docs/client/#linux-macos) nebo [pokyny k instalaci ve Windows](/cs/docs/windows/#インストール).
- **Nelze se přihlásit k webové aplikaci.**
  Použijte zaregistrovaný účet a metodu určenou správcem (heslo, OIDC nebo Cloudflare Access). Pokud uvázlo připojení z ChatGPT či Claude, viz [Kontrola připojení Remote MCP](/cs/docs/mcp/#chatgptなどの接続を確認する).
- **CLI vrací `401` nebo `403`.**
  Příkazem `n624-latex auth status` ověřte uložený klíč. Požádejte správce o ověření, že je aktivní a má oprávnění `render:create` a `render:read:own`. V případě potřeby [uložte klíč znovu](/cs/docs/cli/#認証). U vlastního serveru zkontrolujte také [adresu serveru (`LATEX_RENDER_BASE_URL`)](/cs/docs/cli/#接続先サーバー).

### Nahrávání a převod {#アップロード-変換}

- **V ZIP nebyl nalezen hlavní dokument.**
  Výchozím vstupem je `main.tex` v kořeni. Zkontrolujte, zda jste nezabalili nadřazenou složku, nebo zadejte relativní cestu k dokumentu. Viz [Příprava ZIP](/cs/docs/projects/#構成).
- **Soubor je odmítnut kvůli velikosti nebo příponě.**
  Odstraňte nepotřebné vygenerované a nepodporované soubory nebo nastavte `.latexrenderignore`. Zkontrolujte [podporované soubory a limity](/cs/docs/projects/#制限).
- **Převod zůstává ve frontě nebo se přerušilo spojení.**
  Server může stále pracovat. Než vytvoříte další úlohu, otevřete znovu stejnou stránku výsledku nebo zkontrolujte stejné ID úlohy.
- **Chybějí balíčky či písma nebo vypršel časový limit.**
  Dostupné názvy vyhledejte v [prostředí vykreslování](/app/environment/). Pokud došel čas, prohlédněte složitá makra, velké obrázky a kresby TikZ u místa, kde protokol končí.

### Stahování souborů {#成果物の取得}

- **PDF je hotové, ale chybí SVG.**
  Při stavu **Částečný úspěch** nejprve uložte PDF a klikněte na **Zkusit znovu jen SVG**. Viz [Opakování extrakce SVG](/cs/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **Náhled PNG se stále připravuje.**
  Chvíli počkejte nebo otevřete stejnou stránku znovu. Hotové PDF můžete stáhnout ihned.
- **Cíl je obsazený nebo se zobrazuje `OUTPUT_BUSY`.**
  Zavřete prohlížeč s otevřeným výstupním PDF nebo vyčkejte na dokončení procesu zapisujícího do stejné složky a opakujte stažení.
- **Výsledek vypršel nebo došlo místo.**
  Po vypršení platnosti převeďte znovu uloženou revizi nebo místní soubory. Pokud jste vyčerpali kvótu, smažte nepotřebné dokončené úlohy. Je-li plný disk serveru, obraťte se na správce. Nepotřebné uložené revize můžete také [naplánovat a odstranit](/cs/docs/cli/#revision-cleanup).

## Úložiště výstupů vykreslování na vlastním serveru {#output-storage}

Ve webové správě otevřete **Systém → Stav** nebo spusťte `n624-latex admin system status --json`. Porovnejte **Nastavený režim výstupu** s **Aktivní režim výstupu** a zkontrolujte **Ochrana výstupu**, oba limity a **Poslední kontrola výstupu**. Pokud je důvod znám, najdete jej pod **Důvod náhrady nebo selhání**. Stejné údaje zobrazí souhrn nastavení, `sudo n624-latex server config status` a `sudo /usr/bin/n624-latex server setup --plan`.

- **Automatický režim ukazuje Sledování.** Vykreslování může pokračovat. Worker zastaví úlohu, když zjistí překročení limitu, do té doby však může využití limit přesáhnout. Zkontrolujte, zda má hostitel použitelná loop zařízení nebo stávající úložiště ext4 či XFS s vynucenými projektovými kvótami. Někteří hosté LXC nenabízejí ani jedno. Ponechte Docker v režimu rootless a použijte režim, který lze na hostiteli ověřit.
- **Výslovně zvolený režim ukazuje Nedostupné nebo poslední kontrola selhala.** Přečtěte si důvod selhání a protokoly výstupní služby a workeru. U připraveného úložiště ověřte, že je připojené a zapisovatelné a že se worker i mapované UID kontejneru dostanou do pracovní oblasti. Opravte zvolený režim nebo v nastavení serveru vyberte jiný. Z výslovně zvoleného režimu worker sám nepřepíná.
- **ZFS, Btrfs nebo externí úložiště ukazuje Částečná nebo Pouze sledování.** Zkontrolujte uvedené sdílené limity a to, zda se vynucují pro nastavené množství výstupu. Kvůli příliš velkému přidělení, asynchronnímu účtování projektů v ZFS nebo údajům o kvótách skrytým hostitelem kontejneru může při zápisu zůstat jedinou kontrolou průběžné sledování.
- **tmpfs varuje před nedostatkem paměti nebo selže velký dokument.** Předběžná kontrola přičte výstupní příděl tmpfs k paměťovému limitu TeX i k prahu pro spuštění a obě hodnoty porovná s paměťovým limitem hostitele. Volbou **Automaticky (doporučeno)** se výstupy do tmpfs neukládají.

Po splnění požadavků hostitele spusťte jako root tyto příkazy. Pomocný skript před zastavením workeru zastaví aktivační socket a potom podle nastaveného režimu spustí worker nebo jeho socket.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Znovu zkontrolujte aktivní režim a výsledek ověření. Změnu režimu a požadavky popisuje [Úložiště výstupů vykreslování](/cs/docs/self-hosting/#output-storage).

## Služba se restartuje po dosažení paměťového limitu {#service-memory-limits}

Spusťte `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` a přečtěte si žurnál služby pomocí `journalctl -u UNIT`. Veřejná brána MCP zapisuje do vlastního jmenného prostoru žurnálu, proto pro ni přidejte `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Jádro ukončilo proces jednotky. Při nedostatku paměti celého hostitele se to může stát, i když je jednotka pod `MemoryMax`.
- **Žurnál obsahuje `Reached heap limit` nebo `JavaScript heap out of memory`.** Node.js došla halda JavaScriptu, kterou omezuje `MemoryHigh`. Proces se ukončí sám, proto `Result` ukazuje `core-dump` nebo `signal` místo `oom-kill`.
- **Služba se zpomaluje, ale nerestartuje.** Využití paměti zůstává nad `MemoryHigh` a jádro jí paměť odebírá.

Při ukončení kvůli nedostatku paměti porovnejte změny v `/sys/fs/cgroup/system.slice/<unit>/memory.events` s protokolem jádra (`journalctl -k`) v době restartu. Čítač `oom_kill` počítá oběti obou druhů nedostatku paměti. Nárůst `max` znamená tlak na pevný limit jednotky. Po opětovném vytvoření cgroup se čítače mohou vynulovat.

- Pokud protokol obsahuje `Memory cgroup out of memory`, ověřte, že omezenou cgroup je sama jednotka. Hodnoty `MemoryHigh` a `MemoryMax` zvyšte pomocí drop-in jen tehdy, když překročila vlastní limit a hostitel má dost volné RAM.
- Pokud obsahuje globální `Out of memory`, snižte zátěž nebo přidejte RAM. Zvýšení limitu jednotky nepomůže.

U veřejné brány MCP a agenta zkontrolujte také, zda nebyly zvýšeny `GATEWAY_MAX_*` nebo `RENDERER_RELAY_MAX_*`. Viz [Paměťové limity služeb](/cs/docs/self-hosting/#service-memory-limits).

## Úlohy čekají na prostředky serveru {#resource-wait}

Úloha čekající na prostředky serveru zůstává ve frontě a po splnění podmínek se spustí automaticky. Samotné čekání ji neukončí chybou. Pokud ji už nepotřebujete, můžete ji zrušit.

Pokud je Worker v klidu a žádná úloha nečeká, je starší výsledek měření v pořádku. Před dalším převodem se prostředky změří znovu.

Správci najdou nesplněné podmínky, naměřené a požadované hodnoty i čas měření na [stránce Systém](/admin/system/) v položce **Podmínka spuštění** nebo v `rendering.admission` ve výstupu `n624-latex admin system status --json`. Stav hostitele zjistíte těmito příkazy.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Málo volné RAM.** Zastavte nepotřebné služby nebo přidejte RAM. Pokud požadovaná volná RAM přesahuje RAM hostitele, žádná úloha se nespustí. V takovém případě se zobrazí varování a nastavení je třeba upravit.
- **Vysoký tlak.** Pomocí `vmstat 5` zjistěte, zda neběží zálohování nebo velké kopírování a zda se nepoužívá swap. Limit zvyšujte až po zjištění příčiny.
- **Měření selhalo.** Když PSI nelze přečíst, úlohy čekají nejvýše 30 sekund a pak se spustí bez této kontroly. Stránka zobrazí **Bez měření**.

## Žádost o pomoc {#問い合わせ}

- **Správce serveru.** Uveďte čas potíží, operaci, která se zastavila, kód chyby a případně ID úlohy (`job_...`).
- **Chybu nebo návrh na zlepšení** zapište do [veřejného seznamu hlášení](https://github.com/n624-dev/latex-renderer/issues). Popište, co jste dělali, kroky a podmínky potřebné k zopakování a případný kód chyby. Odstraňte citlivé údaje.
- **Soukromou pomoc s oficiálním pluginem ChatGPT** získáte na adrese [contact@n624.jp](mailto:contact@n624.jp). Slouží také pro dotazy k soukromí a žádosti o smazání údajů o připojení. V první zprávě popište operaci a případně uveďte kód chyby.

Klíče API, soubory cookie, původní dokumenty, PDF ani úplné neupravené protokoly nevkládejte do veřejných hlášení ani do prvního e-mailu.
