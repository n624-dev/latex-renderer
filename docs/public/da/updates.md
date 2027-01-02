---
slug: updates
category: Egen server
title: Opdater serveren, eller gå tilbage til en tidligere version
description: Installér en stabil version, kontroller resultatet, og vælg en gendannelsesmetode ved fejl.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "7826f4231454"
translatedFrom: "ca25b516d907"
---

## Ændrede tilladelser siden v1.12.2 Stable {#permission-changes}

To valgfrie tilladelser gælder kun hentning og registrering af dine egne private skrifttyper. Delte skrifttyper og andres skrifttyper er udelukket. Begge er som standard slået fra. Opdatering, ny forbindelse og nøgleskift føjer dem ikke automatisk til eksisterende samtykker, gamle `mcp`-tilladelser eller nøgler.

- For Remote MCP og offentlig MCP skal du oprette forbindelse igen, markere **Tillad hentning og registrering af personlige skrifttyper** (`mcp:fonts:prepare`) på Renderers samtykkeside, godkende og opdatere værktøjslisten.
- `render:fonts:prepare` — Local MCP må kun hente og registrere nøgleejerens private skrifttyper. Uden dette valg vises værktøjet ikke på listen. Indtil værktøjet er tilgængeligt, vises denne tilladelse ikke i webformularen til udstedelse af nøgler. Værktøjet kræver også `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Eksisterende nøgler får ikke tilladelsen ved nøgleskift, opdatering eller genoprettelse af forbindelsen.

Uden tilladelsen forbliver værktøjet skjult efter udgivelsen. Kun dit valg gemmes.

Administratorer kan gemme alle indstillinger for eksterne skrifttyper med én anmodning til administrations-API’et. Download og adgang for almindelige brugere er som standard slået fra, også på eksisterende servere. Kun Google Fonts er valgt på forhånd. Når du gemmer, starter der ingen downloads eller automatiske opdateringer.

For serveradministratorer får kun `backup request` læseadgang til fire egenskaber for `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) for at vise tidspunktet for næste automatiske sikkerhedskopi. Den kan ikke ændre timere, læse andre timere eller vise en jobliste. Ældre regler kan skjule tidspunktet.

Efter opstart kontrollerer `latex-renderer-ingress-completion.service` HTTPS-gendannelsen. Den eneste undtagelse for skriveadgang er `/etc/latex-renderer/installation-transaction`. Brugerne får ingen nye rettigheder.

## Før opdatering {#更新する前に}

Vælg kilder, og se delte skrifttyper og resultatet af den seneste opdatering i [Administration](/admin/fonts/). Se dit lagerforbrug under [Skrifttyper](/app/fonts/).

Åbn menuen sidst på rækken for at deaktivere eller slette en delt skrifttype. Fold navnet ud for at se, hvorfor automatiske opdateringer er slået fra. Manuelt tilføjede skrifttyper opdateres ikke automatisk.

Du kan tilføje filer, selv når download er slået fra. Kontoens forbrug omfatter reservationer. Den resterende kvote garanterer ikke ledig diskplads.

En administrator tillader download fra kilden. Ejeren aktiverer målet og normale ugentlige opdateringer. Sikkerheden kontrolleres automatisk. Fastlåste versioner og pauser efter gendannelse bevares.

Hvis en opdatering blev annulleret på grund af en ændret lagerplacering, vises årsagen i historikken.

En vellykket opdatering bliver i historikken. Hvis versionen er fjernet, viser historikken, at du ikke kan gå tilbage til den.

Gamle versioner er beskyttet, indtil der er gået 30 dage uden referencer. Serveren kontrollerer, at arkivet er oprettet, kontrolleret og gjort tilgængeligt, og at sikkerhedskopieringen er færdig med at læse skrifttyperne. Det samme arkiv skal være verificeret i den aktuelle generation.

Fjernelse venter ikke på, at overførslen afsluttes. Du får stadig besked, hvis overførslen mislykkes.

Selv med forkortet historik kan hvert mål vise den senest registrerede årsag til udsættelse og kontroltidspunktet. Den aktuelle status for sikkerhedskopiering er ukendt. En manglende registrering viser hverken, at fjernelsen blev udsat, eller at den er sikker.

Kommandoen viser op til 10 mål og de seneste 10 handlinger for hvert mål. Den faste værdi for fjernelse af gamle versioner viser ikke, om fjernelsen er aktiv.

`n624-latex admin system font-updates --format text`

Vælg et eksisterende mål, du ejer. Eksemplet aktiverer målet og normale ugentlige opdateringer og deaktiverer sikkerhedsopdateringer. Alle tre er som standard slået fra. Udskift id, revision og årsag. Tjek igen ved konflikt. Når du gemmer, starter ingen opdateringer. Kun almindelige ugentlige opdateringer kan køre automatisk. Det kræver `admin:system:write` at gemme.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Hvad vil du ændre? | Hvor? |
| --- | --- |
| Serverapplikationen | **Administration → Softwareopdateringer** |
| TeX Live-version eller sprog | **Administration → TeX-miljø**. Se [Skift TeX-miljø](/da/docs/self-hosting/#tex環境の初期設定). |
| Lokal APT-pakke `n624-latex` | [Opdater APT-pakken](/da/docs/client/#apt-版の更新) |

[≤ v1.6.9](/da/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Opret og verificer en krypteret sikkerhedskopi](/da/docs/backups/#手動で作成する).
2. Vælg et tidspunkt med få aktive konverteringsjob.
3. Lad vedligeholdelsestilstanden stå på `normal`. Opdateringsværktøjet stopper og starter de nødvendige tjenester og udfører en testkonvertering.

## Før opgradering (v1.7.4–v1.7.8) {#update-preflight}

1. Installer [`n624-latex`](/da/docs/client/#debian-ubuntu-の-apt-パッケージ) fra det signerede APT-arkiv. Installationen af pakken alene ændrer intet på serveren. [Klargør serveren](/da/docs/self-hosting/#準備するもの)
2. Kør `sudo /usr/bin/n624-latex server update-preflight` og derefter `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Erstat `VERSION` med den ønskede udgivne version.
3. Når Updater er aktiv, skal du anvende samme [`VERSION`](#正式版を適用する) på programmet. Forhåndskontrollen sætter aktive automatiske opdateringer på pause, indtil både programmet og Updater er opdateret. Hvis du gemmer politikken eller ruller tilbage manuelt, annulleres den automatiske genoptagelse.

Forhåndskontrollen registrerer automatisk separat installerede værktøjer, hvis den eksekverbare Node.js-fil og hele Corepack-pakken svarer til de angivne officielle arkiver. Bruger du andre understøttede versioner, eller er serveren offline, skal du [registrere de verificerede værktøjer manuelt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) og køre kontrollen igen. Hvis forhåndskontrollen ikke kan genbruge den krævede version af GitHub CLI, skal serveren have adgang til GitHub Releases for at hente den.

## Ældre versioner {#旧版からの更新}

Kontrollér den aktive Updater efter hvert trin.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Gem en kopi, v1.7.2](/da/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [trinnene ovenfor](#update-preflight)

## Hvis opdateringen stopper {#更新が失敗した場合}

Siden viser **Mislykket trin** eller **Senest bekræftede trin**, årsagen, den aktuelle version og dine næste muligheder. Under **Detaljeret log** kan du se og kopiere handlings-ID, teknisk fejl og log.

- Viser den gamle side `Release vX has no latex-renderer-server-X.tar.gz asset`, kræves en forhåndskontrol. Har du forsøgt at anvende versionen, skal du først sikre dig, at søgningen efter opdateringer lykkes.
- `Update preflight paused.` Hvis kontrollen stopper, skal du afslutte igangværende arbejde eller den krævede gendannelse og gentage kontrollen. Reparer eller geninstaller det angivne værktøj fra en pålidelig pakke, og prøv igen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontroller, om der udføres vedligeholdelse, og skift tilbage til tilstanden `normal`, før du starter opdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Følg [Kontroller gendannelsespunktet efter en fejl](/da/docs/backups/#更新失敗後の復旧点を確認する).

## Installér en stabil version {#正式版を適用する}

1. Log ind som ejer, og åbn **Administration → Softwareopdateringer** (`/admin/updates/`).
2. Vælg **Søg efter opdateringer**. Kontrol søger kun efter en nyere version. Opdatering af listen kan starte en automatisk opdatering.
3. Vælg den foreslåede version, eller angiv og tjek en bestemt version med **Angiv version**. Tjek versionen, angiv en grund og vælg **Hent, bekræft og opdater**.
4. Følg trinnene og den forløbne tid, indtil status er **Fuldført**. Handlings-id’et står ved den forløbne tid.
   - Hvis applikationen allerede er ajour, men opdateringsværktøjet mangler at blive opdateret, skal du se resultatet af samme handling og oplysningerne om opdateringsværktøjet.
   - Handlingen fortsætter, selvom du lukker browseren. Vises `502` under en genstart, så vent, til grænsefladen opretter forbindelse igen. Indtil forbindelsen er genoprettet, viser siden den senest bekræftede status.
   - Hvis opdateringsværktøjet, der udfører handlingen, endnu ikke registrerer trin, vises kun status og log. Opdateringer og tilbagerulninger af TeX-miljøet i administrationen viser forløbet på samme måde.
   - Hvis svaret gik tabt, kan en anden ejer eller den automatiske opdatering have startet den viste handling. Kontrollér den aktuelle version og loggen, før du prøver igen.
5. Log ind i en anden browser eller et privat vindue. Konvertér et repræsentativt dokument, test PDF-download, og kontroller applikationens og opdateringsværktøjets version.

Kør `n624-latex admin update status --json` for i `toolchain.node` at se den Node.js-version, som den kørende Updater bruger, og de understøttede hovedversioner. `toolchain.corepack` viser den installerede Corepack-version eller `null`, hvis den ikke kan bestemmes.

### Selvstændige omvendte proxyer ved opdatering fra v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Applikationens Updater lader installerede proxyregler være. Den opdaterede Renderer API videresender de forespørgsler om miljø, PDF-sammenligning og enkeltstående Source-download, som proxyer fra v1.7.2 stadig sender til port 3100, til den selvstændige gateway. Denne vej tillader 120 forespørgsler i minuttet med et burst på 20 pr. klientadresse og svarer derefter med HTTP `429`.

Med proxyregler til og med v1.10.x videresender Renderer API også forespørgsler om skrifttyper. Bevar `Content-Length` ved upload.

Hvis administrationens oversigt eller systemside, `n624-latex admin system status` eller systemstatus i Admin API melder, at **konfigurationen af den omvendte proxy er forældet**, skal reglerne opdateres. Hvis opsætningen styrer adgangen, også ved Akebi LAN HTTPS, skal du køre `sudo /usr/bin/n624-latex server setup --web --ingress` igen og anvende de kontrollerede indstillinger.

Hvis du selv administrerer Nginx, Caddy eller Apache, skal du overføre de relevante regler fra eksemplet i den nye versions `deploy/reverse-proxy/`, validere konfigurationen og genindlæse proxyen. De nye regler sender `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` og `/api/v1/sources/downloads/*` direkte til `127.0.0.1:3105`. Bevar værtsnavn, TLS-indstillinger og adgangskontrol.

## Meddelelser og automatiske opdateringer {#通知と自動更新}

I opdateringspolitikken kan du vælge kontrol med meddelelse (standard) eller automatisk installation efter verificering.

- Kun stabile versioner installeres automatisk.
- Når en automatisk opdatering starter, venter dens systemd-tjeneste, til opdateringen er færdig. Den melder succes, når både applikationen og Updater er skiftet, og en fejl, hvis opdateringen stopper eller mislykkes.
- For at prøve en udgivelseskandidat i et særskilt testmiljø skal du angive det offentliggjorte tag på formen `vX.Y.Z-rc.N`.

## Gå tilbage til forrige version {#前の版へ戻す}

I denne version kan du ikke nøjes med at rulle programmet tilbage. Gendan databasen og hele lageret fra det verificerede gendannelsespunkt før opdateringen sammen med den attesterede version i gendannelsespunktets manifest. [Gendan data](/da/docs/backups/#データを復旧する場合)

Den højeste værdi af `schema_migrations.version` skal svare til nummeret på den sidste fil i versionens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Disse versioner understøtter signerede sikkerhedsmeddelelser for TeX. Fjern eventuelle resterende Runtime-tilsidesættelser til v1.7.2, og lad Image Manager ophæve en eventuel pause efter en ny kontrol. Pausen kan fortsætte, indtil kataloget over sikkerhedsmeddelelser er udgivet. I så fald ophører den efter udgivelsen, eller når du opdaterer til v1.8 eller nyere.

Kun ved tilbagevenden til **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** skal du bevare Runtime med tilsidesættelser og gemme outputtet fra `--record-recovery-pause` i gendannelsesloggen.

Mens v1.7.2 er aktiv, er kontrol af signerede TeX-sikkerhedsmeddelelser, beskyttelse ved aktivering, automatiske rettelser og nye forsøg samt automatisk kontrol af images sat på pause. Undgå **Søg efter nyeste version**, **Anvend ændringer** og tilbagerulning af TeX-miljøet. Disse manuelle handlinger kan udskifte Runtime uden en signeret kontrol.

Beskyttelsen genoptages, når du opdaterer til v1.8 eller nyere. På v1.7.3–v1.7.8 kan pausen vare, indtil et katalog med sikkerhedsmeddelelser er udgivet. Se resultatet af den nye kontrol under **Administration → TeX-miljø**. Image Manager kontrollerer den aktive Runtime mod det aktuelle signerede kontrolpunkt. Hvis en berørt Runtime ikke kan udskiftes sikkert, fortsætter konverteringen, og der vises en advarsel. Automatiske sikkerhedsopdateringer prøver igen, hvis de er slået til.

Når TeX Runtimes bygges og køres, er der tillid til workerkontoen og dens rootless Docker-dæmon. Konverteringen bruger samme dæmon. Hvis kontoen eller dæmonen kompromitteres, er de beviser for signerede rettelser, som Image Manager har hentet fra den, derfor heller ikke pålidelige. En builder, som Image Manager ejer, er planlagt i [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Se [Migrering og gendannelse af tidligere versioner](/da/docs/reference/#旧版からの移行と特殊復旧) og [specifikationen og opbevaringspolitikken for opdateringsværktøjet](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
