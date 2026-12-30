---
slug: projects
category: Projekty
title: Příprava souborů TeX a ZIP
description: Vyberte soubory k odeslání, zkontrolujte limity a nastavte šablony a bibliografii pro jednotlivé překladače.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "e3c839df6075"
translatedFrom: "e33ba17897df"
---

## Struktura projektu {#構成}

- **Jednosouborový dokument.** Ve webové aplikaci nahrajte přímo `.tex` nebo v CLI spusťte `n624-latex main.tex`.
- **Dokument s obrázky, bibliografií nebo více zdrojovými soubory.** Zachovejte relativní cesty. Ve webové aplikaci vyberte soubory najednou nebo celou složku. Vše můžete také zabalit do **jednoho ZIP**. V CLI můžete uvést přímo složku.
- **Vytvoření ZIP.** Ke kompresi vyberte obsah složky, například `main.tex` a `images/`. Přidáte-li i nadřazenou složku, bude při převodu nutné zadat cestu k hlavnímu souboru například jako `project/main.tex`.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Hlavní soubor a relativní cesty**
Výchozím hlavním dokumentem je `main.tex` v kořeni projektu. I pokud vyberete `.tex` v podsložce, například `docs/main.tex`, **pracovním adresářem překladu je vždy kořen projektu**. Potřebujete-li z `docs/main.tex` vložit `body.tex` ze stejné podsložky, napište `\input{docs/body.tex}`. Při zápisu `\input{body.tex}` bude překladač hledat `body.tex` v kořeni.

## Minimální příklad japonské sazby {#日本語の最小例}

Výchozí engine je **LuaLaTeX**. Pro vyzkoušení japonského dokumentu uložte následující ukázku do `main.tex` v UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Dostupné balíčky a písma vyhledejte v [prostředí vykreslování](/app/environment/). Seznam vzniká při nasazení z kontejneru serveru a používá jej také vyhledávání v Remote MCP. Pokud balíček chybí, pošlete správci příslušnou zprávu z `compile.log`.

- **Balíčky a třídy** — `\documentclass{article}`, `\usepackage{tikz}`
- **Písma** — `Harano Aji`

## Šablony a bibliografie podle překladače {#エンジン別のテンプレートと書誌}

Začněte souborem `main.tex` v kódování UTF-8. Pro prázdný dokument nabízí editor šablony `article` a `report`. Po výběru pLaTeX nebo upLaTeX nabídne také japonskou šablonu `jsarticle`. Třída `ltjsarticle` pro LuaLaTeX z ukázky výše vyžaduje prostředí s japonskou kolekcí.

| Překladač | Příklad třídy dokumentu | Příklad nastavení písem | Tradiční bibliografie BibTeX | Bibliografie Biber s `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` nebo `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Mapy písem v japonském běhovém prostředí | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Mapy písem v japonském běhovém prostředí | pBibTeX, `jplain` | Biber |

pLaTeX a upLaTeX vyžadují japonskou kolekci. `fontspec` funguje s LuaLaTeX a XeLaTeX. Příklady v tabulce se testují v UTF-8. Pokud chcete v editoru upravovat soubory v Shift_JIS nebo EUC-JP, přečtěte si, [jak připravit kopii v UTF-8](/cs/docs/web/#ブラウザーで文書を編集する).

Způsob zpracování bibliografie určuje dokument. Tradiční bibliografie používá `\bibliographystyle{plain}` (v japonských příkladech `jplain`) a `\bibliography{references}`. Pro Biber vložte do preambule `\usepackage[backend=biber]{biblatex}` a `\addbibresource{references.bib}` a do textu `\printbibliography`. V obou případech potřebujete `\cite{sample}` a soubor `.bib` s odpovídající položkou. Kombinace v tabulce jsou reprezentativní příklady, u nichž CI obrazu rendereru kontroluje vyřešené citace a bibliografii.

## Uložené projekty a revize {#保存projectと改訂}

V nabídce revize před dalším převodem zkontrolujte názvy souborů, verze a ID uložených písem. V historii převodů nebo při kontrole písem rozbalte další písma. Pokud je dostupný stejný záznam, uvidíte i rodinu a styl. Neověřené verze se nenahrazují aktuálními.

Dokumenty převedené ve webové aplikaci (`/app/`) se ukládají do projektů.

- **Automatické vytváření revizí.** Každá nová kombinace obsahu, hlavního dokumentu, enginu a výstupních formátů se uloží jako revize projektu. Předchozí revize zůstávají v historii. Změna výběru písem nebo autorského profilu také vytvoří novou revizi.
- **Převod starší revize.** Klikněte na **Převést znovu** pro použití uloženého dokumentu a enginu. Pokud zde změníte výstupní formát, výsledek se přidá do historie převodů stejné revize.
- **Sdílení a odstranění.** Webová aplikace, CLI, HTTP API a MCP sdílejí projekty a revize uživatele. Odstranění projektu skryje jeho záznam. Existující vstupy a výstupy se čistí podle doby uchování. Pokud potřebujete okamžité úplné vymazání, obraťte se na správce. Vstupy odkazované aktivními revizemi se započítávají do kvóty uživatele. Viz [Sdílení a uchování](/cs/docs/reference/#保存プロジェクトの共有-保持). Po smazání nelze stáhnout zdrojové ZIP soubory jednotlivých verzí. Potřebné soubory si nejprve uložte.

V nabídce revize (…) najdete převody a vyberete finální verzi. Smazání projektu odstraní i koncept. ZIP nejnovější revize neobsahuje neuložené změny.

**[Úložiště a úklid revizí](/app/storage/)**

Podle potřeby vyberte projekt a smažte staré revize. Revize se ihned nevratně smažou. Místo se uvolní po uplynutí lhůt a ochrany záloh.

### Změnit uchování výstupů {#project-output-retention}

**Smazat nechráněné výsledky** — Potvrďte do 15 minut. Ihned přestanou být dostupné pouze výsledky označené ke smazání na této stránce. Místo se může uvolnit později při čištění. Na každé stránce je uvedeno, dokdy můžete změny použít. Termín uchování každého výsledku je uveden zvlášť.

Volba **Další stránka bez mazání** ponechá tuto stránku beze změn. Tlačítko pro smazání ukazuje počet výsledků ke smazání pouze z této stránky. Po potvrzení zkontrolujte, kolik výsledků bylo smazáno. Pokud je k dispozici další stránka, vyberte **Zkontrolovat zbývající výsledky**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` nastaví dobu pro nové úlohy. `inherit` obnoví aktuální výchozí hodnotu. Při použití `target` před změnou úlohy zkontrolujte `plan.job`. Zkrácení může způsobit okamžité vypršení.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Režim platí pro nové úlohy. Ochrana trvá do odvolání. Konečná verze zůstává v každém režimu. Neúspěch ani částečný úspěch nenahradí poslední úspěch. Zálohují se jen chráněné výsledky. Protokoly a náhledy mají vlastní lhůty.

- `timed` — Na dobu určitou
- `final` — Jen konečná verze (výchozí)
- `latest` — Z úspěšných úloh se stejným pravidlem se uchová poslední přijatá. Dříve přijatá úloha dokončená později si ponechá původní lhůtu. `immediate=true` — Po úspěchu novější úlohy se předchozí výsledek zařadí do fronty ke smazání, kromě finální verze a úloh s recenzí PDF.
- `all` — Všechny úspěchy
- `individual` — Před použitím `pin` nastavte režim `individual`. Příkaz `release` funguje v každém režimu.

Pokud správce zakáže nové dlouhodobé uchování výsledků, aktuální režim zůstane viditelný. Můžete přepnout na `timed` nebo `final` a zrušit stávající uchování.

Pokud server nebo účet nepovoluje časově neomezené uchování, výsledky nových projektů mají omezenou platnost bez ohledu na výchozí režim. Výsledky již uložené bez omezení zůstanou zachovány.

Zkontrolujte a vysvětlete dopady. Až po potvrzení zopakujte s `planHash`. Po zrušení ochrany může platnost ihned skončit. `release-all` zruší veškerou dodatečnou ochranu. Finální verze zůstane chráněná.

`{"change":"release-all"}` — Před smazáním projektu zkontrolujte v `plan.releaseAll` součty za všechny stránky. Uvidíte počet úloh (`count`), počet bajtů (`bytes`) a počet úloh, které ihned vyprší (`expireNow`). Režim zůstává stejný. Při změně seznamu zopakujte náhled.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Finální verze projektu {#project-final-version}

Vlastník projektu může označit dokončenou úlohu konkrétní uložené revize jako finální, pokud její zveřejněné PDF ještě nevypršelo. PDF a zveřejněné výstupy SVG se uchovávají bez omezení, dokud je úloha vybraná. Samostatná ochrana zůstává i po změně finální verze. Před smazáním úlohy či projektu nebo opakováním tvorby SVG zrušte obě ochrany.

Na stránce projektu ve webové aplikaci zvolte v historii převodů **Nastavit jako finální verzi**, nebo výběr zrušte pomocí **Zrušit finální verzi**. Bez další ochrany opět platí původní lhůta. Po jejím uplynutí mohou být soubory ihned smazány. V MCP výběr přečtete nástrojem `get_project_final_version` a změníte nástrojem `update_project_final_version`. Změny přes přímý Remote MCP a veřejný MCP vyžadují `mcp:delete`. Klient AI musí před nahrazením nebo zrušením výběru vysvětlit důsledek a získat vaše potvrzení.

Příkazem [`projects final`](/cs/docs/cli/#project-final-version) zjistíte aktuální hodnotu `selectionRevision`. Při změně výběru ji předejte příkazu `projects mark-final`, při zrušení příkazu [`projects unmark-final`](/cs/docs/cli/#project-final-version). Při označování lze token vynechat pouze tehdy, pokud se výběr ještě nikdy nezměnil.

Vlastník může také použít `GET` a `PATCH` na `/api/v1/projects/{projectId}/final-version` s klíčem API nebo na `/app/api/v1/projects/{id}/final-version` s relací prohlížeče. Klíč API potřebuje oprávnění `render:project:state:read` ke čtení a `render:project:state:write` ke změnám. Při požadavku PATCH z relace prohlížeče aplikace vyžaduje hlavičku `Origin` se stejným původem a token CSRF v hlavičce `X-CSRF-Token`. V požadavku PATCH pošlete načtenou hodnotu jako `expectedSelectionRevision` (`null`, pokud se výběr ještě nikdy nezměnil) a `target` s údaji `revisionId` a `jobId`. Pro zrušení pošlete `target: null`. Po chybě `409 FINAL_VERSION_CHANGED` načtěte výběr znovu.

### Přístup k úlohám ve sdíleném projektu {#共有-project-の-job-アクセス}

Tabulka platí pro běžné úlohy přiřazené k uložené revizi. Vlastník projektu vidí v historii úlohy vytvořené všemi čtyřmi způsoby. V historii MCP a HTTP označuje `detailAccess: "different_connection"` úlohu, jejíž podrobnosti nelze otevřít z aktuálního připojení. Úlohy a projekty jiných uživatelů nejsou dostupné. I u položky označené `available` se kontroluje oprávnění k dané operaci a stav úlohy.

| Způsob přístupu | Historie revize              | Stav úlohy                                                                 | Výstupy                        | Operace s existující úlohou                                                                                                                                |
| --------------- | ---------------------------- | -------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web             | Přihlášený vlastník projektu | Všechny úlohy tohoto uživatele                                             | Všechny úlohy tohoto uživatele | Uživatel může rušit a mazat vlastní úlohy. Opakování vyžaduje platné přihlašovací údaje pro vykreslování dané úlohy, případně interní identitu Remote MCP. |
| Remote MCP      | `mcp:read`                   | `mcp:read` a vyhrazený servisní účet Remote MCP daného uživatele           | Stejně jako u stavu            | Stejný servisní účet a oprávnění `mcp:cancel` pro zrušení, `mcp:delete` pro smazání nebo `mcp:render` pro opakování.                                       |
| Local MCP       | `render:read:own`            | Token úlohy obnovený klíčem ze stejné řady obměn jako původní klíč úlohy | Stejně jako u stavu            | Stejná řada obměn klíčů. Zrušení a smazání vyžadují obnovený token úlohy, opakování oprávnění `render:create`.                                           |
| HTTP API        | `render:read:own`            | Platný token pro danou úlohu                                               | Stejně jako u stavu            | Zrušení a smazání vyžadují platný token úlohy. Opakování vyžaduje `render:create` a klíč ze stejné řady obměn jako původní klíč úlohy.                   |

Ke zrušení nebo odstranění úlohy s obnoveným lístkem potřebuje klíč také `render:create`.

Obnovení tokenu přes HTTP vyžaduje `render:read:own` a klíč ze stejné řady obměn jako původní klíč úlohy. Při vytvoření úlohy lze token vydat s oprávněním `render:create`. Při běžné obměně klíče API po zavedení evidence obměn přebírá přístup aktivní nástupnický klíč v rozsahu svých oprávnění. Původní klíč a jeho tokeny přestanou fungovat. Nezávisle vydané klíče téhož servisního účtu mohou s oprávněním ke čtení zobrazit sdílenou historii a s oprávněním k vytváření zakládat nové úlohy ze sdílených revizí. Operace s existujícími úlohami zůstávají omezené na původní řadu obměn klíčů. Samotné odvolání klíče přístup nepřenáší. Přístup se nedědí ani při obměnách provedených před zavedením jejich evidence.

Nadále platí omezení podle stavu úlohy a doby uchování výstupů. Náhledy konceptů mají vlastní pravidla přístupu ke čtení.

### Úpravy v prohlížeči {#ブラウザーで編集する}

Otevřete uložený projekt a vyberte **Upravit TeX**. Změny se ukládají do konceptu. Když přestanete psát, začne překlad a po jeho úspěšném dokončení se aktualizuje PDF. Pokud se vytvoření náhledu nezdaří, uvidíte poslední dostupné PDF a verzi konceptu, které odpovídá.

Nový projekt se otevírá s prázdným `main.tex`. Dokud je hlavní dokument prázdný, můžete začít ze šablony. Pokud chcete pokračovat z uložené verze, vyberte **Upravit z této revize**. Existující koncept před nahrazením potvrďte.

Chcete-li překládat jen na vyžádání, vypněte **Automatická kompilace** a použijte **Kompilovat**. Vyberte **⋯** → **Uložit verzi** → **Výstupy uložené verze** a klikněte na **Uložit verzi**, čímž uložíte koncept i jeho nastavení. Pro získání SVG otevřete uloženou revizi a klikněte na **Převést znovu**.
Editor při práci zobrazuje stav překladu a náhled.

## Soubory vyloučené z odesílání {#送信から除外されるもの}

- **Automatické vyloučení.** CLI vynechává `.git`, `node_modules`, `.n624-latex.json`, `.render` a pomocné soubory LaTeX, například `.aux`. Symbolické odkazy odmítá.
- **Nepodporované soubory.** Pokud odesílaná složka obsahuje nepodporovanou příponu, CLI vypíše cestu a zastaví se. Chcete-li v projektu ponechat soubor jako `README.md`, ale neodesílat jej, přidejte do `.latexrenderignore` v kořeni řádek `README.md`. Server v ZIP kontroluje stejná pravidla pro přípony.
- **Podporované přípony** (bez rozlišení malých a velkých písmen)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  Soubory `.bst` obsahují bibliografické styly BibTeX a mohou být v podsložkách. Pokud vlastní styl používá neuvedenou příponu, před její změnou se poraďte se správcem.

## Limity {#制限}

- **Počet souborů.** Nejvýše 500.
- Cesta může mít nejvýše 10 částí včetně názvu souboru. Každý název může mít až 200 znaků a 255 bajtů v UTF-8. Přejmenujte cesty, které se liší jen velikostí písmen nebo normalizací Unicode.
- **Výchozí velikosti.** 20 MiB pro ZIP, 100 MiB celkem po rozbalení a 20 MiB na soubor.
- **Hlavní soubor.** Relativní cesta k `.tex` ve vstupu. Výchozí je `main.tex` v kořeni.
- **Zabezpečení.** Přístup TeXu k shellu (včetně `\write18`), spouštění externích příkazů a přístup k externí síti jsou vypnuté. Funkce, které spouštějí externí programy, nejsou dostupné.
- **Prostředky.** Správce nastavuje časové limity, úložnou kvótu uživatele a dobu uchování výsledků.
