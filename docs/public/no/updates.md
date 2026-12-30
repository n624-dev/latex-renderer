---
slug: updates
category: Egen server
title: Oppdater serveren eller rull tilbake til forrige versjon
description: Installer en stabil versjon, kontroller resultatet og velg en gjenopprettingsmetode ved feil.
navOrder: 68
updated: "2026-12-30"
since: "v1.3.6"
revision: "5d309278b692"
translatedFrom: "0197dee4d0f3"
---

## Endrede tillatelser siden v1.12.2 Stable {#permission-changes}

To valgfrie tillatelser gjelder bare nedlasting og registrering av dine egne private skrifter. Delte skrifter og andres skrifter er unntatt. Begge er av som standard. Oppdatering, ny tilkobling og nøkkelbytte legger dem ikke automatisk til i eksisterende samtykker, gamle `mcp`-tillatelser eller nøkler.

- For Remote MCP og offentlig MCP kobler du til på nytt, merker av for `mcp:fonts:prepare` på samtykkesiden i Renderer, godkjenner og oppdaterer verktøylisten.
- For Local MCP ber du administratoren om en ny API-nøkkel for gjengivelse med `render:fonts:prepare` og de fire eksisterende tillatelsene (`render:create`, `render:project:read`, `render:fonts:read`, `render:fonts:write`). Legg inn nøkkelen i tilkoblingen.

Uten tillatelsen forblir verktøyet skjult også etter lansering. Bare valget lagres. Nedlasting, registrering, opprydding i gamle versjoner og publisering av verktøyet er fortsatt deaktivert i produksjon.

For serveradministratorer får bare `backup request` lesetilgang til fire egenskaper for `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) for å vise tidspunktet for neste automatiske sikkerhetskopi. Den kan ikke endre tidtakere, lese andre tidtakere eller liste opp jobber. Eldre regler kan gjøre tidspunktet utilgjengelig.

Etter oppstart kontrollerer `latex-renderer-ingress-completion.service` HTTPS-gjenopprettingen. Det eneste unntaket for skrivetilgang er `/etc/latex-renderer/installation-transaction`. Brukerne får ingen nye rettigheter.

## Før oppdatering {#更新する前に}

Administratorer kan se egne innstillinger for skriftoppdateringer, lagringsplass og nylige handlinger.

**[System](/admin/system/) → Sjekk dine skriftoppdateringer**

Velg Rediger ved målet. Still inn hvert valg separat. Begge oppdateringsvalgene beholdes når målet slås av. Den låste versjonen kan ikke endres. Oppgi en grunn til loggen på høyst 500 tegn og lagre. Ved konflikt eller tvil må du sjekke innstillingene etter ny innlasting.

Ingen kilder er konfigurert. Nedlasting, oppdatering, aktivering og automatisk reparasjon er slått av. Det er ukjent om skriftene kan brukes eller om oppdateringer finnes. Kontoforbruket inkluderer reservasjoner. Gjenværende kvote garanterer ikke ledig diskplass.

Hvis en oppdatering ble kansellert fordi lagringsstedet ble endret, vises årsaken i historikken.

En vellykket oppdatering blir stående i historikken. Hvis versjonen er fjernet, viser historikken at du ikke kan gå tilbake til den.

Fjerning av gamle versjoner er slått av. Selv med forkortet historikk kan hvert mål vise siste registrerte årsak til utsettelse og kontrolltidspunktet (UTC). Nåværende status for sikkerhetskopiering er ukjent. En manglende oppføring viser verken at fjerningen ble utsatt eller at den er trygg.

`n624-latex admin system font-updates --format text`

Velg et eksisterende mål du eier. Eksemplet slår på målet og sikkerhetsoppdateringer og slår av vanlige ukentlige oppdateringer. Alle tre er av som standard. Bytt ut ID, revisjon og grunn. Sjekk på nytt ved konflikt. Lagring starter ingen oppdateringer.

`admin:system:write`

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates off --security-updates on --reason Review --yes`

| Hva vil du endre? | Hvor? |
| --- | --- |
| Serverapplikasjonen | **Administrasjon → Programvareoppdateringer** |
| TeX Live-versjon eller språk | **Administrasjon → TeX-miljø**. Se [Endre TeX-miljøet](/no/docs/self-hosting/#tex環境の初期設定). |
| Lokal APT-pakke `n624-latex` | [Oppdater APT-pakken](/no/docs/client/#apt-版の更新) |

[≤ v1.6.9](/no/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Opprett og kontroller en kryptert sikkerhetskopi](/no/docs/backups/#手動で作成する).
2. Velg et tidspunkt med få aktive konverteringsjobber.
3. La vedlikeholdsmodus stå på `normal`. Oppdateringsverktøyet stopper og starter de nødvendige tjenestene og kjører en testkonvertering.

## Før oppgradering (v1.7.4–v1.7.8) {#update-preflight}

1. Installer [`n624-latex`](/no/docs/client/#debian-ubuntu-の-apt-パッケージ) fra det signerte APT-arkivet. Selve pakkeinstallasjonen endrer ingenting på serveren. [Klargjør serveren](/no/docs/self-hosting/#準備するもの)
2. Kjør `sudo /usr/bin/n624-latex server update-preflight` og deretter `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Bytt ut `VERSION` med den publiserte versjonen du vil installere.
3. Når Updater er aktiv, installerer du samme [`VERSION`](#正式版を適用する) av programmet. Forhåndskontrollen setter aktive automatiske oppdateringer på pause til både programmet og Updater er oppdatert. Hvis du lagrer reglene eller ruller tilbake manuelt, avbrytes den automatiske gjenopptakelsen.

Forhåndskontrollen registrerer automatisk separat installerte verktøy hvis den kjørbare Node.js-filen og hele Corepack-pakken samsvarer med de angitte offisielle arkivene. Hvis du bruker andre støttede versjoner eller serveren er frakoblet, må du [registrere de verifiserte verktøyene manuelt](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) og kjøre kontrollen på nytt. Hvis forhåndskontrollen ikke kan bruke den nødvendige versjonen av GitHub CLI på nytt, må serveren ha tilgang til GitHub Releases for å laste den ned.

## Eldre versjoner {#旧版からの更新}

Sjekk aktiv Updater-versjon etter hvert trinn.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Lagre en kopi, v1.7.2](/no/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [trinnene ovenfor](#update-preflight)

## Hvis oppdateringen stopper {#更新が失敗した場合}

Siden viser **Mislykket trinn** eller **Sist bekreftede trinn**, årsaken, gjeldende versjon og hva du kan gjøre videre. Under **Detaljert logg** kan du se og kopiere operasjons-ID, teknisk feil og logg.

- Viser den gamle siden `Release vX has no latex-renderer-server-X.tar.gz asset`, må du kjøre forhåndskontrollen. Har du prøvd å installere versjonen, må du først sjekke at søket etter oppdateringer lykkes.
- `Update preflight paused.` Hvis kontrollen stopper, fullfører du pågående arbeid eller nødvendig gjenoppretting og gjentar kontrollen. Reparer eller installer det oppgitte verktøyet på nytt fra en pålitelig pakke før du prøver igjen.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Kontroller om vedlikehold pågår og gå tilbake til modus `normal` før du starter oppdateringen.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Følg [Kontroller gjenopprettingspunktet etter feil](/no/docs/backups/#更新失敗後の復旧点を確認する).

## Installer en stabil versjon {#正式版を適用する}

1. Logg inn som eier og åpne **Administrasjon → Programvareoppdateringer** (`/admin/updates/`).
2. Velg **Se etter oppdateringer**. Kontrollen ser bare etter en nyere versjon. Oppdatering av listen kan starte en automatisk oppdatering.
3. Velg den foreslåtte versjonen eller angi og kontroller nøyaktig versjon med **Angi versjon**. Kontroller målet, angi en grunn og velg **Last ned, bekreft og oppdater**.
4. Følg trinnene og medgått tid til statusen er **Fullført**. Operasjons-ID vises ved siden av medgått tid.
   - Er applikasjonen allerede oppdatert, men oppdateringsverktøyet må endres, se resultatet av samme operasjon og detaljene om oppdateringsverktøyet.
   - Operasjonen fortsetter selv om du lukker nettleseren. Hvis `502` vises under omstart, vent til grensesnittet kobler til igjen. Inntil da viser siden den sist bekreftede fremdriften.
   - Hvis oppdateringsverktøyet som utfører operasjonen, ennå ikke registrerer trinn, vises bare status og logg. Oppdateringer og tilbakerullinger av TeX-miljøet i administrasjonen viser fremdriften på samme måte.
   - Hvis svaret gikk tapt, kan en annen eier eller den automatiske oppdateringen ha startet operasjonen som vises. Sjekk gjeldende versjon og loggen før du prøver igjen.
5. Logg inn i en annen nettleser eller et privat vindu. Konverter et representativt dokument, test PDF-nedlastingen og kontroller versjonene til applikasjonen og oppdateringsverktøyet.

Kjør `n624-latex admin update status --json` for å se i `toolchain.node` hvilken Node.js-versjon den kjørende Updater bruker, og hvilke hovedversjoner som støttes. `toolchain.corepack` viser den installerte Corepack-versjonen, eller `null` hvis den ikke kan fastslås.

### Frittstående omvendte proxyer ved oppdatering fra v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Applikasjonens Updater lar installerte proxyregler være uendret. Den oppdaterte Renderer API videresender forespørsler om miljø, PDF-sammenligning og enkeltnedlasting av Source, som proxyer fra v1.7.2 fortsatt sender til port 3100, til den frittstående gatewayen. Denne veien tillater 120 forespørsler per minutt med et støt på 20 per klientadresse, og svarer deretter med HTTP `429`.

Med proxyregler til og med v1.10.x videresender Renderer API også forespørsler om skrifter. Behold `Content-Length` ved opplasting.

Hvis oversikten eller systemsiden i administrasjonen, `n624-latex admin system status` eller systemstatusen i Admin API melder at **konfigurasjonen for den omvendte proxyen er utdatert**, må reglene oppdateres. Hvis oppsettet styrer tilgangen, også med Akebi LAN HTTPS, kjører du `sudo /usr/bin/n624-latex server setup --web --ingress` på nytt og tar i bruk de kontrollerte innstillingene.

Hvis du selv administrerer Nginx, Caddy eller Apache, henter du de aktuelle reglene fra eksempelet i `deploy/reverse-proxy/` i den nye versjonen, validerer konfigurasjonen og laster proxyen på nytt. De nye reglene sender `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` og `/api/v1/sources/downloads/*` direkte til `127.0.0.1:3105`. Behold vertsnavn, TLS-innstillinger og tilgangskontroll.

## Varsler og automatiske oppdateringer {#通知と自動更新}

I oppdateringspolicyen kan du velge mellom å sjekke og varsle (standard) eller å installere automatisk etter verifisering.

- Bare stabile versjoner installeres automatisk.
- Når en automatisk oppdatering starter, venter systemd-tjenesten til oppdateringen er ferdig. Den fullfører når både applikasjonen og Updater er byttet, og registrerer en feil hvis oppdateringen stopper eller mislykkes.
- Hvis du vil prøve en utgivelseskandidat i et separat testmiljø, oppgir du den publiserte taggen på formen `vX.Y.Z-rc.N`.

## Gå tilbake til forrige versjon {#前の版へ戻す}

I denne versjonen kan du ikke rulle tilbake bare programmet. Gjenopprett databasen og hele lagringsområdet fra det verifiserte gjenopprettingspunktet før oppdateringen sammen med den attesterte versjonen i manifestet til gjenopprettingspunktet. [Gjenopprett data](/no/docs/backups/#データを復旧する場合)

Den høyeste verdien av `schema_migrations.version` må samsvare med nummeret på den siste filen i versjonens `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Disse versjonene støtter signerte sikkerhetsvarsler for TeX. Fjern eventuelle gjenværende Runtime-overstyringer for v1.7.2 og la Image Manager avslutte en eventuell pause etter en ny kontroll. Pausen kan fortsette til katalogen med sikkerhetsvarsler er publisert. I så fall avsluttes den etter publiseringen, eller når du oppdaterer til v1.8 eller nyere.

Bare når du går tilbake til **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, skal du beholde Runtime med overstyringer og lagre utdataene fra `--record-recovery-pause` i gjenopprettingsloggen.

Mens v1.7.2 er aktiv, er kontroll av signerte TeX-sikkerhetsvarsler, vern ved aktivering, automatiske rettelser og nye forsøk samt automatisk kontroll av imager satt på pause. Unngå **Se etter nyeste versjon**, **Bruk endringer** og tilbakerulling av TeX-miljøet. Disse manuelle handlingene kan bytte ut Runtime uten en signert kontroll.

Vernet gjenopptas når du oppdaterer til v1.8 eller nyere. På v1.7.3–v1.7.8 kan pausen vare til en varselkatalog er publisert. Resultatet av den nye kontrollen vises under **Administrasjon → TeX-miljø**. Image Manager kontrollerer den aktive Runtime mot det gjeldende signerte kontrollpunktet. Hvis en berørt Runtime ikke kan byttes ut på en trygg måte, fortsetter konverteringen, og en advarsel vises. Automatiske sikkerhetsoppdateringer prøver på nytt hvis de er slått på.

Når TeX Runtimes bygges og kjøres, stoler systemet på workerkontoen og dens rootless Docker-daemon. Konverteringen bruker den samme daemonen. Hvis kontoen eller daemonen kompromitteres, er heller ikke bevisene for signerte rettelser som Image Manager har hentet fra den, til å stole på. En builder som eies av Image Manager, er planlagt i [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Se [Migrering og gjenoppretting av eldre versjoner](/no/docs/reference/#旧版からの移行と特殊復旧) og [spesifikasjon og lagringsregler for oppdateringsverktøyet](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
