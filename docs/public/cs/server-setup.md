---
slug: server-setup
category: Vlastní server
title: Průvodce nastavením serveru
description: Nastavte přihlášení, HTTPS a provozní limity připraveného serveru z prohlížeče nebo terminálu.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "5cb81bbd9c92"
translatedFrom: "8f4209d9a7de"
---

## Volba postupu {#どの手順を使うか}

Pro novou instalaci [připravte server](/cs/docs/self-hosting/#準備するもの) a otevřete průvodce v **prohlížeči**. U stávající instalace stejným průvodcem změníte metodu přihlášení a provozní limity.

- Na serveru spusťte `sudo /usr/bin/n624-latex server setup --plan` a zkontrolujte potřebné balíčky a volné místo. Doplňte uvedené požadavky a kontrolu zopakujte.
- První nastavení má pět kroků. Po instalaci zkontrolujte stav v přehledu a měňte vždy jednu skupinu nastavení. Volba `--ingress` otevře přímo síť a HTTPS. Automatické kontroly relaci neprodlouží. Skončí po 10 minutách nečinnosti nebo celkem po 30 minutách.
- Pokud Docker na minimálním hostiteli hlásí chybějící moduly jádra, postupujte podle pokynů a zkuste to znovu. Pokud například vyžaduje `nf_tables`, správce musí spustit `sudo modprobe nf_tables`.

## Otevření v prohlížeči {#ブラウザで開く}

Připojte se přes SSH jako uživatel pro nasazení bez práv roota a spusťte následující příkaz. **Ponechte terminál otevřený až do dokončení nastavení.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Při první instalaci si projděte přípravné kroky a pro pokračování napište `PREPARE`. Vyčkejte na stažení podepsané verze, přípravu služeb a vytvoření a ověření prvního prostředí TeX.
2. V terminálu najděte jednorázovou adresu URL. Platí **5 minut**.
3. Otevřete ji na serveru nebo použijte **přesměrování portu SSH** pro přístup ke stejnému portu ze svého počítače. Pokud se zobrazí port `41234`, v jiném místním terminálu spusťte následující příkaz a v prohlížeči otevřete adresu z průvodce.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Adresu pro nastavení nesdílejte a její port nezpřístupňujte na internetu ani přes reverzní proxy.

## Kontrola a použití konfigurace {#プレビューから適用まで}

1. **Vyberte způsob přístupu a přihlášení.** U nové instalace nastavte HTTPS a prvního vlastníka. Hesla a klientská tajemství OIDC zadejte do skrytých polí.
2. **Zkontrolujte náhled.** Ověřte veřejnou adresu URL a způsob přístupu. Měníte-li metodu, připravte identitu vlastníka pro novou metodu, dokud se ještě můžete přihlásit.
3. **Použijte změny.** Vyčkejte na spuštění nebo restart služeb.
4. **Přihlaste se a vytvořte PDF.** V jiném okně prohlížeče [ověřte instalaci](/cs/docs/self-hosting/#導入完了の確認).

Pokud v nové instalaci zapínáte hesla i OIDC, nejprve zaregistrujte vlastníka s heslem a k účtu přidejte `issuer` a `subject` pro OIDC. V provozních limitech označuje spouštěcí práh volnou RAM před spuštěním úlohy, zatímco limit za běhu určuje, kolik RAM může použít kontejner.

Ve výchozím stavu zapnuto pro Access a vypnuto pro OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Schválením se propojí jen ověřená identita. Žádost vyžaduje stejný původ a nevytváří relaci.

Pokud průvodce upozorní na chybu zápisu do protokolu auditu, zkontrolujte výsledek operace. Chyba zápisu nevrátí již provedené změny.

Na již nainstalovaném samostatném serveru otevřete v přehledu v prohlížeči nebo v nabídce terminálu **Aktualizovat konfiguraci HTTPS spravovanou průvodcem**. Po ověření správy konfigurace vyhrazeného Nginx můžete aktualizace vypnout nebo znovu zapnout. Starší soubor bez záznamu vyžaduje přesnou shodu a jednorázové potvrzení správce. Pokud soubor spravujete sami, nepotvrzujte. Volba platí pro budoucí aktualizace. Aktivní konfigurace Nginx se nezmění.

[Admin Web](/admin/system/) — **Správa konfigurace HTTPS**

`n624-latex admin system status --json` zobrazí stav správy HTTPS. Pokud ho pomocný program aktualizací nemůže ověřit, výsledkem je `unavailable`. Samotný stav `managed` nepovoluje automatické aktualizace. Vlastní proxy nadále spravujte samostatně.

- Ověřit zásady na serveru — `sudo n624-latex server config ingress-policy status --format text`
- Kontrola po přerušení nastavení — `sudo n624-latex server config status`
- Pouze pokud nastavení vyžaduje obnovu — `sudo n624-latex server config recover`

Pokud čeká opětovné načtení nebo jsou záznamy v rozporu, zastavte se a uchovejte je pro místní kontrolu.

## Kontrola přerušené změny {#中断した変更を確認する}

- Při výpadku spojení po zahájení změn zkontrolujte nejprve výsledek stejné operace.
- Pokud proces průvodce skončil, spusťte jej znovu pro stejný cíl a na webu vyberte **Recover** nebo v terminálu **`RECOVER`**. Byl-li již vlastník zaregistrován, průvodce využije existující záznam a pokračuje k potvrzení. Tato obnova nastavení neobnovuje starší zálohu databáze.
- Soubory pro obnovu mohou obsahovat tajné údaje TLS či OIDC. Neupravujte je ručně. Při žádosti o pomoc uveďte jen zobrazený kód chyby a fázi operace.

## Otevření v terminálu {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Otevřete kategorii a vyberte položky, které chcete změnit. Enter zachová stávající hodnotu. Poté se vraťte do nabídky a zkontrolujte změny. Automatické HTTPS v LAN nastavíte v kategorii sítě a HTTPS.

První nastavení zobrazí požadavky a volné místo. Agenta můžete zaregistrovat nebo krok přeskočit. Na nainstalovaném serveru ověřte stav a obnovu po aktualizaci, spravujte agenta nebo zvolte místní obnovu. Před zadáním `APPLY` zkontrolujte cíl. Zrušením všech externích klíčů vypnete i klíče vykreslování. Důvody a výsledky najdete v `n624-latex admin` pod `tex` → `history`.

V terminálu můžete u `config apply`, při změně přenosu HTTPS a výměně nebo odstranění klíčů tiketů vynechat `--approval`. Zkontrolujte plán a potvrďte ho zadáním `y`. U `restore apply` zadejte přesný název zálohy.

Po přerušení obnovy vyberte v nabídce obnovení `RECOVER` a potvrďte zadáním `RECOVER`, i když se seznam nenačte.

### Neinteraktivní nastavení {#non-interactive-server-settings}

Neinteraktivními příkazy nastavíte vlastní HTTPS nebo Cloudflare při instalaci a změníte ověřování, zveřejnění, limity a režim nečinnosti. Zkontrolujte schéma a náhled změn a dopadu. Do proměnné `approval` vložte získané ID a použijte stejné parametry.

Při [prvotním nastavení](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`) vynechte `--reason`. Tento příklad mění limit fronty na stávajícím serveru.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Výchozí formát je JSON. Pro tabulky použijte `--format text`. Návratové kódy jsou 0 pro úspěch, 2 pro neplatný vstup nebo schválení, 3 pro ověření či oprávnění, 4 pro selhání a 5 pro nutnou obnovu. Po přerušení zkontrolujte `server config status` a podle potřeby použijte `server config recover`. Před změnou ověřování připravte vlastníka příkazem `server auth prepare-owner`. Tajné údaje předávejte přes standardní vstup nebo soukromé soubory. [První instalace, soukromý vstup a formát JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interaktivní obnovení přihlášení {#interactive-auth-recovery}

Stav OIDC zjistíte příkazem `server auth oidc status`. V terminálu použijte `server auth oidc confirm --owner-id ID` k potvrzení nového přihlášení vlastníka nebo `server auth oidc discard` ke smazání předchozí místní kopie. Při úniku tajný klíč okamžitě zneplatněte u poskytovatele. Smažte uloženou místní kopii.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Použijte soukromý terminál uživatele root bez záznamu. Pro OIDC nejdřív vypněte na okrajových serverech záznam těl požadavků, parametrů dotazu, hlaviček a odpovědí. Pro návrat k předchozím pravidlům přihlášení zadejte `POLICY`, pro návrat k potvrzenému předchozímu tajnému klíči OIDC zadejte `RETAINED`. Vstup je skrytý. Před schválením lze akci zrušit pomocí `Ctrl+C`.

**OIDC**  V soukromém okně otevřete `/login/recovery/` na důvěryhodném veřejném webu. Před zadáním jednorázového kódu ověřte hostitele a port HTTPS. Před přihlášením zkontrolujte adresu poskytovatele.

### Změna limitu fronty za provozu {#稼働中のキュー上限を変更する}

Příkaz `system config` zobrazí u každého nastavení platnou hodnotu, zdroj, výchozí hodnotu hostitele, jednotku a povolený rozsah. Chcete-li například omezit všechny nedokončené úlohy, čekající i běžící, na 50, spusťte tyto příkazy.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Tímto příkazem přepsání zrušíte a obnovíte výchozí hodnotu hostitele.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Nastavení](/admin/settings/) → **Maximální délka fronty** → **Upravit**. Přepsání zrušíte volbou **Obnovit výchozí hodnotu hostitele**, zadáním důvodu a potvrzením. Nastavení i zrušení vyžaduje právo zápisu do Admin API. Limit může zvýšit pouze vlastník.

Ve správě uživatelů otevřete **Využití a limity**. Uvidíte obsazené místo, nedokončené úlohy, limity a jejich zdroj. Limity smí zvýšit pouze vlastník, a to i návratem k výchozí hodnotě. Snížení zachová soubory i přijaté úlohy. Vlastní limity zjistíte v úložišti nebo příkazem `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Podmínky pro spuštění vykreslování {#start-conditions}

Před spuštěním Worker zkontroluje volnou RAM, tlak na paměť, tlak na diskové I/O a volné místo v úložišti. Dokud některá podmínka není splněna, nové úlohy čekají ve frontě. Po splnění všech podmínek se spustí automaticky. Běžící úlohy pokračují. Kontroly nerezervují paměť a nemění paměťový limit běžícího vykreslování.

Tlak (PSI v Linuxu) je podíl posledních 10 sekund, kdy všechny aktivní procesy stály a čekaly na paměť nebo diskové I/O. Výchozí limity jsou 10 % pro paměť a 50 % pro diskové I/O. Zadejte procento větší než 0 a nejvýše 100, nebo `off`, chcete-li kontrolu vynechat. Kontrola volné RAM platí i nadále.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Klíč pro tlak na paměť je `renderer_memory_psi_limit_percent`. Při vysokém limitu nebo hodnotě `off` může práce začít, i když hostiteli chybí paměť nebo je jeho úložiště přetížené. Vykreslování pak může zpomalit jiné služby nebo vyčerpat paměť. Zvýšit limit nebo kontrolu vypnout může jen Owner. Na hostitelích bez podpory PSI se tyto kontroly vynechají.

Tuto zátěž před spuštěním kontrolují také plánované zálohy, plánované aktualizace TeXu, automatické vyčištění obrazů a dodatečné vyčištění souborů s prošlou platností. Záloha a práce s obrazy se také nespouštějí současně. Plánovaná záloha čeká nejvýše 30 minut, aktualizace TeXu a vyčištění obrazů nejvýše 24 hodin. Potom se spustí i při zátěži. Pokud je však stále málo volného úložiště, aktualizace TeXu místo toho ohlásí chybu. Dodatečné vyčištění souborů převezme hodinové čištění, které se spouští vždy. Bezpečnostní aktualizace, obnova, aktualizace aplikace a ručně spuštěné úlohy nečekají. Čekající úlohy a důvody uvádí [stránka Systém](/admin/system/).

### Provozní stavy a metriky {#operating-states}

Panel **Provozní stavy** na stránce Systém ve správě a `health` v `n624-latex admin system status --json` ukazují odděleně služby, Worker, Docker, příjem nových úloh a spouštění vykreslování.

- Pohotovost je normální zastavení. Službu spustí další požadavek nebo úloha.
- Dokud hostiteli chybí prostředky, vykreslování čeká a začne samo, jakmile jich je opět dost. Nejde o poruchu a žádnou službu není třeba restartovat.
- **Nezkontrolováno** znamená, že nejsou aktuální informace. Docker se kontroluje jen tehdy, když ho Worker použije.

Server může také poskytovat metriky Prometheus monitorovacímu systému. Ve výchozím stavu jsou vypnuté. Po zapnutí je mohou číst jen správci tohoto hostitele přes místní soket. Nejsou dostupné na webu ani přes API. Server neuchovává historii a nic neodesílá ven. Použití nastavení restartuje Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Význam hodnot, příklad pro Prometheus node exporter a omezení popisuje stránka [provozní stavy a metriky (anglicky)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md).

### Sestavit pomocí Image Manageru {#runtime-builder}

Ve výchozím nastavení vypnuto. Před zapnutím připravte prostředí pro sestavení. Aktivní Runtime zůstane v provozu. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Ponechat starší vykreslovací obrazy pro náhledy {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Vypnutím ušetříte místo. Pokud původní obraz chybí, nové náhledy použijí aktuální obraz a mohou vypadat jinak. Uložené soubory PDF a stávající náhledy se nezmění.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Omezení nových úloh při dlouhém nedostatku prostředků {#shortage-limit}

Ve výchozím nastavení server přijímá úlohy i při nedostatku prostředků a nechává je čekat. Můžete také nastavit, aby přestal přijímat nové úlohy, když po zadaný počet minut v řadě nemohla začít žádná úloha. Zadejte 5 až 1440 minut. Výchozí hodnota `0` omezení vypíná.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Dokud je omezení aktivní, nové úlohy, nové náhledy konceptů a opakování vracejí `503 RESOURCE_SHORTAGE`. Přijaté úlohy dál čekají a úlohy lze i nadále kontrolovat, rušit a stahovat jejich výsledky. Omezení skončí, když měření ukáže, že práce může začít, když prostředky nelze přečíst nebo když dvě minuty neproběhlo žádné měření. Znovu se aktivuje až po uplynutí celé doby. Režimy údržby jsou nezávislé a omezení je nikdy nemění.

Zda je omezení aktivní, ukazuje [stránka Systém](/admin/system/). Prodloužit dobu nebo omezení vypnout může pouze vlastník. Uvedených 30 minut je příklad, nikoli naměřené doporučení. Sledujte na této stránce položku **Doba čekání** a zvolte dobu delší, než jak dlouho nedostatek na vašem hostiteli obvykle trvá.

### Uchovávání výstupů a vstupů {#render-retention-controls}

**Použít dobu uchování na stávající data** — `POST /system/retention`, `admin:jobs:write`

- **Měněná data** — Výsledky převodu (`outputs`) / Vstupní soubory (`sources`)
- **Rozsah** — Jeden uživatel (`--user <user-id>`) / Všichni uživatelé

Ve správě můžete stránku přeskočit beze změn. Zkrátí se jen lhůty započítané na této stránce. Pokud se údaje změní, znovu zkontrolujte stejnou stránku a potvrďte nový plán.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Hodiny a dlouhodobé uložení nastavte v limitech uživatele. Dobu uchování historie může prodloužit jen vlastník, i při obnovení nastavení.

- Příští čištění — Uchování historie vstupů (`source_history_retention_days`), Uchování protokolu auditu (`audit_log_retention_days`).
- Nové projekty (`project_output_mode`) — Časově omezené `timed`, Jen finální verze `final`, Vybrané převody `individual`, Poslední úspěšný převod `latest`, Všechny úspěšné převody `all`
- Povolit uchování výsledků převodu bez časového omezení (`allow_project_artifact_pinning`) — Ano `allow`, Ne `deny`

Pokud server nebo účet nepovoluje časově neomezené uchování, výsledky nových projektů mají omezenou platnost bez ohledu na výchozí režim.

Pomocí `--user` nastavte limit uživatele v rámci limitu serveru. Hodnota `deny` pro `allow_project_artifact_pinning` zablokuje nové dlouhodobé ukládání. Stávající soubory zůstanou zachovány. Zákaz může zrušit jen vlastník.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Na stránce [Nastavení ve správě](/admin/settings/) zkontrolujte platná nastavení a náhled dopadu změn, nebo použijte `n624-latex admin system config preview <key> [value]`. Nastavte zvlášť uchovávání jednorázových výstupů, výstupů projektu a jednorázových vstupů. Nové úlohy si hodnoty uloží při přijetí. Také u náhledů konceptů se nastavení ukládá při přijetí. Platí pro nově přijaté úlohy. Při úklidu starších položek bez uložené hodnoty se používá výchozí nastavení hostitele. Viz [uchovávání a ochrana probíhajícího stahování](/cs/docs/api/#render-retention).

### Starší verze a ruční instalace {#旧版-手動配置の場合}

> [!DETAILS] Přímé spuštění server-setup.mjs
>
> Pokud jste server připravili bez APT s vyhrazeným uživatelem, Node.js a Dockerem bez práv roota a ověřenou distribuci umístili do `/opt/latex-renderer/current`, spusťte přímo `server-setup.mjs`. Přípravu nového hostitele popisují [pokyny k ruční instalaci](/cs/docs/self-hosting/#現在の提供状況).
>
> | Úloha                                      | Spouštěcí argument | Podmínky                                                                               |
> | ------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------- |
> | Změna současného přihlášení či limitů      | `--existing`       | Zaregistrovaný vlastník a fungující služby                                             |
> | Konfigurace a registrace prvního vlastníka | `--initial`        | Připravená distribuce a prostředí, bez provozní konfigurace a původní databáze         |
> | Změna spravovaného vyhrazeného HTTPS       | `--ingress`        | Vyhrazené HTTPS v režimu standalone. Přechod ze sdíleného Nginx je samostatná operace. |
>
> - **Terminálové rozhraní**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Rozhraní v prohlížeči**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Viz [Specifikace vstupů průvodce a obnovy](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Klíče pro podepisování tiketů {#ticket-keys}

Klíč obměňte v nastavení serveru. `server setup --web` / `server setup --cui`. Restart API zabere několik minut. Probíhající vykreslování pokračuje. Starý klíč běžně odstraňte po 35 minutách. Při úniku musí vlastník klíč ihned zneplatnit v části Správa → Systém. Otevřené tikety s tímto podpisem přestanou platit.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Čeká se na obnovu — `sudo n624-latex server config recover`

## Nastavení písem a požadavky {#font-status}

Na nainstalovaném serveru najdete pokyny ke kontrole v nabídce terminálu pod položkou **Nastavení písem a požadavky**.

**Přihlaste se jako správce → [Písma](/admin/fonts/) → Stahování externích písem**

Stahování a přístup běžných uživatelů jsou ve výchozím stavu vypnuté i na stávajících serverech. Předem je vybrána pouze služba Google Fonts. Uložením se nespustí stahování ani automatické aktualizace. Soubory můžete přidat i při vypnutém stahování.

Vyberte zdroje, povolte stahování a uložte nastavení. Stahování pro běžné uživatele povolte zvlášť.

Správce povolí stahování ze zdroje. Vlastník zapne cíl a běžné týdenní aktualizace. Bezpečnost se kontroluje automaticky. Pevné verze a pozastavení po obnově zůstávají v platnosti.

Staré verze jsou chráněny, dokud neuplyne 30 dní bez odkazů. Server ověří dokončení vytvoření, kontroly a zveřejnění archivu i to, že proces zálohování dočetl písma. Stejný archiv musí projít ověřením v aktuální generaci.

Odebrání nečeká na dokončení přenosu. Na chyby přenosu budete nadále upozorněni.

Vlastní cíle a historii aktualizací zobrazíte tímto příkazem. Použijte vlastní klíč správce s oprávněním číst systémové informace `admin:system:read`. Pevná hodnota pro odstraňování starých verzí neuvádí, zda je odstraňování aktivní.

`n624-latex admin system font-updates --format text`

## Odesílání oznámení {#notification-delivery}

Odesílání je ve výchozím nastavení vypnuté. Po instalaci může vlastník serveru v prohlížeči nebo terminálu vybrat události pro každý cíl, uložit nastavení a odeslat test. Použijte HTTPS s klíčem HMAC o délce alespoň 32 znaků nebo SMTP. Pro SMTP zvolte TLS od začátku spojení (obvykle port 465) nebo STARTTLS (obvykle port 587).

Každou událost písma vyberte zvlášť. Názvy osobních písem, souborů, dokumentů a projektů se neposílají.

Vyberte události. Chcete-li zachovat cíl, nechte všechna jeho pole prázdná. Změna nebo vypnutí cíle smaže čekající zprávy. Pokud cíl ponecháte, odstraní se pouze čekající zprávy pro události, jejichž výběr zrušíte.

Test se odešle na uložený cíl. Nejprve použijte změny kanálu. Před potvrzením zkontrolujte ID. Při nahrazení cíle se změní a neobsahuje adresu.

Zařazení do fronty znamená, že server test přijal. Doručení ověřte v cíli. Pokud přijetí není jisté, před dalším pokusem zkontrolujte stav doručení v oznámeních ve webové správě.

Pokud se během kontroly změní uložený cíl nebo události tohoto kanálu, průvodce zruší ukládání, vypnutí nebo test. Znovu otevřete nastavení odesílání oznámení a zkontrolujte aktuální hodnoty.

Server hlásí vznik i vyřešení problému a provede až pět pokusů. Vlastníci mohou zkontrolovat chyby a délku fronty, opravit nastavení a odeslat test.

**Webhook (JSON)**

| Pole | Význam |
| --- | --- |
| `id` | ID události |
| `kind` | Typ oznámení |
| `state` | Stav |
| `severity` | Závažnost |
| `time` | Čas události |
| `text` | Zpráva |
| `link` | Odkaz na oznámení |
| `backupFailure` | [Důvod chyby (volitelné)](/cs/docs/backups/). Příklad — `data_growth` (Během zálohování přibylo dat) |
| `nextBackupAt` | Další automatická záloha (UTC, volitelné) |

Poslední dvě pole může obsahovat jen událost `backup_failed` ve stavu `opened`.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
