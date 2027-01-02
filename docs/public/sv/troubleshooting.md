---
slug: troubleshooting
category: Felsökning och säkerhet
title: Felsökning
description: Hitta orsaken till problem med inloggning, installation, konvertering och nedladdning.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "1d58dd3f904f"
translatedFrom: "ff0af188ed88"
---

## Börja här {#確認する順序}

1. **Kontrollera [tjänstens status](/status/)** för att se om ett allmänt avbrott eller underhåll pågår.
2. **Kontrollera det befintliga jobbet.** Om konverteringen redan har startat, öppna samma jobb under **Historik** eller kör `n624-latex jobs get <jobId>` i CLI.
3. **Läs diagnostik och logg.** På webben öppnar du diagnostiken på resultatsidan. I CLI, kontrollera `.render/errors.json` och den detaljerade loggen `.render/compile.log`. Vid fel i en genererad fil korrigerar du källfilen som anges i diagnostiken.

Öppna [Aviseringar](/admin/notifications/) i administrationsmenyn för att se öppna problem och historik. Siffran visar antalet olästa öppna aviseringar. Följ länken i aviseringen för att undersöka problemet. Att markera den som läst för alla stänger inte problemet.

Endast ägare ser meddelanden om teckensnitt. Tillfälliga fel under de senaste 24 timmarna visas separat från bekräftade skador. Licens och säkerhet kräver granskning. Skador och kompatibilitetsändringar kräver godkänd omkontroll. Automatiska fel kräver ett lyckat nytt försök eller en uttrycklig åtgärd.

Administratörer kan köra `n624-latex admin notifications list` eller välja `notifications` i menyn `n624-latex admin`. Lägg till `--all` för historik. `n624-latex admin notifications get ID` visar detaljer. `n624-latex admin notifications seen ID --yes` markerar aviseringen som läst för alla. Den stängs när problemet är löst. Bara ägare ser aviseringar om säkerhetskopior.

[Skicka aviseringar](/sv/docs/server-setup/#notification-delivery) — Servern meddelar när ett problem uppstår och löses och gör upp till fem försök. Ägare kan kontrollera fel och kölängd, korrigera inställningarna och skicka ett test.

## Vanliga problem {#代表的な問題}

### Installation och inloggning {#インストール-ログイン}

- **`n624-latex` hittas inte.**
  Öppna en ny terminal eller ett nytt PowerShell-fönster. Kvarstår problemet, kontrollera [PATH i Linux eller macOS](/sv/docs/client/#linux-macos) eller [installationsanvisningarna för Windows](/sv/docs/windows/#インストール).
- **Det går inte att logga in i webbappen.**
  Använd det registrerade kontot och administratörens metod (lösenord, OIDC eller Cloudflare Access). Se [Kontrollera Remote MCP-anslutningen](/sv/docs/mcp/#chatgptなどの接続を確認する) om en anslutning från ChatGPT eller Claude fastnar.
- **CLI returnerar `401` eller `403`.**
  Kör `n624-latex auth status` för att kontrollera den sparade nyckeln. Be administratören bekräfta att nyckeln är aktiv och har behörigheterna `render:create` och `render:read:own`. [Registrera vid behov nyckeln på nytt](/sv/docs/cli/#認証). För en egen server, kontrollera även [serveradressen (`LATEX_RENDER_BASE_URL`)](/sv/docs/cli/#接続先サーバー).

### Uppladdning och konvertering {#アップロード-変換}

- **Huvuddokumentet hittas inte i ZIP-arkivet.**
  Standardstartfilen är `main.tex` i roten. Kontrollera om du har packat den överordnade mappen eller ange den relativa sökvägen till dokumentet. Se [Förbered ZIP-arkivet](/sv/docs/projects/#構成).
- **En fil avvisas på grund av storlek eller filändelse.**
  Ta bort onödiga genererade filer och filer som inte stöds, eller konfigurera `.latexrenderignore`. Kontrollera [tillåtna filer och gränser](/sv/docs/projects/#制限).
- **Konverteringen står kvar i kön eller anslutningen bryts.**
  Servern kan fortfarande arbeta. Öppna samma resultatsida eller kontrollera samma jobb-ID innan du skapar ett nytt jobb.
- **Paket eller typsnitt saknas, eller tiden går ut.**
  Sök efter tillgängliga namn i [renderingsmiljön](/app/environment/). Vid tidsgräns, granska komplexa makron, stora bilder och TikZ-bilder kring den plats där loggen tar slut.

### Hämta filer {#成果物の取得}

- **PDF finns men SVG saknas.**
  Om **Delvis slutförd** visas, spara PDF-filen först och välj **Försök igen med endast SVG**. Se [Försök extrahera SVG igen](/sv/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **PNG-förhandsvisningen förbereds fortfarande.**
  Vänta en stund eller öppna samma sida igen. Du kan hämta den färdiga PDF-filen direkt.
- **Målet används eller `OUTPUT_BUSY` visas.**
  Stäng visaren där utdatafilen är öppen eller vänta tills processen som skriver till samma mapp är klar och försök hämta igen.
- **Resultatet har gått ut eller utrymmet är slut.**
  Har resultatet gått ut, konvertera den sparade versionen eller de lokala filerna på nytt. Har du nått din kvot, ta bort avslutade jobb som inte behövs. Är serverns disk full, meddela administratören. Du kan också [planera och ta bort sparade versioner](/sv/docs/cli/#revision-cleanup) som du inte längre behöver.

## Lagring av renderingsutdata på en egen server {#output-storage}

Öppna **System → Status** i webbadministrationen eller kör `n624-latex admin system status --json`. Jämför **Konfigurerat utdataläge** med **Aktivt utdataläge** och kontrollera sedan **Utdataskydd**, de två gränserna och **Senaste utdatakontroll**. Om orsaken är känd visas den under **Orsak till reservläge eller fel**. Samma uppgifter finns i konfigurationens sammanfattning, i `sudo n624-latex server config status` och i `sudo /usr/bin/n624-latex server setup --plan`.

- **Automatiskt läge visar Övervakning.** Renderingen kan fortsätta. Worker stoppar ett jobb när den upptäcker utdata över gränsen, men användningen kan hinna överskrida gränsen innan dess. Kontrollera om värden har användbara loop-enheter eller ett befintligt ext4- eller XFS-filsystem med tvingande projektkvoter. Vissa LXC-gäster saknar båda. Behåll Docker i rootless-läge och använd det läge som värden kan kontrollera.
- **Ett uttryckligen valt läge visar Otillgänglig eller den senaste kontrollen misslyckades.** Läs orsaken och loggarna för utdatatjänsten och worker. För förberedd lagring kontrollerar du att den är monterad och skrivbar och att worker och containerns mappade UID når arbetsytan. Reparera det valda läget eller välj ett annat i serverkonfigurationen. Worker lämnar inte på egen hand ett uttryckligen valt läge.
- **ZFS, Btrfs eller extern lagring visar Delvis eller Endast övervakning.** Kontrollera de delade gränser som anges och om de tillämpas på den inställda mängden utdata. En för stor tilldelning, asynkron projektredovisning i ZFS eller kvotuppgifter som containervärden döljer kan göra att löpande övervakning är den enda kontrollen under skrivning.
- **tmpfs varnar för minnesbrist eller ett stort dokument misslyckas.** Förhandskontrollen lägger tmpfs-utrymmet för utdata till både TeX minnesgräns och startgränsen och jämför dem med värdens minnesgräns. Med **Automatiskt (rekommenderas)** placeras utdata inte i tmpfs.

När värden uppfyller kraven kör du dessa kommandon som root. Hjälpskriptet stoppar aktiveringssocketen före worker och startar sedan worker eller dess socket enligt det inställda läget.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Kontrollera det aktiva läget och resultatet igen. Byte av läge och krav beskrivs i [Lagring av renderingsutdata](/sv/docs/self-hosting/#output-storage).

## En tjänst startar om vid sin minnesgräns {#service-memory-limits}

Kör `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` och läs tjänstens journal med `journalctl -u UNIT`. Den publika MCP-gatewayen loggar till en egen journalnamnrymd. Lägg till `--namespace=latex-renderer-mcp-gateway` för den.

- **`Result=oom-kill`.** Kärnan avslutade en process i enheten. Minnesbrist på hela värden kan orsaka detta även när enheten ligger under `MemoryMax`.
- **Journalen visar `Reached heap limit` eller `JavaScript heap out of memory`.** Node.js fick slut på JavaScript-heap, som begränsas av `MemoryHigh`. Processen avslutar sig själv, så `Result` visar `core-dump` eller `signal` i stället för `oom-kill`.
- **Tjänsten blir långsammare utan att starta om.** Minnesanvändningen ligger kvar över `MemoryHigh` och kärnan återtar minne.

Vid avslut på grund av minnesbrist jämför du ändringarna i `/sys/fs/cgroup/system.slice/<unit>/memory.events` med kärnans logg (`journalctl -k`) vid tidpunkten för omstarten. Räknaren `oom_kill` räknar offer för båda typerna av minnesbrist. En ökning av `max` visar tryck mot enhetens hårda gräns. Räknarna kan nollställas när cgroup skapas på nytt.

- Om loggen visar `Memory cgroup out of memory` kontrollerar du att den begränsade cgroup är enheten själv. Höj `MemoryHigh` och `MemoryMax` med en drop-in endast om enheten överskred sin egen gräns och värden har ledigt RAM.
- Om loggen visar en global `Out of memory` minskar du belastningen eller lägger till RAM. Det hjälper inte att höja enhetens gräns.

För den publika MCP-gatewayen och agenten kontrollerar du även om `GATEWAY_MAX_*` eller `RENDERER_RELAY_MAX_*` har höjts. Se [Tjänsternas minnesgränser](/sv/docs/self-hosting/#service-memory-limits).

## Jobb väntar på serverresurser {#resource-wait}

Ett jobb som väntar på serverresurser ligger kvar i kön och startar automatiskt när villkoren är uppfyllda. Enbart väntan gör inte att det misslyckas. Du kan avbryta det om du inte längre behöver det.

När Worker är i viloläge och inga jobb väntar är det normalt att den senaste mätningen är gammal. Resurserna mäts igen före nästa konvertering.

Administratörer kan se ouppfyllda villkor, uppmätta och nödvändiga värden samt tidpunkten för mätningen under **Startvillkor** på [sidan System](/admin/system/) eller i `rendering.admission` från `n624-latex admin system status --json`. Undersök värden med dessa kommandon.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Det finns lite ledigt RAM.** Stoppa tjänster som inte behövs eller lägg till RAM. Om det nödvändiga lediga RAM-minnet är större än värdens RAM kan inget jobb starta. Då visas en varning och inställningen bör ses över.
- **Trycket är högt.** Leta efter säkerhetskopiering, stora kopieringar och användning av swap med `vmstat 5`. Ta reda på orsaken innan du höjer en gräns.
- **En mätning misslyckas.** Om PSI inte kan läsas väntar jobben i upp till 30 sekunder och startar sedan utan den kontrollen. Sidan visar **Inget mätvärde**.

## Be om hjälp {#問い合わせ}

- **Serveradministratören.** Ange tidpunkten, vilken åtgärd som stannade, felkoden och om möjligt jobb-ID:t (`job_...`).
- **Rapportera fel eller föreslå förbättringar** i den [publika ärendelistan](https://github.com/n624-dev/latex-renderer/issues). Beskriv vad du gjorde, stegen och förutsättningarna för att återskapa problemet och en eventuell felkod. Ta bort känsliga uppgifter.
- **Privat hjälp med det officiella ChatGPT-tillägget** får du via [contact@n624.jp](mailto:contact@n624.jp). Använd samma adress för frågor om integritet eller begäran om att radera anslutningsdata. Beskriv åtgärden och ange eventuell felkod i det första meddelandet.

Ta inte med API-nycklar, kakor, originaldokument, PDF-filer eller fullständiga oredigerade loggar i publika rapporter eller i det första mejlet.
