---
slug: self-hosting
category: Eigen server
title: LaTeX Renderer op een eigen server beheren
description: Kies een ondersteunde configuratie, bereid de host voor en installeer de dienst met updates en back-ups.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "54bbe83f5638"
translatedFrom: "c6bf33bd1db8"
---

## Installatiemethoden {#現在の提供状況}

Je kunt een server opzetten door het [APT-pakket](/nl/docs/client/#debian-ubuntu-の-apt-パッケージ) te installeren en de wizard te starten. Daarmee stel je HTTPS, de aanmeldmethode en de eerste eigenaar in.

### Volgorde bij een nieuwe installatie {#初回導入の順序}

1. **Bereid de server voor.** Controleer de [ondersteunde systemen en toegangsroutes](#対応する構成) en [installeer Docker Engine en Nginx](#準備するもの).
2. **Installeer het APT-pakket.** Volg de [instructies voor Debian en Ubuntu](/nl/docs/client/#debian-ubuntu-の-apt-パッケージ) om `n624-latex` te installeren.
3. **Configureer de server.** Voer `sudo /usr/bin/n624-latex server setup --plan` uit met een implementatieaccount zonder rootrechten. Voldoe aan de ontbrekende voorwaarden en ga verder met de [configuratie in de browser](/nl/docs/server-setup/#ブラウザで開く).
4. **Maak je eerste PDF.** Open de ingestelde HTTPS-URL, [meld je aan en converteer een testdocument](#導入完了の確認). De wizard bereidt de eerste TeX-omgeving voor.

Raadpleeg voor een bestaande server [Bijwerken via Beheer](/nl/docs/updates/). Volg voor installatie vanuit een tar-archief de [handmatige instructies](#v1-6-9をダウンロードして検証).

## Automatische HTTPS op het LAN {#lan-内の自動-https}

Met **Akebi** kun je een HTTPS-URL instellen die is afgeleid van het privé-IP van de server. Je kunt beginnen met de gedeelde certificaatdienst. Zie [HTTPS op het LAN met Akebi](/nl/docs/lan-https/).

## Ondersteunde configuraties {#対応する構成}

APT ondersteunt nieuwe installaties op één host met `systemd`, onder Debian 12 of 13 en Ubuntu 24.04 of 26.04 op amd64 of arm64. Een aparte gebruiker compileert LaTeX-documenten met rootless Docker.

| Implementatiemodus (`DEPLOYMENT_MODE`) | Toegangsroute | Aanmeldmethoden |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache of HTTPS op het LAN (Akebi) | Lokale wachtwoorden, OIDC of beide |
| `cloudflare` | Cloudflare Tunnel en een Worker | Cloudflare Access of ingebouwde authenticatie (wachtwoorden, OIDC of beide) |

- **OIDC.** Gebruik de identiteitsprovider (IdP) van je organisatie.
- **Cloudflare Access.** Bereid bij Cloudflare een Access-applicatie voor gebruikers voor.
- **Lokale wachtwoorden.** Registreer gebruikers in het serverbeheer zonder externe IdP.
- **Wachtwoorden en OIDC.** Schakel beide in via ingebouwde authenticatie met `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` en `AUTH_OIDC_ENABLED=true`. Gebruik voor oudere configuraties met één methode `AUTH_MODE`.

## De server voorbereiden {#準備するもの}

Installeer beheerprogramma’s uit vertrouwde pakketten in mappen waarin alleen root kan schrijven. Registreer [Node.js 24/26 en Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) vóór de eerste configuratie als je ze apart hebt geïnstalleerd. Volg bij een upgrade de [instructies voor de voorafgaande controle](/nl/docs/updates/#update-preflight).

Houd 4 GiB vrij voor de Updater. Upload je back-ups, laat `BACKUP_UPLOAD_EXECUTABLE` dan verwijzen naar een vertrouwd programma buiten `/usr/local/bin`.

- **Werkaccount.** Meld je aan met een account zonder rootrechten en voer configuratieopdrachten uit met `sudo`.
- **Schijfruimte.** De eerste controle vereist **minstens 5 GiB vrije ruimte** op elk bestandssysteem dat `/opt` of `/var/lib` bevat. Houd extra ruimte vrij voor TeX-images, versies, resultaten en versleutelde back-ups.
- **Docker Engine.** Installeer Docker Engine en `docker-ce-rootless-extras` vanuit de officiële repository. De wizard stelt rootless Docker in voor compilatie. Zie de officiële instructies voor [Debian](https://docs.docker.com/engine/install/debian/) of [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Installeer met `sudo apt install nginx`. Een nieuwe APT-installatie controleert of Nginx is geïnstalleerd, ook als je de dienst via Caddy, Apache of Cloudflare aanbiedt.
- **Toegang en TLS.** Zorg voor eigen HTTPS voor een hostnaam, certificaat en privésleutel en maak het adres en de poort voor ingebouwde HTTPS vrij. Bereid voor Cloudflare de Tunnel, DNS en Worker voor. Zie de [vereisten voor HTTPS op het LAN](#lan-内の自動-https).
- **Inloggegevens**
  - OIDC vereist de issuer-URL, client-ID en het clientgeheim, en de stabiele `subject` van de eerste eigenaar.
  - Cloudflare Access vereist de gegevens van de Access-applicatie en de `subject` van de eigenaar.
  - Zorg bij wachtwoordauthenticatie voor de inlognaam en het initiële wachtwoord van de eigenaar.
- **Uitgaand verkeer.** De server moet via HTTPS toegang hebben tot GitHub Releases en Attestations, GHCR (`ghcr.io`), de TeX Live-archieven en de pakketrepository's van Debian of Ubuntu.
- **APT-pakket.** Node.js is inbegrepen. Zie de [APT-instructies](/nl/docs/client/#debian-ubuntu-の-apt-パッケージ).

## De installatie controleren {#導入完了の確認}

1. Open `/admin/` onder de geconfigureerde HTTPS-URL en meld je aan als de bij de installatie geregistreerde eigenaar.
2. Open `/app/` onder dezelfde URL, selecteer het [voorbeeldbestand `main.tex`](/nl/docs/#最短でpdfを作る) en klik op **Omzetten naar PDF**.
3. Open de PDF op de resultatenpagina en controleer of de voorbeeldtekst verschijnt.

> [!DETAILS] Aanvullende controles van diensten en uitvoer
>
> Beheerders kunnen een testconversie via de openbare URL uitvoeren. De daarvoor uitgegeven API-sleutel wordt direct na de test ingetrokken.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Controleer desgewenst ook toegang voor een gewone gebruiker, de openbare handleidingen, de talen en het image in de TeX-omgeving en veelgebruikte uitvoer, zoals Japanse documenten of SVG.

### Gebruikers registreren en sleutels uitgeven {#利用者と-api-キーの発行}

Registreer de gebruikers zodra je als eigenaar kunt inloggen bij `/admin/`. Kies eerst een aanmeldmethode als er meerdere zijn.

- Voer voor aanmelding met een wachtwoord minstens 12 tekens in of kies **Wachtwoord genereren**. Kies **Kopiëren** en bewaar het wachtwoord op een veilige plek voordat je het account aanmaakt. Daarna kun je het niet meer bekijken.
- **Cloudflare Access / OIDC** — Stuur eerst de app-URL. Kies na aanmelding **Toegang aanvragen**. Controleer onder **Beheer → Gebruikers** de identiteit, kies een rol en keur het verzoek goed of wijs het af. Alleen eigenaren kunnen een bestaand account op naam of e-mail kiezen. De koppeling geeft alle rechten van dat account. Meld u na goedkeuring opnieuw aan. Verzoeken verlopen na 14 dagen. Wacht na afwijzing 7 dagen. Zijn aanvragen uitgeschakeld, kies dan bij het aanmaken van de gebruiker **Toevoegen met een identificatiecode**.
- **Web en Remote MCP.** Maak een gebruiker aan onder **Gebruikers**, registreer de identiteit voor de gekozen aanmeldmethode en geef de gebruiker de URL van de webapp.
- **CLI, Local MCP en HTTP-API.** Maak een serviceaccount dat aan de gebruiker is gekoppeld. Geef onder **API-sleutels → API-sleutel uitgeven** een rendersleutel uit met `render:create` en `render:read:own` (voorvoegsel `lrk_...`) en lever deze via een veilig kanaal. API-sleutels werken niet zolang het account is uitgeschakeld. Na inschakeling werken niet-verlopen en niet-ingetrokken sleutels weer als de eigenaar actief is.

### Een API-sleutel vervangen waarvan het geheim nooit is ontvangen {#発行済み-api-キーのシークレットを受け取れなかった場合}

Is de sleutel uitgegeven, maar heeft het geheim dat maar één keer wordt getoond de ontvanger nooit bereikt, trek de sleutel dan in en maak voor hetzelfde serviceaccount een nieuwe met de bedoelde rechten.

Zoek in de Admin CLI de ID van de uitgegeven sleutel, het serviceaccount en de rechten op. Het voorbeeld geeft een rendersleutel opnieuw uit. Vul je eigen ID’s, naam en rechten in.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

Open in `/admin/` **API-sleutels** en zoek de sleutel op naam en voorvoegsel. Controleer onder **Details** de sleutel-ID, het serviceaccount en de rechten. Klik in die rij op **Intrekken** en bevestig. Kies daarna **API-sleutel uitgeven**, het serviceaccount, het sleuteltype en de bedoelde rechten, vul een naam in en klik op **Uitgeven**. Kies **Kopiëren**, sla de sleutel veilig op en kies **Sluiten**. Je ziet de sleutel maar één keer. Verstuur hem via een veilig kanaal.

## Renderer verbinden met de openbare gateway {#ai-relay}

De beheerder hoeft de HTTPS-relay of de agent maar één keer in te schakelen.

**HTTPS**

Open **HTTPS-relay** in de serverinstellingen om het openbare adres te controleren. `/mcp` en `/.well-known/oauth-protected-resource/mcp` moeten via HTTPS op poort 443 bereikbaar zijn.

Je kunt de status ook opvragen met `sudo n624-latex server ai https status --json`. Bekijk de wijziging met `sudo n624-latex server ai https enable` of `sudo n624-latex server ai https disable` en herhaal de opdracht met `--approval ID` om te bevestigen. Normaal start Remote MCP opnieuw. Als de service is gestopt of uitgevallen, wordt de uitschakeling opgeslagen zonder de service te starten. Bij de volgende start blijft de relay uit. Bij uitschakelen blijft de gedeelde sleutel voor de agent behouden.

**Agent**

`server ai` accepteert ook de oude naam `server chatgpt`. Stel de configuratie uit met `--skip`. Registreer de agent met `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Configureer en start de dienst apart en controleer deze met `sudo n624-latex server ai --status`.

`--stop` stopt de dienst en schakelt deze uit. `--retire-key` trekt eerst de sleutel in, stopt daarna de dienst en schakelt deze uit. Voeg `--rotate-agent-key` toe aan de registratieopdracht om de sleutel te roteren. Start de agentservice opnieuw zodra de sleutel is geroteerd. Als je na `--retire-key` opnieuw registreert, voer dan in plaats daarvan `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` uit.

[De app toevoegen](/nl/docs/ai-connections/#アプリを追加する)

### Bijlagen in ChatGPT {#chatgpt-attachments}

Bij directe Remote MCP en de HTTPS-relay haalt Renderer de bestanden op. Ontbreekt `REMOTE_MCP_FILE_ORIGINS` of is de waarde leeg, dan staat import uit. Zie voor de agent de [gatewayinstellingen](#public-mcp-gateway).

OpenAI specificeert de leveringshosts niet. Als ze veranderen, kan een vaste lijst de import blokkeren (`ATTACHMENT_ORIGIN_INVALID`). Gebruik voor ChatGPT bij voorkeur `REMOTE_MCP_FILE_ORIGINS=*` in `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Gebruik `*` afzonderlijk. Een gemengde lijst verhindert het opstarten. Aangemelde gebruikers met `mcp:render` kunnen de dienst dan openbare HTTPS-URL’s op poort 443 laten ophalen binnen de grenzen voor tijd, omvang en gelijktijdige aanvragen.
>
> Beide opties weigeren inloggegevens, fragmenten, omleidingen, letterlijke IP-adressen, niet-openbare adressen en bekende namen van Renderer en de gateway. Onbekende aliassen kunnen aan de controle ontsnappen. Log geen ondertekende URL’s of hostnamen.

Voer `sudo systemctl restart latex-renderer-remote-mcp.service` uit. Vernieuw de tools in ChatGPT, controleer `attachmentImport` in `get_renderer_capabilities` en probeer een ZIP te importeren en een PDF te controleren. Maak `REMOTE_MCP_FILE_ORIGINS` leeg om import uit te zetten, herstart en vernieuw de tools.

Roep alleen voor een vaste lijst `get_profile` aan met een testaccount dat rechtstreeks met Remote MCP is verbonden. Vul de ID in bij `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, herstart en vernieuw de tools. Voeg een voorbeeld toe in ChatGPT en roep `verify_attachment_delivery_origin` aan. Deze tool geeft alleen de HTTPS-oorsprong terug zonder het bestand op te halen. De openbare gateway biedt de tool niet aan.

Zet de gecontroleerde HTTPS-oorsprongen (DNS-namen, poort 443) met komma’s ertussen in `REMOTE_MCP_FILE_ORIGINS`. Verwijder `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, herstart en vernieuw de tools.

### Je eigen openbare gateway beheren {#public-mcp-gateway}

Bewerk `/etc/latex-renderer-mcp-gateway/gateway.env`. Pauzeer nieuwe uploads en laat lopende aanroepen, uploads en herhaalde afrondingspogingen in hetzelfde proces eindigen voordat je de gateway herstart.

Bij een uitgaande agent haalt de gateway de bestanden op. Zonder `GATEWAY_FILE_ORIGINS` is alleen `https://files.oaiusercontent.com` toegestaan. Een lege waarde zet import uit. Gebruik gecontroleerde oorsprongen met komma’s ertussen of `GATEWAY_FILE_ORIGINS=*` voor ChatGPT. Dezelfde [toegangsregels en uitsluitingen](#chatgpt-attachments) gelden. Vernieuw na de herstart de tools en test ZIP en PDF.

- [Limieten voor bijlagen](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Doorgifte via agent (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Aanroepen delen `GATEWAY_MAX_OPERATIONS` (256 per proces) en `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (doorgaans 32 per profiel). `0` schakelt de bijbehorende limiet uit. Verhoog of verwijder de oude instelling `GATEWAY_MAX_OPERATIONS=2` om meer dan twee aanroepen toe te staan.
- `GATEWAY_QUEUE_WAIT_MS` geeft doorgaans 10000 ms wachttijd. `0` weigert meteen. `GATEWAY_MAX_QUEUED` (16 in totaal) en `GATEWAY_MAX_QUEUED_PER_PROFILE` (doorgaans 4 per profiel) begrenzen de wachtrij. Als de wachtrij vol is of de wachttijd verstrijkt, meldt de gateway `gateway_busy`. Deze limiet geldt ook voor de wachttijd voordat een download begint.
- Antwoorden boven `GATEWAY_ORDINARY_RESPONSE_BYTES` (standaard 160 KiB) tellen volledig mee voor `GATEWAY_LARGE_BUDGET_BYTES` (standaard 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` begrenst elk antwoord (24 MiB in het voorbeeld). Bij de algemene limiet of de profiellimiet (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`) wachten nieuwe aanroepen en leesacties via HTTPS en het bestandskanaal van de agent. Annuleren blijft mogelijk. Voor antwoorden die een plek of geheugen bezet houden, geldt ongeacht de grootte standaard een leveringstermijn van 60 seconden vanaf het moment dat ze klaar zijn (`GATEWAY_REPLY_DELIVERY_MS`). Bekijk de [geheugenlimieten van de diensten](#service-memory-limits) en de [volledige instellingentabel](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` verbergt rechtstreekse uploads standaard. `test` biedt ze aan de vermelde profielen aan en `on` aan alle profielen. Beide vereisen `mcp:render`. Met alle rechten krijg je standaard 74 tools en met uploads 77. Downloads en URL-import staan hier los van.

Roep voor `test` per account `get_profile` aan via de gateway. Kopieer elke `structuredContent.id` naar `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (een of meer unieke ID’s, met komma’s zonder spaties). Laat de lijst leeg bij `off` en `on`.

## Updates en terugzetten {#更新とロールバック}

### De applicatie bijwerken {#アプリケーションを更新する}

[Vóór de upgrade](/nl/docs/updates/#update-preflight)

- Open als eigenaar **Beheer → Updates**. Zie [De server bijwerken of een vorige versie terugzetten](/nl/docs/updates/).
- Open **Beheer → TeX-omgeving** om de TeX Live-versie of de talen te wijzigen. Zie [De TeX-omgeving instellen](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migratie en bijzondere herstelprocedures
>
> ### De root-updater uit v1.2.x migreren naar gescheiden rechten {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Zie de [migratie-instructies voor de updater](/nl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar stopt bij het uitpakken met Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Zie de [procedure bij uitpakfouten](/nl/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Het wijzigingsslot is in gebruik {#mutation-lockが使用中と表示される場合}
>
> Zie [Het proces vinden dat het slot vasthoudt](/nl/docs/reference/#mutation-lockが使用中と表示される場合).

## Back-ups {#バックアップ}

Zie [Back-ups maken, verifiëren en terugzetten](/nl/docs/backups/) voor periodieke back-ups, herstelpunten vóór een update, hersteltests en gegevensherstel. Komt de positie van de auditexport na herstel niet meer overeen, zie dan [Auditlogboeken herstellen](/nl/docs/reference/#監査ログの復旧).

## Problemen oplossen {#問題が起きた場合}

| Symptoom | Wat controleer je eerst? |
| --- | --- |
| `/app/` is niet bereikbaar | DNS, TLS-certificaat, configuratie van Tunnel of proxy en startvolgorde van lokale diensten |
| Alleen beheerders kunnen niet inloggen | Expliciete eigenaarsidentiteit of inloggegevens, `AUTH_MODE`, issuer, audience en rollen |
| TeX-image kan niet worden opgehaald | HTTPS-toegang tot `ghcr.io`, zichtbaarheid van het pakket en architectuur van de tag |
| Een wijziging van TeX duurt lang | Bewerkings-ID en Image Manager-logboeken met gevoelige gegevens afgeschermd |
| Een update wordt geweigerd | Onveranderlijkheid van de release, archiefdigest, updatepad en vrije ruimte |
| Hostvoorbereiding stopt wegens een onveilig pad | Controleer of `/var/lib/latex-renderer` eigendom is van `root:latex-renderer` en modus `2770` heeft |
| Alleen het updatescherm werkt niet | Aanwezigheid van `client-dist/manifest.json` in de distributie en status van Admin Web |
| De conversie begint niet | Wachtrijstatus, minstens 5 GiB vrije ruimte, de workerdienst en de rootless Docker-socket |
| Problemen direct na een update | Stop de aanname van nieuwe taken en controleer oude en nieuwe applicatie- en omgevingsversies voordat je beslist over terugzetten |

Noteer het bewerkings-ID, de fase waarin het misging en een deelbare foutcode. Zie [Problemen oplossen](/nl/docs/troubleshooting/), [Beveiliging van accounts en documenten](/nl/docs/security/) en [Implementatie en configuratiebestanden (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Geheugenlimieten van services {#service-memory-limits}

De doorlopend actieve services hebben voorlopige limieten voor geheugen en taken. De waarden worden na metingen op productiehosts bijgesteld.

| Services | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Elke service stelt ook `TasksMax=256`, `MemorySwapMax=0` en `OOMPolicy=stop` in. Beëindigt de kernel een proces van de unit om geheugen vrij te maken, dan stopt systemd de service en start die opnieuw.

De limieten houden één ontspoorde service in toom. Ze gelden per unit, reserveren geen RAM en voorkomen geen geheugentekort op de hele host. De drie API’s, externe MCP en web hebben samen een `MemoryMax` van ongeveer 7 GiB, of 8 GiB met de zelfstandige gateway. Dat is al meer dan het RAM van kleine hosts. De openbare MCP-gateway en de agent voegen op dezelfde host 2 GiB en 1 GiB toe. Verlaag op kleine hosts de limieten zodat er genoeg RAM overblijft voor de renderworker, de taken ervan en het besturingssysteem.

Node.js bepaalt de grootte van de JavaScript-heap op basis van deze limieten. In de praktijk begrenst `MemoryHigh` de heap op iets meer dan de helft van de waarde: ongeveer 432 MiB bij 768 MiB, 560 MiB bij 1 GiB en 864 MiB bij 1,5 GiB. Eerdere versies gingen uit van het RAM van de host.

Voer om de limieten te wijzigen `sudo systemctl edit UNIT` uit met de naam van de unit die werkelijk draait, voeg de nieuwe waarden toe en start de service opnieuw:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Op hosts die vóór de gezamenlijke webservice zijn geïnstalleerd, heet deze `latex-renderer-admin-web.service`. Maak de drop-in onder die naam. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` toont welke is geladen. Drop-ins in `/etc/systemd/system/UNIT.d/` blijven bij updates van de applicatie behouden.

De limieten van de openbare MCP-gateway en de agent moeten passen bij hun ingestelde aanvraaglimieten. Verhoog je `GATEWAY_MAX_*` in `gateway.env` of `RENDERER_RELAY_MAX_*` in `agent-limits.env`, verhoog dan ook `MemoryHigh` en `MemoryMax` van dezelfde service. Hoe je de soorten storingen onderscheidt, staat bij [Geheugenlimieten van services](/nl/docs/troubleshooting/#service-memory-limits) onder Problemen oplossen.

## Opslag van renderuitvoer {#output-storage}

De uitvoeropslag bevat tijdelijke bestanden terwijl een renderstap loopt. Voordat de worker resultaten accepteert, controleert die ook de logische omvang en het aantal bestanden en mappen. Voor opgeslagen documenten en uitvoer gelden eigen limieten.

| Modus | Vereisten voor de host en uitvoerbescherming |
| --- | --- |
| `auto` — Automatisch (aanbevolen) | Probeert eerst **ext4-volume** en daarna **Projectquotum**. Beide limieten van het bestandssysteem moeten zijn gecontroleerd. Werkt geen van beide, dan wordt **Bewaking** gebruikt, zodat renderen ook mogelijk blijft op hosts zonder bruikbare loop-apparaten of projectquota, zoals LXC-gasten. |
| `ext4-volume` — ext4-volume | **Volledig** na controle door de worker. Vereist bruikbare loop-apparaten, schijfruimte en de hulpprogramma’s `e2fsprogs` en `quota`. De hostservice maakt een apart ext4-volume met limieten voor bytes en inodes. |
| `project-quota` — Projectquotum | **Volledig** zodra de worker afgedwongen harde limieten voor bytes en inodes op het bestaande ext4- of XFS-bestandssysteem heeft gecontroleerd. De configuratie wijst ze toe aan een aparte map. Bij een zacht quotum of een quotum dat de worker niet kan lezen, blijft die limiet ongecontroleerd. XFS kan `prjquota` gebruiken. ext4 heeft de functies `project` en `quota` en ingeschakelde projectquota nodig. |
| `zfs-quota` — ZFS-quotum | Hooguit **Gedeeltelijk**. Vereist OpenZFS-hulpprogramma’s en ondersteuning voor POSIX-ACL’s. Een gecontroleerde `quota` of `refquota` van de dataset kan een gedeelde bytelimiet leveren. Byte- en objectlimieten van ZFS-projecten worden apart vermeld, omdat ze asynchroon worden afgedwongen. |
| `btrfs-quota` — Btrfs-quotum | Hooguit **Gedeeltelijk**. Vereist `btrfs-progs`, een apart subvolume en quotagegevens die de worker kan lezen. Een gecontroleerde qgroup of eenvoudig quotum kan een gedeelde bytelimiet leveren. Btrfs levert hier geen limiet voor het aantal bestanden. Quotaberekening kan extra belasting geven, vooral met gedeelde extents en snapshots. |
| `external-storage` — Externe opslag | **Gedeeltelijk** of **Alleen bewaking**, afhankelijk van wat de worker kan controleren. Gebruik een voorbereid koppelpunt of een map, zoals een Proxmox LXC-koppelpunt, een aparte partitie, een LVM-volume, een dataset, een subvolume of een map met quotum. De limieten gelden voor de gedeelde ruimte. |
| `tmpfs` — tmpfs (afgeraden) | **Volledig** zodra de worker de koppeling heeft gecontroleerd. TeX en de uitvoer delen het RAM van de host, waardoor grote documenten zonder geheugen kunnen komen te zitten. De configuratie telt de uitvoerruimte op bij de geheugenlimiet van TeX en de drempel voor vrij geheugen en waarschuwt als de geheugenlimiet van de host niet voor beide volstaat. |
| `monitoring` — Bewaking | **Alleen bewaking**. De worker controleert de uitvoer tijdens het renderen en stopt stappen die een limiet overschrijden. Tussen controles kan het gebruik hoger zijn. |

**Volledig** betekent dat het bestandssysteem voor het werkgebied een bytelimiet en een inodelimiet voor bestanden en mappen afdwingt. **Gedeeltelijk** betekent dat op gedeelde opslag minstens één toepasselijke limiet is gecontroleerd. **Alleen bewaking** betekent dat geen van beide limieten is gecontroleerd voor de ingestelde hoeveelheid uitvoer. De automatische modus geeft de voorkeur aan een eigen volume, omdat beide limieten daarop zonder wijziging van het bestaande bestandssysteem kunnen worden ingesteld. Met projectquota kan een bestandssysteem worden gebruikt waarop die al zijn ingeschakeld. De modi ZFS, Btrfs en externe opslag gebruiken gedeelde ruimte en moet je uitdrukkelijk kiezen. Kies ook `tmpfs` uitdrukkelijk voor volledige renders. Bij een worker met schijfopslag kan een stap met minder uitvoerruimte een eigen tmpfs gebruiken met een aparte bytelimiet en meegeteld geheugen.

Is een uitdrukkelijk gekozen modus niet meer beschikbaar, dan toont de status de reden en wacht de worker met nieuwe renders tot de modus is hersteld. Wijzig de modus in de serverconfiguratie.

Maak voor ZFS, Btrfs en externe opslag op `/var/lib/latex-renderer/output-storage` een apart pad dat eigendom is van root en waarop groep en anderen niet mogen schrijven. De worker en de toegewezen UID van de rootless Docker-container moeten door de bovenliggende mappen kunnen. De configuratie beheert daar een eigen werkgebied en de rechten. Partities, bestandssystemen, koppelingen en quota van de host worden niet gewijzigd. Docker blijft rootless, ook als de host een LXC-gast is.

Open in het webbeheer **Systeem → Status** en controleer **Ingestelde uitvoermodus**, **Actieve uitvoermodus**, **Bestandssysteem voor uitvoer**, beide limieten, **Uitvoerbescherming** en **Laatste uitvoercontrole**, en ook **Reden voor terugval of fout** als die wordt getoond. Dezelfde gegevens staan in `rendering.output` van `n624-latex admin system status --json`. Op de host toont `sudo n624-latex server config status` ze als `output` en bevat `sudo /usr/bin/n624-latex server setup --plan` de uitvoerstatus en waarschuwingen.

Open `sudo /usr/bin/n624-latex server setup --web` of `--cui` om de modus te wijzigen en kies **Capaciteit en tijdslimieten → Opslagmodus voor uitvoer**. Controleer de wijziging, pas die toe en bekijk daarna de actieve modus en limieten in het webbeheer. Bekijk bij automatisering `--set runtime.outputMode=MODE` vooraf met `server config preview` en geef daarna dezelfde wijziging en de ontvangen `--approval`-ID door aan `server config apply`.

## De TeX-omgeving wijzigen {#tex環境の初期設定}

De eerste installatie bereidt de compilatieomgeving voor. Open **Beheer → TeX-omgeving** (`/admin/tex-environment/`) om talen toe te voegen of de TeX Live-versie te wijzigen. Dit voorbeeld ondersteunt Engels en Japans.

| Instelling | Aanbevolen waarde |
| --- | --- |
| Selectiemethode | `latest` (kies voor een vaste datumtag een tag voor jouw architectuur) |
| Taal | `collection-langenglish`, `collection-langjapanese` |
| Reguliere automatische updates | `weekly` |

Kies **Selectiemethode → Datum** en vul `2026-12-03-r2` (`-r2`–`-r99`) in bij **Versie**. Normale updates worden op handmatig gezet. Alleen bij een datum zonder achtervoegsel kan een ontbrekende image lokaal worden gebouwd. Deze optie staat standaard aan. Bij `operator.managerBuilder=true` is een gepubliceerde basisimage vereist.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Controleer `current.debianSnapshot` in de uitvoer van `n624-latex admin tex status`.
- Zoek de ID met `n624-latex admin tex history` en bekijk de details met `n624-latex admin tex operation <id>`.

Kies `daily`, `weekly`, `monthly` of `manual` voor gewone updates. Week- en maandtags blijven vast. Schakel beveiligingsupdates apart in om ondertekende oplossingen ook in de handmatige modus of bij een vastgezet image toe te staan. Bekijk de ernst en voorgestelde oplossingen met `n624-latex admin tex status` en de geschiedenis met `n624-latex admin tex history`.

- Van het openbare GHCR-pakket wordt alleen het **basisimage** zonder talen gedownload en vastgezet op digest. De server bouwt een **runtime-image** met de gekozen talen en de huidige renderercode. Een lokaal image met dezelfde configuratie wordt hergebruikt. Runtime-images worden niet extern gepubliceerd.
- Het bouwen gaat door als je de browser sluit. Controleer naderhand de actieve omgeving en talen in Beheer. Controleer bij downloadfouten HTTPS-toegang tot `ghcr.io` en de ondersteunde architecturen.

### Schijfruimte automatisch vrijmaken {#自動容量整理}

> [!DETAILS] Ongebruikte images en buildcache opruimen
>
> Image Manager ruimt standaard elke 24 uur ongebruikte beheerde images op. Beschermd zijn het huidige basis- en runtime-image, de vorige images voor terugzetten en alle images waarnaar de configuratie verwijst. Andere images komen 24 uur na aanmaak in aanmerking voor verwijdering. Voor ongebruikte buildcache geldt 2 GiB als richtwaarde bij het opruimen, zonder heel Docker te begrenzen.
>
> Pas de waarden aan in `/etc/latex-renderer/renderer.env` en activeer ze met `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` als er geen TeX-update loopt.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Oude renderimages voor voorvertoningen bewaren. Schakel dit uit om ruimte te besparen. Als de oorspronkelijke image ontbreekt, gebruiken nieuwe voorvertoningen de huidige image en kunnen ze er anders uitzien.
> - `INTERVAL_HOURS` accepteert `0` om opschoning uit te schakelen of een interval van `1` tot `720` uur. Vanaf 5 minuten na het starten wordt elke 5 minuten gecontroleerd of opschoning nodig is. Een gedeeld slot stelt het opruimen uit tijdens updates en implementaties. Handmatig opruimen via web of CLI verwijdert onbeschermde onderdelen zonder op de bewaartermijn te wachten.
> - `RETENTION_HOURS` accepteert `0` tot `8760` uur en `BUILD_CACHE_MAX_GIB` accepteert `0` tot `1024` GiB.
> - Vanaf `1.3.4-rc.2` worden Buildx-metadata voor rootless Docker apart in `.docker/buildx-worker` onder de thuismap van de worker opgeslagen om rechtenconflicten met builds onder root te voorkomen. Automatisch opruimen slaat images van oude configuraties en mappen voor handmatig herstel over. Verwijder losse onderdelen pas als je zeker weet dat ze overbodig zijn. Verwijder nooit rechtstreeks de datamap van Docker.

## Rechten bij installatie en gebruik {#sudoと通常運用の境界}

De eerste installatie maakt systeemgebruikers, mappen, `systemd`-units, rootless Docker en sleutelbestanden klaar met `sudo`. **Bij normaal gebruik krijgen de webapp en beheer-API geen `sudo`-rechten.**

- **TeX-wijzigingen.** Verzoeken gaan via een Unix-socket met beperkte rechten naar Image Manager, eigendom van root.
- **Updates.** Een Unix-socket verbindt met de Update Manager-controller zonder rootrechten. Deze draagt vaste bewerkingen over aan een kortlevend hulpproces met rootrechten.
- **Wederzijdse uitsluiting.** Eén gedeeld slot laat TeX-wijzigingen en updates na elkaar verlopen. Web en API kunnen geen willekeurige opdrachten, paden of URL's aan root doorgeven.

## Configuratie en geheimen {#設定と秘密情報}

Hostgebonden instellingen en geheimen staan buiten de applicatie en de Git-werkmap, bijvoorbeeld in `/etc/latex-renderer/`.

| Pad | Inhoud | Aanbevolen modus |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Toegangsprofiel, URL, limieten en niet-geheime IdP-instellingen | `0640` |
| `/etc/latex-renderer/deployment.env` | ID's en tokens uitsluitend voor het Cloudflare-profiel | `0600` |
| `/etc/latex-renderer/update-manager.env` | Implementatieaccount zonder rootrechten | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Bindings en routes van de productie-Worker | `0600` |
| `/etc/cloudflared/config.yml` | Inkomende routes voor Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper en inloggegevens voor beheerdiensten | Afhankelijk van het bestand |
| `/etc/latex-renderer/ticket-keys/` | Ondertekeningssleutels voor tickets (`TICKET_SIGNING_KEY_DIR`) | Map `0750`, sleutelbestanden `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Clientgeheim voor het OIDC-profiel | `0440` |

> [!WARNING]
> Zet geen `.env`-bestanden, Cloudflare-tokens, Tunnel-inloggegevens, API-sleutels, SQLite-databases, documenten, PDF's of echte onbewerkte logboeken in Git, issues of hulpvragen. De `*.example`-bestanden in de repository zijn sjablonen die de velden tonen.

## Handmatige installatie uit een tar-archief en eerdere versies {#手動配置-旧版向けの構築手順-tarball-導入}

Met APT en `sudo /usr/bin/n624-latex server setup` verzorgt de wizard het uitpakken, het voorbereiden van de host en het registreren van de eigenaar of begeleidt hij je daarbij. Open de onderstaande onderdelen als je `v1.12.2` handmatig installeert of de toegangsgrenzen of wijziging van authenticatie wilt nagaan.

> [!DETAILS] v1.12.2 downloaden, verifiëren en installeren en de eigenaar registreren
>
> Gebruik voor een nieuwe handmatige installatie de stabiele release [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), archief `latex-renderer-server-1.12.2-managed.tar.gz`. Tag en bestanden blijven na publicatie ongewijzigd. Rechtstreeks installeren vanaf de ontwikkeltak `main` en lokale `docker build` voor TeX vallen buiten de ondersteunde werkwijze.
>
> ### v1.12.2 downloaden en verifiëren {#v1-6-9をダウンロードして検証}
>
> Stem `asset=` af op `version=`. Gebruik vanaf v1.8 `latex-renderer-server-$version-managed.tar.gz`. Laat bij eerdere versies `-managed` weg.
>
> Zorg voor `curl`, `jq`, `tar`, `sha256sum` en een GitHub CLI met ondersteuning voor `gh attestation verify`. Node.js en Corepack installeer je later bij de hostvoorbereiding.
>
> Voer de volgende opdrachten als gewone gebruiker uit in dezelfde Bash-sessie. Zowel de SHA-256 van GitHub Releases als de herkomsthandtekening van GitHub Actions wordt gecontroleerd. Herkomstgegevens gaan vanuit de openbare API naar `gh`, zonder GitHub-account of -token. Mislukt een stap, dan blijft `bundle_root` ongedefinieerd. Los de oorzaak op en probeer het opnieuw.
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
> ### De host voorbereiden {#ホストを準備}
>
> Installeer `setfacl` voor opslagrechten, `bsdtar` voor uitpakken binnen de afgeschermde updater en `unzip` voor ZIP-controles. Volg de officiële instructies voor Node.js 26 of 24 (`/usr/local/bin/node` en `/usr/local/bin/corepack`) en de rootless Docker-tools. Installeer voor `cloudflare` ook `cloudflared`. Update Manager installeert en verifieert met Corepack de voorgeschreven pnpm-versie voor de implementatiegebruiker.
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
> Initialiseer de host vanuit het gewone implementatieaccount en configureer rootless Docker voor `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### De hostconfiguratie maken {#ホスト固有設定を作成}
>
> Stel bij een nieuwe handmatige installatie `RENDERER_OUTPUT_MODE` in `renderer.env` in. De standaardwaarde is `auto`. De voorwaarden per modus en het wijzigen van een beheerde installatie staan in [Opslag van renderuitvoer](/nl/docs/self-hosting/#output-storage).
>
> Maak `renderer.env` in elk profiel en stel `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` en `AUTH_MODE` in. Er bestaat geen alias zoals `ADMIN_ALLOWED_ORIGINS`. De toegestane origin voor browserbewerkingen moet exact overeenkomen met `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profiel `cloudflare`.** Vervang `example.com`, `REPLACE_*`, alle UUID's en de audience van Access door je eigen waarden. Laat bij een op afstand beheerde Tunnel het lokale `config.yml` weg en controleer vooraf dat de connector actief is.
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
> - **Profiel `standalone`.** Installeer Nginx, Caddy of Apache, kopieer een voorbeeld uit `deploy/reverse-proxy/` en geef de FQDN en certificaatpaden op. De proxy verwijdert inkomende `CF-Access-*`-headers en overschrijft het client-IP. Stel lokale diensten op poort 3100 tot en met 3105 niet rechtstreeks extern beschikbaar.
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
> - **Met `AUTH_MODE=oidc`.** Registreer `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` bij de IdP. Stel in `renderer.env` de waarden `OIDC_ISSUER` en `OIDC_CLIENT_ID` in en bewaar het geheim in een afzonderlijk bestand zonder afsluitende nieuwe regel. Een aanmelding geldt tot het ID-token van de IdP verloopt, met een maximum van 8 uur. Is dat te kort, verleng dan de geldigheidsduur van het ID-token bij de IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### De diensten installeren {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - Bij de eerste installatie wordt het onveranderlijke releasearchief opnieuw gedownload en geverifieerd. De beheerbestanden van root blijven gescheiden van de buildbestanden zonder rootrechten. Vervolgens wordt `client-dist` gebouwd en geïnstalleerd in `/opt/latex-renderer/releases/$release_id`. Een host met een bestaande database of `current` wordt geweigerd. Gebruik na installatie de normale updater.
> - Vóór implementatie worden `renderer.env` (eigendom van root, modus `0640`, geen dubbele sleutels), `PUBLIC_ORIGIN` en de authenticatie-instellingen gecontroleerd. Ook worden eigendom, rechten en lengte van de pepper en geheimen gecontroleerd zonder hun waarden te tonen.
> - De updater staat apart in `/opt/latex-renderer/updater`, zoals beschreven in `docs/independent-updater.md` in de repository. Alleen de primaire groep van de implementatiegebruiker kan `/opt/latex-renderer/update-staging` doorlopen. Elke fase is geïsoleerd met `0700` en wordt na voltooiing opgeruimd of, na onderbreking, bij een latere start nadat 24 uur zijn verstreken.
>
> ### Grenzen van de openbare toegang {#公開境界}
>
> - **`cloudflare-access`.** Bescherm `/auth/*`, `/app/`, `/admin/` en `/oauth/authorize` met dezelfde Access-applicatie voor menselijke gebruikers en controleer de audience ook op de oorsprongserver. Zorg bij Cloudflare met OIDC of wachtwoord dat Access `/auth/*` niet blokkeert. Documentatie en downloads zijn openbaar. Worker Routes bedienen alleen het openbare deel van de render-API. Plaats in de Tunnel-regels eerst specifieke API- en beheerroutes, dan de standaardwebsite en ten slotte `http_status:404`.
> - **`standalone`.** Een TLS-reverse-proxy verdeelt verkeer per pad over de lokale diensten. Alleen kleine JSON-ticketbewerkingen gaan naar Standalone Gateway op poort 3105. Het Nginx-voorbeeld begrenst verbindingen en het aantal verzoeken voor wachtwoordaanmelding en de ticket-API. Caddy en Apache zonder uitbreidingen hebben geen vergelijkbare limiet per client. Stel die daarom verplicht in op een loadbalancer of bij de provider. Houd `/internal/*`, de database en de beheersockets privé.
>
> ### Eerste eigenaar {#最初のowner}
>
> De externe identiteit wordt bepaald door `provider + issuer + subject` en een wachtwoordidentiteit door `login name`. E-mail dient alleen voor weergave. Accounts worden niet op e-mail gekoppeld of bij inloggen automatisch aangemaakt. Voer de procedure voor de gekozen methode één keer uit.
>
> **Cloudflare Access of OIDC**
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
> **Lokaal wachtwoord (voorbeeld met gebruikersnaam `owner`)**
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
> ### AUTH_MODE later wijzigen {#後からauth-modeを変更する場合}
>
> Gebruik deze procedure wanneer de [serverwizard](/nl/docs/server-setup/) niet beschikbaar is.
> Maak een versleutelde back-up en stop de beheer-API. Voeg de nieuwe aanmeldmethode toe met het onveranderlijke ID uit Beheer of uit `users list` (formaat `user_...`). Overschrijven van bestaande inloggegevens wordt geweigerd en actieve sessies worden ingetrokken. Wijzig vervolgens `renderer.env` en herstart de API en de webapp. Behoud de eerdere inloggegevens totdat je de nieuwe aanmelding in een privévenster hebt getest.
>
> Voer eerst de onderstaande voorbereiding uit en voer daarna alleen de opdrachten voor de doelmethode uit.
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
> **Voer voor de overstap naar OIDC of Cloudflare Access** de waarde `oidc` of `cloudflare-access` in.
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
> **Voer voor de overstap naar een wachtwoord** het wachtwoord in het afgeschermde veld in.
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
