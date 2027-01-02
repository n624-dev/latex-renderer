---
slug: web
category: Webová aplikace
title: Převod dokumentů v prohlížeči
description: Vytvořte PDF ze souboru TeX nebo ZIP a prohlédněte si výsledky dřívějších převodů.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "b6a4ad042bb8"
translatedFrom: "7088d0fc72bc"
---

## Vytvoření PDF v prohlížeči {#ブラウザでpdfへ変換}

**Nouzové zastavení** — Nové požadavky, prohlížení a stahování jsou zablokovány. Přenosy se přeruší. Rozpracované úlohy se vrátí do fronty a počkají, až správce obnoví provoz. I při krátkém zastavení se náhledy, kontroly PDF a testy dokumentů vrátí do fronty.

1. Otevřete [webovou aplikaci](/app/) a přihlaste se způsobem určeným správcem.
2. Vyberte soubory nebo je přetáhněte na stránku.
   - Pokud je dokument v jediném souboru, vyberte přímo `.tex`.
   - Pokud obsahuje obrázky, bibliografii nebo více souborů `.tex` (například propojených přes `\input`), vyberte všechny soubory najednou nebo zvolte složku v poli **Složka projektu**. Obojí můžete na stránku také přetáhnout, případně použít jeden `.zip`. Viz [Podporované soubory a struktura ZIP](/cs/docs/projects/).
   - Vyberete-li pouze soubory `.tex`, zvolte, zda se každý převede jako samostatný dokument, nebo všechny společně jako jeden dokument. Je-li mezi nimi `main.tex`, je předvolen společný převod.
   - Skryté soubory a nepodporované typy souborů ze složky se neodešlou. Stránka je před převodem vypíše.
3. Hlavním dokumentem (vstupním souborem) je `main.tex` na nejvyšší úrovni. Pokud chybí a souborů `.tex` je více, vyberte hlavní dokument.
   - Před odesláním prohlížeč zkontroluje, zda nechybí soubory. U chybějícího souboru zobrazí soubor a řádek, kde je na něj odkaz. Volbou **Přidat soubor** ho přidáte na očekávanou cestu. Převod můžete spustit i bez něj. Kontrola nemusí zachytit názvy vytvořené pomocí maker.
4. Klikněte na **Převést do PDF**. Po dokončení se na stránce výsledků zobrazí PDF a náhledy stran.

Vyberte složku nebo ZIP a zvolte **Nahrát bez převodu**. Dočasný Source se uloží bez vytvoření projektu nebo úlohy. Historii lze filtrovat podle stavu.

Do limitu tří úloh se počítají i úlohy s neznámým stavem. Pokud dokumenty čekají, po obnovení připojení zvolte **Odeslat znovu**. Prohlížeč obnoví kontrolu přijatých úloh.

Pokud na telefonu převádíte více dokumentů samostatně, otevřete na řádku s neúspěšným převodem **Další akce** a zvolte **Vybrat opravené soubory**.

Chcete-li použít jiný engine než LuaLaTeX, vyberte jej v části **Cíl a možnosti výstupu → Sázecí nástroj**. V [prostředí vykreslování](/app/environment/) najdete dostupné enginy i informaci, zda byly ověřeny výstupy PDF a SVG. pLaTeX a upLaTeX vyžadují na serveru japonskou jazykovou kolekci.

**Ověřit písma** Otevřete nahraný zdroj nebo nabídku uložené revize. Kontrola používá vybraný engine a písma. Písma nestahuje ani nenahrazuje. Změny uložte jako novou revizi. **Ukázkový text (volitelný)** Zadejte nejvýše 32 znaků. Některé znaky, například emoji, se počítají jako dva. Samotná registrace nepotvrzuje načtení, tvarování glyfů ani vložení do PDF. Zkontrolujte protokol a PDF.

**[Písma](/app/fonts/)** Zkontrolujte využití úložiště. Výběrem názvu zobrazíte řezy, datum přidání a licenci. Před sdílením zkontrolujte omezení vkládání u každého řezu.

Ve [správě písem](/admin/fonts/) rozbalte řádek automatických aktualizací. Uvidíte historii sdíleného písma, které jste přidali. Ostatní historie aktualizací najdete pod seznamem. Písma běžných uživatelů se každý týden neaktualizují.

**Pokud bylo odstranění odloženo** Server ponechal starou verzi a před dalším pokusem o odstranění znovu ověří, zda je to bezpečné.

Vyberte povolený zdroj. V Google Fonts a Fontsource hledejte podle názvu. U Fontsource vyberte podmnožinu. Použije se nejnovější verze ve formátu WOFF2. V GitHub Releases zadejte `owner/repository` a vyberte soubor. Předem je vybrána nejnovější stabilní verze. Nahrávání souborů má samostatné oprávnění.

Všechny styly a propojené rodiny se přidají společně. Písma vyberte v možnostech převodu nebo při ukládání revize v editoru. Vyžaduje LuaLaTeX nebo XeLaTeX. Variabilní písma jen s LuaLaTeXem. Vyberte až 16 skupin. Pro všechny řezy dohromady platí limit 64 souborů a 64 MiB. Uložte revizi pro použití písem v dalším náhledu. Stávající úlohy si verzi ponechají. Zákaz zabrání novým převodům. Verzi používanou úlohou nebo revizí nelze smazat. Po odstranění projektu už jeho revize nebrání odstranění písma.

Před opakováním převodu zkontrolujte názvy souborů a verze připnutých písem ve výsledku nebo v nabídce historie. Původní PDF zůstane beze změny. Neověřené verze se nenahradí aktuálními. V podrobnostech převodu se zobrazí také rodina a styl písma, pokud jsou k dispozici. Písma použitá v PDF najdete v podrobnostech o vytvoření.

Nahraná písma jsou soukromá. Jen správci mohou sdílet svá písma. Ostatní mohou číst originál přes TeX. Sdílejte jen písma s povoleným dalším šířením.

Před sdílením zkontrolujte podmínky každého souboru. Zobrazený zákaz akci nezablokuje. O možnosti sdílení rozhoduje správce.

## Úprava dokumentu v prohlížeči {#ブラウザーで文書を編集する}

1. V [Projektech](/app/projects/) otevřete dokument a vyberte **Upravit TeX**. Nový projekt začíná prázdným souborem `main.tex`. Můžete také použít šablonu.
2. Změny se automaticky ukládají do konceptu. Obrázky a bibliografické soubory přidáte tlačítkem **Připojit soubor**.
3. Zapněte **Automatická kompilace**, chcete-li aktualizovat PDF po přerušení psaní. Pro okamžitou aktualizaci klikněte na **Kompilovat**.
4. Kliknutím na **Uložit verzi** uložíte vstup do historie. Pomocí **Upravit z této revize** můžete pokračovat ze dříve uložené verze. Pokud už koncept existuje, před přepsáním se zobrazí žádost o potvrzení.

Soubory přidáte přes **⋯** v panelu kódu. V nabídce **⋯** vedle tlačítka kompilace můžete uložit verzi a otevřít nastavení. V nabídce zobrazení PDF najdete přiblížení a formát PNG.

Při chybě překladu zůstane zachován koncept a poslední úspěšně vytvořené PDF. Kliknutím na chybu s názvem souboru a číslem řádku přejdete na příslušný řádek. Na telefonu přepínejte mezi **Kód**, **PDF** a **Chyby**. Načítá-li se PDF pomalu, použijte **PNG (úsporný náhled)**.

Dočasné náhledy se zobrazují pouze v editoru. Chcete-li PDF uchovat, stáhněte je pomocí **Uložit PDF**.

Editor používá UTF-8. Soubor v Shift_JIS nebo EUC-JP otevřete v textovém editoru s původním kódováním, zkontrolujte znaky a uložte kopii v UTF-8. Připojte ji pod stejným názvem a potvrďte nahrazení.

## Získání vzorců a obrázků TikZ jako SVG {#数式や-tikz-を-svg-で取得する}

1. Před převodem otevřete **Cíl a možnosti výstupu** a zaškrtněte **Exportovat také vzorce a TikZ jako SVG**.
2. PDF můžete stáhnout ihned po jeho dokončení.
3. Stav **Částečný úspěch** znamená, že PDF je hotové, ale extrakce SVG selhala. Nejprve uložte PDF a případně klikněte na **Zkusit znovu jen SVG**.

Na začátku vznikne pouze náhled PNG první strany. Další se vytvoří při otevření. Během přípravy náhledů můžete stáhnout hotové PDF. Viz [Získání PDF, PNG a SVG](/cs/docs/outputs/).

## Otevření dřívějších dokumentů a výsledků {#以前の文書や結果を開く}

Časy se zobrazují v časovém pásmu prohlížeče. Při změně času porovnejte značku ① nebo ② vedle času s údaji pod nadpisem.

- **[Historie](/app/history/)** zobrazuje průběh a výsledné soubory. Na stejnou stránku výsledků se můžete vrátit i po zavření prohlížeče.
- **[Projekty](/app/projects/)** obsahují uložené dokumenty a revize. Otevřete revizi a klikněte na **Převést znovu**, chcete-li použít dřívější vstup.
- V nabídce účtu otevřete [Úložiště](/app/storage/). Výsledky se zobrazují od největších. Před výběrem výsledků ke smazání je můžete seřadit i od nejnovějších nebo nejstarších. Nejprve uložte vstupy bez projektu.
- V části **[Prostředí vykreslování](/app/environment/)** můžete hledat balíčky LaTeX a písma dostupná na serveru. Pokud se zobrazí upozornění na seznam, výsledky pocházejí z neověřeného seznamu. Při hledání balíčků se mohou zobrazit také názvy distribucí a pomocné soubory.

Historie se aktualizuje automaticky. PDF, náhled a protokol mohou vypršet zvlášť. Propadlé převody zůstanou do vypršení záznamu. Smazané převody zmizí. Při chybě zkontrolujte původní zprávu. U uložených verzí otevře odkaz na soubor a řádek editor.

Otevřete převod v historii. Podrobnosti ukazují dobu jednotlivých kroků a označují soubory a písma uvedená dokumentem. JSON obsahuje všechny záznamy. Porovnejte dvě PDF téhož projektu. Metadata, extrahovaný text a obrázky stran se ověřují zvlášť. Neověřené části se nepovažují za shodné. Odlišné strany otevřete v obou náhledech.

Názvy, vložení a podmnožiny písem v PDF se porovnávají odděleně od registrovaných verzí připnutých ke každé úloze. Nová kontrola se nespustí. Chybějící nebo neúplné záznamy se přeskočí.

Vlastník vidí důvod a lhůtu uchování v podrobnostech převodu a projektu. Před uložením zvolte **Zkontrolovat změny**. Porovnejte současný a nový termín pro vybraný výsledek. Pokud některé výsledky vyprší ihned, zobrazí se jejich počet.

Pro nové převody otevřete projekt, pro jeden nechráněný výsledek jeho podrobnosti. Do pole **Doba uchování (hodiny)** zadejte celé číslo v povoleném rozsahu nebo zvolte **Převzít dobu uchování**. Výsledek převezme dobu z projektu. Na stránce úložiště nelze odstranit konečné verze ani samostatně uchované výsledky.

Po vypršení platnosti výsledku můžete převod zopakovat z historie, pokud jsou původní vstup a úloha stále dostupné a máte oprávnění k převodu.

## Stažení vstupu {#source-downloads}

**Úložiště → Vstupní soubory** — Hledejte podle části cesty, názvu nebo ID projektu a data vytvoření (časové pásmo zařízení). Filtry lze kombinovat. Vyhledávání zahrnuje i vstupy projektů, které lze stáhnout samostatně.

Každá stránka uvádí počet zdrojů, které vyhledávání podle názvu přeskočilo kvůli chybějícímu seznamu souborů.

Přihlaste se jako vlastník vstupu. Otevřete podrobnosti vstupu z výsledku jednorázové úlohy nebo přejděte na `/app/sources/<sourceId>/`, pokud znáte ID. Stránka ukazuje dostupnost a umožní stáhnout původní ZIP či jednotlivý soubor, dokud je vstup uchováván a lze jej stáhnout.

Podrobnosti vstupu zobrazují vaše převody tohoto vstupu od nejnovějšího. Vstup a výsledky mají samostatné lhůty uchování. Podle data a enginu vyberte převod, otevřete ho nebo uložte dostupné PDF, soubory SVG či společný ZIP. Starší převody najdete na další stránce.

**Stáhnout zdroj a výsledky jako ZIP** ve výsledku jednorázové úlohy vloží původní `source.zip` a dostupné výstupy do jednoho ZIP. ZIP se zdrojem uložené revize stáhnete na stránce projektu.

U uložených projektů obsahuje ZIP soubor `source.zip` z revize použité pro úlohu.

## Veřejné a soukromé informace {#公開される情報}

- **Stránky s přihlášením.** Ve webové aplikaci (`/app/`) se přihlaste, abyste v historii a výsledcích viděli své dokumenty a převody. Do správy (`/admin/`) mají přístup pouze správci a vlastníci. Viz [Zabezpečení účtů a dokumentů](/cs/docs/security/).
- **Veřejné stránky.** Pokud se nemůžete přihlásit, zkontrolujte [stav služby](/status/) nebo [řešení potíží](/cs/docs/troubleshooting/). CLI najdete v části [Ke stažení](/downloads/) a specifikace integrace v části [Veřejné API](/cs/docs/api/).
