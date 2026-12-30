---
slug: projects
category: Prosjekter
title: Klargjør TeX- og ZIP-filer
description: Velg filene som skal sendes, kontroller grensene og sett opp maler og litteraturlister for hver motor.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "321d11b5017f"
translatedFrom: "e33ba17897df"
---

## Prosjektstruktur {#構成}

- **Dokument i én fil.** Last opp `.tex` direkte i nettappen, eller kjør `n624-latex main.tex` i CLI.
- **Dokument med bilder, bibliografi eller flere kildefiler.** Behold de relative stiene. I nettappen velger du filene samlet eller en hel mappe. Du kan også pakke alt i **ett ZIP-arkiv**. I CLI kan du oppgi en mappe direkte.
- **Lag ZIP-arkivet.** Velg innholdet i mappen, for eksempel `main.tex` og `images/`, når du komprimerer. Tar du med den overordnede mappen, må du angi en startsti som `project/main.tex` ved konvertering.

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
Som standard er hoveddokumentet `main.tex` i prosjektroten. Selv om du velger en `.tex` i en undermappe, for eksempel `docs/main.tex`, **er prosjektroten alltid arbeidsmappen for kompileringen**. For å inkludere filen i samme undermappe fra `docs/main.tex` skriver du filnavnet `body.tex` med stien `\input{docs/body.tex}`. Skriver du `\input{body.tex}`, leter kompilatoren etter `body.tex` i roten.

## Minimalt eksempel med japansk tekst {#日本語の最小例}

Standardmotoren er **LuaLaTeX**. Vil du prøve et japansk dokument, lagrer du følgende som `main.tex` med UTF-8-koding.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Søk etter tilgjengelige pakker og skrifter i [renderingsmiljøet](/app/environment/). Listen genereres fra serverens container ved utrulling og brukes også til søk i Remote MCP. Mangler det en pakke, send administratoren den aktuelle meldingen fra `compile.log`.

- **Pakker og klasser** — `\documentclass{article}`, `\usepackage{tikz}`
- **Skrifter** — `Harano Aji`

## Maler og litteraturlister per motor {#エンジン別のテンプレートと書誌}

Begynn med `main.tex` i UTF-8. For et tomt dokument tilbyr redigeringsprogrammet malene `article` og `report`. Når du velger pLaTeX eller upLaTeX, tilbyr det også den japanske malen `jsarticle`. LuaLaTeX-klassen `ltjsarticle` ovenfor krever et miljø med den japanske samlingen.

| Motor | Eksempel på dokumentklasse | Eksempel på skriftoppsett | Tradisjonell BibTeX-litteraturliste | Biber-litteraturliste med `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` eller `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Skriftkart i det japanske kjøremiljøet | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Skriftkart i det japanske kjøremiljøet | pBibTeX, `jplain` | Biber |

pLaTeX og upLaTeX krever den japanske samlingen. `fontspec` fungerer med LuaLaTeX og XeLaTeX. Eksemplene i tabellen testes i UTF-8. Hvis du vil redigere filer i Shift_JIS eller EUC-JP i nettleseren, kan du lese om å [klargjøre en UTF-8-kopi](/no/docs/web/#ブラウザーで文書を編集する).

Dokumentet bestemmer hvordan litteraturlisten behandles. En tradisjonell litteraturliste bruker `\bibliographystyle{plain}` (`jplain` i de japanske eksemplene) og `\bibliography{references}`. For Biber setter du `\usepackage[backend=biber]{biblatex}` og `\addbibresource{references.bib}` i preambelen og `\printbibliography` i teksten. Begge krever `\cite{sample}` og en `.bib`-fil med den tilhørende oppføringen. Kombinasjonene i tabellen er de representative eksemplene der CI for renderer-imaget kontrollerer at siteringer og litteraturliste er løst.

## Lagrede prosjekter og versjoner {#保存projectと改訂}

Åpne revisjonsmenyen før ny konvertering for å se lagrede filnavn, versjoner og ID-er for skrifter. Utvid ekstra skrifter i konverteringsloggen eller skriftkontrollen. Hvis samme registrering er tilgjengelig, ser du også familie og stil. Ubekreftede versjoner erstattes ikke med gjeldende versjoner.

Dokumenter som konverteres i nettappen (`/app/`), lagres i prosjekter.

- **Automatisk registrering av versjoner.** Hver nye kombinasjon av innhold, hoveddokument, motor og utdataformater lagres som en prosjektversjon. Tidligere versjoner blir liggende i historikken. Endrer du skriftvalget eller forfatterprofilen, opprettes det også en ny versjon.
- **Konverter en eldre versjon.** Klikk på **Konverter på nytt** for å bruke det lagrede dokumentet og motoren. Hvis du endrer utdataformat her, legges resultatet til i konverteringshistorikken for samme versjon.
- **Deling og sletting.** Nettappen, CLI, HTTP-API-et og MCP deler brukerens prosjekter og versjoner. Ved sletting skjules prosjektoppføringen. Eksisterende inn- og utdata ryddes etter lagringstiden. Kontakt administratoren hvis du trenger fullstendig, umiddelbar sletting. Inndata som aktive versjoner viser til, teller mot brukerkvoten. Se [Deling og lagring](/no/docs/reference/#保存プロジェクトの共有-保持). Etter sletting kan du ikke laste ned ZIP-filer med kildefilene til versjonene. Lagre dem du trenger først.

Åpne versjonsmenyen (…) for å se konverteringer og velge sluttversjon. Utkastet slettes med prosjektet. ZIP-filen for siste versjon utelater ulagrede endringer.

**[Lagring og versjonsrydding](/app/storage/)**

Velg om nødvendig et prosjekt og slett gamle versjoner. Versjoner slettes straks og permanent. Plass frigjøres etter utløp og opphør av sikkerhetskopibeskyttelse.

### Endre hvordan resultater lagres {#project-output-retention}

**Slett ubeskyttede resultater** — Bekreft innen 15 minutter. Bare resultater som er merket for sletting på denne siden, blir utilgjengelige med en gang. Opprydding kan frigjøre plass senere. Hver side viser fristen for å bruke endringene. Lagringsfristen for hvert resultat vises separat.

**Neste side uten å slette** lar denne siden være uendret. Sletteknappen viser hvor mange resultater som slettes bare fra denne siden. Etter bekreftelsen ser du hvor mange som ble slettet. Velg **Se gjennom resten av kandidatene** hvis det finnes en side til.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` angir tiden for nye jobber. `inherit` gjenoppretter gjeldende standard. Sjekk `plan.job` før du endrer én jobb med `target`. En kortere frist kan utløpe med en gang.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Modusen gjelder nye jobber. Beskyttelsen varer til du fjerner den. Sluttversjonen beholdes i alle moduser. Feil og delvis vellykkede jobber erstatter ikke siste vellykkede jobb. Bare beskyttede resultater sikkerhetskopieres. Logger og forhåndsvisninger har egne frister.

- `timed` — Tidsbegrenset
- `final` — Bare sluttversjonen (standard)
- `latest` — Av vellykkede jobber med samme regel lagres den som ble mottatt sist. En tidligere jobb som blir ferdig senere, beholder den opprinnelige fristen. `immediate=true` — Når en nyere jobb lykkes, settes det forrige resultatet i kø for sletting, unntatt sluttversjoner og jobber med PDF-gjennomgang.
- `all` — Alle vellykkede jobber
- `individual` — Aktiver `individual` før `pin`. Du kan bruke `release` i alle moduser.

Hvis administratoren blokkerer ny langtidslagring, vises fortsatt gjeldende modus. Du kan bytte til `timed` eller `final` og avslutte eksisterende langtidslagring.

Hvis serveren eller kontoen ikke tillater lagring uten tidsgrense, får resultatene i nye prosjekter en tidsgrense uansett standardvalg. Resultater som allerede er lagret uten tidsgrense, beholdes.

Se gjennom og forklar konsekvensene. Gjenta med `planHash` først etter bekreftelse. Resultater kan utløpe straks beskyttelsen fjernes. `release-all` fjerner all ekstra beskyttelse. Sluttversjonen er fortsatt beskyttet.

`{"change":"release-all"}` — Kontroller summene for alle sider i `plan.releaseAll` før du sletter prosjektet. Du ser antall jobber (`count`), antall byte (`bytes`) og antall jobber som utløper straks (`expireNow`). Modusen endres ikke. Forhåndsvis på nytt hvis listen endres.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Sluttversjon av et prosjekt {#project-final-version}

Prosjekteieren kan merke en avsluttet jobb fra en bestemt lagret versjon som sluttversjon hvis den publiserte PDF-filen fremdeles er gyldig. PDF-filen og publiserte SVG-filer beholdes uten utløpsfrist så lenge jobben er valgt. Separat beskyttelse beholdes når du endrer sluttversjonen. Fjern begge beskyttelsene før du sletter en jobb eller et prosjekt eller prøver SVG på nytt.

På prosjektsiden i nettappen bruker du **Velg som sluttversjon** i konverteringshistorikken eller **Fjern sluttversjon** for å fjerne valget. Uten annen beskyttelse gjelder den opprinnelige fristen igjen. Utløpte filer kan slettes straks. I MCP leser du valget med `get_project_final_version` og endrer det med `update_project_final_version`. Endringer via direkte Remote MCP og offentlig MCP krever `mcp:delete`. En KI-klient må forklare virkningen og få bekreftelsen din før den erstatter eller fjerner valget.

Les `selectionRevision` med [`projects final`](/no/docs/cli/#project-final-version). Send verdien til `projects mark-final` for å endre valget eller til [`projects unmark-final`](/no/docs/cli/#project-final-version) for å fjerne det. Når du merker en jobb, kan du utelate tokenet bare hvis valget aldri er endret.

Eieren kan også bruke `GET` og `PATCH` på `/api/v1/projects/{projectId}/final-version` med en API-nøkkel eller på `/app/api/v1/projects/{id}/final-version` med en nettleserøkt. API-nøkkelen må ha `render:project:state:read` for lesing og `render:project:state:write` for endringer. Når du sender PATCH via en nettleserøkt, krever nettappen at `Origin`-headeren samsvarer med nettappens opphav, og at CSRF-tokenet følger med i headeren `X-CSRF-Token`. Send den leste verdien som `expectedSelectionRevision` i PATCH (`null` hvis valget aldri er endret) og et `target` med `revisionId` og `jobId`. Bruk `target: null` for å fjerne valget. Les valget på nytt etter `409 FINAL_VERSION_CHANGED`.

### Tilgang til jobber i delte prosjekter {#共有-project-の-job-アクセス}

Tabellen gjelder vanlige jobber som er knyttet til en lagret versjon. Prosjekteieren ser jobber som er opprettet på alle fire måter, i historikken. I historikken for MCP og HTTP angir `detailAccess: "different_connection"` at detaljene for en jobb ikke kan åpnes via den gjeldende tilkoblingen. Andre brukeres jobber og prosjekter er utilgjengelige. En oppføring merket `available` krever fortsatt riktig tillatelse og at jobben er i en tilstand som tillater handlingen.

| Tilgangsmåte | Revisjonshistorikk     | Jobbstatus                                                                                        | Resultatfiler              | Handlinger på eksisterende jobber                                                                                                                                                             |
| ------------ | ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nettapp      | Innlogget prosjekteier | Alle brukerens egne jobber                                                                        | Alle brukerens egne jobber | Brukeren kan avbryte eller slette egne jobber. Et nytt forsøk krever gyldige autentiseringsopplysninger for å rendre jobben, inkludert den interne Remote MCP-identiteten der det er aktuelt. |
| Remote MCP   | `mcp:read`             | `mcp:read` og brukerens dedikerte Remote MCP-tjenestekonto                                        | Samme krav som for status  | Samme tjenestekonto med `mcp:cancel` for å avbryte, `mcp:delete` for å slette eller `mcp:render` for å prøve på nytt.                                                                         |
| Local MCP    | `render:read:own`      | Jobbtoken fornyet med en nøkkel fra samme rotasjonskjede som den opprinnelige nøkkelen for jobben | Samme krav som for status  | Samme rotasjonskjede. Avbrudd og sletting krever et fornyet jobbtoken, og et nytt forsøk krever `render:create`.                                                                              |
| HTTP-API     | `render:read:own`      | Gyldig token for den aktuelle jobben                                                              | Samme krav som for status  | Avbrudd og sletting krever et gyldig jobbtoken. Et nytt forsøk krever `render:create` og en nøkkel fra samme rotasjonskjede som den opprinnelige nøkkelen for jobben.                         |

For å avbryte eller slette med en fornyet billett trenger nøkkelen også `render:create`.

Fornyelse av jobbtoken via HTTP krever `render:read:own` og en nøkkel fra samme rotasjonskjede som den opprinnelige nøkkelen for jobben. Ved opprettelse av en jobb kan et token utstedes med `render:create`. Når en API-nøkkel roteres på vanlig måte etter at registrering av rotasjoner ble innført, overtar den aktive etterfølgeren tilgangen innenfor sine tillatelser. Den gamle nøkkelen og tilhørende token slutter å virke. Nøkler utstedt uavhengig av hverandre for samme tjenestekonto kan se delt historikk med lesetillatelse og opprette nye jobber fra delte versjoner med opprettelsestillatelse. Handlinger på eksisterende jobber er forbeholdt den opprinnelige rotasjonskjeden. Tilbakekalling alene overfører ingen tilgang. Rotasjoner fra før registreringen ble innført, overfører heller ingen tilgang.

Jobbens tilstand og resultatfilenes lagringstid gjelder fortsatt. Forhåndsvisninger av utkast har egne leseregler.

### Rediger i nettleseren {#ブラウザーで編集する}

Åpne et lagret prosjekt og velg **Rediger TeX**. Endringene lagres i utkastet. Kompilering starter når du slutter å skrive og oppdaterer PDF-filen ved vellykket kjøring. Mislykkes forhåndsvisningen, kan du se den siste tilgjengelige PDF-filen og hvilken utkastversjon den svarer til.

Nye prosjekter åpnes med en tom `main.tex`. Så lenge hoveddokumentet er tomt, kan du starte med en mal. Velg **Rediger fra denne versjonen** hvis du vil fortsette fra en lagret versjon. Bekreft før et eksisterende utkast erstattes.

Vil du bare kompilere ved behov, slå av **Kompiler automatisk** og klikk på **Kompiler**. Velg **⋯** → **Lagre en versjon** → **Utdata for den lagrede versjonen** og klikk på **Lagre en versjon** for å beholde utkastet og innstillingene. For SVG åpner du den lagrede versjonen og velger **Konverter på nytt**.
Redigeringsverktøyet viser kompileringsstatus og forhåndsvisning mens du arbeider.

## Filer som holdes utenfor opplastingen {#送信から除外されるもの}

- **Automatiske unntak.** CLI hopper over `.git`, `node_modules`, `.n624-latex.json`, `.render` og LaTeX-hjelpefiler som `.aux`. Symbolske lenker avvises.
- **Filer som ikke støttes.** Inneholder mappen en fil med en filendelse som ikke støttes, viser CLI stien og stopper. Vil du beholde en fil som `README.md` i prosjektet uten å sende den, legg til en linje i `.latexrenderignore` i prosjektroten med `README.md`. Serveren kontrollerer de samme reglene for filendelser i ZIP-arkivet.
- **Tillatte filendelser** (uavhengig av store og små bokstaver)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst`-filer er bibliografistiler for BibTeX og kan ligge i undermapper. Hvis en egen stil bruker en filendelse som ikke er oppført, ta kontakt med administratoren før du endrer den.

## Grenser {#制限}

- **Antall filer.** Høyst 500.
- Bruk høyst 10 deler i stien inkludert filnavnet. Hvert navn kan ha høyst 200 tegn og 255 UTF-8-byte. Endre navn på stier som bare skiller seg i store og små bokstaver eller Unicode-normalisering.
- **Standardstørrelser.** 20 MiB for ZIP-arkivet, 100 MiB totalt etter utpakking og 20 MiB per fil.
- **Startfil.** Relativ sti til en `.tex` i inndataene. Standarden er `main.tex` i roten.
- **Sikkerhet.** Skalltilgang fra TeX (inkludert `\write18`), kjøring av eksterne kommandoer og eksterne nettverksforbindelser er deaktivert. Pakkefunksjoner som starter eksterne programmer, kan ikke brukes.
- **Ressurser.** Administratoren angir tidsgrenser, lagringskvote per bruker og hvor lenge resultatene beholdes.
