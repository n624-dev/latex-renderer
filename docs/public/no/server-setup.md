---
slug: server-setup
category: Egen server
title: Veiviser for serveroppsett
description: Konfigurer autentisering, HTTPS og kjøregrenser på en klargjort server fra nettleseren eller terminalen.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "d3c737311912"
translatedFrom: "8d2377fb6e50"
---

## Velg fremgangsmåte {#どの手順を使うか}

Ved nyinstallasjon, [klargjør serveren](/no/docs/self-hosting/#準備するもの) og åpne veiviseren i en **nettleser**. I en eksisterende installasjon kan du bruke samme veiviser til å endre innlogging og kjøregrenser.

- Kjør `sudo /usr/bin/n624-latex server setup --plan` på serveren for å kontrollere nødvendige pakker og ledig plass. Rett opp manglene som vises og gjenta kontrollen.
- Første oppsett har fem trinn. Etter installasjonen kan du sjekke status i oversikten og bruke én gruppe innstillinger om gangen. Bruk `--ingress` for å åpne nettverk og HTTPS direkte. Automatiske kontroller forlenger ikke økten. Den lukkes etter 10 minutters inaktivitet eller 30 minutter totalt.
- Hvis Docker på en minimal vert melder at kjernemoduler mangler, følg anvisningene og prøv på nytt. Kreves for eksempel `nf_tables`, må en administrator kjøre `sudo modprobe nf_tables`.

## Åpne i nettleseren {#ブラウザで開く}

Koble til med SSH som utrullingsbruker uten root-rettigheter og kjør følgende. **La terminalen stå åpen til oppsettet er fullført.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Ved første installasjon, se gjennom forberedelsene og skriv `PREPARE` for å fortsette. Vent til den signerte versjonen er lastet ned, tjenestene er klargjort og det første TeX-miljøet er bygd og kontrollert.
2. Finn engangsadressen i terminalen. Den er gyldig i **5 minutter**.
3. Åpne den på serveren eller bruk **SSH-portvideresending** for å nå samme port fra egen maskin. Hvis den viste porten er `41234`, kjør følgende i en annen lokal terminal og åpne adressen fra veiviseren i nettleseren.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Ikke del oppsettsadressen eller eksponer porten på internett eller via en omvendt proxy.

## Se gjennom og bruk innstillingene {#プレビューから適用まで}

1. **Velg tilgangsvei og innloggingsmetode.** I en ny installasjon konfigurerer du HTTPS og den første eieren. Skriv passord og OIDC-klienthemmeligheter i de skjulte feltene.
2. **Kontroller forhåndsvisningen.** Sjekk den offentlige adressen og tilgangsveien. Skal du bytte innloggingsmetode, gjør klar eierens identitet for den nye metoden mens du fortsatt kan logge inn.
3. **Bruk endringene.** Vent til tjenestene har startet eller startet på nytt.
4. **Logg inn og lag en PDF.** Bruk et annet nettleservindu til å [kontrollere installasjonen](/no/docs/self-hosting/#導入完了の確認).

Aktiverer du både passord og OIDC i en ny installasjon, registrer først eieren med passord og legg deretter OIDC-verdiene `issuer` og `subject` til kontoen. I kjøregrensene angir oppstartsterskelen hvor mye RAM som må være ledig før jobben starter, mens kjøregrensen angir hvor mye RAM containeren kan bruke.

På som standard for Access og av for OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Godkjenning kobler bare den bekreftede identiteten. Forespørselen krever samme opprinnelse og oppretter ingen økt.

Hvis veiviseren varsler om at den ikke kunne skrive til revisjonsloggen, må du sjekke resultatet av operasjonen. Skrivefeilen opphever ikke endringer som allerede er gjort.

Åpne **Oppdater HTTPS-konfigurasjonen som veiviseren administrerer** i nettleseroversikten eller terminalmenyen på en eksisterende frittstående server. Når administrasjonen av den egne Nginx-konfigurasjonen er bekreftet, kan du slå oppdateringer av og på igjen. En eldre fil uten oppføring må samsvare nøyaktig med malen og bekreftes én gang av administratoren. Ikke bekreft hvis du administrerer filen selv. Valget gjelder fremtidige oppdateringer. Den aktive Nginx-konfigurasjonen endres ikke.

[Admin Web](/admin/system/) — **Administrasjon av HTTPS-oppsett**

`n624-latex admin system status --json` viser status for HTTPS-administrasjon. Hvis oppdateringstjenesten ikke kan bekrefte gjeldende status, vises `unavailable`. `managed` alene tillater ikke automatiske oppdateringer. Fortsett å administrere din egen proxy separat.

- Sjekk reglene på serveren — `sudo n624-latex server config ingress-policy status --format text`
- Sjekk etter avbrutt oppsett — `sudo n624-latex server config status`
- Bare hvis oppsettet krever gjenoppretting — `sudo n624-latex server config recover`

Hvis ny innlasting venter eller opplysningene er i konflikt, må du stoppe og beholde dem for lokal gjennomgang.

## Kontroller en avbrutt endring {#中断した変更を確認する}

- Hvis forbindelsen brytes etter at endringene er påbegynt, kontroller resultatet av samme operasjon først.
- Hvis veiviserprosessen er avsluttet, start den igjen for samme mål og velg **Recover** i nettleseren eller **`RECOVER`** i terminalen. Hvis en eier allerede er registrert, bruker veiviseren den eksisterende registreringen og fortsetter til bekreftelsen. Denne gjenopprettingen av innstillinger gjenoppretter ikke en eldre databasekopi.
- Gjenopprettingsfiler kan inneholde TLS- eller OIDC-hemmeligheter. Unngå å redigere dem manuelt. Oppgi bare feilkoden og fasen hvis du ber om hjelp.

## Åpne i terminalen {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Åpne en kategori og velg innstillingene du vil endre. Trykk Enter for å beholde en verdi. Gå tilbake til menyen for å se gjennom endringene. Velg automatisk HTTPS på lokalnettet i kategorien for nettverk og HTTPS.

Første oppsett viser krav og ledig plass. Du kan registrere agenten eller hoppe over dette. På en installert server kan du kontrollere status og gjenoppretting etter oppdateringer, administrere agenten eller velge lokal gjenoppretting. Kontroller målet før du skriver `APPLY`. Tilbakekalling av alle eksterne nøkler deaktiverer også gjengivelsesnøklene. Velg `tex` → `history` i `n624-latex admin` for årsaker og resultater.

I terminalen kan du utelate `--approval` for `config apply`, endringer av HTTPS-reléet og bytte eller fjerning av billettnøkler. Se gjennom planen og skriv `y` for å bruke den. Oppgi nøyaktig navn på sikkerhetskopien for `restore apply`.

Hvis gjenopprettingen avbrytes, velger du `RECOVER` i gjenopprettingsmenyen og skriver `RECOVER` for å bekrefte, selv om listen ikke lastes inn.

### Ikke-interaktivt oppsett {#non-interactive-server-settings}

Bruk kommandoene til førstegangsoppsett med egen HTTPS eller Cloudflare og til å endre autentisering, publisering, grenser og inaktivitet. Sjekk skjemaet, og se gjennom endringer og konsekvenser. Sett `approval` til ID-en du fikk, og gjenta samme endring.

Utelat `--reason` ved [første oppsett](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`). Dette eksemplet endrer køgrensen på en eksisterende server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Standardformatet er JSON. Bruk `--format text` for tabeller. Returkodene er 0 for suksess, 2 for ugyldig inndata eller godkjenning, 3 for autentisering eller tillatelser, 4 for feil og 5 når gjenoppretting kreves. Etter et avbrudd sjekker du `server config status` og bruker `server config recover` ved behov. Klargjør eieren med `server auth prepare-owner` før du bytter metode. Oppgi hemmeligheter via standard inndata eller private filer. [Førstegangsoppsett, private inndata og JSON-format](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interaktiv gjenoppretting av innlogging {#interactive-auth-recovery}

Kontroller OIDC med `server auth oidc status`. Bruk `server auth oidc confirm --owner-id ID` i terminalen for å bekrefte en ny innlogging fra eieren eller `server auth oidc discard` for å slette den forrige lokale kopien. Tilbakekall en lekket hemmelighet hos leverandøren umiddelbart. Slett den lagrede lokale kopien.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Bruk en privat root-terminal uten opptak. For OIDC må du først slå av logging av innhold, spørringer, headere og svar på kantserverne. Skriv `POLICY` for den forrige innloggingsregelen eller `RETAINED` for den bekreftede forrige OIDC-hemmeligheten. Inndata er skjult. `Ctrl+C` avbryter før godkjenning.

**OIDC**  Åpne `/login/recovery/` på det betrodde offentlige nettstedet i et privat vindu. Kontroller HTTPS-vert og port før du skriver inn engangskoden. Kontroller leverandørens adresse før du logger inn.

### Endre køgrensen på en server i drift {#稼働中のキュー上限を変更する}

`system config` viser gjeldende verdi, kilde, vertsstandard, enhet og tillatt område for hver innstilling. Hvis du for eksempel vil begrense alle ufullførte jobber, både i kø og under kjøring, til 50, kjører du disse kommandoene.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Denne kommandoen fjerner overstyringen og gjenoppretter vertens standard.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Innstillinger](/admin/settings/) → **Maksimal kølengde** → **Rediger**. Fjern overstyringen ved å velge **Gjenopprett vertens standardverdi**, oppgi en årsak og bekrefte. Å angi eller fjerne en overstyring krever skrivetilgang til Admin API. Bare en eier kan øke en grense.

Åpne **Bruk og grenser** under Administrasjon → Brukere. Her ser du brukt lagringsplass, uferdige jobber, grensene og hvor de er satt. Bare eiere kan øke grensene, også ved tilbakestilling. Filer og mottatte jobber beholdes når grensen senkes. Brukerne ser sine egne grenser under Lagring eller med `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Vilkår for å starte en rendering {#start-conditions}

Før en rendering starter, kontrollerer Worker ledig RAM, minnepress, press på disk-I/O og ledig lagringsplass. Så lenge et vilkår ikke er oppfylt, blir nye jobber stående i køen. De starter automatisk når alle vilkårene er oppfylt. Jobber som kjører, fortsetter. Kontrollene reserverer ikke minne og endrer ikke minnegrensen for en rendering som kjører.

Press (PSI i Linux) er andelen av de siste 10 sekundene der alle aktive prosesser sto stille og ventet på minne eller disk-I/O. Standardgrensene er 10 % for minne og 50 % for disk-I/O. Angi en prosentandel over 0 og opptil 100, eller `off` for å hoppe over kontrollen. Kontrollen av ledig RAM gjelder fortsatt.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Nøkkelen for minnepress er `renderer_memory_psi_limit_percent`. Med en høy grense eller `off` kan arbeid starte mens verten mangler minne eller lagringen er overbelastet. Rendering kan da gjøre andre tjenester tregere eller gå tom for minne. Bare en Owner kan heve en grense eller slå av en kontroll. På verter uten PSI hoppes disse kontrollene over.

Planlagte sikkerhetskopieringer, planlagte TeX-oppdateringer, automatisk opprydding av avbildninger og ekstra opprydding av utløpte filer kontrollerer også denne belastningen før de starter. En sikkerhetskopiering og arbeid med avbildninger unngår også å starte samtidig. En planlagt sikkerhetskopiering venter i opptil 30 minutter. TeX-oppdateringer og opprydding av avbildninger venter i opptil 24 timer. Deretter starter de også under belastning, men en TeX-oppdatering melder en feil hvis det fortsatt er for lite ledig lagringsplass. Ekstra opprydding av filer overlates til oppryddingen hver time, som alltid kjører. Sikkerhetsoppdateringer, gjenoppretting, programoppdateringer og oppgaver du starter manuelt, venter ikke. [Systemsiden](/admin/system/) viser ventende oppgaver og årsakene.

### Driftsstatus og måleverdier {#operating-states}

Panelet **Driftsstatus** på systemsiden i administrasjonen og `health` i `n624-latex admin system status --json` viser tjenestene, Worker, Docker, mottaket av nye jobber og starten av renderinger hver for seg.

- Ventemodus er en normal stopp. Neste forespørsel eller jobb starter tjenesten.
- Så lenge verten mangler ressurser, venter renderinger og starter av seg selv når det igjen er nok. Dette er ikke en feil, og ingen tjeneste trenger omstart.
- **Ikke kontrollert** betyr at det ikke finnes oppdatert informasjon. Docker kontrolleres bare når Worker bruker det.

Serveren kan også levere Prometheus-måleverdier til et overvåkingssystem. De er slått av som standard. Når de er slått på, kan bare administratorer av denne verten lese dem via en lokal socket. De er ikke tilgjengelige på nettstedet eller via API-et. Serveren lagrer ingen historikk og sender ingenting ut. Når innstillingen tas i bruk, startes Worker på nytt.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Se [driftsstatus og måleverdier (på engelsk)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) for hva hver verdi betyr, et eksempel for Prometheus node exporter og begrensningene.

### Bygg med Image Manager {#runtime-builder}

Av som standard. Klargjør byggeren før du slår den på. Aktiv Runtime beholdes. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Behold eldre Docker-avbildninger for forhåndsvisning {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Slå av for å spare plass. Hvis den opprinnelige avbildningen mangler, bruker nye forhåndsvisninger den gjeldende avbildningen og kan se annerledes ut. Lagrede PDF-filer og eksisterende forhåndsvisninger endres ikke.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Begrens nye jobber under en lang ressursmangel {#shortage-limit}

Som standard tar serveren fortsatt imot jobber under en ressursmangel og lar dem vente. Du kan også få den til å slutte å ta imot nye jobber når ingen jobb har kunnet starte på et angitt antall minutter på rad. Angi 5 til 1440 minutter. Standardverdien `0` slår dette av.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Mens begrensningen er aktiv, returnerer nye jobber, nye forhåndsvisninger av utkast og nye forsøk `503 RESOURCE_SHORTAGE`. Mottatte jobber venter fortsatt, og du kan fremdeles kontrollere og avbryte jobber og laste ned resultater. Begrensningen opphører når en måling viser at arbeid kan starte, når ressursene ikke kan leses, eller når det ikke har vært noen måling på to minutter. Den blir først aktiv igjen når hele tiden har gått på nytt. Vedlikeholdsmoduser er uavhengige, og begrensningen endrer dem aldri.

[Siden System](/admin/system/) viser om begrensningen er aktiv. Bare en eier kan angi en lengre tid eller slå den av. De 30 minuttene ovenfor er et eksempel og ikke en målt anbefaling. Følg med på **Ventetid** på siden, og velg en tid som er lengre enn de vanlige periodene med ressursmangel på verten.

### Oppbevaring av resultater og inndata {#render-retention-controls}

**Bruk lagringstiden på eksisterende data** — `POST /system/retention`, `admin:jobs:write`

- **Data som skal endres** — Resultater (`outputs`) / Inndatafiler (`sources`)
- **Gjelder for** — Én bruker (`--user <user-id>`) / Alle brukere

I administrasjonen kan du hoppe over en side uten å endre den. Bare fristene som er telt med på denne siden, forkortes. Hvis dataene endres, må du gå gjennom samme side på nytt og bekrefte den nye planen.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Angi timer og langtidslagring under brukergrenser. Bare eieren kan forlenge lagring av historikk, også ved tilbakestilling.

- Neste opprydding — Lagring av inndatahistorikk (`source_history_retention_days`), Lagring av revisjonslogg (`audit_log_retention_days`).
- Nye prosjekter (`project_output_mode`) — Tidsbegrenset `timed`, Bare endelig versjon `final`, Valgte konverteringer `individual`, Siste vellykkede konvertering `latest`, Alle vellykkede konverteringer `all`
- Tillat lagring av konverteringsresultater uten tidsgrense (`allow_project_artifact_pinning`) — Ja `allow`, Nei `deny`

Hvis serveren eller kontoen ikke tillater lagring uten tidsgrense, får resultatene i nye prosjekter en tidsgrense uansett standardvalg.

Bruk `--user` for å angi en brukergrense innenfor servergrensen. Sett `allow_project_artifact_pinning` til `deny` for å blokkere ny langtidslagring. Eksisterende lagring beholdes. Bare en eier kan oppheve sperren.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Åpne [Innstillinger i administrasjonen](/admin/settings/) for å se gjeldende innstillinger og forhåndsvise endringer, eller bruk `n624-latex admin system config preview <key> [value]`. Angi oppbevaring separat for enkeltstående resultater, prosjektresultater og enkeltstående inndata. Nye jobber lagrer disse verdiene når de tas imot. Innstillingene lagres også når forespørsler om forhåndsvisning av utkast tas imot. Gjelder nye godkjente jobber. Opprydding bruker vertens standardverdi for eldre oppføringer som mangler en lagret verdi. Se [oppbevaring og beskyttelse av nedlastinger](/no/docs/api/#render-retention).

### Eldre versjoner og manuell installasjon {#旧版-手動配置の場合}

> [!DETAILS] Kjør server-setup.mjs direkte
>
> Hvis du klargjorde serveren uten APT med en dedikert bruker, Node.js og Docker uten root-rettigheter, og plasserte en verifisert distribusjon i `/opt/latex-renderer/current`, kan du kjøre `server-setup.mjs` direkte. For klargjøring av en ny vert, se [manuell installasjon](/no/docs/self-hosting/#現在の提供状況).
>
> | Oppgave                                        | Startargument | Vilkår                                                                                       |
> | ---------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------- |
> | Endre eksisterende autentisering eller grenser | `--existing`  | Registrert eier og fungerende tjenester                                                      |
> | Konfigurere og registrere første eier          | `--initial`   | Klargjort distribusjon og miljø, uten driftsoppsett eller tidligere database                 |
> | Endre administrert, dedikert HTTPS             | `--ingress`   | Dedikert standalone-HTTPS. Migrering fra en delt Nginx-installasjon er en separat operasjon. |
>
> - **Terminalgrensesnitt**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Nettlesergrensesnitt**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Se [spesifikasjonen for inndata og gjenoppretting i veiviseren](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Signeringsnøkler for billetter {#ticket-keys}

Roter nøkkelen i serveroppsettet. `server setup --web` / `server setup --cui`. Sett av noen minutter til å starte API-ene på nytt. Pågående gjengivelser fortsetter. Fjern vanligvis den gamle nøkkelen etter 35 minutter. Ved lekkasje må eieren straks tilbakekalle den under Administrasjon → System. Åpne billetter med nøkkelen blir ugyldige.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Gjenoppretting venter — `sudo n624-latex server config recover`

## Innstillinger og krav for skrifter {#font-status}

På en installert server viser **Innstillinger og krav for skrifter** i terminalmenyen hvordan du sjekker oppdateringer.

**Logg inn som administrator → [Skrifter](/admin/fonts/) → Last ned eksterne skrifter**

Nedlasting og tilgang for vanlige brukere er slått av som standard, også på eksisterende servere. Bare Google Fonts er forhåndsvalgt. Lagring starter ingen nedlastinger eller automatiske oppdateringer. Du kan legge til filer selv om nedlasting er slått av.

Velg kilder, tillat nedlasting og lagre. Gi vanlige brukere tilgang separat.

En administrator tillater nedlasting fra kilden. Eieren aktiverer målet og vanlige ukentlige oppdateringer. Sikkerheten kontrolleres automatisk. Låste versjoner og pauser etter gjenoppretting beholdes.

Gamle versjoner er beskyttet til det har gått 30 dager uten referanser. Serveren sjekker at arkivet er opprettet, kontrollert og publisert, og at sikkerhetskopieringen er ferdig med å lese skriftene. Det samme arkivet må være verifisert i gjeldende generasjon.

Fjerning venter ikke på at opplastingen skal bli ferdig. Du får fortsatt varsel hvis opplastingen mislykkes.

Se dine egne oppdateringsmål og historikk med denne kommandoen. Bruk din egen administratornøkkel med tillatelse til å lese systeminformasjon `admin:system:read`. Den faste verdien for fjerning av gamle versjoner viser ikke om fjerningen er aktiv.

`n624-latex admin system font-updates --format text`

## Sending av varsler {#notification-delivery}

Sending er av som standard. Etter installasjon kan servereieren velge hendelser per mål i nettleseren eller terminalen, lagre og sende en testmelding. Bruk HTTPS med en HMAC-nøkkel på minst 32 tegn eller SMTP. For SMTP velger du TLS fra starten (vanligvis port 465) eller STARTTLS (vanligvis port 587).

Velg hver skrifttypehendelse separat. Navn på personlige skrifttyper, filer, dokumenter og prosjekter sendes ikke.

Velg hendelser. La alle målfeltene stå tomme for å beholde målet. Endring eller deaktivering sletter ventende meldinger. Hvis du beholder målet, slettes bare ventende meldinger for hendelser du har fjernet avmerkingen for.

Testen sendes til det lagrede målet. Bruk endringene for kanalen først. Sjekk ID-en før du bekrefter. Den endres når du erstatter målet, og viser ingen adresse.

Når testen er i kø, har serveren godtatt den. Sjekk hos mottakeren om den har kommet frem. Hvis det er uklart om testen ble godtatt, sjekk leveringsstatus under varsler i Admin Web før du prøver igjen.

Hvis det lagrede målet eller de valgte hendelsene for kanalen endres under gjennomgangen, avbrytes lagringen, deaktiveringen eller testen. Åpne innstillingene for varsling på nytt og sjekk gjeldende verdier.

Serveren varsler når et problem oppstår og løses, og prøver opptil fem ganger. Eiere kan sjekke feil og kølengde, rette innstillingene og sende en testmelding.

**Webhook (JSON)**

| Felt | Betydning |
| --- | --- |
| `id` | Hendelses-ID |
| `kind` | Varseltype |
| `state` | Status |
| `severity` | Alvorlighetsgrad |
| `time` | Tidspunkt |
| `text` | Melding |
| `link` | Lenke til varsler |
| `backupFailure` | [Feilårsak (valgfritt)](/no/docs/backups/). Eksempel — `data_growth` (Datamengden økte under sikkerhetskopieringen) |
| `nextBackupAt` | Neste automatiske sikkerhetskopiering (UTC, valgfritt) |

Bare `backup_failed` med status `opened` kan ha de to siste feltene.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
