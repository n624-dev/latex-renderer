---
slug: web
category: Webapp
title: Documenten omzetten in de browser
description: Maak een PDF van een TeX-bestand of ZIP-archief en bekijk de resultaten van eerdere conversies.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "67d04cd15a12"
translatedFrom: "7088d0fc72bc"
---

## Een PDF maken in de browser {#ブラウザでpdfへ変換}

**Noodstop** — Nieuwe aanvragen, bekijken en downloaden zijn geblokkeerd. Overdrachten stoppen. Lopende taken gaan terug naar de wachtrij totdat een beheerder de noodstop opheft. Ook bij een korte stop gaan voorvertoningen, PDF-controles en documenttests terug naar de wachtrij.

1. Open de [webapp](/app/) en meld je aan op de manier die de beheerder heeft aangegeven.
2. Selecteer de bestanden of sleep ze naar de pagina.
   - Bestaat het document uit één bestand, selecteer dan rechtstreeks het `.tex`.
   - Bevat het afbeeldingen, een bibliografie of meerdere `.tex`-bestanden (bijvoorbeeld gekoppeld via `\input`), selecteer dan alle bestanden samen of kies de map onder **Projectmap**. Je kunt ze ook naar de pagina slepen of één `.zip` gebruiken. Zie [Ondersteunde bestanden en ZIP-indeling](/nl/docs/projects/).
   - Selecteer je alleen `.tex`-bestanden, kies dan of elk bestand als afzonderlijk document wordt geconverteerd of alles samen als één document. Samen is vooraf gekozen als `main.tex` erbij zit.
   - Verborgen bestanden en niet-ondersteunde bestandstypen in een map worden niet verzonden. De pagina toont ze vóór het converteren.
3. Een `main.tex` op het hoogste niveau is het hoofddocument (het invoerbestand). Ontbreekt dit en zijn er meerdere `.tex`-bestanden, kies dan het hoofddocument.
   - Voor het uploaden controleert de browser of er bestanden ontbreken. Voor elk ontbrekend bestand ziet u welk bestand en welke regel ernaar verwijzen. Kies **Bestand toevoegen** om het op het verwachte pad te plaatsen of ga door met de conversie. De controle kan namen missen die met macro’s zijn gemaakt.
4. Klik op **Omzetten naar PDF**. Na afloop verschijnen de PDF en de paginavoorbeelden op de resultatenpagina.

Kies een map of ZIP en klik op **Uploaden zonder conversie** om een tijdelijke Source op te slaan zonder project of taak. Je kunt de geschiedenis op status filteren.

Taken met een onbekende status tellen mee voor de limiet van drie. Staan er documenten in de wacht, kies dan **Opnieuw verzenden** zodra de verbinding is hersteld. De browser volgt de geaccepteerde taken weer.

Als je op je telefoon meerdere documenten afzonderlijk converteert, open je **Meer acties** op de rij van de mislukte conversie en kies je **Gecorrigeerde bestanden kiezen**.

Wil je een andere engine dan LuaLaTeX gebruiken, kies die dan onder **Bestemming en uitvoeropties → Engine**. In de [renderomgeving](/app/environment/) zie je welke engines beschikbaar zijn en of PDF en SVG zijn gecontroleerd. Voor pLaTeX en upLaTeX moet de Japanse taalcollectie op de server aanwezig zijn.

**Lettertypen controleren** Open de geüploade bron of het menu van een opgeslagen revisie. De controle gebruikt de gekozen engine en lettertypen. Er worden geen lettertypen gedownload of vervangen. Sla wijzigingen op als een nieuwe revisie. **Voorbeeldtekst (optioneel)** Gebruik maximaal 32 tekens. Sommige tekens, zoals emoji, tellen dubbel. Registratie alleen bevestigt het laden, de vormgeving van tekens of de insluiting in de PDF niet. Controleer het logboek en de PDF.

**[Lettertypen](/app/fonts/)** Bekijk het opslaggebruik. Selecteer een naam om de stijlen, de datum van toevoeging en de licentie te bekijken. Controleer vóór het delen per stijl de beperkingen voor insluiten.

Open in [Lettertypebeheer](/admin/fonts/) een rij bij automatische updates om de geschiedenis te zien van een gedeeld lettertype dat u hebt toegevoegd. Uw overige updategeschiedenis staat onder de lijst. Lettertypen van gewone gebruikers worden niet wekelijks bijgewerkt.

**Als het verwijderen is uitgesteld** De server heeft de oude versie bewaard en controleert voor de volgende poging of deze veilig kan worden verwijderd.

Kies een toegestane bron. Zoek op naam in Google Fonts en Fontsource. Kies bij Fontsource een subset. De nieuwste versie in WOFF2 wordt gebruikt. Voer bij GitHub Releases `owner/repository` in en kies een bestand. De nieuwste stabiele versie is voorgeselecteerd. Voor uploads geldt een aparte toestemming.

Alle stijlen en gekoppelde families worden samen toegevoegd. Kies lettertypen in de conversieopties of bij het opslaan van een revisie in de editor. Vereist LuaLaTeX of XeLaTeX. Variabele lettertypen vereisen LuaLaTeX. Kies maximaal 16 groepen. Alle stijlen samen mogen hoogstens 64 bestanden en 64 MiB omvatten. Sla de revisie op om de lettertypen in het volgende voorbeeld te gebruiken. Bestaande taken behouden deze versie. Uitschakelen blokkeert nieuwe conversies. Verwijderen kan alleen als geen taak of revisie deze versie gebruikt. Na verwijdering van een project blokkeren de revisies ervan het verwijderen van het lettertype niet meer.

Controleer vóór de nieuwe conversie de bestandsnamen en versies van de vastgezette lettertypen in het resultaat of het geschiedenismenu. De oorspronkelijke PDF blijft ongewijzigd. De huidige versies vervangen geen onverifieerbare versies. De conversiedetails tonen ook de lettertypefamilie en stijl als deze beschikbaar zijn. Bekijk de productiedetails voor de lettertypen in de PDF.

Uploads zijn privé. Alleen beheerders kunnen hun eigen lettertypen delen. Anderen kunnen het origineel via TeX lezen. Deel alleen als herdistributie is toegestaan.

Controleer de voorwaarden van elk bestand voordat u het deelt. Een weergegeven verbod blokkeert de actie niet. De beheerder moet bepalen of delen is toegestaan.

## Een document bewerken in de browser {#ブラウザーで文書を編集する}

1. Open een document in [Projecten](/app/projects/) en kies **TeX bewerken**. Een nieuw project begint met een leeg `main.tex`. Je kunt ook een sjabloon kiezen.
2. Wijzigingen worden automatisch in het concept opgeslagen. Voeg afbeeldingen of bibliografiebestanden toe met **Bestand bijvoegen**.
3. Zet **Automatisch compileren** aan om de PDF bij te werken zodra je stopt met typen. Klik op **Compileren** om de PDF direct bij te werken.
4. Klik op **Versie opslaan** om de invoer in de geschiedenis te bewaren. Met **Bewerken vanaf deze revisie** werk je verder vanaf een opgeslagen versie. Bestaat er al een concept, dan wordt om bevestiging gevraagd voordat het wordt vervangen.

Voeg bestanden toe via **⋯** in het codepaneel. Via **⋯** naast de compilatieknop kunt u een revisie opslaan en de instellingen openen. Kies de zoomfactor of PNG in het weergavemenu van de PDF.

Als het compileren mislukt, blijven het concept en de laatste geslaagde PDF bewaard. Selecteer een foutmelding met bestandsnaam en regelnummer om naar die regel te springen. Op mobiel wissel je tussen **Code**, **PDF** en **Fouten**. Laadt de PDF traag, gebruik dan **PNG (lichte voorvertoning)**.

Tijdelijke voorbeelden verschijnen alleen in de editor. Wil je een PDF bewaren, download deze dan met **PDF opslaan**.

De editor gebruikt UTF-8. Open bestanden in Shift_JIS of EUC-JP in een teksteditor met de oorspronkelijke codering. Controleer de tekens en sla een kopie op in UTF-8. Voeg de kopie onder dezelfde naam toe en bevestig de vervanging.

## Formules en TikZ-tekeningen als SVG verkrijgen {#数式や-tikz-を-svg-で取得する}

1. Open vóór de conversie **Bestemming en uitvoeropties** en vink **Formules en TikZ ook als SVG exporteren** aan.
2. Je kunt de PDF downloaden zodra deze klaar is.
3. **Gedeeltelijk geslaagd** betekent dat de PDF klaar is, maar de SVG-extractie is mislukt. Sla eerst de PDF op en klik zo nodig op **Alleen SVG opnieuw proberen**.

Aanvankelijk wordt alleen het PNG-voorbeeld van de eerste pagina gemaakt. Andere pagina's worden gemaakt wanneer je ze opent. Je kunt de voltooide PDF downloaden terwijl de voorbeelden worden voorbereid. Zie [PDF, PNG en SVG downloaden](/nl/docs/outputs/).

## Eerdere documenten en resultaten openen {#以前の文書や結果を開く}

Tijden volgen de tijdzone van uw browser. Als het tijdsverschil verandert, vergelijk dan ① of ② naast de tijd met de waarden onder de titel.

- **[Geschiedenis](/app/history/)** toont de voortgang en de uitvoerbestanden. Ook na het sluiten van de browser kun je naar dezelfde resultatenpagina terugkeren.
- **[Projecten](/app/projects/)** toont de opgeslagen documenten en revisies. Open een revisie en klik op **Opnieuw converteren** om eerdere invoer opnieuw te gebruiken.
- Open [Opslag](/app/storage/) in het accountmenu. De grootste resultaten staan bovenaan. Je kunt ook de nieuwste of oudste resultaten bovenaan zetten en dan kiezen welke je wilt verwijderen. Bewaar eerst invoer zonder project.
- In de **[renderomgeving](/app/environment/)** kun je zoeken naar LaTeX-pakketten en lettertypen op de server. Bij een waarschuwing over de inventaris komen de resultaten uit een niet-geverifieerde lijst. Bij het zoeken naar pakketten kunt u ook namen van distributies en hulpbestanden vinden.

De geschiedenis wordt automatisch bijgewerkt. PDF, voorbeeld en logboek kunnen apart verlopen. Verlopen conversies blijven staan tot de vermelding vervalt. Verwijderde conversies verdwijnen. Controleer bij fouten de oorspronkelijke melding. Bij opgeslagen versies opent de link met bestand en regel de editor.

Open een conversie in de geschiedenis. De productiedetails tonen de tijden per stap en markeren bestanden en lettertypen die het document opgeeft. Het JSON-bestand bevat alle gegevens. Vergelijk twee PDF’s uit hetzelfde project. Metadata, uitgelezen tekst en paginabeelden worden apart gecontroleerd. Ongecontroleerde onderdelen gelden niet als gelijk. Open afwijkende pagina’s in beide voorbeelden.

Namen, insluiting en deelverzamelingen van PDF-lettertypen worden apart vergeleken van de geregistreerde versies die per taak zijn vastgezet. Er start geen nieuwe inspectie. Ontbrekende of onvolledige gegevens worden overgeslagen.

De eigenaar ziet bij de conversie en het project de reden en de bewaartermijn. Kies **Wijzigingen controleren** voordat u opslaat. Vergelijk de huidige en de nieuwe einddatum van het betreffende resultaat. Als resultaten direct vervallen, ziet u hoeveel.

Open het project voor nieuwe conversies of de details van één onbeschermd resultaat. Vul bij **Bewaartermijn (uren)** een geheel getal binnen de limiet in of kies **Bewaartermijn overnemen**. Een resultaat neemt de termijn van het project over. Op de opslagpagina kunt u definitieve versies en apart bewaarde resultaten niet verwijderen.

Na het verlopen van een resultaat kunt u de conversie vanuit de geschiedenis opnieuw proberen als de oorspronkelijke invoer en de taak nog beschikbaar zijn en u nog toestemming hebt om te converteren.

## Een bron downloaden {#source-downloads}

**Opslag → Invoerbestanden** — Zoek op een deel van het bestandspad, projectnaam of ID en aanmaakdatum (tijdzone van je apparaat). Je kunt filters combineren. De zoekopdracht omvat ook gekoppelde projectinvoer die je apart kunt downloaden.

Elke pagina vermeldt hoeveel bronnen bij het zoeken op bestandsnaam zijn overgeslagen omdat de bestandslijst ontbrak.

Meld je aan als eigenaar van de bron. Open de brondetails vanuit het resultaat van een losse opdracht of ga naar `/app/sources/<sourceId>/` als je de ID kent. De pagina toont of de bron beschikbaar is en biedt het originele ZIP-bestand of een afzonderlijk bestand aan zolang de bron nog bewaard wordt en in aanmerking komt.

De brondetails tonen je conversies van deze bron, de nieuwste eerst. De bron en de resultaten hebben elk een eigen vervaldatum. Kies een conversie op datum en engine om deze te openen of de beschikbare PDF, SVG-bestanden of gecombineerde ZIP op te slaan. Oudere conversies staan op de volgende pagina.

**Bron en resultaten als ZIP downloaden** in het resultaat van een losse opdracht zet de originele `source.zip` en de beschikbare resultaten in één ZIP. De bron-ZIP van een opgeslagen revisie download je op de projectpagina.

Voor opgeslagen projecten bevat de ZIP het bestand `source.zip` van de revisie die voor de taak is gebruikt.

## Openbare en afgeschermde informatie {#公開される情報}

- **Pagina's waarvoor je inlogt.** Meld je in de webapp (`/app/`) aan om je documenten en conversies in de geschiedenis of op de resultatenpagina te bekijken. Alleen beheerders en eigenaren hebben toegang tot het beheergedeelte (`/admin/`). Zie [Beveiliging van accounts en documenten](/nl/docs/security/).
- **Openbare pagina's.** Kun je niet inloggen, bekijk dan de [servicestatus](/status/) of [Problemen oplossen](/nl/docs/troubleshooting/). Je vindt de CLI onder [Downloads](/downloads/) en de integratiespecificaties bij de [openbare API](/nl/docs/api/).
