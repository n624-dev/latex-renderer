---
slug: server-setup
category: Egen server
title: Guide til serveropsætning
description: Konfigurer godkendelse, HTTPS og kørselsgrænser på en klargjort server fra browseren eller terminalen.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "5909117300bb"
translatedFrom: "8f4209d9a7de"
---

## Vælg fremgangsmåde {#どの手順を使うか}

Ved en ny installation skal du [klargøre serveren](/da/docs/self-hosting/#準備するもの) og åbne guiden i en **browser**. I en eksisterende installation kan du ændre login og kørselsgrænser med samme guide.

- Kør `sudo /usr/bin/n624-latex server setup --plan` på serveren for at kontrollere de nødvendige pakker og den ledige plads. Ret de viste mangler, og gentag kontrollen.
- Første opsætning har fem trin. Efter installationen kan du se status i oversigten og anvende én gruppe indstillinger ad gangen. Brug `--ingress` for at åbne netværk og HTTPS direkte. Automatisk kontrol forlænger ikke sessionen. Den lukker efter 10 minutters inaktivitet eller 30 minutter i alt.
- Hvis Docker på en minimal vært melder om manglende kernemoduler, så følg anvisningerne, og prøv igen. Hvis f.eks. `nf_tables` kræves, skal en administrator køre `sudo modprobe nf_tables`.

## Åbn i en browser {#ブラウザで開く}

Opret forbindelse via SSH med udrulningskontoen uden root-rettigheder, og kør følgende. **Hold terminalen åben, indtil opsætningen er færdig.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Ved den første installation skal du gennemgå forberedelserne og skrive `PREPARE` for at fortsætte. Vent, til den signerede version er hentet, tjenesterne klargjort og det første TeX-miljø bygget og verificeret.
2. Find engangsadressen i terminalen. Den er gyldig i **5 minutter**.
3. Åbn den på serveren, eller brug **SSH-portvideresendelse** til at nå den samme port fra din egen computer. Vises porten `41234`, så kør følgende i en anden lokal terminal, og åbn guidens adresse i browseren.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Del ikke opsætningsadressen, og gør ikke porten tilgængelig på internettet eller via en omvendt proxy.

## Gennemgå og anvend indstillingerne {#プレビューから適用まで}

1. **Vælg adgangsvej og loginmetode.** Ved en ny installation indstiller du HTTPS og den første ejer. Indtast adgangskoder og OIDC-klienthemmeligheder i felterne med skjult indtastning.
2. **Gennemgå forhåndsvisningen.** Kontroller den offentlige adresse og adgangsvejen. Ved metodeskift skal du klargøre ejerens identitet til den nye metode, mens du stadig kan logge ind.
3. **Anvend ændringerne.** Vent på, at tjenesterne starter eller genstarter.
4. **Log ind, og opret en PDF.** Brug et andet browservindue til at [kontrollere installationen](/da/docs/self-hosting/#導入完了の確認).

Hvis du aktiverer både adgangskoder og OIDC ved nyinstallation, skal du først registrere ejeren med adgangskode og derefter føje OIDC-værdierne `issuer` og `subject` til kontoen. Under kørselsgrænser angiver startgrænsen, hvor meget RAM der skal være ledig før jobstart. Kørselsgrænsen angiver, hvor meget RAM containeren må bruge.

Som standard slået til for Access og fra for OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Godkendelse tilknytter kun den bekræftede identitet. Anmodningen kræver samme oprindelse og opretter ingen session.

Hvis guiden advarer om, at den ikke kunne skrive til revisionsloggen, skal du kontrollere resultatet af handlingen. Fejlen fortryder ikke en ændring, der allerede er gennemført.

Åbn **Opdater HTTPS-konfigurationen, som guiden administrerer** i browserens oversigt eller terminalmenuen på en eksisterende selvstændig server. Når administrationen af den dedikerede Nginx-konfiguration er bekræftet, kan du slå opdateringer fra og til igen. En ældre fil uden registrering skal svare nøjagtigt til skabelonen og bekræftes én gang af administratoren. Bekræft ikke, hvis du selv administrerer filen. Valget gælder fremtidige opdateringer. Den aktive Nginx-konfiguration ændres ikke.

[Admin Web](/admin/system/) — **Administration af HTTPS-konfiguration**

`n624-latex admin system status --json` viser status for HTTPS-administration. Hvis opdateringstjenesten ikke kan bekræfte den aktuelle status, vises `unavailable`. `managed` alene tillader ikke automatiske opdateringer. Fortsæt med at administrere din egen proxy separat.

- Kontrollér politikken på serveren — `sudo n624-latex server config ingress-policy status --format text`
- Kontrollér efter afbrudt opsætning — `sudo n624-latex server config status`
- Kun hvis opsætningen kræver gendannelse — `sudo n624-latex server config recover`

Hvis en genindlæsning afventer, eller oplysningerne er i konflikt, skal du stoppe og gemme dem til lokal gennemgang.

## Kontroller en afbrudt ændring {#中断した変更を確認する}

- Hvis forbindelsen går tabt, efter at anvendelsen er begyndt, skal du først kontrollere resultatet af samme handling.
- Hvis guideprocessen er afsluttet, skal du starte den igen for samme mål og vælge **Recover** i browseren eller **`RECOVER`** i terminalen. Hvis en ejer allerede er registreret, bruger guiden den eksisterende registrering og fortsætter til bekræftelsen. Denne gendannelse af opsætningen gendanner ikke en tidligere databasekopi.
- Gendannelsesfiler kan indeholde TLS- eller OIDC-hemmeligheder. Undgå at redigere dem manuelt. Oplys kun fejlkoden og fasen, når du beder om hjælp.

## Åbn i en terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Åbn en kategori, og vælg de indstillinger, du vil ændre. Tryk på Enter for at bevare en værdi. Gå tilbage til menuen for at gennemgå ændringerne. Automatisk HTTPS på lokalnettet vælges i kategorien for netværk og HTTPS.

Den første opsætning viser krav og ledig plads. Du kan registrere agenten eller springe dette trin over. På en installeret server kan du kontrollere status og gendannelse efter opdatering, administrere agenten eller vælge lokal gendannelse. Kontrollér målet, før du skriver `APPLY`. Tilbagekaldelse af alle eksterne nøgler deaktiverer også renderingsnøglerne. Vælg `tex` → `history` i `n624-latex admin` for årsager og resultater.

I terminalen kan du udelade `--approval` ved `config apply`, ændring af HTTPS-relæet og udskiftning eller fjernelse af billetnøgler. Gennemgå planen og skriv `y` for at anvende den. Angiv sikkerhedskopiens nøjagtige navn ved `restore apply`.

Hvis gendannelsen afbrydes, skal du vælge `RECOVER` i gendannelsesmenuen og skrive `RECOVER` for at bekræfte, selvom listen ikke indlæses.

### Ikke-interaktiv opsætning {#non-interactive-server-settings}

Brug kommandoerne til første opsætning af egen HTTPS eller Cloudflare og til ændring af godkendelse, adgang, grænser og inaktivitet. Kontrollér skemaet og gennemgå ændringer og konsekvenser. Gem ID’et i `approval`, og gentag de samme ændringer.

Udelad `--reason` ved [første opsætning](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`). Dette eksempel ændrer køgrænsen på en eksisterende server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Standardformatet er JSON. Brug `--format text` til tabeller. Returkoderne er 0 for succes, 2 for ugyldigt input eller godkendelse, 3 for autentificering eller tilladelser, 4 for fejl og 5 ved behov for gendannelse. Efter en afbrydelse kontrolleres `server config status`. Brug om nødvendigt `server config recover`. Forbered ejeren med `server auth prepare-owner`, før metoden ændres. Brug standardinput eller private filer til hemmeligheder. [Første opsætning, private data og JSON-reference](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interaktiv gendannelse af login {#interactive-auth-recovery}

Kontrollér OIDC med `server auth oidc status`. Brug `server auth oidc confirm --owner-id ID` i terminalen til at bekræfte et nyt login fra ejeren eller `server auth oidc discard` til at slette den tidligere lokale kopi. Tilbagekald straks en lækket hemmelighed hos udbyderen. Slet den gemte lokale kopi.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Brug en privat root-terminal uden optagelse. For OIDC skal du først slå logning af indhold, forespørgsler, headere og svar fra på kantserverne. Skriv `POLICY` for den tidligere loginpolitik eller `RETAINED` for den bekræftede tidligere OIDC-hemmelighed. Indtastningen er skjult. `Ctrl+C` annullerer før godkendelse.

**OIDC**  Åbn `/login/recovery/` på det betroede offentlige websted i et privat vindue. Kontrollér HTTPS-vært og port, før du indtaster engangskoden. Kontrollér udbyderens adresse, før du logger ind.

### Skift køgrænsen på en server i drift {#稼働中のキュー上限を変更する}

`system config` viser hver indstillings gældende værdi, kilde, værtsstandard, enhed og tilladte interval. Hvis du for eksempel vil begrænse alle uafsluttede job, både i kø og i gang, til 50, skal du køre disse kommandoer.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Med denne kommando fjernes tilsidesættelsen, og værtens standard gendannes.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Indstillinger](/admin/settings/) → **Maksimal kølængde** → **Rediger**. Fjern tilsidesættelsen ved at vælge **Gendan værtens standardværdi**, angive en årsag og bekræfte. Det kræver skriveadgang til Admin API at angive eller fjerne en tilsidesættelse. Kun en ejer kan hæve en grænse.

Åbn **Forbrug og grænser** under Administration → Brugere. Her ser du brugt lagerplads, uafsluttede job, grænserne og hvor de er angivet. Kun ejere må hæve grænser, også ved nulstilling. Filer og accepterede job bevares, når grænsen sænkes. Brugerne ser deres egne grænser under Lager eller med `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Betingelser for at starte en rendering {#start-conditions}

Før en rendering starter, kontrollerer Worker ledig RAM, hukommelsespres, pres på disk-I/O og ledig lagerplads. Så længe en betingelse ikke er opfyldt, bliver nye job i køen. De starter automatisk, når alle betingelser er opfyldt. Kørende job fortsætter. Kontrollerne reserverer ikke hukommelse og ændrer ikke hukommelsesgrænsen for en kørende rendering.

Pres (PSI i Linux) er den andel af de seneste 10 sekunder, hvor alle aktive processer stod stille og ventede på hukommelse eller disk-I/O. Standardgrænserne er 10 % for hukommelse og 50 % for disk-I/O. Angiv en procentdel over 0 og højst 100, eller `off` for at springe kontrollen over. Kontrollen af ledig RAM gælder fortsat.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Nøglen for hukommelsespres er `renderer_memory_psi_limit_percent`. Med en høj grænse eller `off` kan arbejde starte, mens værten mangler hukommelse, eller lageret er overbelastet. Rendering kan så gøre andre tjenester langsommere eller løbe tør for hukommelse. Kun en Owner kan hæve en grænse eller slå en kontrol fra. På værter uden PSI springes disse kontroller over.

Planlagte sikkerhedskopieringer, planlagte TeX-opdateringer, automatisk oprydning af images og ekstra oprydning af udløbne filer kontrollerer også denne belastning, før de starter. En sikkerhedskopiering og arbejde med images undgår også at starte samtidig. En planlagt sikkerhedskopiering venter højst 30 minutter. TeX-opdateringer og oprydning af images venter højst 24 timer. Derefter starter de også under belastning, men en TeX-opdatering melder en fejl, hvis der stadig er for lidt ledig lagerplads. Ekstra oprydning af filer overlades til den timevise oprydning, som altid kører. Sikkerhedsopdateringer, gendannelse, programopdateringer og arbejde, du starter manuelt, venter ikke. [Systemsiden](/admin/system/) viser ventende opgaver og årsagerne.

### Driftstilstande og måleværdier {#operating-states}

Panelet **Driftstilstande** på administrationens systemside og `health` i `n624-latex admin system status --json` viser tjenesterne, Worker, Docker, modtagelsen af nye job og starten af renderinger hver for sig.

- Standby er et normalt stop. Den næste anmodning eller det næste job starter tjenesten.
- Så længe værten mangler ressourcer, venter renderinger og starter af sig selv, når der igen er nok. Det er ikke en fejl, og ingen tjeneste skal genstartes.
- **Ikke kontrolleret** betyder, at der ikke er aktuelle oplysninger. Docker kontrolleres kun, når Worker bruger det.

Serveren kan også levere Prometheus-måleværdier til et overvågningssystem. De er slået fra som standard. Når de er slået til, kan kun administratorer af denne vært læse dem via en lokal socket. De er ikke tilgængelige på webstedet eller via API’et. Serveren gemmer ingen historik og sender intet ud. Når indstillingen anvendes, genstartes Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Se [driftstilstande og måleværdier (på engelsk)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) for betydningen af hver værdi, et eksempel til Prometheus node exporter og begrænsningerne.

### Byg med Image Manager {#runtime-builder}

Slået fra som standard. Klargør byggeren, før du slår den til. Den aktive Runtime fortsætter. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Behold ældre renderingsimages til forhåndsvisninger {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Slå fra for at spare plads. Hvis det oprindelige image mangler, bruger nye forhåndsvisninger det aktuelle image og kan se anderledes ud. Gemte PDF-filer og eksisterende forhåndsvisninger ændres ikke.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Begræns nye job under en lang ressourcemangel {#shortage-limit}

Som standard modtager serveren fortsat job under en ressourcemangel og lader dem vente. Du kan også få den til at holde op med at modtage nye job, når intet job har kunnet starte i et angivet antal minutter i træk. Angiv 5 til 1440 minutter. Standardværdien `0` slår det fra.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Mens begrænsningen er aktiv, returnerer nye job, nye kladdeforhåndsvisninger og nye forsøg `503 RESOURCE_SHORTAGE`. Modtagne job venter fortsat, og du kan stadig kontrollere og annullere job og hente resultater. Begrænsningen ophører, når en måling viser, at arbejde kan starte, når ressourcerne ikke kan aflæses, eller når der ikke har været en måling i to minutter. Den bliver først aktiv igen, når hele tiden er gået. Vedligeholdelsestilstande er uafhængige, og begrænsningen ændrer dem aldrig.

[Siden System](/admin/system/) viser, om begrænsningen er aktiv. Kun en ejer kan angive en længere tid eller slå den fra. De 30 minutter ovenfor er et eksempel og ikke en målt anbefaling. Hold øje med **Ventetid** på siden, og vælg en tid, der er længere end de sædvanlige perioder med ressourcemangel på din vært.

### Opbevaring af resultater og input {#render-retention-controls}

**Brug opbevaringstiden på eksisterende data** — `POST /system/retention`, `admin:jobs:write`

- **Data, der skal ændres** — Resultater (`outputs`) / Inputfiler (`sources`)
- **Gælder for** — Én bruger (`--user <user-id>`) / Alle brugere

I administrationen kan du springe en side over uden ændringer. Kun de talte frister på denne side forkortes. Hvis data ændres, skal du gennemgå samme side igen og bekræfte den nye plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Angiv timer og langtidslagring under brugergrænser. Kun ejeren kan forlænge opbevaring af historik, også ved nulstilling.

- Næste oprydning — Opbevaring af inputhistorik (`source_history_retention_days`), Opbevaring af revisionslog (`audit_log_retention_days`).
- Nye projekter (`project_output_mode`) — Tidsbegrænset `timed`, Kun endelig version `final`, Valgte konverteringer `individual`, Seneste vellykkede konvertering `latest`, Alle vellykkede konverteringer `all`
- Tillad lagring af konverteringsresultater uden tidsbegrænsning (`allow_project_artifact_pinning`) — Ja `allow`, Nej `deny`

Hvis serveren eller kontoen ikke tillader lagring uden tidsbegrænsning, udløber resultaterne i nye projekter uanset standardvalget.

Brug `--user` til at angive en brugergrænse inden for servergrænsen. Sæt `allow_project_artifact_pinning` til `deny` for at blokere ny langtidsopbevaring. Eksisterende opbevaring bevares. Kun en ejer kan ophæve blokeringen.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Åbn [Indstillinger i administrationen](/admin/settings/) for at se de gældende indstillinger og kontrollere virkningen af ændringer, eller brug `n624-latex admin system config preview <key> [value]`. Indstil opbevaring af enkeltstående resultater, projektresultater og enkeltstående input hver for sig. Nye job gemmer værdierne ved modtagelsen. Indstillingerne gemmes også, når forhåndsvisninger af kladder modtages. Gælder nye godkendte job. Ved oprydning af ældre poster uden gemte værdier bruges værtens standardindstillinger. Se [opbevaring og beskyttelse af igangværende downloads](/da/docs/api/#render-retention).

### Tidligere versioner og manuelle installationer {#旧版-手動配置の場合}

> [!DETAILS] Kør server-setup.mjs direkte
>
> Hvis serveren er klargjort uden APT med en dedikeret bruger, Node.js og Docker uden root-rettigheder, og en verificeret distribution ligger i `/opt/latex-renderer/current`, kan du køre `server-setup.mjs` direkte. For en ny vært, se [manuel installation](/da/docs/self-hosting/#現在の提供状況).
>
> | Opgave                                       | Startargument | Betingelser                                                                         |
> | -------------------------------------------- | ------------- | ----------------------------------------------------------------------------------- |
> | Ændre eksisterende godkendelse eller grænser | `--existing`  | Registreret ejer og fungerende tjenester                                            |
> | Konfigurere og registrere første ejer        | `--initial`   | Klargjort distribution og miljø, ingen driftskonfiguration eller tidligere database |
> | Ændre administreret, dedikeret HTTPS         | `--ingress`   | Dedikeret standalone-HTTPS. Migrering fra delt Nginx er en særskilt handling.       |
>
> - **Terminalgrænseflade**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Browsergrænseflade**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Se [specifikationen for guidens input og gendannelse](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Signeringsnøgler til billetter {#ticket-keys}

Rotér nøglen i serveropsætningen. `server setup --web` / `server setup --cui`. Afsæt et par minutter til genstart af API’erne. Igangværende gengivelser fortsætter. Fjern normalt den gamle nøgle efter 35 minutter. Ved en lækage skal ejeren straks tilbagekalde den under Administration → System. Dens åbne billetter bliver ugyldige.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Gendannelse afventer — `sudo n624-latex server config recover`

## Indstillinger og krav til skrifttyper {#font-status}

På en eksisterende server viser **Indstillinger og krav til skrifttyper** i terminalmenuen, hvordan du tjekker opdateringer.

**Log ind som administrator → [Skrifttyper](/admin/fonts/) → Hent eksterne skrifttyper**

Download og adgang for almindelige brugere er som standard slået fra, også på eksisterende servere. Kun Google Fonts er valgt på forhånd. Når du gemmer, starter der ingen downloads eller automatiske opdateringer. Du kan tilføje filer, selv når download er slået fra.

Vælg kilder, tillad download, og gem. Giv almindelige brugere adgang særskilt.

En administrator tillader download fra kilden. Ejeren aktiverer målet og normale ugentlige opdateringer. Sikkerheden kontrolleres automatisk. Fastlåste versioner og pauser efter gendannelse bevares.

Gamle versioner er beskyttet, indtil der er gået 30 dage uden referencer. Serveren kontrollerer, at arkivet er oprettet, kontrolleret og gjort tilgængeligt, og at sikkerhedskopieringen er færdig med at læse skrifttyperne. Det samme arkiv skal være verificeret i den aktuelle generation.

Fjernelse venter ikke på, at overførslen afsluttes. Du får stadig besked, hvis overførslen mislykkes.

Se dine egne opdateringsmål og din historik med denne kommando. Brug din egen administratornøgle med tilladelse til at læse systemoplysninger `admin:system:read`. Den faste værdi for fjernelse af gamle versioner viser ikke, om fjernelsen er aktiv.

`n624-latex admin system font-updates --format text`

## Afsendelse af beskeder {#notification-delivery}

Afsendelse er som standard slået fra. Efter installationen kan serverejeren vælge hændelser pr. destination i browseren eller terminalen, gemme og sende en prøve. Brug HTTPS med en HMAC-nøgle på mindst 32 tegn eller SMTP. Vælg TLS fra starten (normalt port 465) eller STARTTLS (normalt port 587) for SMTP.

Vælg hver skrifttypehændelse separat. Navne på personlige skrifttyper, filer, dokumenter og projekter sendes ikke.

Vælg hændelser. Lad alle destinationsfelter stå tomme for at bevare destinationen. Ændring eller deaktivering sletter ventende beskeder. Hvis du beholder destinationen, slettes kun ventende beskeder for fravalgte hændelser.

Testen sendes til den gemte destination. Anvend først ændringerne for kanalen. Kontrollér ID’et, før du bekræfter. Det ændres, når du erstatter destinationen, og viser ingen adresse.

Når testen er i kø, har serveren accepteret den. Tjek hos modtageren, om den er nået frem. Er du i tvivl om, hvorvidt testen blev accepteret, så tjek leveringsstatus under meddelelser i Admin Web, før du prøver igen.

Hvis den gemte destination eller kanalens valgte hændelser ændres under gennemgangen, annulleres lagringen, deaktiveringen eller testen. Åbn indstillingerne for afsendelse af notifikationer igen, og kontrollér dem.

Serveren giver besked, når et problem opstår og løses, og prøver op til fem gange. Ejere kan kontrollere fejl og kølængde, rette indstillingerne og sende en prøve.

**Webhook (JSON)**

| Felt | Betydning |
| --- | --- |
| `id` | Hændelses-id |
| `kind` | Beskedtype |
| `state` | Status |
| `severity` | Alvor |
| `time` | Tidspunkt |
| `text` | Besked |
| `link` | Link til beskeder |
| `backupFailure` | [Fejlårsag (valgfri)](/da/docs/backups/). Eksempel — `data_growth` (Datamængden voksede under sikkerhedskopieringen) |
| `nextBackupAt` | Næste automatiske sikkerhedskopiering (UTC, valgfri) |

Kun `backup_failed` med status `opened` kan indeholde de sidste to felter.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
