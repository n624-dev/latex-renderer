---
slug: projects
category: Projekt
title: Förbered TeX- och ZIP-filer
description: Välj vilka filer som ska skickas, kontrollera gränserna och ställ in mallar och litteraturförteckningar för varje motor.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "e2591fb36054"
translatedFrom: "e33ba17897df"
---

## Projektets struktur {#構成}

- **Dokument med en enda fil.** Ladda upp `.tex` direkt i webbappen eller kör `n624-latex main.tex` i CLI.
- **Dokument med bilder, bibliografi eller flera källfiler.** Bevara de relativa sökvägarna. I webbappen väljer du filerna tillsammans eller en hel mapp. Du kan också packa allt i **ett ZIP-arkiv**. I CLI kan du ange en mapp direkt.
- **Skapa arkivet.** Markera mappens innehåll, till exempel `main.tex` och `images/`, när du komprimerar. Om du även tar med den överordnade mappen måste du ange en startsökväg som `project/main.tex` vid konverteringen.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Startfil och relativa sökvägar**
Som standard är huvuddokumentet `main.tex` i projektroten. Även om du väljer en `.tex` i en undermapp, exempelvis `docs/main.tex`, **är projektroten alltid kompileringens arbetskatalog**. För att från `docs/main.tex` inkludera filen `body.tex` i samma undermapp skriver du `\input{docs/body.tex}`. Skriver du `\input{body.tex}` söker kompilatorn efter `body.tex` i roten.

## Minimalt exempel med japansk text {#日本語の最小例}

Standardmotorn är **LuaLaTeX**. För att prova ett japanskt dokument, spara följande som `main.tex` med UTF-8-kodning.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Sök efter paket och typsnitt i [renderingsmiljön](/app/environment/). Listan skapas utifrån serverns container vid driftsättningen och används även av sökfunktionen i Remote MCP. Saknas ett paket, skicka motsvarande meddelande från `compile.log` till administratören.

- **Paket och klasser** — `\documentclass{article}`, `\usepackage{tikz}`
- **Typsnitt** — `Harano Aji`

## Mallar och litteraturförteckningar per motor {#エンジン別のテンプレートと書誌}

Börja med `main.tex` i UTF-8. För ett tomt dokument erbjuder redigeraren mallarna `article` och `report`. När du väljer pLaTeX eller upLaTeX finns även den japanska mallen `jsarticle`. LuaLaTeX-klassen `ltjsarticle` ovan kräver en miljö med den japanska samlingen.

| Motor | Exempel på dokumentklass | Exempel på typsnittsinställning | Traditionell BibTeX-litteraturförteckning | Biber-litteraturförteckning med `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` eller `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Typsnittskartor i den japanska körmiljön | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Typsnittskartor i den japanska körmiljön | pBibTeX, `jplain` | Biber |

pLaTeX och upLaTeX kräver den japanska samlingen. `fontspec` fungerar med LuaLaTeX och XeLaTeX. Exemplen i tabellen testas i UTF-8. Om du vill redigera filer i Shift_JIS eller EUC-JP i redigeraren kan du läsa om att [förbereda en UTF-8-kopia](/sv/docs/web/#ブラウザーで文書を編集する).

Dokumentet avgör hur litteraturförteckningen behandlas. En traditionell litteraturförteckning använder `\bibliographystyle{plain}` (`jplain` i de japanska exemplen) och `\bibliography{references}`. För Biber lägger du `\usepackage[backend=biber]{biblatex}` och `\addbibresource{references.bib}` i ingressen och `\printbibliography` i brödtexten. Båda kräver `\cite{sample}` och en `.bib`-fil med motsvarande post. Kombinationerna i tabellen är de representativa exempel där CI för renderaravbildningen kontrollerar att citeringar och litteraturförteckning har lösts.

## Sparade projekt och versioner {#保存projectと改訂}

Kontrollera teckensnittens sparade filnamn, versioner och ID:n i versionsmenyn före nästa konvertering. Visa extra teckensnitt i konverteringshistoriken eller teckensnittskontrollen. Om samma registrering är tillgänglig visas även familj och stil. Obekräftade versioner ersätts inte med aktuella.

Dokument som konverteras i webbappen (`/app/`) sparas i projekt.

- **Automatiska versioner.** Varje ny kombination av innehåll, huvuddokument, motor och utdataformat sparas som en projektversion. Äldre versioner finns kvar i historiken. En ändring av teckensnitt eller författarprofil skapar också en ny version.
- **Konvertera en tidigare version.** Klicka på **Konvertera igen** för att använda det sparade dokumentet och dess motor. Om du väljer andra utdataformat här läggs resultatet till i samma versions konverteringshistorik.
- **Delning och borttagning.** Webbappen, CLI, HTTP-API:t och MCP delar användarens projekt och versioner. När du tar bort ett projekt döljs posten. Befintliga in- och utdata rensas enligt lagringstiden. Kontakta administratören om du behöver fullständig omedelbar radering. Underlag som aktiva versioner hänvisar till räknas mot användarens kvot. Se [Delning och lagring](/sv/docs/reference/#保存プロジェクトの共有-保持). Efter borttagning kan du inte hämta versionernas ZIP-filer med källkod. Spara de du behöver först.

Öppna versionsmenyn (…) för att se konverteringar och välja slutversion. När projektet raderas försvinner utkastet. ZIP-filen för senaste versionen saknar osparade ändringar.

**[Lagring och versionsrensning](/app/storage/)**

Välj vid behov ett projekt och radera gamla versioner. Versioner raderas direkt och permanent. Utrymme frigörs när lagringstid och säkerhetskopieringsskydd löpt ut.

### Ändra hur resultat sparas {#project-output-retention}

**Ta bort oskyddade resultat** — Bekräfta inom 15 minuter. Bara resultat som markerats för borttagning på den här sidan blir genast otillgängliga. Utrymme kan frigöras senare vid rensning. Varje sida visar hur länge du kan tillämpa ändringarna. Lagringstiden för varje resultat visas separat.

**Nästa sida utan att ta bort** lämnar sidan oförändrad. Knappen för borttagning visar hur många resultat som tas bort enbart från den här sidan. Efter bekräftelsen ser du hur många som togs bort. Välj **Granska återstående kandidater** om det finns en sida till.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` anger tiden för nya jobb. `inherit` återställer aktuellt standardvärde. Kontrollera `plan.job` innan du ändrar ett jobb med `target`. En kortare tid kan löpa ut direkt.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Läget gäller nya jobb. Befintligt skydd gäller tills du tar bort det. Slutversionen sparas i alla lägen. Fel och delvis lyckade jobb ersätter inte det senaste lyckade jobbet. Bara skyddade resultat säkerhetskopieras. Loggar och förhandsvisningar har egna tidsgränser.

- `timed` — Tidsbegränsat
- `final` — Bara slutversionen (standard)
- `latest` — Av lyckade jobb med samma regel sparas det som togs emot sist. Ett tidigare jobb som blir klart senare behåller sin ursprungliga tidsgräns. `immediate=true` — När ett nyare jobb lyckas köas det föregående resultatet för borttagning, utom för slutversioner och jobb med PDF-granskning.
- `all` — Alla lyckade jobb
- `individual` — Aktivera `individual` före `pin`. Du kan använda `release` i alla lägen.

Om administratören blockerar ny långtidslagring visas fortfarande det aktuella läget. Du kan byta till `timed` eller `final` och avsluta befintlig långtidslagring.

Om servern eller kontot inte tillåter lagring utan tidsgräns får resultaten i nya projekt en tidsgräns oavsett standardval. Resultat som redan sparats utan tidsgräns finns kvar.

Granska och förklara följderna. Upprepa med `planHash` först efter bekräftelse. När skyddet tas bort kan resultat löpa ut direkt. `release-all` tar bort allt extra skydd. Slutversionen är fortfarande skyddad.

`{"change":"release-all"}` — Kontrollera summorna för alla sidor i `plan.releaseAll` innan du tar bort projektet. Där visas antal jobb (`count`), antal byte (`bytes`) och antal jobb som löper ut direkt (`expireNow`). Läget ändras inte. Förhandsgranska igen om listan ändras.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Slutversion av ett projekt {#project-final-version}

Projektägaren kan markera ett avslutat jobb från en viss sparad version som slutversion om den publicerade PDF-filen ännu är giltig. PDF-filen och publicerade SVG-resultat sparas utan tidsgräns så länge jobbet är valt. Separat skydd finns kvar när du ändrar slutversionen. Ta bort båda skydden innan du tar bort ett jobb eller projekt eller försöker skapa SVG igen.

På projektsidan i webbappen väljer du **Välj som slutversion** i konverteringshistoriken eller **Ta bort slutversion** för att ta bort valet. Utan annat skydd gäller den ursprungliga tidsgränsen igen. Filer vars tid gått ut kan raderas direkt. I MCP läser du valet med `get_project_final_version` och ändrar det med `update_project_final_version`. Ändringar via direkt Remote MCP och offentlig MCP kräver `mcp:delete`. En AI-klient måste förklara effekten och få din bekräftelse innan den ersätter eller tar bort valet.

Läs `selectionRevision` med [`projects final`](/sv/docs/cli/#project-final-version). Skicka värdet till `projects mark-final` för att ändra valet eller till [`projects unmark-final`](/sv/docs/cli/#project-final-version) för att ta bort det. När du markerar ett jobb får du utelämna token bara om valet aldrig har ändrats.

Ägaren kan också använda `GET` och `PATCH` på `/api/v1/projects/{projectId}/final-version` med en API-nyckel eller på `/app/api/v1/projects/{id}/final-version` med en webbläsarsession. API-nyckeln behöver behörigheten `render:project:state:read` för läsning och `render:project:state:write` för ändringar. Vid PATCH via en webbläsarsession kräver webbappen sitt eget ursprung i huvudet `Origin` och CSRF-token i huvudet `X-CSRF-Token`. Skicka det lästa värdet som `expectedSelectionRevision` i PATCH (`null` om valet aldrig har ändrats) och ett `target` med `revisionId` och `jobId`. Skicka `target: null` för att ta bort valet. Läs valet igen efter `409 FINAL_VERSION_CHANGED`.

### Åtkomst till jobb i delade projekt {#共有-project-の-job-アクセス}

Tabellen gäller vanliga jobb som är knutna till en sparad version. Projektägaren ser jobb som skapats på alla fyra sätten i historiken. I MCP- och HTTP-historiken anger `detailAccess: "different_connection"` att jobbets detaljer inte kan öppnas via den aktuella anslutningen. Andra användares jobb och projekt är inte tillgängliga. Även en post märkt `available` kräver rätt behörighet och att jobbet har en status som tillåter åtgärden.

| Åtkomstsätt | Revisionshistorik     | Jobbstatus                                                                                  | Utdatafiler                | Åtgärder för befintliga jobb                                                                                                                                                                |
| ----------- | --------------------- | ------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webbapp     | Inloggad projektägare | Alla användarens egna jobb                                                                  | Alla användarens egna jobb | Användaren kan avbryta eller ta bort egna jobb. Ett nytt försök kräver aktiva autentiseringsuppgifter för att rendera jobbet, inklusive den interna Remote MCP-identiteten där den används. |
| Remote MCP  | `mcp:read`            | `mcp:read` och användarens dedikerade Remote MCP-tjänstekonto                               | Samma krav som för status  | Samma tjänstekonto med `mcp:cancel` för att avbryta, `mcp:delete` för att ta bort eller `mcp:render` för att försöka igen.                                                                  |
| Local MCP   | `render:read:own`     | Jobbtoken som förnyats med en nyckel i samma rotationskedja som jobbets ursprungliga nyckel | Samma krav som för status  | Samma rotationskedja. Avbrott och borttagning kräver en förnyad jobbtoken. Ett nytt försök kräver `render:create`.                                                                          |
| HTTP-API    | `render:read:own`     | Giltig token för det aktuella jobbet                                                        | Samma krav som för status  | Avbrott och borttagning kräver en giltig jobbtoken. Ett nytt försök kräver `render:create` och en nyckel i samma rotationskedja som jobbets ursprungliga nyckel.                            |

För att avbryta eller ta bort med en förnyad biljett behöver nyckeln även `render:create`.

Förnyelse av jobbtoken via HTTP kräver `render:read:own` och en nyckel i samma rotationskedja som jobbets ursprungliga nyckel. När ett jobb skapas kan en token utfärdas med `render:create`. Vid en vanlig rotation av en API-nyckel efter att rotationsspårning införts övertar den aktiva efterföljande nyckeln åtkomsten inom ramen för sina behörigheter. Den gamla nyckeln och dess token slutar fungera. Oberoende utfärdade nycklar för samma tjänstekonto kan läsa den delade historiken med läsbehörighet och skapa nya jobb från delade versioner med behörighet att skapa jobb. Åtgärder för befintliga jobb är förbehållna den ursprungliga rotationskedjan. En återkallelse i sig överför ingen åtkomst. Rotationer före införandet av spårningen överför inte heller någon åtkomst.

Jobbets status och utdatafilernas lagringstid gäller fortfarande. Förhandsvisningar av utkast har egna läsregler.

### Redigera i webbläsaren {#ブラウザーで編集する}

Öppna ett sparat projekt och välj **Redigera TeX**. Ändringarna sparas i utkastet. Kompileringen startar när du gör en paus i skrivandet och uppdaterar PDF-filen om den lyckas. Misslyckas förhandsvisningen kan du se den senaste tillgängliga PDF-filen och vilken utkastversion den motsvarar.

Nya projekt öppnas med en tom `main.tex`. Så länge huvuddokumentet är tomt kan du börja från en mall. För att fortsätta från en sparad version, välj **Redigera från denna version**. Bekräfta innan ett befintligt utkast ersätts.

Om du bara vill kompilera vid behov, stäng av **Kompilera automatiskt** och klicka på **Kompilera**. Välj **⋯** → **Spara en version** → **Utdata för den sparade versionen** och klicka på **Spara en version** för att spara utkastet med inställningarna. För att få SVG öppnar du den sparade versionen och väljer **Konvertera igen**.
Redigeraren visar kompileringens status och förhandsvisningen medan du arbetar.

## Filer som inte skickas {#送信から除外されるもの}

- **Automatisk uteslutning.** CLI hoppar över `.git`, `node_modules`, `.n624-latex.json`, `.render` och LaTeX-hjälpfiler som `.aux`. Symboliska länkar avvisas.
- **Filer som inte stöds.** Om en mapp innehåller en fil med otillåtet tillägg skriver CLI ut sökvägen och avbryter. För att behålla ett projektinnehåll som `README.md` utan att skicka det, lägg till en rad med sökvägsmönstret i `.latexrenderignore` i projektroten: `README.md`. Servern kontrollerar samma filändelseregler i ZIP-arkivet.
- **Tillåtna filändelser** (oberoende av skiftläge)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst`-filer innehåller bibliografistilar för BibTeX och får ligga i undermappar. Om en egen stil har en filändelse som saknas i listan, prata med administratören innan du byter den.

## Gränser {#制限}

- **Antal filer.** Högst 500.
- Använd högst 10 delar i sökvägen inklusive filnamnet. Varje namn får ha högst 200 tecken och 255 UTF-8-byte. Byt namn på sökvägar som bara skiljer sig i skiftläge eller Unicode-normalisering.
- **Standardstorlekar.** 20 MiB för ZIP-arkivet, 100 MiB totalt efter uppackning och 20 MiB per fil.
- **Startfil.** Relativ sökväg till en `.tex` i underlaget. Som standard används `main.tex` i roten.
- **Säkerhet.** Skalåtkomst från TeX (inklusive `\write18`), externa kommandon och externa nätverksanslutningar är avstängda. Paketfunktioner som startar externa program kan inte användas.
- **Resurser.** Administratören bestämmer tidsgränser, lagringskvot per användare och hur länge resultaten sparas.
