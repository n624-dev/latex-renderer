---
slug: troubleshooting
category: Feilsøking og sikkerhet
title: Feilsøking
description: Finn årsaken til problemer med innlogging, installasjon, konvertering og nedlasting.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "f6ab545c4b2b"
translatedFrom: "ff0af188ed88"
---

## Begynn her {#確認する順序}

1. **Sjekk [tjenestestatus](/status/)** for å se om det er en generell feil eller pågår vedlikehold.
2. **Kontroller den eksisterende jobben.** Hvis konverteringen har startet, åpne samme jobb under **Historikk** eller kjør `n624-latex jobs get <jobId>` i CLI.
3. **Les diagnostikk og logg.** I nettappen åpner du diagnostikken på resultatsiden. I CLI kontrollerer du `.render/errors.json` og den detaljerte loggen `.render/compile.log`. Ved feil i en generert fil retter du kildefilen som er angitt i diagnosen.

Åpne [Varsler](/admin/notifications/) i administrasjonsmenyen for å se åpne problemer og historikk. Tallet viser antall uleste åpne varsler. Følg lenken i varselet for å undersøke problemet. Å merke det som lest for alle lukker ikke problemet.

Bare eiere ser skrifttypevarsler. Midlertidige feil de siste 24 timene vises separat fra bekreftede skader. Lisens og sikkerhet krever gjennomgang. Skader og kompatibilitetsendringer krever godkjent ny kontroll. Automatiske feil krever et vellykket nytt forsøk eller et uttrykkelig tiltak.

Administratorer kan kjøre `n624-latex admin notifications list` eller velge `notifications` i menyen `n624-latex admin`. Legg til `--all` for historikk. `n624-latex admin notifications get ID` viser detaljer. `n624-latex admin notifications seen ID --yes` merker varselet som lest for alle. Varselet lukkes når problemet er løst. Bare eiere ser varsler om sikkerhetskopier.

[Sending av varsler](/no/docs/server-setup/#notification-delivery) — Serveren varsler når et problem oppstår og løses, og prøver opptil fem ganger. Eiere kan sjekke feil og kølengde, rette innstillingene og sende en testmelding.

## Vanlige problemer {#代表的な問題}

### Installasjon og innlogging {#インストール-ログイン}

- **Finner ikke `n624-latex`.**
  Åpne en ny terminal eller et nytt PowerShell-vindu. Vedvarer problemet, kontroller [PATH i Linux eller macOS](/no/docs/client/#linux-macos) eller [installasjonsveiledningen for Windows](/no/docs/windows/#インストール).
- **Kan ikke logge inn i nettappen.**
  Bruk den registrerte kontoen og metoden administratoren har angitt (passord, OIDC eller Cloudflare Access). Hvis en tilkobling fra ChatGPT eller Claude stopper opp, se [Kontroller Remote MCP-tilkoblingen](/no/docs/mcp/#chatgptなどの接続を確認する).
- **CLI returnerer `401` eller `403`.**
  Kjør `n624-latex auth status` for å kontrollere den lagrede nøkkelen. Be administratoren bekrefte at den er aktiv og har rettighetene `render:create` og `render:read:own`. [Registrer nøkkelen på nytt](/no/docs/cli/#認証) ved behov. For en egen server, kontroller også [serveradressen (`LATEX_RENDER_BASE_URL`)](/no/docs/cli/#接続先サーバー).

### Opplasting og konvertering {#アップロード-変換}

- **Finner ikke hoveddokumentet i ZIP-arkivet.**
  Standard startfil er `main.tex` i roten. Kontroller om du pakket inn den overordnede mappen, eller oppgi den relative stien til dokumentet. Se [Klargjør ZIP-arkivet](/no/docs/projects/#構成).
- **En fil avvises på grunn av størrelse eller filendelse.**
  Fjern unødvendige genererte filer og filer som ikke støttes, eller konfigurer `.latexrenderignore`. Se [støttede filer og grenser](/no/docs/projects/#制限).
- **Konverteringen står i kø eller forbindelsen blir brutt.**
  Serveren kan fortsatt arbeide. Åpne samme resultatside eller kontroller samme jobb-ID før du lager en ny jobb.
- **Det mangler pakker eller skrifter, eller tidsgrensen er overskredet.**
  Søk etter tilgjengelige navn i [renderingsmiljøet](/app/environment/). Ved tidsavbrudd, undersøk komplekse makroer, store bilder og TikZ-figurer rundt stedet der loggen stopper.

### Last ned filer {#成果物の取得}

- **PDF finnes, men SVG mangler.**
  Ved **Delvis vellykket**, lagre PDF-filen først og velg **Prøv bare SVG på nytt**. Se [Gjenta uthentingen av SVG](/no/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **PNG-forhåndsvisningen klargjøres fortsatt.**
  Vent litt eller åpne samme side på nytt. Den ferdige PDF-filen kan lastes ned med en gang.
- **Målet er i bruk eller `OUTPUT_BUSY` vises.**
  Lukk visningsprogrammet som har PDF-filen åpen, eller vent til prosessen som skriver til mappen er ferdig, og prøv nedlastingen på nytt.
- **Resultatet er utløpt eller lagringsplassen er full.**
  Hvis resultatet er utløpt, konverter den lagrede versjonen eller de lokale filene på nytt. Har du nådd kvoten, slett ferdige jobber du ikke lenger trenger. Kontakt administratoren hvis disken på serveren er full. Du kan også [planlegge og fjerne lagrede versjoner](/no/docs/cli/#revision-cleanup) du ikke lenger trenger.

## Lagring av renderingsutdata på egen server {#output-storage}

Åpne **System → Status** i webadministrasjonen, eller kjør `n624-latex admin system status --json`. Sammenlign **Konfigurert utdatamodus** med **Aktiv utdatamodus**, og kontroller deretter **Utdatabeskyttelse**, de to grensene og **Siste kontroll av utdata**. Hvis årsaken er kjent, står den under **Årsak til reservemodus eller feil**. De samme opplysningene vises i oppsummeringen av oppsettet, i `sudo n624-latex server config status` og i `sudo /usr/bin/n624-latex server setup --plan`.

- **Automatisk modus viser Overvåking.** Renderingen kan fortsette. Worker stopper en jobb når den oppdager utdata over grensen, men bruken kan overskride grensen før det. Kontroller om verten har brukbare loop-enheter, eller et eksisterende ext4- eller XFS-filsystem med håndhevede prosjektkvoter. Noen LXC-gjester har ingen av delene. Behold Docker som rootless, og bruk modusen verten kan kontrollere.
- **En valgt modus viser Utilgjengelig, eller den siste kontrollen mislyktes.** Les årsaken og loggene for utdata- og workertjenesten. For klargjort lagring kontrollerer du at den er montert og skrivbar, og at worker og den tilordnede container-UID-en når arbeidsområdet. Reparer den valgte modusen, eller velg en annen i serveroppsettet. Worker bytter ikke selv bort fra en uttrykkelig valgt modus.
- **ZFS, Btrfs eller ekstern lagring viser Delvis eller Kun overvåking.** Kontroller de delte grensene som vises, og om de håndheves for den innstilte mengden utdata. For stor tildeling, asynkron prosjektregnskapsføring i ZFS eller kvoteinformasjon som containerverten skjuler, kan gjøre overvåking til den eneste kontrollen under skriving.
- **tmpfs advarer om minne, eller et stort dokument mislykkes.** Forhåndskontrollen legger tmpfs-kvoten for utdata til både minnegrensen for TeX og startterskelen, og sammenligner dem med vertens minnegrense. Med **Automatisk (anbefalt)** legges utdata ikke i tmpfs.

Når verten oppfyller kravene, kjører du disse kommandoene som root. Hjelpeskriptet stopper aktiveringssocketen før worker og starter deretter worker eller socketen etter den innstilte modusen.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Kontroller aktiv modus og resultatet på nytt. Bytte av modus og kravene er beskrevet i [Lagring av renderingsutdata](/no/docs/self-hosting/#output-storage).

## En tjeneste starter på nytt ved minnegrensen {#service-memory-limits}

Kjør `systemctl show -p Result,NRestarts,MemoryCurrent UNIT`, og les tjenestens journal med `journalctl -u UNIT`. Den offentlige MCP-gatewayen logger til sitt eget journalnavnerom. Legg til `--namespace=latex-renderer-mcp-gateway` for den.

- **`Result=oom-kill`.** Kjernen stoppet en prosess i enheten. Minnemangel på hele verten kan føre til dette selv om enheten ligger under `MemoryMax`.
- **Journalen viser `Reached heap limit` eller `JavaScript heap out of memory`.** Node.js gikk tom for JavaScript-heap, som begrenses av `MemoryHigh`. Prosessen stopper selv, så `Result` viser `core-dump` eller `signal` i stedet for `oom-kill`.
- **Tjenesten blir tregere uten å starte på nytt.** Minnebruken holder seg over `MemoryHigh`, og kjernen tar minne tilbake.

Ved stopp på grunn av minnemangel sammenligner du endringene i `/sys/fs/cgroup/system.slice/<unit>/memory.events` med kjerneloggen (`journalctl -k`) fra tidspunktet for omstarten. Telleren `oom_kill` teller ofre for begge typer minnemangel. En økning i `max` viser press mot enhetens harde grense. Tellerne kan nullstilles når cgroup opprettes på nytt.

- Hvis loggen viser `Memory cgroup out of memory`, kontrollerer du at den begrensede cgroup er selve enheten. Øk `MemoryHigh` og `MemoryMax` med en drop-in bare hvis enheten overskred sin egen grense og verten har ledig RAM.
- Hvis loggen viser global `Out of memory`, reduserer du belastningen eller legger til RAM. Det hjelper ikke å øke grensen for enheten.

For den offentlige MCP-gatewayen og agenten kontrollerer du også om `GATEWAY_MAX_*` eller `RENDERER_RELAY_MAX_*` er økt. Se [Minnegrenser for tjenester](/no/docs/self-hosting/#service-memory-limits).

## Jobber venter på serverressurser {#resource-wait}

En jobb som venter på serverressurser, blir stående i køen og starter automatisk når vilkårene er oppfylt. Ventingen alene får den ikke til å mislykkes. Du kan avbryte den hvis du ikke lenger trenger den.

Når Worker er i hvilemodus og ingen jobber venter, er det normalt at siste måling er gammel. Ressursene måles på nytt før neste konvertering.

Administratorer kan se vilkårene som ikke er oppfylt, de målte og påkrevde verdiene og måletidspunktet under **Startbetingelse** på [siden System](/admin/system/) eller i `rendering.admission` fra `n624-latex admin system status --json`. Undersøk verten med disse kommandoene.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Det er lite ledig RAM.** Stopp tjenester du ikke trenger, eller legg til RAM. Hvis påkrevd ledig RAM er større enn vertens RAM, kan ingen jobb starte. Da vises en advarsel, og innstillingen bør gjennomgås.
- **Presset er høyt.** Se etter sikkerhetskopiering, store kopieringer og bruk av swap med `vmstat 5`. Finn årsaken før du hever en grense.
- **En måling mislykkes.** Hvis PSI ikke kan leses, venter jobbene i opptil 30 sekunder og starter deretter uten den kontrollen. Siden viser **Ingen måling**.

## Be om hjelp {#問い合わせ}

- **Serveradministratoren.** Oppgi tidspunkt, operasjonen som stoppet, feilkode og eventuelt jobb-ID (`job_...`).
- **Meld feil eller foreslå forbedringer** i den [offentlige saksoversikten](https://github.com/n624-dev/latex-renderer/issues). Beskriv hva du gjorde, trinnene og forholdene som gjenskaper problemet, og en eventuell feilkode. Fjern sensitive opplysninger.
- **Privat hjelp med den offisielle ChatGPT-utvidelsen** får du på [contact@n624.jp](mailto:contact@n624.jp). Bruk også adressen til spørsmål om personvern og forespørsler om å slette tilkoblingsdata. Beskriv handlingen og oppgi en eventuell feilkode i den første meldingen.

API-nøkler, informasjonskapsler, originaldokumenter, PDF-er og fullstendige uredigerte logger skal ikke tas med i offentlige meldinger eller den første e-posten.
