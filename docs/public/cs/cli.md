---
slug: cli
category: CLI
title: Převod dokumentů a stažení výsledků v CLI
description: Překládejte TeX v terminálu a stahujte PDF, protokoly a náhledy.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "ed9023eb0a7d"
translatedFrom: "97c9b3fde5e1"
---

Ve složce obsahující `main.tex` spusťte `n624-latex main.tex` a PDF se uloží do stejné složky. Při prvním použití [nainstalujte CLI](/cs/docs/client/) a nastavte připojení.

Nápovědu v jazyce terminálu zobrazíte příkazem `n624-latex render --help` nebo `n624-latex admin --help`. Na serveru použijte `sudo n624-latex server config --help --format text`. Konfigurace serveru ve výchozím nastavení vrací JSON. Ve skriptech přidejte k příkazům pro dokumenty a správu volbu `--json`.

V terminálu spusťte `n624-latex` bez argumentů nebo použijte `n624-latex menu` (`latex-render menu`). Zadejte číslo. Esc vrátí předchozí nabídku. Ctrl+C nebo konec vstupu nabídku zavře. Změna připojení platí jen pro tuto relaci. Klávesou Enter odmítnete smazání nebo nahrazení. S volbou `--json` ani při přesměrování vstupu nebo výstupu se nabídka neotevře.

V terminálu můžete u `n624-latex jobs download` a `n624-latex admin api-keys rotate` vynechat ID. Přesuňte `>` šipkami a stiskněte Enter nebo zadejte číslo. Před odstraněním nebo výměnou ověřte název.

V CLI správce zobrazí `api-keys get` všechny klíče, `revoke` zahrnuje i neodvolané klíče s prošlou platností a `rotate` zobrazí jen aktivní klíče. Pokud seznam i podrobnosti vrátí kód 403, zkontrolujte před potvrzením změny zadané ID. Před schválením přihlášení ověřte jméno, e-mail a poskytovatele. Bez určení totožnosti žadatele nelze žádost schválit. Při propojení ověřte také jméno a e-mail stávajícího účtu.

Před schválením nebo zamítnutím CLI porovná podrobnosti vybrané žádosti se seznamem. Ověřte poskytovatele přihlášení a ID u tohoto poskytovatele. Před schválením ověřte, zda se účet vytvoří nebo propojí. Zkontrolujte roli a zadejte malé y.

Vyberte ze seznamu Project, verzi, Job nebo Source. Volbou **Další** přejdete na další stránku. Filtrujte úlohy účtu podle stavu včetně jednorázových úloh. Náhledy konceptů se nezobrazují. Výběrem Source zobrazíte soubory. Naposledy vybraná nebo vytvořená položka je první až do změny připojení.

V nabídce můžete přidat chybějící soubory nebo pokračovat. Pokud soubor chybí, `--check-files` zastaví převod před odesláním. Opakujte `--add-file` pro každou uvedenou cestu. Mění se pouze odesílaná kopie.

Před potvrzením zkontrolujte odebrání nebo integrace v nabídce instalace. Připojení, klíče a dovednosti se ve výchozím nastavení zachovají.

Při změně konceptu nebo požadavků nabídka zobrazí a použije aktuální verzi. Při konfliktu obě kopie před dalším pokusem porovnejte a slučte. Po vykreslení nebo zkoušce ověřte stav a stáhněte výsledky nebo zobrazte chybu. Při úklidu vyberte verze a ověřte, co se smaže a co zůstane.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Přihlášení {#認証}

Pro uložení klíče API otevřete obrazovku nastavení v prohlížeči.

```sh
n624-latex setup --gui
```

Pokud prohlížeč nelze otevřít, například v relaci SSH, předejte klíč přes **standardní vstup**, aby se neobjevil v argumentech příkazu. V Bashi nebo Zsh spusťte první řádek, vložte klíč, stiskněte Enter a pokračujte dalšími řádky.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Ve Windows lze použít také [skrytý vstup instalačního programu](/cs/docs/windows/#インストール).

První příkaz zkontroluje, zda je klíč uložený, druhý jej odstraní.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` zobrazí skutečnou adresu připojení a zdroj přihlašovacích údajů: název uloženého profilu, proměnnou prostředí `LATEX_RENDER_API_KEY` nebo údaj, že nejsou nastavené. S `--json` se zobrazí pole `origin` a `credentialSource`.

- Pokud jste výslovně nezvolili připojení, má `LATEX_RENDER_API_KEY` přednost před uloženým klíčem.
- `logout` odebere vybraný profil a zobrazí cestu ke starému souboru s přihlašovacími údaji, pokud stále existuje (JSON: `legacyCredentialPath`). Při úspěchu má `removed` vždy hodnotu true. Pole `profileRemoved` a `legacyRemoved` ukazují, co se odstranilo.
- `n624-latex auth logout --remove-legacy` smaže i tento soubor, a to i bez profilu. Ostatním profilům zůstanou jejich kopie. Místní server MCP kontroluje přihlašovací údaje při každém volání. Probíhající operace se mohou dokončit. Proměnnou prostředí v případě potřeby zrušte nebo klíč odvolejte zvlášť na serveru.

### Výběr serveru {#接続先サーバー}

Příkazem **`n624-latex connection`** spravujete připojení z nabídky v terminálu.

1. Přidejte připojení zadáním názvu, adresy HTTPS svého serveru a klíče API vydaného tímto serverem. Klíč se při zadávání nezobrazuje.
2. Máte-li více připojení, nastavte nejčastěji používané jako výchozí.

`n624-latex main.tex` použije výchozí připojení. Příkazem `n624-latex --profile work main.tex` zvolíte pro jeden příkaz jiné. Pro Local MCP nastavte v jeho spouštěcím prostředí `LATEX_RENDER_PROFILE=work`.

Chcete-li použít klíč uložený starší verzí, zvolte **Import saved key** a potvrďte server, ke kterému patří. Pro automatizaci spusťte `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Uložený klíč se používá pouze s potvrzeným serverem.

Chcete-li server zaregistrovat bez dotazů, předejte klíč na standardní vstup.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

V CI můžete společně nastavit `LATEX_RENDER_BASE_URL` a `LATEX_RENDER_API_KEY`. Pokud výslovně zvolíte připojení, použije se jeho uložený klíč.

## Nastavení a diagnostika {#セットアップと診断}

Příkazem `n624-latex setup` otevřete nastavení připojení a integrací. Při potížích s připojením zkontrolujte nejdříve stav následujícími příkazy. Pokud nelze najít `n624-latex`, viz [Instalace a PATH](/cs/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` zkontroluje instalaci a přihlašovací údaje v režimu pouze pro čtení, aniž by vypsal hodnotu klíče API. Při zjištění potíží vrátí návratový kód `2`.

| Způsob instalace | Aktualizace a oprava |
| --- | --- |
| APT | [Aktualizujte přes APT](/cs/docs/client/#apt-版の更新) nebo poškozené balíčky [přeinstalujte](/cs/docs/client/#状態確認と修復). [Local MCP zaregistrujte ručně](/cs/docs/mcp/#local-mcpの登録). |
| Homebrew | [Aktualizujte přes Homebrew](/cs/docs/client/#homebrew-版の更新) nebo poškozené balíčky [přeinstalujte](/cs/docs/client/#状態確認と修復). Integrace AI nastavte pomocí `n624-latex setup`. |
| Stažený instalátor | [Aktualizujte v nastavení](/cs/docs/client/#配布インストーラー版の更新). Spravované integrace a spouštěče opravte pomocí `n624-latex setup repair`. |

Při odinstalaci postupujte podle [pokynů pro použitý způsob instalace](/cs/docs/client/#アンインストール). Rozhraní nastavení běží místně a ukončí se při zavření CLI.

## Vykreslování {#レンダリング}

### Přímý převod souboru TeX {#tex-ファイルを直接変換する}

Zadejte soubor `.tex` ve složce projektu a vytvořte PDF. Na obrázky, bibliografii a místní soubory `.sty` můžete odkazovat relativními cestami.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Pokud vynecháte `-o`, do složky, ze které jste příkaz spustili, se uloží PDF se stejným základem názvu, například `main.pdf`.
- Při chybě LaTeXu se podle dostupných údajů zobrazí soubor, řádek a ID úlohy. Jestliže se nezdaří překlad nebo stažení, zůstane poslední úspěšně uložené PDF zachováno.

#### Výběr enginu LaTeX {#latex-のエンジンを選ぶ}

Pro XeLaTeX uveďte název enginu před souborem.

```sh
n624-latex xelatex main.tex
```

Pokud engine neurčíte, CLI hledá na začátku dokumentu `% !TeX program = xelatex` nebo
`% !TEX TS-program = xelatex`. Pokud direktiva chybí, načte
`.n624-latex.json` v kořeni projektu. Soubor můžete sdílet
v Gitu, aby se na jiných počítačích používal stejný engine.

```json
{"engine":"xelatex"}
```

Výchozím enginem je LuaLaTeX. pLaTeX a upLaTeX vyžadují,
aby běhové prostředí serveru zahrnovalo japonskou jazykovou kolekci.

| Engine | Co ověřit při přenosu dokumentu |
| --- | --- |
| LuaLaTeX | Zkontrolujte nastavení dokumentů používajících `fontspec` nebo LuaTeX-ja. |
| pdfLaTeX | Nepodporuje `fontspec`. Použijte nastavení písem pro pdfLaTeX. |
| XeLaTeX | Podporuje `fontspec`. Ověřte, zda dokument používá balíčky určené výhradně pro LuaTeX. |
| pLaTeX / upLaTeX | Použijte japonskou dokumentovou třídu odpovídající enginu. U `jsarticle` v upLaTeXu určete volbu třídy `uplatex`. |

Zpracování bibliografie závisí na balíčcích a konfiguraci dokumentu. Zahrňte `.bib` a své vlastní `.bst`. Dokumenty BibTeX používají v pLaTeXu pBibTeX a v upLaTeXu upBibTeX. Ověření PDF a SVG popisuje [prostředí vykreslování](/app/environment/).

### Převod ZIP nebo získání více výstupů {#zip-複数の出力を指定する}

Podpříkaz `render` slouží k převodu ZIP nebo stažení sady výstupů včetně protokolů, náhledů a SVG.

U příkazu `render` nebo `projects save` použijte `--engine xelatex`. Výchozí je LuaLaTeX. `projects render` použije uložený překladač v aktuálním prostředí. `jobs get` zobrazí `runtimeDigest` a při změně také `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Příklady**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Výchozí cesta je aktuální složka a výchozí hodnota `--entrypoint` je `main.tex`. CLI připraví vstup s nejvýše 500 soubory a vyčká na dokončení. Hlavní dokument lze uvést relativní cestou k `.tex`. Server ověří bezpečnost cesty a existenci souboru.
- S `--svg` se navíc extrahují vnější matematické výrazy a obrázky TikZ nejvyšší úrovně jako samostatná SVG. Pokud není co extrahovat, převod proběhne úspěšně a výstup SVG obsahuje pouze `manifest.json`.

### Opětovné použití vstupu pro více dokumentů {#同じ入力から複数の文書を作る-source-の再利用}

Pokud složka nebo ZIP obsahuje více hlavních dokumentů, nahrajte vstup jednou pomocí `source upload` a jeho ID použijte opakovaně. Pro každou úlohu vyberte jinou výstupní složku (`--output`).

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Můžete také zjistit, kdy nahraný vstup vyprší, zobrazit jeho soubory a uložit původní ZIP nebo jediný soubor. Pokud soubor se stejným názvem už existuje, příkaz skončí a nepřepíše ho. Pro revizi uloženého projektu použijte `projects source`.

Hledejte podle části cesty, názvu nebo ID projektu a data vytvoření (UTC). Filtry lze kombinovat. Ponechte filtry a použijte `nextCursor` i na prázdné stránce.

Místo `--date` zadejte dva časy v UTC. Začátek `--created-from` se započítává, konec `--created-before` nikoli.

`skippedFileNameCount` — Každá stránka uvádí počet zdrojů, které vyhledávání podle názvu přeskočilo kvůli chybějícímu seznamu souborů.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Čištění cíle, vyloučení a duplicitní nahrávání
>
> - Používejte samostatný výstupní adresář. Klient kontroluje cíl před nahráním souborů nebo odesláním úlohy a znovu při ukládání. Zkopíruje obsah ostatních souborů a nahradí celý adresář. Čísla inode se změní, proto znovu spusťte sledování souborů. Soubory s více pevnými odkazy klient odmítne. V systémech POSIX mají nové adresáře oprávnění 0700. Obnovení časových údajů souborů závisí na podpoře souborového systému a může snížit jejich přesnost.
> - **Čištění předchozích výstupů.** Při opětovném stažení výsledků téže úlohy se zachovají i místní soubory, které už server neuvádí. Pokud u úspěšné úlohy vypršela doba uchování všech výsledků, příkaz skončí s kódem `1` a soubory ponechá beze změny. U jiné úlohy se odstraní jen vygenerované soubory uvedené v předchozím souboru `job.json`, které v novém výsledku chybějí.
> - **Ověření cíle.** Cesty se symbolickými odkazy se odmítají. Na systémech POSIX se kontroluje také vlastnictví a oprávnění k zápisu pro skupinu a ostatní. Ve Windows se kontrola bitů režimu POSIX vynechává.
> - **Vyloučení výstupního adresáře.** Pokud `--output` odkazuje na podsložku projektu, bude právě tato složka z dalšího ZIP vyloučena. Podobně pojmenované složky se zahrnou. Kořen projektu nesmí sloužit jako cíl.
> - **Duplicitní nahrávání.** Pokud server již má platný ZIP stejného vlastníka se stejným SHA-256, vrátí `uploadRequired: false` a přenos přeskočí. ID vstupu může v dalších úlohách použít jen vlastník.

## Uložené projekty a revize {#保存projectと改訂}

Pomocí CLI můžete spravovat a opětovně překládat projekty a revize na serveru. Projekty sdílejí web, API, MCP a další klíče stejného uživatele. Dočasné operace `render` a `source upload` nevyžadují uložení projektu.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Pokud odpověď nedorazí, zopakujte `projects create` do 24 hodin se stejným názvem a klíčem `--idempotency-key`. Pokud klíč vynecháte, CLI ho vygeneruje a při chybě připojení zobrazí.
- **`save`** připraví složku nebo ZIP jako vstup a uloží do projektu neměnnou revizi. S `--svg` jsou počátečními výstupy revize PDF a SVG.
- **`render`** vytvoří úlohu z uložené revize. Nastavení výstupů přepisuje pouze `--svg`. Pokud se odpověď na odeslání ztratí, do 24 hodin zopakujte příkaz se stejnými volbami a s `--idempotency-key` uvedeným v chybě. Pro novou úlohu použijte nový klíč.
- **`list`, `get` a `jobs`** přijímají pro další stránku `--cursor`.
- **`delete`** skryje projekt ze seznamu. Existující úlohy se neodstraní okamžitě. Po smazání nelze stáhnout zdrojové ZIP soubory jednotlivých verzí. Potřebné soubory si nejprve uložte.

### Sdílený koncept {#cli-draft}

Použijte verzi z `show`. Stáhněte text UTF-8 do nového souboru, upravte ho a odešlete dvojice cest v konceptu a místních souborů. Vrácenou verzi použijte pro náhled nebo uložení. Při konfliktu stáhněte další kopii a nejprve změny slučte.

`draft show` — Pro čtení seznamu souborů konceptu po stránkách nastavte `--page-size` (1–50). Předávejte `nextCursor` jako `--cursor`, dokud `nextCursor` nemá hodnotu `null`. Při chybě `DRAFT_VERSION_CONFLICT` zahoďte předchozí stránky a začněte znovu bez `--cursor`.

`draft put` — Nejvýše 100 souborů na změnu, každý do 1 MiB a celkem 4 MiB.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Požadavky dokumentu {#cli-requirements}

Pro `edit` zadejte celé pole `conditions.entries` a verzi (0, pokud chybí). Pro `check` zadejte požadavek na kontrolu prostředí.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Možnosti, balíčky a písma prostředí {#cli-renderer}

Výsledky označené jako `not_checked` nejsou ověřené. Při hledání balíčků se mohou zobrazit také názvy distribucí a pomocné soubory.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Změnit uchování výstupů {#project-output-retention}

`cleanup` — Smazat nechráněné výsledky. Každou stránku potvrďte do 15 minut. Chráněné výsledky zůstanou. Ostatní budou ihned nedostupné. Místo se uvolní při čištění.

`hours` nastaví dobu pro nové úlohy. `inherit` obnoví aktuální výchozí hodnotu. Při použití `target` před změnou úlohy zkontrolujte `plan.job`. Zkrácení může způsobit okamžité vypršení.

[Zobrazit uchování výstupů projektu](/cs/docs/projects/#project-output-retention). Zkontrolujte a vysvětlete dopady. Až po potvrzení zopakujte s `--plan-hash`. Po zrušení ochrany může platnost ihned skončit. `release-all` zruší veškerou dodatečnou ochranu. Finální verze zůstane chráněná. Před použitím `pin` nastavte režim `individual`. Příkaz `release` funguje v každém režimu.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Finální verze projektu {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Finální verze projektu](/cs/docs/projects/#project-final-version)

### Kontrola úložiště a vyčištění revizí {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

V terminálu můžete u `cleanup` a `set-retention` vynechat `--plan-hash`. Zkontrolujte nový plán a použijte jej zadáním y. S volbou `--plan-hash` zadejte ID projektu i všech cílů. V nabídce vyberte čištění zadané v této relaci. Jinak uveďte původní `planHash`.

- **`storage`** zobrazí velikost zdrojů, výstupů a rezervací, revize, koncepty a úlohy, které každý zdroj používají, a limit vašeho účtu. Skutečné využití disku neměří.
- **`plan-cleanup`** vybrané revize jen zkontroluje a nic neodstraní. Odstranit lze revizi s prázdným polem `reasons`. `estimatedSourceBytes` je místo, které lze později uvolnit. `sharedSourceBytes` zůstane obsazeno, protože stejné zdroje používají jiné revize, koncepty nebo úlohy.
- **Zachované revize.** Nelze odstranit nejnovější a přijatou revizi, revize chráněné příkazem `protect`, revize se zaznamenanou kontrolou PDF, výchozí revizi konceptu ani revize, na které stále odkazuje historie úloh.
- **`cleanup`** vyžaduje stejné revize jako plán a jeho `planHash`. Pokud se mezitím změnily odkazy nebo ochrana, nic neodstraní a zobrazí důvody. Místo se uvolní až po skončení doby uchování a ochrany zálohou. Výsledek zobrazí `cleanup-status` po dobu 24 hodin.
- **Oprávnění.** Kontrola a plán vyžadují `render:project:read`, `cleanup` vyžaduje `render:project:delete` a změna ochrany `render:create`.

## Práce s úlohami {#ジョブ操作}

V nabídce Jobs můžete zobrazit podrobnosti o vytvoření dokumentu. Při porovnávání PDF nechte pole SHA-256 prázdné pro načtení hodnoty z manifestu. Příkaz vyžaduje oba otisky.

Příkaz `jobs list` vyžaduje `render:read:own`. Pro další stránku použijte `--cursor <nextCursor>`. Hodnota `--page-size` je 1 až 100 (výchozí 50).

Po automatickém úklidu zůstávají úlohy v historii až do vypršení platnosti záznamu. Když mají `status` a `detailAccess` hodnotu `expired`, podrobnosti nejsou dostupné.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Zkontrolujte vstupy, podmínky a měření jednotlivých fází. Nastavte `--limit` a pro další stránku předejte `page.nextOffset` jako `--offset`. S oprávněním `render:pdf:inspect` můžete číst i uložená hlášení qpdf. PDF se může otevřít i při chybě kontroly struktury. Po `projects render` nebo `jobs retry` spusťte `jobs manifest <jobId>` ve stejném připojení s vráceným ID úlohy. `fontEvidence.pinned` uvádí připnuté verze a ID. Pokud server při přijetí vrátí tyto údaje, automaticky se zobrazí na chybovém výstupu terminálu nebo ve výsledku nabídky bez dalšího dotazu. Výběr nedokládá použití písem v PDF.
  - **Kontrola struktury PDF**
    - `passed` — V pořádku
    - `failed` — Neúspěšná
    - `requires_review` — Vyžaduje kontrolu
    - `not_checked` — Strukturu PDF se nepodařilo zkontrolovat. Před verzí 8 se chyba čtení mohla zobrazit jako neúspěšná kontrola. Vyžádejte si novou zprávu.
- `jobs compare` (`render:pdf:inspect`) — Nejprve požádejte o kontrolu obou souborů PDF a počkejte na obě zprávy. Porovnejte obě zprávy podle ID úloh a SHA-256 souborů PDF. Zvlášť zkontrolujte metadata, text a obrazy stránek. Samotný otisk nezaručuje opakovatelnost. PDF a SVG se mohou lišit.
  Názvy, vložení a podmnožiny písem v PDF se porovnávají odděleně od registrovaných verzí připnutých ke každé úloze. Nová kontrola se nespustí. Chybějící nebo neúplné záznamy se přeskočí.

- **Stažení a čekání.** Tyto příkazy používají klíč API pro obnovení krátkodobého tokenu. `jobs download` vyčká na konec úlohy, než nahradí uloženou sadu. Při selhání nebo přerušení čekání zůstane původní sada zachována. `delete` lze použít jen u dokončených úloh.
- **Uložení vstupu spolu s výstupy.** `jobs download --include-source` uloží k výstupům také původní ZIP vstupu jako `<sourceId>.zip`. Pokud vstup není dostupný, příkaz uvede důvod a nic neuloží.
- **`--bundle`** — Uložit originál a výsledky do jednoho souboru ZIP. `manifest.json` uvádí úlohu, engine, časy, údaje o vytvoření, velikosti souborů, otisky SHA-256 a důvody vynechání. `source.zip` zůstává beze změny.
  U uložených projektů obsahuje ZIP soubor `source.zip` z revize použité pro úlohu. Stažení této revize vyžaduje také `render:project:read`. U konceptů uvádí `omitted` důvod `unsaved_draft` a postup získání souborů. Pokud je verze stále aktuální, uložte ji jako revizi a stáhněte ji.
- **Zopakování celé úlohy.** `jobs retry` zařadí do fronty novou úlohu se vstupem, hlavním souborem, enginem a výstupy dokončené úlohy. Vyžaduje dosud uložený vstup a aktivní klíč pro vykreslování dané úlohy (i jeho nástupce po obměně) s oprávněním `render:create`. Když do 24 hodin zopakujete stejné ID úlohy a `--idempotency-key`, získáte tutéž novou úlohu. Klíč má 16–200 písmen ASCII, číslic a znaků `.`, `_`, `:` nebo `-` a začíná písmenem nebo číslicí. Pokud ho vynecháte, CLI ho vygeneruje a uvede v chybě, když nemůže potvrdit přijetí. S `--json` obsahuje výsledek `jobId`, `retryOfJobId` a aktuální `status`. Návratový kód `0` znamená přijetí nebo úspěšné zopakování požadavku, `1` chybu CLI nebo API a `130` stisk Ctrl+C během odesílání. Dokončení ověříte příkazem `jobs get` s novým ID.
- **Časový limit operace.** Nahrání, vykreslení a stažení mají společný limit 30 minut. Server může přijatou úlohu zpracovávat i potom. Pokračujte se stejným ID úlohy pomocí `jobs get` nebo `jobs download`.
- **Stažení dalších náhledů PNG.** Na začátku se generuje jen první strana. Běžné stažení získá již vytvořené PNG. Použijte například `--preview-page 2 5`, chcete-li tyto strany vygenerovat, zkontrolovat jejich velikost a SHA-256 a uložit je. PDF se nepřekládá znovu a doba uchování se neprodlužuje.
- **Dřívější stažení PDF a zopakování SVG.** U úlohy s PDF a SVG použijte `--pdf-only` pro stažení PDF bez čekání na SVG. Selže-li jen SVG, PDF zůstane k dispozici a výsledek je částečný. `retry-svg` zopakuje pouze extrakci. Je povoleno 8 pokusů včetně prvního bez prodloužení doby uchování. Pokud se prostředí změnilo, vytvořte novou úlohu. Viz [Stažení hotového PDF a opakování SVG](/cs/docs/api/#pdfの先行公開とsvgの再試行).
- **Opakování při síťových potížích.** Při přechodné chybě se kontrola stavu zopakuje. Chyby ověření a oprávnění se vracejí okamžitě. Server může pokračovat po ukončení čekání CLI. Než vytvoříte další úlohu, zkontrolujte stejný `<jobId>`. Viz [Čekání a opakování v CLI](/cs/docs/reference/#cliの待機と再試行).

## Výstupní soubory {#成果物}

Dřívější stažení PDF, výběr stran PNG a opakování SVG popisuje [Získání PDF, PNG a SVG](/cs/docs/outputs/).

| Cesta | Obsah |
| --- | --- |
| `.render/result.pdf` | Úspěšně vytvořené PDF |
| `.render/compile.log` | Protokol překladu LaTeX |
| `.render/errors.json` | Chyby a varování ze všech průchodů. Starší varování se počítají zvlášť. |
| `.render/job.json` | Konečný stav úlohy |
| `.render/previews/page-N.png` | Náhledy až 100 stran |
| `.render/svg/manifest.json` | Přiřazení SVG k místu ve zdroji a souřadnicím v PDF |
| `.render/svg/objects/*.svg` | Samostatné SVG každého matematického výrazu nebo obrázku TikZ |

## Výstup JSON {#json出力}

Přidejte `--json` k libovolnému příkazu pro zápis jediného objektu JSON na standardní výstup bez zpráv o průběhu. Obsahuje stejný výsledek `client-core` jako běžné zobrazení a vynechává klíče API i krátkodobé tokeny.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Schémata úspěchu a chyb a návratové kódy popisuje [formát JSON rozhraní CLI](/cs/docs/reference/#cliのjson形式).

## Další písma {#追加フォント}

Nahraná písma jsou soukromá. Jen správci mohou sdílet svá písma. Ostatní mohou číst originál přes TeX. Sdílejte jen písma s povoleným dalším šířením.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Vyberte podle ID. Lze zadat opakovaně. Další písma vyžadují LuaLaTeX nebo XeLaTeX. Vyberte nejvýše 16 písem (64 MiB).

V jedné rodině lze použít samostatné soubory Regular a Bold. Názvy souborů a stylů musí být různé. Musí se lišit tloušťka, sklon nebo šířka. Variabilní písmo vyberte jako jediné z dané rodiny.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Seznam a podrobnosti písem
- `render:fonts:write` — Nahrávat, zakázat a mazat písma
- `render:fonts:share` — Sdílet se všemi (jen správci)

- Zkontrolovat potřebná písma (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnostika zdroje nebo revize pouze pro čtení — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — S `--diagnosis` zadejte jeden vzorek o délce 1–32 kódových jednotek UTF-16. Ověřují se jen samostatné znaky při jednoznačném určení řezu písma v Runtime. Neověřené znaky mohou být dostupné.
  - `tex_environment` — Požádejte správce o kontrolu balíčků TeX a jazykové podpory a zkuste to znovu.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Pouze správci (`render:fonts:write` + `render:fonts:share`)
  - Exportovat balíček písem — `fonts export pack.bin <id> [ids...]`
  - Importovat balíček písem — `fonts import pack.bin`
  - Zkontrolovat úložiště písem — `fonts diagnose` → `plan`
  - Odstranit prošlá nahrávání — `fonts diagnose --repair <plan>`

Ověřte, zda licence dovoluje použití na serveru, vložení a sdílení. Nahrávejte soubory jednotlivě bez archivu.

Pro variabilní písma použijte LuaLaTeX. Barevná písma nejsou podporována. `fonts show <id>` → `engines`.

## Protokol auditu {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` vypíše chyby včetně odmítnutí a překročení času. JSON zachová každou událost a přidá `outcome`.

S klíčem vlastníka, který umožňuje číst protokol auditu a stav systému, může textový výstup uvést, že během neúspěšného zálohování přibylo dat.
