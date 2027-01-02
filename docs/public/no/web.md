---
slug: web
category: Nettapp
title: Konverter dokumenter i nettleseren
description: Lag en PDF av en TeX-fil eller et ZIP-arkiv og se resultater fra tidligere konverteringer.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "ef11e2d506eb"
translatedFrom: "7088d0fc72bc"
---

## Lag en PDF i nettleseren {#ブラウザでpdfへ変換}

**Nødstopp** — Nye forespørsler, visninger og nedlastinger blokkeres. Overføringer avbrytes. Pågående jobber går tilbake til køen til en administrator opphever stoppen. Selv ved en kort stopp går forhåndsvisninger, PDF-kontroller og dokumenttester tilbake i køen.

1. Åpne [nettappen](/app/) og logg inn med metoden administratoren har oppgitt.
2. Velg filer eller dra dem inn på siden.
   - Består dokumentet av én fil, velger du `.tex` direkte.
   - Inneholder dokumentet bilder, bibliografi eller flere `.tex`-filer (for eksempel via `\input`), velger du alle filene samlet eller mappen under **Prosjektmappe**. Du kan også dra dem inn på siden eller bruke én `.zip`. Se [Støttede filer og ZIP-struktur](/no/docs/projects/).
   - Velger du bare `.tex`-filer, bestemmer du om hver fil konverteres som et eget dokument eller alle samlet som ett dokument. Samlet konvertering er forhåndsvalgt når `main.tex` er med.
   - Skjulte filer og filtyper som ikke støttes, sendes ikke fra en mappe. Siden viser dem før konverteringen.
3. En `main.tex` på øverste nivå er hoveddokumentet (startfilen). Hvis den mangler og det finnes flere `.tex`-filer, velger du hoveddokumentet.
   - Før opplasting sjekker nettleseren om det mangler filer. Hvis en fil mangler, ser du hvilken fil og linje som viser til den. Velg **Legg til fil** for å legge den på forventet sti, eller konverter likevel. Kontrollen kan overse navn som er laget med makroer.
4. Klikk på **Konverter til PDF**. Når konverteringen er ferdig, viser resultatsiden PDF-filen og forhåndsvisningene.

Velg en mappe eller ZIP og trykk på **Last opp uten å konvertere** for å lagre en midlertidig Source uten å opprette prosjekt eller jobb. Du kan filtrere historikken etter status.

Jobber med ukjent status teller med i grensen på tre. Hvis dokumenter venter, velger du **Send på nytt** når forbindelsen er tilbake. Nettleseren fortsetter å sjekke statusen til godkjente jobber.

Når du konverterer flere dokumenter hver for seg på mobilen, åpner du **Flere handlinger** i raden der konverteringen mislyktes, og velger **Velg rettede filer**.

Hvis du vil bruke en annen motor enn LuaLaTeX, velger du den under **Mål og utdatavalg → Motor**. I [renderingsmiljøet](/app/environment/) ser du hvilke motorer som finnes, og om PDF og SVG er verifisert. pLaTeX og upLaTeX krever den japanske språksamlingen på serveren.

**Sjekk skrifter** Åpne den opplastede kilden eller menyen for en lagret versjon. Kontrollen bruker valgt motor og valgte skrifter. Ingen skrifter lastes ned eller erstattes. Lagre endringene som en ny versjon. **Eksempeltekst (valgfritt)** Bruk opptil 32 tegn. Noen tegn, som emojier, teller som to. Registrering alene bekrefter ikke innlasting, tegnforming eller innbygging i PDF-filen. Kontroller loggen og PDF-filen.

**[Skrifter](/app/fonts/)** Se hvor mye plass du bruker. Velg et navn for å se stiler, dato for tillegg og lisens. Sjekk begrensningene for innebygging av hver stil før du deler.

Åpne en rad under automatiske oppdateringer i [skriftadministrasjonen](/admin/fonts/) for å se historikken til en delt skrift du har lagt til. De øvrige oppdateringene dine vises under listen. Skrifter som eies av vanlige brukere, oppdateres ikke ukentlig.

**Hvis slettingen ble utsatt** Serveren beholdt den gamle versjonen og sjekker om den kan slettes trygt før neste forsøk.

Velg en tillatt kilde. Søk etter navn i Google Fonts og Fontsource. Velg et delsett i Fontsource. Den nyeste versjonen i WOFF2 brukes. Skriv inn `owner/repository` i GitHub Releases og velg en fil. Den nyeste stabile versjonen er forhåndsvalgt. Filopplasting har egen tillatelse.

Alle stiler og tilknyttede familier legges til sammen. Velg skrifter i konverteringsvalgene eller når du lagrer en versjon i redigeringsverktøyet. Krever LuaLaTeX eller XeLaTeX. Variable skrifter krever LuaLaTeX. Velg opptil 16 grupper. Alle varianter kan til sammen ha opptil 64 filer og bruke 64 MiB. Lagre versjonen for å bruke skriftene i neste forhåndsvisning. Eksisterende jobber beholder versjonen. Deaktivering hindrer nye konverteringer. Versjoner som brukes av jobber eller versjoner kan ikke slettes. Når du sletter et prosjekt, hindrer ikke lenger versjonene at du sletter skrifttypen.

Sjekk filnavn og versjoner for låste skrifter i resultatet eller historikkmenyen før du konverterer på nytt. Den opprinnelige PDF-filen endres ikke. Gjeldende versjoner erstatter ikke versjoner som ikke kan bekreftes. Konverteringsdetaljene viser også skriftfamilie og stil når disse opplysningene er tilgjengelige. Se produksjonsdetaljene for skriftene som brukes i PDF-filen.

Opplastede skrifter er private. Bare administratorer kan dele sine egne skrifter. Andre kan lese originalen via TeX. Del bare hvis videre distribusjon er tillatt.

Sjekk vilkårene for hver fil før deling. Et vist forbud blokkerer ikke handlingen. Administratoren må avgjøre om deling er tillatt.

## Rediger et dokument i nettleseren {#ブラウザーで文書を編集する}

1. Åpne et dokument i [Prosjekter](/app/projects/) og velg **Rediger TeX**. Et nytt prosjekt starter med en tom `main.tex`. Du kan også velge en mal.
2. Endringene lagres automatisk i utkastet. Legg til bilder eller bibliografifiler med **Legg ved fil**.
3. Slå på **Kompiler automatisk** for å oppdatere PDF-filen når du tar en pause i skrivingen. Klikk på **Kompiler** for å oppdatere med en gang.
4. Klikk på **Lagre en versjon** for å beholde inndataene i historikken. Med **Rediger fra denne versjonen** kan du fortsette fra en lagret versjon. Hvis det finnes et utkast fra før, blir du bedt om å bekrefte før det erstattes.

Legg til filer via **⋯** i kodepanelet. I menyen **⋯** ved siden av kompileringsknappen kan du lagre en versjon og åpne innstillingene. Velg zoom og PNG i visningsmenyen for PDF.

Hvis kompileringen mislykkes, beholdes utkastet og den siste vellykkede PDF-filen. Velg en feilmelding med filnavn og linjenummer for å gå til linjen. På mobil kan du veksle mellom **Kode**, **PDF** og **Feil**. Bruk **PNG (lett forhåndsvisning)** hvis PDF-filen bruker lang tid på å lastes.

Midlertidige forhåndsvisninger er bare tilgjengelige i redigeringsverktøyet. Vil du beholde en PDF, laster du den ned med **Lagre PDF**.

Redigeringsverktøyet bruker UTF-8. Åpne filer i Shift_JIS eller EUC-JP i en teksteditor med den opprinnelige kodingen, kontroller tegnene og lagre en kopi i UTF-8. Legg ved kopien med samme navn og bekreft erstatningen.

## Hent formler og TikZ-figurer som SVG {#数式や-tikz-を-svg-で取得する}

1. Åpne **Mål og utdatavalg** før konvertering og velg **Eksporter også formler og TikZ som SVG**.
2. PDF-filen kan lastes ned så snart den er ferdig.
3. **Delvis vellykket** betyr at PDF-filen er ferdig, men at uthentingen av SVG mislyktes. Lagre PDF-filen først og klikk ved behov på **Prøv bare SVG på nytt**.

Til å begynne med lages bare PNG-forhåndsvisningen av den første siden. Øvrige sider lages når du åpner dem. Du kan laste ned den ferdige PDF-filen mens forhåndsvisningene klargjøres. Se [Hent PDF, PNG og SVG](/no/docs/outputs/).

## Åpne tidligere dokumenter og resultater {#以前の文書や結果を開く}

Tidene vises i nettleserens tidssone. Hvis tidsforskjellen endres, kan du sammenligne ① eller ② ved klokkeslettet med verdiene under overskriften.

- **[Historikk](/app/history/)** viser fremdrift og resultatfiler. Du kan gå tilbake til den samme resultatsiden etter at du har lukket nettleseren.
- **[Prosjekter](/app/projects/)** viser lagrede dokumenter og versjoner. For å bruke tidligere inndata åpner du versjonen og klikker på **Konverter på nytt**.
- Åpne [Lagringsplass](/app/storage/) i kontomenyen. De største resultatene vises først. Du kan også vise de nyeste eller eldste først og deretter velge hva du vil slette. Lagre inndata uten prosjekt først.
- Under **[Renderingsmiljø](/app/environment/)** kan du søke etter LaTeX-pakker og skrifter som finnes på serveren. Ved varsel om oversikten kommer resultatene fra en ubekreftet liste. Pakkesøk kan også finne distribusjonsnavn og hjelpefiler.

Historikken oppdateres automatisk. PDF, forhåndsvisning og logg kan utløpe hver for seg. Utløpte konverteringer vises til oppføringen utløper. Slettede konverteringer forsvinner. Les den opprinnelige meldingen ved feil. For lagrede versjoner åpner lenken med fil og linje redigeringsverktøyet.

Åpne en konvertering i historikken. Produksjonsdetaljene viser tiden per trinn og merker filer og skrifter som dokumentet oppgir. JSON-filen inneholder alle oppføringene. Sammenlign to PDF-er fra samme prosjekt. Metadata, uthentet tekst og sidebilder sjekkes hver for seg. Ukontrollerte deler regnes ikke som like. Åpne sider med forskjeller i begge forhåndsvisningene.

Skriftnavn, innebygging og delsett i PDF-filen sammenlignes separat fra de registrerte versjonene som er låst for hver jobb. Ingen ny kontroll starter. Manglende eller ufullstendige oppføringer hoppes over.

Eieren kan se årsak og utløpsdato i konverteringen og prosjektet. Velg **Se gjennom endringer** før du lagrer. Sammenlign gjeldende og ny frist for det berørte resultatet. Hvis resultater utløper straks, vises antallet.

Åpne prosjektet for nye konverteringer eller detaljene for ett ubeskyttet resultat. Skriv inn et heltall innenfor grensen i **Lagringstid (timer)** eller velg **Arv lagringstid**. Resultatet arver lagringstiden fra prosjektet. På lagringssiden kan du ikke slette endelige versjoner eller resultater som er lagret separat.

Når resultatet er utløpt, kan du prøve på nytt fra historikken hvis de opprinnelige inndataene og jobben fortsatt er tilgjengelige og du fortsatt har tillatelse til å konvertere.

## Last ned inndata {#source-downloads}

**Lagringsplass → Inndatafiler** — Søk etter en del av filstien, prosjektnavn eller ID og opprettelsesdato (enhetens tidssone). Du kan kombinere filtrene. Søket omfatter også tilknyttede prosjektfiler som kan lastes ned separat.

Hver side viser hvor mange kilder som ble hoppet over ved søk på filnavn fordi fillisten manglet.

Logg inn som eier av inndataene. Åpne inndatadetaljene fra resultatet for en enkeltstående jobb, eller gå til `/app/sources/<sourceId>/` hvis du kjenner ID-en. Siden viser om inndataene er tilgjengelige. Der kan du laste ned den opprinnelige ZIP-filen eller en enkeltfil mens inndataene beholdes og kan lastes ned.

Detaljene viser konverteringene dine for disse inndataene, med de nyeste først. Inndata og resultater har hver sin utløpsdato. Velg en konvertering etter dato og motor for å åpne den eller lagre tilgjengelige PDF- og SVG-filer eller den samlede ZIP-filen. Se eldre konverteringer på neste side.

**Last ned kilde og resultater som ZIP** i resultatet for en enkeltstående jobb samler den opprinnelige `source.zip` og de tilgjengelige resultatene i én ZIP-fil. Last ned kilde-ZIP for en lagret versjon fra prosjektsiden.

For lagrede prosjekter inneholder ZIP-filen `source.zip` fra revisjonen som ble brukt i jobben.

## Offentlig og privat informasjon {#公開される情報}

- **Sider med innlogging.** Logg inn i nettappen (`/app/`) for å se dokumentene og konverteringene dine i historikken eller på resultatsiden. Bare administratorer og eiere har tilgang til administrasjonen (`/admin/`). Se [Sikkerhet for kontoer og dokumenter](/no/docs/security/).
- **Offentlige sider.** Hvis du ikke kan logge inn, se [tjenestestatus](/status/) eller [Feilsøking](/no/docs/troubleshooting/). CLI ligger under [Nedlastinger](/downloads/), og integrasjonsspesifikasjonene finnes i [offentlig API](/no/docs/api/).
