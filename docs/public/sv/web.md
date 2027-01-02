---
slug: web
category: Webbapp
title: Konvertera dokument i webbläsaren
description: Skapa en PDF från en TeX- eller ZIP-fil och visa resultat från tidigare konverteringar.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "3640b6267de9"
translatedFrom: "7088d0fc72bc"
---

## Skapa en PDF i webbläsaren {#ブラウザでpdfへ変換}

**Nödstopp** — Nya förfrågningar, visningar och nedladdningar blockeras. Överföringar avbryts. Pågående jobb återgår till kön tills en administratör häver stoppet. Även vid ett kort stopp återgår förhandsvisningar, PDF-kontroller och dokumenttester till kön.

1. Öppna [webbappen](/app/) och logga in på det sätt som administratören har angett.
2. Välj filerna eller dra dem till sidan.
   - Om dokumentet består av en enda fil väljer du `.tex` direkt.
   - Innehåller dokumentet bilder, en bibliografi eller flera `.tex`-filer (till exempel via `\input`), välj alla filer tillsammans eller välj mappen under **Projektmapp**. Du kan också dra dem till sidan eller använda en enda `.zip`. Se [Filtyper och ZIP-struktur](/sv/docs/projects/).
   - Väljer du bara `.tex`-filer anger du om varje fil ska konverteras som ett eget dokument eller alla tillsammans som ett dokument. Tillsammans är förvalt när `main.tex` finns med.
   - Dolda filer och filtyper som inte stöds skickas inte från en mapp. Sidan listar dem före konverteringen.
3. En `main.tex` på översta nivån är huvuddokumentet (startfilen). Om den saknas och det finns flera `.tex`-filer väljer du huvuddokumentet.
   - Före uppladdningen kontrollerar webbläsaren om det saknas filer. Om en fil saknas ser du vilken fil och rad som hänvisar till den. Välj **Lägg till fil** för att lägga den på rätt sökväg eller konvertera ändå. Kontrollen kan missa namn som skapats med makron.
4. Klicka på **Konvertera till PDF**. När konverteringen är klar visas PDF-filen och förhandsvisningar av sidorna på resultatsidan.

Välj en mapp eller ZIP och tryck på **Ladda upp utan att konvertera** för att spara en tillfällig Source utan att skapa projekt eller jobb. Du kan filtrera historiken efter status.

Jobb med okänd status räknas in i gränsen på tre. Om dokument väntar väljer du **Skicka igen** när anslutningen är tillbaka. Webbläsaren fortsätter att kontrollera de godkända jobben.

När du konverterar flera dokument var för sig på mobilen öppnar du **Fler åtgärder** på raden där konverteringen misslyckades och väljer **Välj rättade filer**.

Välj en annan motor än LuaLaTeX under **Mål och utdataalternativ → Motor**. I [renderingsmiljön](/app/environment/) ser du vilka motorer som finns och om PDF och SVG har verifierats. pLaTeX och upLaTeX kräver den japanska språksamlingen på servern.

**Kontrollera typsnitt** Öppna den uppladdade källan eller menyn för en sparad version. Kontrollen använder vald motor och valda typsnitt. Inga typsnitt hämtas eller ersätts. Spara ändringarna som en ny version. **Exempeltext (valfritt)** Använd högst 32 tecken. Vissa tecken, som emojier, räknas som två. Registreringen i sig bekräftar inte inläsning, teckenformning eller inbäddning i PDF-filen. Kontrollera loggen och PDF-filen.

**[Typsnitt](/app/fonts/)** Kontrollera lagringsutrymmet. Välj ett namn för att se stilar, tilläggsdatum och licens. Kontrollera begränsningarna för inbäddning av varje stil innan du delar.

Öppna en rad under automatiska uppdateringar i [typsnittshanteringen](/admin/fonts/) för att se historiken för ett delat typsnitt som du har lagt till. Dina övriga uppdateringar visas under listan. Typsnitt som ägs av vanliga användare uppdateras inte varje vecka.

**Om borttagningen sköts upp** Servern behöll den gamla versionen och kontrollerar om den kan tas bort säkert före nästa försök.

Välj en tillåten källa. Sök på namn i Google Fonts och Fontsource. Välj en delmängd i Fontsource. Den senaste versionen i WOFF2 används. Ange `owner/repository` i GitHub Releases och välj en fil. Den senaste stabila versionen är förvald. Filuppladdning kräver separat behörighet.

Alla stilar och länkade familjer läggs till tillsammans. Välj teckensnitt i konverteringsalternativen eller när du sparar en version i redigeraren. Kräver LuaLaTeX eller XeLaTeX. Variabla teckensnitt kräver LuaLaTeX. Välj upp till 16 grupper. Gränsen för alla stilar tillsammans är 64 filer och 64 MiB. Spara versionen för att använda teckensnitten i nästa förhandsvisning. Befintliga jobb behåller versionen. Inaktivering blockerar nya konverteringar. Det går inte att ta bort en version som används av jobb eller sparade versioner. När du tar bort ett projekt hindrar dess versioner inte längre att du tar bort teckensnittet.

Kontrollera filnamn och versioner för låsta teckensnitt i resultatet eller historikmenyn innan du konverterar igen. Den ursprungliga PDF-filen ändras inte. Aktuella versioner ersätter inte versioner som inte kan verifieras. Konverteringsinformationen visar även teckensnittsfamilj och stil när uppgifterna är tillgängliga. Produktionsdetaljerna visar vilka teckensnitt som används i PDF-filen.

Uppladdade teckensnitt är privata. Endast administratörer kan dela sina egna. Andra kan läsa originalet via TeX. Dela bara om vidare spridning är tillåten.

Kontrollera villkoren för varje fil innan du delar den. Ett visat förbud blockerar inte åtgärden. Administratören måste avgöra om delning är tillåten.

## Redigera ett dokument i webbläsaren {#ブラウザーで文書を編集する}

1. Öppna ett dokument i [Projekt](/app/projects/) och välj **Redigera TeX**. Ett nytt projekt börjar med en tom `main.tex`. Du kan även välja en mall.
2. Ändringarna sparas automatiskt i utkastet. Lägg till bilder eller bibliografifiler med **Bifoga fil**.
3. Aktivera **Kompilera automatiskt** för att uppdatera PDF-filen när du gör en paus i skrivandet. Klicka på **Kompilera** för att uppdatera direkt.
4. Klicka på **Spara en version** för att spara underlaget i historiken. Välj **Redigera från denna version** för att fortsätta från en sparad version. Finns det redan ett utkast får du bekräfta innan det ersätts.

Lägg till filer via **⋯** i kodpanelen. I menyn **⋯** bredvid kompileringsknappen kan du spara en version och öppna inställningarna. Välj zoom och PNG i visningsmenyn för PDF.

Om kompileringen misslyckas behålls utkastet och den senaste fungerande PDF-filen. Välj ett fel med filnamn och radnummer för att gå till raden. På mobilen växlar du mellan **Kod**, **PDF** och **Fel**. Använd **PNG (resurssnål förhandsvisning)** om PDF-filen laddar långsamt.

Tillfälliga förhandsvisningar visas bara i redigeraren. Vill du behålla en PDF, ladda ned den med **Spara PDF**.

Redigeraren använder UTF-8. Öppna filer i Shift_JIS eller EUC-JP i en textredigerare med den ursprungliga kodningen. Kontrollera tecknen och spara en kopia i UTF-8. Bifoga kopian med samma namn och bekräfta att den ska ersätta filen.

## Hämta formler och TikZ-bilder som SVG {#数式や-tikz-を-svg-で取得する}

1. Öppna **Mål och utdataalternativ** innan du konverterar och markera **Exportera även formler och TikZ som SVG**.
2. Du kan ladda ned PDF-filen så snart den är klar.
3. **Delvis slutförd** innebär att PDF-filen är klar men att SVG-extraktionen misslyckades. Spara PDF-filen först och klicka vid behov på **Försök igen med endast SVG**.

Till en början skapas bara PNG-förhandsvisningen av första sidan. Övriga sidor skapas när du öppnar dem. Du kan ladda ned den färdiga PDF-filen medan förhandsvisningarna förbereds. Se [Hämta PDF, PNG och SVG](/sv/docs/outputs/).

## Öppna tidigare dokument och resultat {#以前の文書や結果を開く}

Tiderna visas i webbläsarens tidszon. Om tidsskillnaden ändras kan du jämföra ① eller ② vid tiden med uppgifterna under rubriken.

- **[Historik](/app/history/)** visar förlopp och resultatfiler. Du kan återvända till samma resultatsida även efter att du stängt webbläsaren.
- **[Projekt](/app/projects/)** visar sparade dokument och versioner. För att konvertera ett tidigare underlag öppnar du versionen och klickar på **Konvertera igen**.
- Öppna [Lagring](/app/storage/) i kontomenyn. De största resultaten visas först. Du kan också visa de nyaste eller äldsta först och sedan välja vilka du vill radera. Spara först indata utan projekt.
- I **[Renderingsmiljö](/app/environment/)** kan du söka efter LaTeX-paket och typsnitt som finns på servern. Om en varning om förteckningen visas kommer resultaten från en obekräftad lista. Paketsökningen kan även hitta distributionsnamn och hjälpfiler.

Historiken uppdateras automatiskt. PDF, förhandsvisning och logg kan löpa ut separat. Utgångna konverteringar visas tills historikposten går ut. Raderade konverteringar försvinner. Läs originalmeddelandet vid fel. För sparade versioner öppnar länken med fil och rad redigeraren.

Öppna en konvertering i historiken. Produktionsdetaljerna visar tiden per steg och markerar filer och teckensnitt som dokumentet angett. JSON-filen innehåller alla poster. Jämför två PDF-filer från samma projekt. Metadata, extraherad text och sidbilder kontrolleras separat. Okontrollerade delar räknas inte som lika. Öppna sidor med skillnader i båda förhandsvisningarna.

Teckensnittens namn, inbäddning och delmängder i PDF-filen jämförs separat från de registrerade versioner som låsts för varje jobb. Ingen ny granskning startar. Saknade eller ofullständiga uppgifter hoppas över.

Ägaren ser orsak och tidsgräns i konverteringen och projektet. Välj **Granska ändringar** innan du sparar. Jämför nuvarande och ny tidsgräns för det berörda resultatet. Om resultat upphör direkt visas antalet.

Öppna projektet för nya konverteringar eller detaljerna för ett enskilt oskyddat resultat. Ange ett heltal inom gränsen i **Lagringstid (timmar)** eller välj **Ärv lagringstid**. Resultatet ärver projektets lagringstid. På lagringssidan kan du inte ta bort slutversioner eller resultat som sparats separat.

När resultatet har gått ut kan du försöka igen från historiken om ursprungliga indata och jobbet finns kvar och du fortfarande har behörighet att konvertera.

## Hämta ett underlag {#source-downloads}

**Lagring → Indatafiler** — Sök på en del av sökvägen, projektnamn eller ID och skapandedatum (enhetens tidszon). Du kan kombinera filtren. Sökningen omfattar även projektfiler som kan hämtas separat.

Varje sida visar hur många källor som hoppades över vid sökning på filnamn eftersom fillistan saknades.

Logga in som underlagets ägare. Öppna underlagsdetaljerna i resultatet för ett fristående jobb eller gå till `/app/sources/<sourceId>/` om du känner till ID:t. Sidan visar om underlaget är tillgängligt. Där kan du hämta den ursprungliga ZIP-filen eller en enskild fil så länge underlaget är sparat och får hämtas.

I detaljerna för underlaget visas dina konverteringar av underlaget med den senaste först. Underlag och resultat har egna utgångsdatum. Välj en konvertering efter datum och motor för att öppna den eller spara tillgängliga PDF- och SVG-filer eller den gemensamma ZIP-filen. Äldre konverteringar finns på nästa sida.

**Ladda ner källan och resultaten som ZIP** i resultatet för ett fristående jobb samlar den ursprungliga `source.zip` och de tillgängliga resultaten i en ZIP-fil. Käll-ZIP för en sparad version hämtar du på projektsidan.

För sparade projekt innehåller ZIP-filen `source.zip` från den revision som användes för jobbet.

## Publik och privat information {#公開される情報}

- **Sidor med inloggning.** Logga in i webbappen (`/app/`) för att se dina dokument och konverteringar i historiken och på resultatsidorna. Bara administratörer och ägare har åtkomst till administrationen (`/admin/`). Se [Säkerhet för konton och dokument](/sv/docs/security/).
- **Publika sidor.** Om du inte kan logga in, se [tjänstens status](/status/) eller [Felsökning](/sv/docs/troubleshooting/). CLI finns under [Nedladdningar](/downloads/) och integrationsspecifikationerna under [Publikt API](/sv/docs/api/).
