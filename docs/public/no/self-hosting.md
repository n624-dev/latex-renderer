---
slug: self-hosting
category: Egen server
title: Drift av LaTeX Renderer på egen server
description: Velg et støttet oppsett, klargjør verten og installer tjenesten med oppdateringer og sikkerhetskopier.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "d42d233e0cc3"
translatedFrom: "c6bf33bd1db8"
---

## Installasjonsalternativer {#現在の提供状況}

Du kan sette opp en server ved å installere [APT-pakken](/no/docs/client/#debian-ubuntu-の-apt-パッケージ) og kjøre veiviseren. Der setter du opp HTTPS, innloggingsmetode og første eier.

### Rekkefølge for nyinstallasjon {#初回導入の順序}

1. **Klargjør serveren.** Kontroller [støttede systemer og tilgangsveier](#対応する構成) og [installer Docker Engine og Nginx](#準備するもの).
2. **Installer APT-pakken.** Følg [veiledningen for Debian og Ubuntu](/no/docs/client/#debian-ubuntu-の-apt-パッケージ) for å installere `n624-latex`.
3. **Konfigurer serveren.** Kjør `sudo /usr/bin/n624-latex server setup --plan` fra en utrullingskonto uten root-rettigheter. Rett opp uoppfylte krav og fortsett med [oppsett i nettleseren](/no/docs/server-setup/#ブラウザで開く).
4. **Lag din første PDF.** Åpne den konfigurerte HTTPS-adressen, [logg inn og konverter et testdokument](#導入完了の確認). Veiviseren klargjør det første TeX-miljøet.

For en eksisterende server, se [Oppdater fra administrasjonen](/no/docs/updates/). For installasjon fra et tar-arkiv, følg [manuell installasjon](#v1-6-9をダウンロードして検証).

## Automatisk HTTPS i lokalnettet {#lan-内の自動-https}

**Akebi** kan sette opp en HTTPS-adresse avledet fra serverens private IP-adresse. Du kan begynne med den delte sertifikattjenesten. Se [HTTPS i lokalnettet med Akebi](/no/docs/lan-https/).

## Støttede konfigurasjoner {#対応する構成}

APT støtter nyinstallasjon på én vert med `systemd` som kjører Debian 12 eller 13 eller Ubuntu 24.04 eller 26.04 på amd64 eller arm64. LaTeX-kompileringen bruker Docker uten root-rettigheter under en egen bruker.

| Utrullingsmodus (`DEPLOYMENT_MODE`) | Tilgangsvei | Innloggingsmetoder |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache eller HTTPS i lokalnettet (Akebi) | Lokale passord, OIDC eller begge |
| `cloudflare` | Cloudflare Tunnel og en Worker | Cloudflare Access eller innebygd autentisering (passord, OIDC eller begge) |

- **OIDC.** Bruk organisasjonens identitetsleverandør (IdP).
- **Cloudflare Access.** Klargjør en Access-applikasjon for brukerne i Cloudflare.
- **Lokale passord.** Registrer brukerne i serveradministrasjonen uten ekstern IdP.
- **Passord og OIDC.** Aktiver begge via innebygd autentisering med `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` og `AUTH_OIDC_ENABLED=true`. For eldre oppsett med én metode bruker du `AUTH_MODE`.

## Klargjør serveren {#準備するもの}

Installer administrasjonsverktøy fra pålitelige pakker i mapper der bare root kan skrive. Registrer [Node.js 24/26 og Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) før oppsettet hvis du har installert dem separat. Følg [veiledningen for forhåndskontrollen](/no/docs/updates/#update-preflight) ved oppgradering.

Sett av 4 GiB ledig plass til Updater. Hvis du laster opp sikkerhetskopier, må `BACKUP_UPLOAD_EXECUTABLE` vise til et pålitelig program utenfor `/usr/local/bin`.

- **Arbeidskonto.** Koble til med en konto uten root-rettigheter og kjør oppsettskommandoene med `sudo`.
- **Disk.** Den innledende kontrollen krever **minst 5 GiB ledig plass** på hvert filsystem som inneholder `/opt` eller `/var/lib`. Sett av mer plass til TeX-avbildninger, versjoner, resultater og krypterte kopier.
- **Docker Engine.** Installer Docker Engine og `docker-ce-rootless-extras` fra det offisielle pakkearkivet. Veiviseren setter opp Docker uten root-rettigheter for kompilering. Se de offisielle veiledningene for [Debian](https://docs.docker.com/engine/install/debian/) eller [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Installer med `sudo apt install nginx`. Ved nyinstallasjon med APT kontrolleres det at Nginx er installert selv hvis du eksponerer tjenesten via Caddy, Apache eller Cloudflare.
- **Tilgang og TLS.** For egen HTTPS trenger du vertsnavn, sertifikat og privat nøkkel, og ledig adresse og port for innebygd HTTPS. For Cloudflare klargjør du Tunnel, DNS og Worker. Se [kravene til HTTPS i lokalnettet](#lan-内の自動-https).
- **Påloggingsopplysninger**
  - OIDC krever utstederens URL, klient-ID og klienthemmelighet samt den første eierens stabile `subject`.
  - Cloudflare Access krever informasjon om Access-applikasjonen og eierens `subject`.
  - For passord, klargjør innloggingsnavn og førstegangspassord for eieren.
- **Utgående tilkoblinger.** Serveren må kunne nå GitHub Releases og Attestations, GHCR (`ghcr.io`), TeX Live-arkivene og pakkearkivene til Debian eller Ubuntu over HTTPS.
- **APT-pakken.** Node.js er inkludert. Se [APT-veiledningen](/no/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Kontroller installasjonen {#導入完了の確認}

1. Åpne `/admin/` under den konfigurerte HTTPS-adressen og logg inn som eieren som ble registrert under installasjonen.
2. Åpne `/app/` under samme adresse, velg [eksempelfilen `main.tex`](/no/docs/#最短でpdfを作る) og klikk på **Konverter til PDF**.
3. Åpne PDF-filen på resultatsiden og kontroller at eksempelteksten vises.

> [!DETAILS] Ytterligere kontroller av tjenester og utdata
>
> Administratorer kan teste konverteringen via den offentlige adressen. API-nøkkelen som utstedes til testen, trekkes tilbake umiddelbart etterpå.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Du kan også kontrollere innlogging som vanlig bruker, de offentlige veiledningene, språk og avbildning i TeX-miljøet og vanlige utdata, for eksempel japanske dokumenter eller SVG.

### Registrer brukere og utsted nøkler {#利用者と-api-キーの発行}

Når du kan logge inn som eier i `/admin/`, registrerer du brukerne. Velg først en innloggingsmetode hvis det finnes flere.

- For pålogging med passord skriver du inn minst 12 tegn eller velger **Generer passord**. Velg **Kopier** og lagre passordet på et trygt sted før du oppretter brukeren. Du kan ikke se det senere.
- **Cloudflare Access / OIDC** — Send først adressen til appen. Velg **Be om tilgang** etter innlogging. Bekreft identiteten under **Administrasjon → Brukere**, velg rolle og godkjenn eller avslå. Bare eiere kan velge en eksisterende konto etter navn eller e-post. Tilkoblingen gir alle kontoens rettigheter. Logg inn igjen etter godkjenning. Forespørsler utløper etter 14 dager. Vent 7 dager etter avslag. Hvis forespørsler er slått av, velger du dette når du oppretter brukeren **Legg til med en identifikator**.
- **Nettapp og Remote MCP.** Opprett brukeren under **Brukere**, registrer identiteten for valgt innloggingsmetode og gi brukeren adressen til nettappen.
- **CLI, Local MCP og HTTP-API.** Opprett en tjenestekonto knyttet til brukeren. Under **API-nøkler → Utsted API-nøkkel** utsteder du en renderingsnøkkel med `render:create` og `render:read:own` (prefiks `lrk_...`) og gir den til brukeren gjennom en sikker kanal. API-nøkler virker ikke mens kontoen er deaktivert. Etter aktivering virker nøkler som ikke er utløpt eller tilbakekalt, hvis eieren er aktiv.

### Erstatte en API-nøkkel der hemmeligheten aldri ble mottatt {#発行済み-api-キーのシークレットを受け取れなかった場合}

Hvis nøkkelen ble utstedt, men hemmeligheten som bare vises én gang, aldri nådde mottakeren, tilbakekaller du nøkkelen og oppretter en ny for samme tjenestekonto med de ønskede tilgangene.

Finn ID-en til den utstedte nøkkelen, tjenestekontoen og tilgangene i Admin CLI. Eksempelet utsteder en renderingsnøkkel på nytt. Sett inn dine egne ID-er, navn og tilganger.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

Åpne **API-nøkler** i `/admin/`, og finn nøkkelen etter navn og prefiks. Kontroller nøkkel-ID, tjenestekonto og tilganger under **Detaljer**. Klikk på **Tilbakekall** i raden, og bekreft. Velg deretter **Utsted API-nøkkel**, tjenestekonto, nøkkeltype og de ønskede tilgangene, skriv inn et navn, og klikk på **Utsted**. Velg **Kopier**, lagre nøkkelen trygt og velg **Lukk**. Nøkkelen vises bare én gang. Send den via en sikker kanal.

## Koble Renderer til den offentlige gatewayen {#ai-relay}

Administratoren trenger bare å aktivere HTTPS-releet eller agenten én gang.

**HTTPS**

Åpne **HTTPS-relé** i serveroppsettet for å sjekke den offentlige adressen. `/mcp` og `/.well-known/oauth-protected-resource/mcp` må være tilgjengelige via HTTPS på port 443.

Du kan også sjekke status med `sudo n624-latex server ai https status --json`. Se gjennom endringen med `sudo n624-latex server ai https enable` eller `sudo n624-latex server ai https disable` og gjenta kommandoen med `--approval ID` for å godkjenne. Vanligvis starter Remote MCP på nytt. Hvis tjenesten er stoppet eller har krasjet, lagres innstillingen uten å starte tjenesten. Reléet er fortsatt slått av ved neste oppstart. Nøkkelen som deles med agenten, beholdes når du slår av reléet.

**Agent**

`server ai` godtar også det gamle navnet `server chatgpt`. Utsett oppsettet med `--skip`. Registrer agenten med `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, konfigurer og start tjenesten separat. Sjekk status med `sudo n624-latex server ai --status`.

`--stop` stopper og deaktiverer tjenesten. `--retire-key` trekker først tilbake nøkkelen og stopper og deaktiverer deretter tjenesten. Legg til `--rotate-agent-key` i registreringskommandoen for å rotere nøkkelen. Start agenttjenesten på nytt når nøkkelen er rotert. Hvis du registrerer på nytt etter `--retire-key`, kjører du i stedet `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Legg til appen](/no/docs/ai-connections/#アプリを追加する)

### Vedlegg i ChatGPT {#chatgpt-attachments}

Med direkte Remote MCP og HTTPS-relé henter Renderer filene. Hvis `REMOTE_MCP_FILE_ORIGINS` mangler eller er tom, er import slått av. Se [gatewayens innstillinger](#public-mcp-gateway) for agenten.

OpenAI oppgir ikke hvilke verter som leverer filene. Hvis de endres, kan en fast liste hindre import (`ATTACHMENT_ORIGIN_INVALID`). Bruk helst `REMOTE_MCP_FILE_ORIGINS=*` i `/etc/latex-renderer/renderer.env` for ChatGPT.

> [!WARNING]
> Bruk `*` alene. En blandet liste hindrer oppstart. Innloggede brukere med `mcp:render` kan da få tjenesten til å hente offentlige HTTPS-URL-er på port 443 innenfor grensene for tid, størrelse og samtidige kall.
>
> Begge valg avviser påloggingsinformasjon, fragmenter, omdirigeringer, direkte IP-adresser, ikke-offentlige adresser og kjente navn på Renderer og gatewayen. Ukjente aliaser kan unngå kontrollen. Ikke logg signerte URL-er eller vertsnavn.

Kjør `sudo systemctl restart latex-renderer-remote-mcp.service`. Oppdater verktøyene i ChatGPT, sjekk `attachmentImport` i `get_renderer_capabilities` og prøv å importere et ZIP-arkiv og kontrollere en PDF. Slå av import ved å tømme `REMOTE_MCP_FILE_ORIGINS`, starte på nytt og oppdatere verktøyene.

Bare for en fast liste trenger du å kalle `get_profile` med en testkonto direkte på Remote MCP. Sett `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` til kontoens ID, start på nytt og oppdater verktøyene. Legg ved et eksempel i ChatGPT og kall `verify_attachment_delivery_origin`. Verktøyet returnerer bare HTTPS-opprinnelsen uten å hente filen. Den offentlige gatewayen tilbyr ikke verktøyet.

Oppgi kontrollerte HTTPS-opprinnelser (DNS-navn, port 443) med komma mellom i `REMOTE_MCP_FILE_ORIGINS`. Fjern `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, start på nytt og oppdater verktøyene.

### Drift av egen offentlig gateway {#public-mcp-gateway}

Rediger `/etc/latex-renderer-mcp-gateway/gateway.env`. Sett nye opplastinger på pause. La pågående kall, opplastinger og nye forsøk på å fullføre dem bli ferdige i samme prosess før du starter gatewayen på nytt.

Med en utgående agent henter gatewayen filene. Mangler `GATEWAY_FILE_ORIGINS`, er bare `https://files.oaiusercontent.com` tillatt. En tom verdi slår av import. Bruk kontrollerte opprinnelser skilt med komma eller `GATEWAY_FILE_ORIGINS=*` for ChatGPT. De samme [tilgangsreglene og unntakene](#chatgpt-attachments) gjelder. Oppdater verktøyene etter omstart og test ZIP og PDF.

- [Grenser for vedlegg](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Videresending via agent (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Kall deler `GATEWAY_MAX_OPERATIONS` (256 per prosess) og `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (vanligvis 32 per profil). `0` fjerner den aktuelle grensen. Øk eller fjern en gammel `GATEWAY_MAX_OPERATIONS=2` for å tillate mer enn to kall.
- `GATEWAY_QUEUE_WAIT_MS` tillater normalt 10000 ms ventetid. `0` gir avslag med én gang. `GATEWAY_MAX_QUEUED` (16 totalt) og `GATEWAY_MAX_QUEUED_PER_PROFILE` (vanligvis 4 per profil) begrenser køen. Hvis køen er full eller ventetiden utløper, svarer gatewayen med `gateway_busy`. Grensen gjelder også ventetiden før en nedlasting starter.
- Svar over `GATEWAY_ORDINARY_RESPONSE_BYTES` (vanligvis 160 KiB) teller i sin helhet mot `GATEWAY_LARGE_BUDGET_BYTES` (vanligvis 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` begrenser hvert svar (24 MiB i eksemplet). Når den samlede grensen eller profilgrensen (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`) er nådd, venter nye kall og lesinger via HTTPS og agentens filkanal. Du kan fortsatt avbryte. Svar som opptar en plass eller minne, må uansett størrelse som standard leveres innen 60 sekunder fra de er klare (`GATEWAY_REPLY_DELIVERY_MS`). Se [minnegrensene for tjenestene](#service-memory-limits) og [alle innstillinger](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` skjuler direkte opplasting som standard. `test` gjelder oppførte profiler og `on` alle profiler. Begge krever `mcp:render`. Med alle tillatelser får du som standard 74 verktøy og med opplasting 77. Nedlasting og URL-import er uavhengige.

Kall `get_profile` via gatewayen for hver konto ved `test`. Kopier hver `structuredContent.id` til `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (minst én unik ID, skilt med komma uten mellomrom). La listen være tom ved `off` og `on`.

## Oppdatering og tilbakerulling {#更新とロールバック}

### Oppdater applikasjonen {#アプリケーションを更新する}

[Før oppgradering](/no/docs/updates/#update-preflight)

- Som eier åpner du **Administrasjon → Oppdateringer**. Se [Oppdater serveren eller rull tilbake til forrige versjon](/no/docs/updates/).
- For å endre versjon eller språk i TeX Live, åpne **Administrasjon → TeX-miljø**. Se [Konfigurer TeX-miljøet](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migrering og spesielle gjenopprettingstilfeller
>
> ### Migrer root-oppdatereren fra v1.2.x til atskilte rettigheter {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Se [veiledningen for migrering av oppdateringsverktøyet](/no/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar avbryter utpakkingen med Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Se [fremgangsmåten ved utpakkingsfeil](/no/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Endringslåsen er i bruk {#mutation-lockが使用中と表示される場合}
>
> Se [Finn prosessen som holder låsen](/no/docs/reference/#mutation-lockが使用中と表示される場合).

## Sikkerhetskopier {#バックアップ}

For regelmessige kopier, gjenopprettingspunkter før oppdatering, testing og gjenoppretting, se [Opprett, kontroller og gjenopprett sikkerhetskopier](/no/docs/backups/). Hvis posisjonen for eksport av revisjonslogger ikke stemmer etter gjenoppretting, se [Gjenopprett revisjonslogger](/no/docs/reference/#監査ログの復旧).

## Feilsøking {#問題が起きた場合}

| Symptom | Kontroller først |
| --- | --- |
| Kan ikke nå `/app/` | DNS, TLS-sertifikat, oppsett for Tunnel eller proxy og startrekkefølge for lokale tjenester |
| Bare administratorer får ikke logget inn | Eksplisitt registrert eieridentitet eller påloggingsopplysninger, `AUTH_MODE`, utsteder, målgruppe og roller |
| Kan ikke hente TeX-avbildningen | HTTPS-tilgang til `ghcr.io`, pakkens synlighet og taggens arkitektur |
| En TeX-endring tar lang tid | Operasjons-ID og logger fra Image Manager med skjermede opplysninger |
| En oppdatering blir avvist | Uforanderlig utgivelse, arkivets kontrollsum, oppdateringsvei og ledig plass |
| Vertsklargjøringen stopper på grunn av en usikker sti | Kontroller at `/var/lib/latex-renderer` eies av `root:latex-renderer` og har modus `2770` |
| Bare oppdateringssiden feiler | Om `client-dist/manifest.json` finnes i distribusjonen, og statusen til Admin Web |
| Konverteringen starter ikke | Køstatus, minst 5 GiB ledig plass, arbeidstjenesten og sokkelen for Docker uten root-rettigheter |
| Problemer rett etter en oppdatering | Stopp mottak av nye jobber og kontroller gammel og ny versjon av applikasjon og miljø før du avgjør om du skal rulle tilbake |

Noter operasjons-ID, fasen der feilen oppstod og en feilkode som kan deles. Se [Feilsøking](/no/docs/troubleshooting/), [Sikkerhet for kontoer og dokumenter](/no/docs/security/) og [Utrulling og konfigurasjonsfiler (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Minnegrenser for tjenester {#service-memory-limits}

De langvarige tjenestene har foreløpige grenser for minne og oppgaver. Verdiene justeres etter målinger på verter i drift.

| Tjenester | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Hver tjeneste angir også `TasksMax=256`, `MemorySwapMax=0` og `OOMPolicy=stop`. Hvis kjernen stopper en prosess i enheten for å frigjøre minne, stopper systemd tjenesten og starter den på nytt.

Grensene begrenser én enkelt tjeneste som løper løpsk. De gjelder per enhet, reserverer ikke RAM og hindrer ikke minnemangel på hele verten. De tre API-ene, ekstern MCP og web har til sammen et `MemoryMax` på omtrent 7 GiB, eller 8 GiB med den frittstående gatewayen. Det er allerede mer enn RAM på små verter. Den offentlige MCP-gatewayen og agenten legger til 2 GiB og 1 GiB på samme vert. Senk grensene på små verter slik at det er nok RAM til renderer-worker, jobbene og operativsystemet.

Node.js bestemmer størrelsen på JavaScript-heapen ut fra disse grensene. I praksis begrenser `MemoryHigh` heapen til litt over halvparten av verdien: omtrent 432 MiB ved 768 MiB, 560 MiB ved 1 GiB og 864 MiB ved 1,5 GiB. Tidligere versjoner brukte vertens RAM.

Kjør `sudo systemctl edit UNIT` med navnet på enheten som faktisk kjører, legg til de nye verdiene, og start tjenesten på nytt:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

På verter installert før den samlede webtjenesten heter tjenesten `latex-renderer-admin-web.service`. Legg drop-in-filen under dette navnet. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` viser hvilken som er lastet. Drop-ins i `/etc/systemd/system/UNIT.d/` beholdes når applikasjonen oppdateres.

Grensene for den offentlige MCP-gatewayen og agenten må dekke de innstilte forespørselsgrensene. Når du øker `GATEWAY_MAX_*` i `gateway.env` eller `RENDERER_RELAY_MAX_*` i `agent-limits.env`, øker du også `MemoryHigh` og `MemoryMax` for samme tjeneste. Se [Minnegrenser for tjenester](/no/docs/troubleshooting/#service-memory-limits) under Feilsøking for å skille feiltypene.

## Lagring av renderingsutdata {#output-storage}

Utdatalagringen inneholder midlertidige filer mens et renderingstrinn kjører. Før resultatene godtas, kontrollerer worker også logisk størrelse og antall filer og mapper. Lagrede dokumenter og utdata har egne lagringsgrenser.

| Modus | Krav til verten og utdatabeskyttelse |
| --- | --- |
| `auto` — Automatisk (anbefalt) | Prøver først **ext4-volum** og deretter **Prosjektkvote**. Begge filsystemgrensene må være kontrollert. Hvis ingen av dem fungerer, brukes **Overvåking**, slik at renderingen kan fortsette på verter uten brukbare loop-enheter eller prosjektkvoter, for eksempel LXC-gjester. |
| `ext4-volume` — ext4-volum | **Full** etter kontroll fra worker. Krever brukbare loop-enheter, diskplass og verktøyene `e2fsprogs` og `quota`. Vertstjenesten klargjør et eget ext4-volum med grenser for byte og inoder. |
| `project-quota` — Prosjektkvote | **Full** når worker har kontrollert håndhevede harde grenser for byte og inoder på det eksisterende ext4- eller XFS-filsystemet. Oppsettet tildeler dem til en egen mappe. Ved en myk kvote eller en kvote worker ikke kan lese, forblir grensen ukontrollert. XFS kan bruke `prjquota`. ext4 krever funksjonene `project` og `quota` og aktiverte prosjektkvoter. |
| `zfs-quota` — ZFS-kvote | Høyst **Delvis**. Krever OpenZFS-verktøy og støtte for POSIX ACL. En kontrollert `quota` eller `refquota` på datasettet kan gi en delt bytegrense. Byte- og objektgrenser for ZFS-prosjekter vises for seg, fordi de håndheves asynkront. |
| `btrfs-quota` — Btrfs-kvote | Høyst **Delvis**. Krever `btrfs-progs`, et eget undervolum og kvoteinformasjon som worker kan lese. En kontrollert qgroup eller enkel kvote kan gi en delt bytegrense. Btrfs gir ingen grense for antall filer her. Kvoteregnskapet kan gi ekstra belastning, særlig med delte extents og øyeblikksbilder. |
| `external-storage` — Ekstern lagring | **Delvis** eller **Kun overvåking**, avhengig av hva worker kan kontrollere. Bruk et klargjort monteringspunkt eller en mappe, for eksempel et Proxmox LXC-monteringspunkt, en egen partisjon, et LVM-volum, et datasett, et undervolum eller en kvotemappe. Grensene gjelder det delte lagringsområdet. |
| `tmpfs` — tmpfs (ikke anbefalt) | **Full** når worker har kontrollert monteringen. TeX og utdataene deler vertens RAM, så store dokumenter kan gå tom for minne. Oppsettet legger utdatakvoten til minnegrensen for TeX og terskelen for ledig minne, og advarer hvis vertens minnegrense ikke dekker begge. |
| `monitoring` — Overvåking | **Kun overvåking**. Worker kontrollerer utdata under renderingen og stopper trinn over en grense. Mellom kontrollene kan bruken være høyere. |

**Full** betyr at filsystemet håndhever en bytegrense og en inodegrense for filer og mapper i arbeidsområdet. **Delvis** betyr at minst én aktuell grense er kontrollert på delt lagring. **Kun overvåking** betyr at ingen av filsystemgrensene er kontrollert for den innstilte mengden utdata. Automatisk modus foretrekker et eget volum, fordi begge grensene da kan settes uten å endre det eksisterende filsystemet. Med prosjektkvoter kan den bruke et filsystem der slike kvoter allerede er aktivert. ZFS, Btrfs og ekstern lagring bruker delt område og må velges uttrykkelig. Velg også `tmpfs` uttrykkelig for fullstendig rendering. På en worker med disklagring kan et trinn med mindre utdatakvote bruke et privat tmpfs med egen bytegrense og medregnet minne.

Hvis en uttrykkelig valgt modus blir utilgjengelig, viser statusen årsaken, og worker venter til modusen fungerer igjen før nye renderinger starter. Bytt modus i serveroppsettet.

For ZFS, Btrfs og ekstern lagring klargjør du en egen bane eid av root i `/var/lib/latex-renderer/output-storage` uten skrivetilgang for gruppen eller andre. Worker og den tilordnede UID-en i den rootless Docker-containeren må kunne passere de overordnede mappene. Oppsettet styrer sitt eget arbeidsområde og tilgangene der. Det endrer ikke vertens partisjoner, filsystemer, monteringer eller kvoter. Docker forblir rootless, også når verten er en LXC-gjest.

Åpne **System → Status** i webadministrasjonen, og kontroller **Konfigurert utdatamodus**, **Aktiv utdatamodus**, **Filsystem for utdata**, begge grensene, **Utdatabeskyttelse** og **Siste kontroll av utdata**, samt **Årsak til reservemodus eller feil** hvis den vises. De samme dataene finnes i `rendering.output` fra `n624-latex admin system status --json`. På verten viser `sudo n624-latex server config status` dem som `output`, og `sudo /usr/bin/n624-latex server setup --plan` inneholder utdatastatus og advarsler.

Åpne `sudo /usr/bin/n624-latex server setup --web` eller `--cui` for å bytte modus, og velg **Kapasitet og tidsbegrensninger → Lagringsmodus for utdata**. Gå gjennom og ta i bruk endringen, og kontroller deretter aktiv modus og grensene i webadministrasjonen. Ved automatisering forhåndsviser du `--set runtime.outputMode=MODE` med `server config preview` og gir deretter samme endring og den returnerte ID-en i `--approval` til `server config apply`.

## Endre TeX-miljøet {#tex環境の初期設定}

Det første oppsettet klargjør kompileringsmiljøet. For å legge til språk eller endre TeX Live-versjonen, åpne **Administrasjon → TeX-miljø** (`/admin/tex-environment/`). Følgende eksempel støtter engelsk og japansk.

| Innstilling | Anbefalt verdi |
| --- | --- |
| Valgmetode | `latest` (velg en tagg som passer arkitekturen ved bruk av faste datotagger) |
| Språk | `collection-langenglish`, `collection-langjapanese` |
| Vanlige automatiske oppdateringer | `weekly` |

Velg **Valgmetode → Dato** og skriv inn `2026-12-03-r2` (`-r2`–`-r99`) i **Versjon**. Vanlige oppdateringer blir manuelle. Bare en dato uten suffiks tillater lokal bygging av et manglende avtrykk. Valget er på som standard. Med `operator.managerBuilder=true` kreves et publisert basisbilde.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Kontroller `current.debianSnapshot` i resultatet av `n624-latex admin tex status`.
- Finn ID-en med `n624-latex admin tex history` og se detaljer med `n624-latex admin tex operation <id>`.

Velg `daily`, `weekly`, `monthly` eller `manual` for vanlige oppdateringer. Uke- og månedsmerker er faste. Aktiverer du sikkerhetsoppdateringer separat, kan signerte rettelser også brukes i manuell modus eller med et låst avtrykk. Se alvorlighetsgrad og foreslåtte rettelser med `n624-latex admin tex status` og historikken med `n624-latex admin tex history`.

- Fra den offentlige GHCR-pakken lastes bare **grunnavbildningen** uten språk ned, låst til kontrollsummen. Serveren bygger en **kjøreavbildning** med valgte språk og gjeldende rendererkode. En lokal avbildning med samme oppsett gjenbrukes. Kjøreavbildningene publiseres ikke eksternt.
- Byggingen fortsetter om du lukker nettleseren. Kontroller aktivt miljø og språk i administrasjonen etterpå. Mislykkes nedlastingen, kontroller HTTPS-tilgang til `ghcr.io` og arkitekturstøtte.

### Automatisk diskopprydding {#自動容量整理}

> [!DETAILS] Rydd opp i ubrukte avbildninger og byggbuffer
>
> Image Manager rydder normalt ubrukte administrerte avbildninger hver 24. time. Gjeldende grunn- og kjøreavbildninger, de forrige for tilbakerulling og avbildninger som oppsettet viser til, er beskyttet. Andre kan fjernes 24 timer etter oppretting. Ved opprydding i ubrukt byggbuffer brukes 2 GiB som mål, uten at hele Docker begrenses.
>
> Angi verdiene i `/etc/latex-renderer/renderer.env` og bruk dem med `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` når TeX ikke oppdateres.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Behold eldre Docker-avbildninger for forhåndsvisning. Slå av for å spare plass. Hvis den opprinnelige avbildningen mangler, bruker nye forhåndsvisninger den gjeldende avbildningen og kan se annerledes ut.
> - `INTERVAL_HOURS` godtar `0` for å slå av opprydding eller et intervall fra `1` til `720` timer. Fra 5 minutter etter start kontrolleres det hvert 5. minutt om opprydding skal kjøres. En felles lås utsetter opprydding under oppdatering og utrulling. Manuell opprydding fra nett eller CLI fjerner ubeskyttede elementer uten å vente på utløpt lagringstid.
> - `RETENTION_HOURS` godtar fra `0` til `8760` timer og `BUILD_CACHE_MAX_GIB` fra `0` til `1024` GiB.
> - Fra `1.3.4-rc.2` lagres Buildx-metadata for Docker uten root-rettigheter separat i `.docker/buildx-worker` i hjemmekatalogen til arbeidsbrukeren. Det hindrer rettighetskonflikter med bygg som root. Automatisk opprydding hopper over avbildninger fra eldre oppsett og kataloger for manuell gjenoppretting. Slett enkeltelementer først etter at du har kontrollert at de er overflødige. Slett aldri Dockers datakatalog direkte.

## Rettigheter ved installasjon og drift {#sudoと通常運用の境界}

Under første installasjon klargjøres systembrukere, kataloger, `systemd`-enheter, Docker uten root-rettigheter og nøkkelfiler ved hjelp av `sudo`. **I vanlig drift får nettappen og administrasjons-API-et ikke `sudo`-rettigheter.**

- **TeX-endringer.** Forespørsler sendes via en Unix-sokkel med begrensede rettigheter til Image Manager, som eies av root.
- **Oppdateringer.** En Unix-sokkel kobles til kontrolleren for Update Manager uten root-rettigheter. Den delegerer faste operasjoner til en kortlivet hjelpeprosess med root-rettigheter.
- **Gjensidig utelukkelse.** En felles lås sørger for at TeX-endringer og oppdateringer skjer etter tur. Nettappen og API-et kan ikke gi root vilkårlige kommandoer, stier eller nettadresser.

## Konfigurasjon og hemmeligheter {#設定と秘密情報}

Vertsspesifikke innstillinger og hemmeligheter oppbevares utenfor applikasjonen og Gits arbeidstre, for eksempel i `/etc/latex-renderer/`.

| Sti | Innhold | Anbefalt modus |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Tilgangsprofil, URL, grenser og ikke-hemmelige IdP-innstillinger | `0640` |
| `/etc/latex-renderer/deployment.env` | Identifikatorer og token bare for Cloudflare-profilen | `0600` |
| `/etc/latex-renderer/update-manager.env` | Utrullingskonto uten root-rettigheter | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Bindinger og ruter for produksjons-Workeren | `0600` |
| `/etc/cloudflared/config.yml` | Regler for innkommende trafikk til Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper og opplysninger for administrasjonstjenester | Avhenger av filen |
| `/etc/latex-renderer/ticket-keys/` | Signeringsnøkler for billetter (`TICKET_SIGNING_KEY_DIR`) | Mappe `0750`, nøkkelfiler `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Klienthemmelighet for OIDC-profilen | `0440` |

> [!WARNING]
> Ikke legg `.env`-filer, Cloudflare-token, Tunnel-opplysninger, API-nøkler, SQLite-databaser, dokumenter, PDF-er eller uredigerte driftslogger i Git, saker eller henvendelser om hjelp. Filene `*.example` i repositoriet er maler som viser feltene.

## Manuell installasjon fra tar-arkiv og eldre versjoner {#手動配置-旧版向けの構築手順-tarball-導入}

Med APT og `sudo /usr/bin/n624-latex server setup` utfører eller beskriver veiviseren utpakking, klargjøring av vert og registrering av eier. Åpne de følgende avsnittene hvis du ruller ut `v1.12.2` manuelt eller trenger å kontrollere tilgangsgrensene eller endre autentisering.

> [!DETAILS] Last ned, verifiser, rull ut og registrer eier med v1.12.2
>
> Bruk den stabile versjonen [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), arkivet `latex-renderer-server-1.12.2-managed.tar.gz`, ved ny manuell installasjon. Tagg og filer er uforanderlige etter publisering. Direkte utrulling fra utviklingsgrenen `main` og lokal `docker build` for TeX er ikke støttede driftsmetoder.
>
> ### Last ned og verifiser v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Tilpass `asset=` til `version=`. Fra og med v1.8 bruker du `latex-renderer-server-$version-managed.tar.gz`. Utelat `-managed` for eldre versjoner.
>
> Klargjør `curl`, `jq`, `tar`, `sha256sum` og GitHub CLI med støtte for `gh attestation verify`. Node.js og Corepack installeres senere under klargjøringen av verten.
>
> Kjør følgende som vanlig bruker i samme Bash-økt. Både SHA-256 fra GitHub Releases og opphavssignaturen fra GitHub Actions verifiseres. Opphavsdata fra det offentlige API-et sendes til `gh` uten GitHub-konto eller token. Ved feil blir `bundle_root` stående uten verdi. Rett årsaken og prøv på nytt.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Klargjør verten {#ホストを準備}
>
> Installer `setfacl` for lagringsrettigheter, `bsdtar` for utpakking i det begrensede oppdateringsverktøyet og `unzip` for kontroll av ZIP. Følg offisielle anvisninger for Node.js 26 eller 24 (`/usr/local/bin/node` og `/usr/local/bin/corepack`) og verktøyene for Docker uten root-rettigheter. For `cloudflare` installerer du også `cloudflared`. Update Manager installerer og verifiserer den angitte pnpm-versjonen for utrullingsbrukeren med Corepack.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Initialiser verten fra den vanlige utrullingskontoen og sett opp Docker uten root-rettigheter for `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Opprett vertsspesifikk konfigurasjon {#ホスト固有設定を作成}
>
> Angi `RENDERER_OUTPUT_MODE` i `renderer.env` ved en ny manuell installasjon. Standardverdien er `auto`. Kravene for hver modus og hvordan du endrer en administrert installasjon, står i [Lagring av renderingsutdata](/no/docs/self-hosting/#output-storage).
>
> Opprett `renderer.env` i alle profiler og angi `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` og `AUTH_MODE`. Et alias som `ADMIN_ALLOWED_ORIGINS` finnes ikke. Tillatt opphav for nettleseroperasjoner må samsvare nøyaktig med `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profil `cloudflare`.** Erstatt `example.com`, `REPLACE_*`, alle UUID-er og Access-målgruppen med verdiene for installasjonen din. For en fjernadministrert Tunnel utelater du lokal `config.yml` og kontrollerer først at tilkoblingskomponenten kjører.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **Profil `standalone`.** Installer Nginx, Caddy eller Apache, kopier et eksempel fra `deploy/reverse-proxy/` og angi FQDN og sertifikatstier. Proxyen fjerner innkommende `CF-Access-*`-hoder og overskriver klientens IP-adresse. Ikke eksponer de lokale tjenestene på port 3100–3105 direkte eksternt.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **Med `AUTH_MODE=oidc`.** Registrer `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` hos IdP-en. I `renderer.env` setter du `OIDC_ISSUER` og `OIDC_CLIENT_ID` og lagrer hemmeligheten i en egen fil uten avsluttende linjeskift. En pålogging varer til ID-tokenet fra IdP-en utløper, men høyst 8 timer. Er det for kort, forlenger du levetiden til ID-tokenet hos IdP-en.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Rull ut tjenestene {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - Ved første oppstart lastes det publiserte uforanderlige arkivet ned og verifiseres på nytt. Kontrolltreet til root skilles fra byggtreet uten root-rettigheter, `client-dist` bygges og rulles ut i `/opt/latex-renderer/releases/$release_id`. Verter med eksisterende database eller `current` avvises. Bruk vanlig oppdatering etter installasjonen.
> - Før utrulling kontrolleres `renderer.env` (eid av root, modus `0640`, ingen dupliserte nøkler), `PUBLIC_ORIGIN`, autentiseringsinnstillingene og eierskap, rettigheter og lengde for pepper og hemmeligheter uten at verdiene vises.
> - Oppdateringsverktøyet oppbevares separat i `/opt/latex-renderer/updater`, som beskrevet i `docs/independent-updater.md` i repositoriet. Bare utrullingsbrukerens primærgruppe kan gå gjennom `/opt/latex-renderer/update-staging`. Hvert trinn isoleres med `0700` og ryddes ved fullføring eller, etter avbrudd, ved en senere oppstart når det har gått 24 timer.
>
> ### Grenser for offentlig tilgang {#公開境界}
>
> - **`cloudflare-access`.** Beskytt `/auth/*`, `/app/`, `/admin/` og `/oauth/authorize` med samme Access-applikasjon for menneskelige brukere og verifiser målgruppen også på opprinnelsesserveren. Ved Cloudflare med OIDC eller passord må ikke Access blokkere `/auth/*`. Dokumentasjon og nedlastinger er offentlige. Worker Routes betjener bare den offentlige delen av renderings-API-et. Plasser spesifikke API- og administrasjonsruter først i innkommende Tunnel-regler, deretter nettappen som standard og til slutt `http_status:404`.
> - **`standalone`.** En omvendt TLS-proxy ruter etter sti til de lokale tjenestene. Bare små JSON-billettoperasjoner går til Standalone Gateway på port 3105. Nginx-eksempelet begrenser tilkoblinger og anropsfrekvens for passordinnlogging og billett-API. Caddy og Apache uten utvidelser mangler tilsvarende grense per klient, så en slik grense må settes på lastbalansereren eller hos leverandøren. Hold `/internal/*`, databasen og administrasjonssoklene private.
>
> ### Første eier {#最初のowner}
>
> Ekstern identitet avgjøres av `provider + issuer + subject` og passordidentitet av `login name`. E-post brukes bare til visning. Kontoer kobles ikke automatisk ved samme e-post og opprettes ikke automatisk ved innlogging. Kjør prosedyren for valgt metode bare én gang.
>
> **Cloudflare Access eller OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Lokalt passord (eksempel med brukernavn `owner`)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### Endre AUTH_MODE senere {#後からauth-modeを変更する場合}
>
> Bruk denne fremgangsmåten når [serverveiviseren](/no/docs/server-setup/) ikke er tilgjengelig.
> Opprett en kryptert kopi og stopp administrasjons-API-et. Med den uforanderlige ID-en fra administrasjonen eller `users list` (format `user_...`) legger du til ny autentiseringsmetode. Overskriving av eksisterende opplysninger avvises, og gjeldende økter trekkes tilbake. Endre deretter `renderer.env` og start API og nettapp på nytt. Behold tidligere opplysninger til du har verifisert ny innlogging i et privat vindu.
>
> Gjør først forberedelsene nedenfor og kjør deretter bare kommandoene for målmetoden.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **Ved overgang til OIDC eller Cloudflare Access**, angi `oidc` eller `cloudflare-access`.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Ved overgang til passord**, skriv det inn i det skjulte feltet.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
