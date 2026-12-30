---
slug: projects
category: Projekter
title: Klargør TeX- og ZIP-filer
description: Vælg de filer, der skal sendes, kontroller grænserne, og konfigurer skabeloner og litteraturlister for hver motor.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "b958e25aa72a"
translatedFrom: "e33ba17897df"
---

## Projektstruktur {#構成}

- **Dokument i en enkelt fil.** Upload `.tex` direkte i webappen, eller kør `n624-latex main.tex` i CLI.
- **Dokument med billeder, bibliografi eller flere kildefiler.** Bevar de relative stier. I webappen vælger du filerne samlet eller en hel mappe. Du kan også pakke alt i **ét ZIP-arkiv**. I CLI kan du angive en mappe direkte.
- **Opret ZIP-arkivet.** Vælg mappens indhold, f.eks. `main.tex` og `images/`, når du komprimerer. Tager du den overordnede mappe med, skal du angive en startsti som `project/main.tex` ved konvertering.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Startfil og relative stier**
Standardhoveddokumentet er `main.tex` i projektets rodmappe. Selvom du vælger en `.tex` i en undermappe, f.eks. `docs/main.tex`, **er projektets rodmappe altid arbejdsmappen for kompileringen**. For at inkludere den tilstødende fil fra `docs/main.tex` angiver du `body.tex` med stien `\input{docs/body.tex}`. Skriver du `\input{body.tex}`, vil kompileren lede efter `body.tex` i rodmappen.

## Minimalt eksempel med japansk tekst {#日本語の最小例}

Standardmotoren er **LuaLaTeX**. Vil du prøve et japansk dokument, kan du gemme følgende som `main.tex` med UTF-8-kodning.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Søg efter tilgængelige pakker og skrifttyper i [renderingsmiljøet](/app/environment/). Listen dannes ud fra serverens container ved udrulning og bruges også til søgning i Remote MCP. Hvis en pakke mangler, skal du sende administratoren den tilhørende besked fra `compile.log`.

- **Pakker og klasser** — `\documentclass{article}`, `\usepackage{tikz}`
- **Skrifttyper** — `Harano Aji`

## Skabeloner og litteraturlister efter motor {#エンジン別のテンプレートと書誌}

Begynd med `main.tex` i UTF-8. Til et tomt dokument tilbyder editoren skabelonerne `article` og `report`. Når du vælger pLaTeX eller upLaTeX, tilbyder den også den japanske skabelon `jsarticle`. LuaLaTeX-klassen `ltjsarticle` ovenfor kræver et miljø med den japanske samling.

| Motor | Eksempel på dokumentklasse | Eksempel på skrifttypeopsætning | Traditionel BibTeX-litteraturliste | Biber-litteraturliste med `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` eller `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Skrifttypekort i det japanske køretidsmiljø | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Skrifttypekort i det japanske køretidsmiljø | pBibTeX, `jplain` | Biber |

pLaTeX og upLaTeX kræver den japanske samling. `fontspec` virker med LuaLaTeX og XeLaTeX. Eksemplerne i tabellen testes i UTF-8. Hvis du vil redigere filer i Shift_JIS eller EUC-JP i editoren, kan du læse om at [klargøre en UTF-8-kopi](/da/docs/web/#ブラウザーで文書を編集する).

Dokumentet bestemmer, hvordan litteraturlisten behandles. En traditionel litteraturliste bruger `\bibliographystyle{plain}` (`jplain` i de japanske eksempler) og `\bibliography{references}`. Til Biber skal du sætte `\usepackage[backend=biber]{biblatex}` og `\addbibresource{references.bib}` i præamblen og `\printbibliography` i brødteksten. Begge dele kræver `\cite{sample}` og en `.bib`-fil med den tilsvarende post. Kombinationerne i tabellen er de repræsentative eksempler, hvor CI for renderer-imaget kontrollerer, at citater og litteraturliste er opløst.

## Gemte projekter og versioner {#保存projectと改訂}

Åbn revisionens menu før ny konvertering for at se de gemte filnavne, versioner og ID’er for skrifttyper. Udvid ekstra skrifttyper i konverteringshistorikken eller skrifttypekontrollen. Du ser også familie og stil, hvis samme registrering er tilgængelig. Ubekræftede versioner erstattes ikke med aktuelle.

Dokumenter, der konverteres i webappen (`/app/`), gemmes i projekter.

- **Automatiske versioner.** Hver ny kombination af indhold, hoveddokument, motor og outputformater gemmes som en projektversion. Tidligere versioner bevares i historikken. Hvis du ændrer fontvalg eller forfatterprofil, oprettes der også en ny version.
- **Konvertér en tidligere version.** Klik på **Konverter igen** for at bruge det gemte dokument og den gemte motor. Hvis du ændrer outputformatet her, føjes resultatet til samme versions konverteringshistorik.
- **Deling og sletning.** Webappen, CLI, HTTP-API'et og MCP deler brugerens projekter og versioner. Når et projekt slettes, skjules dets post. Eksisterende input og output ryddes efter deres opbevaringstid. Kontakt administratoren, hvis fuldstændig sletning er nødvendig med det samme. Input, som aktive versioner henviser til, tæller med i brugerens kvote. Se [Deling og opbevaring](/da/docs/reference/#保存プロジェクトの共有-保持). Efter sletning kan du ikke hente ZIP-filer med versionernes kildefiler. Gem dem, du har brug for, først.

Åbn versionsmenuen (…) for at se konverteringer og vælge den endelige version. Kladden slettes med projektet. Den nyeste versions ZIP udelader ikke-gemte ændringer.

**[Lager og oprydning i versioner](/app/storage/)**

Vælg om nødvendigt et projekt og slet gamle versioner. Versioner slettes straks og permanent. Plads frigives efter udløb og ophør af backupbeskyttelse.

### Skift hvordan resultater gemmes {#project-output-retention}

**Slet ubeskyttede resultater** — Bekræft inden for 15 minutter. Kun resultater, der er markeret til sletning på denne side, bliver straks utilgængelige. Oprydning kan frigøre plads senere. Hver side viser fristen for at anvende ændringerne. Opbevaringsfristen for hvert resultat vises separat.

**Næste side uden at slette** lader denne side være uændret. Sletningsknappen viser, hvor mange resultater der slettes alene fra denne side. Efter bekræftelsen kan du se, hvor mange der blev slettet. Vælg **Gennemgå de resterende kandidater**, hvis der er en side mere.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` angiver tiden for nye job. `inherit` gendanner den aktuelle standard. Tjek `plan.job`, før du ændrer et job med `target`. En kortere frist kan udløbe straks.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Tilstanden gælder nye job. Beskyttelsen varer, indtil du fjerner den. Slutversionen gemmes i alle tilstande. Fejl og delvis vellykkede job erstatter ikke det seneste vellykkede job. Kun beskyttede resultater sikkerhedskopieres. Logfiler og forhåndsvisninger har egne frister.

- `timed` — Tidsbegrænset
- `final` — Kun slutversionen (standard)
- `latest` — Af vellykkede job med samme regel gemmes det, der blev modtaget sidst. Et tidligere job, der bliver færdigt senere, beholder sin oprindelige frist. `immediate=true` — Når et nyere job lykkes, sættes det forrige resultat i kø til sletning, medmindre det er en slutversion eller har en PDF-gennemgang.
- `all` — Alle vellykkede job
- `individual` — Aktivér `individual` før `pin`. Du kan bruge `release` i alle tilstande.

Hvis administratoren blokerer ny langtidsopbevaring, kan du stadig se den aktuelle tilstand. Du kan skifte til `timed` eller `final` og ophæve eksisterende langtidsopbevaring.

Hvis serveren eller kontoen ikke tillader lagring uden tidsbegrænsning, udløber resultaterne i nye projekter uanset standardvalget. Resultater, der allerede er gemt uden tidsbegrænsning, bevares.

Gennemgå og forklar følgerne. Gentag først med `planHash` efter bekræftelse. Resultater kan udløbe straks efter frigivelse. `release-all` fjerner al ekstra beskyttelse. Den endelige version er stadig beskyttet.

`{"change":"release-all"}` — Tjek summerne for alle sider i `plan.releaseAll`, før du sletter projektet. Du ser antal job (`count`), antal byte (`bytes`) og antal job, der udløber straks (`expireNow`). Tilstanden ændres ikke. Se forhåndsvisningen igen, hvis listen ændres.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Slutversion af et projekt {#project-final-version}

Projektejeren kan markere et afsluttet job fra en bestemt gemt version som slutversion, hvis det publicerede PDF-dokument stadig er gyldigt. PDF-dokumentet og publicerede SVG-filer bevares uden udløbsdato, så længe jobbet er valgt. Særskilt beskyttelse bevares, når du ændrer den endelige version. Fjern begge beskyttelser, før du sletter et job eller projekt eller prøver SVG igen.

På projektsiden i webappen bruger du **Vælg som slutversion** i konverteringshistorikken eller **Fjern slutversion** for at fjerne valget. Uden anden beskyttelse gælder den oprindelige frist igen. Udløbne filer kan blive slettet straks. I MCP læser du valget med `get_project_final_version` og ændrer det med `update_project_final_version`. Ændringer via direkte Remote MCP og offentlig MCP kræver `mcp:delete`. En AI-klient skal forklare virkningen og få din bekræftelse, før den erstatter eller fjerner valget.

Læs `selectionRevision` med [`projects final`](/da/docs/cli/#project-final-version). Send værdien til `projects mark-final` for at ændre valget eller til [`projects unmark-final`](/da/docs/cli/#project-final-version) for at fjerne det. Ved markering kan du kun udelade værdien, hvis valget aldrig er blevet ændret.

Ejeren kan også bruge `GET` og `PATCH` på `/api/v1/projects/{projectId}/final-version` med en API-nøgle eller på `/app/api/v1/projects/{id}/final-version` med en browsersession. API-nøglen kræver `render:project:state:read` til læsning og `render:project:state:write` til ændringer. Ved PATCH via en browsersession kræver webappen en `Origin`-header med samme oprindelse og et CSRF-token i headeren `X-CSRF-Token`. Send den læste værdi som `expectedSelectionRevision` i PATCH (`null` hvis valget aldrig er blevet ændret) og et `target` med `revisionId` og `jobId`. Brug `target: null` for at fjerne valget. Læs valget igen efter `409 FINAL_VERSION_CHANGED`.

### Adgang til job i delte projekter {#共有-project-の-job-アクセス}

Tabellen gælder almindelige job, der er knyttet til en gemt version. Projektejeren kan se job oprettet på alle fire måder i historikken. I historikken for MCP og HTTP angiver `detailAccess: "different_connection"`, at jobbets detaljer ikke kan åbnes via den aktuelle forbindelse. Andre brugeres job og projekter er utilgængelige. En post markeret med `available` kræver stadig den relevante tilladelse, og jobbet skal være i en tilstand, der tillader handlingen.

| Adgangsform | Revisionshistorik              | Jobstatus                                                                         | Resultatfiler             | Handlinger på eksisterende job                                                                                                                                                             |
| ----------- | ------------------------------ | --------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web         | Projektejer, der er logget ind | Alle brugerens egne job                                                           | Alle brugerens egne job   | Brugeren kan annullere eller slette sine job. Et nyt forsøg kræver jobbets aktive legitimationsoplysninger til rendering, herunder den interne Remote MCP-identitet, hvor det er relevant. |
| Remote MCP  | `mcp:read`                     | `mcp:read` og brugerens dedikerede Remote MCP-tjenestekonto                       | Samme krav som for status | Samme tjenestekonto med `mcp:cancel` til annullering, `mcp:delete` til sletning eller `mcp:render` til et nyt forsøg.                                                                      |
| Local MCP   | `render:read:own`              | Jobtoken fornyet med en nøgle i samme rotationskæde som jobbets oprindelige nøgle | Samme krav som for status | Samme rotationskæde. Annullering og sletning kræver et fornyet jobtoken, og et nyt forsøg kræver `render:create`.                                                                          |
| HTTP-API    | `render:read:own`              | Gyldigt jobtoken til det pågældende job                                           | Samme krav som for status | Annullering og sletning kræver et gyldigt jobtoken. Et nyt forsøg kræver `render:create` og en nøgle i samme rotationskæde som jobbets oprindelige nøgle.                                  |

For at annullere eller slette med en fornyet billet skal nøglen også have `render:create`.

Fornyelse af jobtoken via HTTP kræver `render:read:own` og en nøgle i samme rotationskæde som jobbets oprindelige nøgle. Ved joboprettelse kan der udstedes et token med `render:create`. Når en API-nøgle roteres som normalt efter indførelsen af rotationsregistrering, overtager den aktive efterfølger adgangen inden for sine tilladelser. Den gamle nøgle og dens tokens holder op med at virke. Uafhængigt udstedte nøgler til samme tjenestekonto kan se den delte historik med læsetilladelse og oprette nye job fra delte versioner med oprettelsestilladelse. Handlinger på eksisterende job er forbeholdt den oprindelige rotationskæde. Tilbagekaldelse alene overfører ingen adgang. Rotationer fra før registreringen blev indført, overfører heller ingen adgang.

Jobbets tilstand og resultatfilernes opbevaringstid gælder stadig. Forhåndsvisninger af kladder har særskilte læseregler.

### Rediger i browseren {#ブラウザーで編集する}

Åbn et gemt projekt, og vælg **Rediger TeX**. Ændringerne gemmes i kladden. Når du holder op med at skrive, starter kompileringen, og ved succes opdateres PDF-filen. Hvis forhåndsvisningen mislykkes, kan du se den seneste tilgængelige PDF og den kladdeversion, den svarer til.

Nye projekter åbnes med en tom `main.tex`. Så længe hoveddokumentet er tomt, kan du begynde med en skabelon. For at fortsætte fra en gemt version skal du vælge **Rediger fra denne version**. Bekræft, før en eksisterende kladde erstattes.

Hvis du kun vil kompilere efter behov, skal du slå **Kompilér automatisk** fra og klikke på **Kompilér**. Vælg **⋯** → **Gem en version** → **Output for den gemte version**, og klik på **Gem en version** for at bevare kladden og dens indstillinger. For at få SVG skal du åbne den gemte version og klikke på **Konverter igen**.
Editoren viser kompileringsstatus og forhåndsvisning, mens du arbejder.

## Filer, som ikke sendes med {#送信から除外されるもの}

- **Automatiske undtagelser.** CLI springer `.git`, `node_modules`, `.n624-latex.json`, `.render` og LaTeX-hjælpefiler som `.aux` over. Symbolske links afvises.
- **Ikke-understøttede filer.** Hvis du sender en mappe med en filtype, der ikke understøttes, viser CLI stien og stopper. Vil du beholde en fil som `README.md` i projektet uden at sende den med, skal du i `.latexrenderignore` i rodmappen tilføje en linje med `README.md`. Serveren kontrollerer de samme regler for filendelser i arkivet.
- **Tilladte filendelser** (uafhængigt af store og små bogstaver)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst`-filer er bibliografistile til BibTeX og må ligge i undermapper. Bruger din egen stil en filendelse, som ikke er med på listen, skal du kontakte administratoren, før du ændrer den.

## Grænser {#制限}

- **Antal filer.** Højst 500.
- Brug højst 10 dele i stien inklusive filnavnet. Hvert navn må fylde højst 200 tegn og 255 UTF-8-byte. Omdøb stier, der kun adskiller sig ved store og små bogstaver eller Unicode-normalisering.
- **Standardstørrelser.** 20 MiB for ZIP-arkivet, 100 MiB i alt efter udpakning og 20 MiB per fil.
- **Startfil.** Relativ sti til en `.tex` i inputtet. Som standard bruges `main.tex` i rodmappen.
- **Sikkerhed.** Skaladgang fra TeX (herunder `\write18`), eksterne kommandoer og eksterne netværksforbindelser er deaktiveret. Pakkefunktioner, der starter eksterne programmer, kan ikke bruges.
- **Ressourcer.** Administratoren fastsætter tidsgrænser, lagerkvote per bruger og opbevaringstid for resultater.
