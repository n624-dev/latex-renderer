---
slug: web
category: Webapp
title: Konvertér dokumenter i browseren
description: Opret en PDF fra en TeX-fil eller et ZIP-arkiv, og se resultater fra tidligere konverteringer.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "345248106344"
translatedFrom: "7088d0fc72bc"
---

## Opret en PDF i browseren {#ブラウザでpdfへ変換}

**Nødstop** — Nye anmodninger, visninger og downloads blokeres. Overførsler afbrydes. Igangværende job går tilbage i køen, indtil en administrator ophæver stoppet. Selv ved et kort stop kommer forhåndsvisninger, PDF-kontroller og dokumenttest tilbage i køen.

1. Åbn [webappen](/app/), og log ind med den metode, administratoren har angivet.
2. Vælg filerne, eller træk dem ind på siden.
   - Består dokumentet af én fil, skal du vælge `.tex` direkte.
   - Indeholder dokumentet billeder, bibliografi eller flere `.tex`-filer (f.eks. via `\input`), skal du vælge alle filerne samlet eller vælge mappen under **Projektmappe**. Du kan også trække dem ind på siden eller bruge én `.zip`. Se [Understøttede filer og ZIP-struktur](/da/docs/projects/).
   - Vælger du kun `.tex`-filer, kan du bestemme, om hver fil konverteres som et selvstændigt dokument eller alle samlet som ét dokument. Samlet konvertering er forvalgt, når `main.tex` er iblandt.
   - Skjulte filer og filtyper, der ikke understøttes, sendes ikke fra en mappe. Siden viser dem før konverteringen.
3. En `main.tex` på øverste niveau er hoveddokumentet (startfilen). Hvis den mangler, og der er flere `.tex`-filer, skal du vælge hoveddokumentet.
   - Før upload tjekker browseren, om der mangler filer. Hvis der mangler en fil, vises den fil og linje, der henviser til den. Vælg **Tilføj fil** for at placere den på den forventede sti, eller konvertér alligevel. Kontrollen kan overse filnavne dannet med makroer.
4. Klik på **Konvertér til PDF**. Efter konverteringen vises PDF-filen og sidevisningerne på resultatsiden.

Vælg en mappe eller ZIP, og tryk på **Upload uden konvertering** for at gemme en midlertidig Source uden at oprette et projekt eller job. Du kan filtrere historikken efter status.

Job med ukendt status tæller med i grænsen på tre. Hvis dokumenter venter, skal du vælge **Send igen**, når forbindelsen er tilbage. Browseren genoptager kontrollen af accepterede job.

Når du konverterer flere dokumenter hver for sig på mobilen, skal du åbne **Flere handlinger** i rækken med den mislykkede konvertering og vælge **Vælg rettede filer**.

Vil du bruge en anden motor end LuaLaTeX, skal du vælge den under **Destination og outputindstillinger → Motor**. I [renderingsmiljøet](/app/environment/) kan du se de tilgængelige motorer, og om PDF og SVG er verificeret. pLaTeX og upLaTeX kræver den japanske sprogsamling på serveren.

**Tjek skrifttyper** Åbn den uploadede kilde eller menuen for en gemt version. Kontrollen bruger den valgte motor og de valgte skrifttyper. Ingen skrifttyper hentes eller erstattes. Gem ændringerne som en ny version. **Eksempeltekst (valgfri)** Brug højst 32 tegn. Nogle tegn, f.eks. emoji, tæller som to. Registrering alene bekræfter ikke indlæsning, tegnformning eller indlejring i PDF-filen. Kontrollér loggen og PDF-filen.

**[Skrifttyper](/app/fonts/)** Se dit lagerforbrug. Vælg et navn for at se varianter, tilføjelsesdato og licens. Tjek begrænsningerne for indlejring af hver variant før deling.

Under [administration af skrifttyper](/admin/fonts/) kan du åbne en række med automatiske opdateringer for at se historikken for en delt skrifttype, du har tilføjet. Dine øvrige opdateringer vises under listen. Skrifttyper, som almindelige brugere ejer, opdateres ikke ugentligt.

**Hvis sletningen blev udsat** Serveren beholdt den gamle version og tjekker igen, om det er sikkert at slette den, før den prøver igen.

Vælg en tilladt kilde. Søg efter navn i Google Fonts og Fontsource. Vælg et delsæt i Fontsource. Den nyeste version i WOFF2 bruges. Indtast `owner/repository` i GitHub Releases, og vælg en fil. Den nyeste stabile version er valgt på forhånd. Filupload kræver en særskilt tilladelse.

Alle stilarter og tilknyttede familier tilføjes samlet. Vælg skrifttyper under konvertering eller når du gemmer en version i editoren. Kræver LuaLaTeX eller XeLaTeX. Variable skrifttyper kræver LuaLaTeX. Vælg op til 16 grupper. Alle varianter må tilsammen fylde højst 64 filer og 64 MiB. Gem versionen for at bruge skrifttyperne i næste forhåndsvisning. Eksisterende job beholder versionen. Deaktivering blokerer nye konverteringer. Versioner i brug af job eller versioner kan ikke slettes. Når du sletter et projekt, forhindrer dets versioner ikke længere sletning af skrifttypen.

Kontrollér filnavne og versioner for fastlåste skrifttyper i resultatet eller historikmenuen, før du konverterer igen. Den oprindelige PDF-fil ændres ikke. Aktuelle versioner erstatter ikke versioner, der ikke kan bekræftes. Konverteringsdetaljerne viser også skrifttypefamilie og stil, hvis oplysningerne er tilgængelige. Se produktionsdetaljerne for skrifttyperne i PDF-filen.

Uploadede skrifttyper er private. Kun administratorer kan dele deres egne. Andre kan læse originalen via TeX. Del kun, hvis videredistribution er tilladt.

Kontrollér vilkårene for hver fil før deling. Et vist forbud blokerer ikke handlingen. Administratoren skal afgøre, om deling er tilladt.

## Rediger et dokument i browseren {#ブラウザーで文書を編集する}

1. Åbn et dokument under [Projekter](/app/projects/), og vælg **Rediger TeX**. Et nyt projekt starter med en tom `main.tex`. Du kan også vælge en skabelon.
2. Ændringerne gemmes automatisk i kladden. Tilføj billeder eller bibliografifiler med **Vedhæft fil**.
3. Slå **Kompilér automatisk** til for at opdatere PDF-filen, når du holder op med at skrive. Klik på **Kompilér** for at opdatere med det samme.
4. Klik på **Gem en version** for at bevare inputtet i historikken. Med **Rediger fra denne version** kan du fortsætte fra en gemt version. Hvis der allerede findes en kladde, skal du bekræfte, før den erstattes.

Tilføj filer via **⋯** i kodepanelet. I menuen **⋯** ved siden af kompileringsknappen kan du gemme en version og åbne indstillingerne. Vælg zoom og PNG i PDF-visningsmenuen.

Hvis kompileringen mislykkes, bevares kladden og den seneste fungerende PDF. Vælg en fejl med filnavn og linjenummer for at gå til linjen. På mobilen kan du skifte mellem **Kode**, **PDF** og **Fejl**. Brug **PNG (let forhåndsvisning)**, hvis PDF-filen er langsom at vise.

Midlertidige forhåndsvisninger vises kun i editoren. Vil du beholde en PDF, kan du hente den med **Gem PDF**.

Editoren bruger UTF-8. Åbn filer i Shift_JIS eller EUC-JP i en teksteditor med deres oprindelige kodning. Kontroller tegnene, og gem en kopi i UTF-8. Vedhæft kopien med samme navn, og bekræft erstatningen.

## Hent formler og TikZ-figurer som SVG {#数式や-tikz-を-svg-で取得する}

1. Åbn **Destination og outputindstillinger** før konvertering, og markér **Eksportér også formler og TikZ som SVG**.
2. Du kan hente PDF-filen, så snart den er klar.
3. **Delvis gennemført** betyder, at PDF-filen er klar, men at SVG-udtrækket mislykkedes. Gem PDF-filen først, og klik om nødvendigt på **Prøv kun SVG igen**.

Først oprettes kun en PNG-forhåndsvisning af den første side. Øvrige sider oprettes, når du åbner dem. Du kan hente den færdige PDF, mens forhåndsvisninger klargøres. Se [Hent PDF, PNG og SVG](/da/docs/outputs/).

## Åbn tidligere dokumenter og resultater {#以前の文書や結果を開く}

Tider vises i browserens tidszone. Hvis tidsforskellen ændres, kan du sammenligne ① eller ② ved klokkeslættet med værdierne under overskriften.

- **[Historik](/app/history/)** viser status og resultatfiler. Du kan vende tilbage til samme resultatside efter at have lukket browseren.
- **[Projekter](/app/projects/)** viser gemte dokumenter og versioner. For at konvertere tidligere input åbner du versionen og klikker på **Konverter igen**.
- Åbn [Lagerplads](/app/storage/) i kontomenuen. De største resultater vises først. Du kan også vise de nyeste eller ældste først, når du vælger, hvad du vil slette. Gem først input uden projekt.
- Under **[Renderingsmiljø](/app/environment/)** kan du søge efter LaTeX-pakker og skrifttyper på serveren. Hvis du ser en advarsel om oversigten, kommer resultaterne fra en ubekræftet liste. Pakkesøgning kan også finde distributionsnavne og hjælpefiler.

Historikken opdateres automatisk. PDF, forhåndsvisning og log kan udløbe hver for sig. Udløbne konverteringer vises, indtil posten udløber. Slettede konverteringer forsvinder. Læs den oprindelige meddelelse ved fejl. For gemte versioner åbner linket med fil og linje editoren.

Åbn en konvertering i historikken. Produktionsdetaljerne viser tiden pr. trin og markerer filer og skrifttyper angivet af dokumentet. JSON-filen indeholder alle poster. Sammenlign to PDF-filer fra samme projekt. Metadata, udtrukket tekst og sidebilleder kontrolleres hver for sig. Ukontrollerede dele tæller ikke som ens. Åbn forskellige sider i begge forhåndsvisninger.

Skriftnavne, integrering og delmængder i PDF-filen sammenlignes adskilt fra de registrerede versioner, der er låst for hvert job. Der startes ingen ny kontrol. Manglende eller ufuldstændige oplysninger springes over.

Ejeren kan se årsag og udløb i konverteringen og projektet. Vælg **Gennemgå ændringer**, før du gemmer. Sammenlign nuværende og nyt udløb for det berørte resultat. Hvis resultater udløber straks, vises antallet.

Åbn projektet for nye konverteringer eller oplysningerne om et enkelt ubeskyttet resultat. Angiv et helt tal inden for grænsen i **Opbevaringstid (timer)**, eller vælg **Arv opbevaringstid**. Resultatet arver projektets opbevaringstid. På lagersiden kan du ikke slette endelige versioner eller resultater, der gemmes særskilt.

Når resultatet er udløbet, kan du prøve igen fra historikken, hvis det oprindelige input og jobbet stadig er tilgængelige, og du stadig har tilladelse til at konvertere.

## Hent input {#source-downloads}

**Lagerplads → Inputfiler** — Søg efter en del af filstien, projektnavn eller ID og oprettelsesdato (enhedens tidszone). Du kan kombinere filtrene. Søgningen omfatter også tilknyttede projektfiler, der kan hentes separat.

Hver side viser, hvor mange kilder der blev sprunget over ved søgning på filnavn, fordi fillisten manglede.

Log ind som ejer af inputtet. Åbn inputdetaljerne fra resultatet for et enkeltstående job, eller gå til `/app/sources/<sourceId>/`, hvis du kender id'et. Siden viser, om inputtet er tilgængeligt. Du kan hente den oprindelige ZIP-fil eller en enkelt fil, så længe inputtet er bevaret og kan hentes.

Detaljerne viser dine konverteringer af dette input med de nyeste først. Input og resultater har hver sin udløbsdato. Vælg efter dato og motor for at åbne en konvertering eller gemme de tilgængelige PDF- og SVG-filer eller den samlede ZIP-fil. Se ældre konverteringer på næste side.

**Download kilde og resultater som ZIP** i resultatet for et enkeltstående job samler den oprindelige `source.zip` og de tilgængelige resultater i én ZIP-fil. Hent kilde-ZIP for en gemt version på projektsiden.

For gemte projekter indeholder ZIP-filen `source.zip` fra den revision, der blev brugt til jobbet.

## Offentlige og private oplysninger {#公開される情報}

- **Sider med login.** Log ind i webappen (`/app/`) for at se dine dokumenter og konverteringer i historikken eller på resultatsiderne. Kun administratorer og ejere har adgang til administrationen (`/admin/`). Se [Sikkerhed for konti og dokumenter](/da/docs/security/).
- **Offentlige sider.** Kan du ikke logge ind, kan du se [tjenestens status](/status/) eller [Fejlfinding](/da/docs/troubleshooting/). CLI findes under [Downloads](/downloads/), og integrationsspecifikationerne findes i [det offentlige API](/da/docs/api/).
