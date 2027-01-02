---
slug: self-hosting
category: Własny serwer
title: Uruchomienie LaTeX Renderer na własnym serwerze
description: Wybierz obsługiwaną konfigurację, przygotuj host i zainstaluj usługę z aktualizacjami i kopiami zapasowymi.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "ef87b749b4dd"
translatedFrom: "c6bf33bd1db8"
---

## Metody instalacji {#現在の提供状況}

Aby uruchomić serwer, zainstaluj [pakiet APT](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ) i uruchom kreator. Skonfigurujesz w nim HTTPS, metodę logowania i pierwszego właściciela.

### Kolejność pierwszej instalacji {#初回導入の順序}

1. **Przygotuj serwer.** Sprawdź [obsługiwane systemy i sposoby dostępu](#対応する構成) i [zainstaluj Docker Engine i Nginx](#準備するもの).
2. **Zainstaluj pakiet APT.** Zainstaluj `n624-latex` zgodnie z [instrukcją dla Debiana i Ubuntu](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ).
3. **Skonfiguruj serwer.** Na koncie wdrożeniowym bez uprawnień roota uruchom `sudo /usr/bin/n624-latex server setup --plan`. Uzupełnij brakujące wymagania i przejdź do [konfiguracji w przeglądarce](/pl/docs/server-setup/#ブラウザで開く).
4. **Utwórz pierwszy PDF.** Otwórz skonfigurowany adres HTTPS, [zaloguj się i przekonwertuj dokument testowy](#導入完了の確認). Kreator przygotowuje pierwsze środowisko TeX.

W przypadku działającego serwera zobacz [Aktualizacja z panelu administracyjnego](/pl/docs/updates/). Aby użyć archiwum tar, skorzystaj z [instalacji ręcznej](#v1-6-9をダウンロードして検証).

## Automatyczny HTTPS w sieci LAN {#lan-内の自動-https}

**Akebi** pozwala skonfigurować adres HTTPS wyprowadzony z prywatnego adresu IP serwera. Możesz zacząć od współdzielonej usługi certyfikatów. Zobacz [HTTPS w sieci LAN z Akebi](/pl/docs/lan-https/).

## Obsługiwane konfiguracje {#対応する構成}

APT pozwala na nową instalację na pojedynczym hoście z `systemd` w systemach Debian 12 lub 13 i Ubuntu 24.04 lub 26.04, na amd64 lub arm64. Kompilacja LaTeX używa Dockera bez uprawnień roota na dedykowanym koncie.

| Tryb wdrożenia (`DEPLOYMENT_MODE`) | Droga dostępu | Metody logowania |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache lub HTTPS w sieci LAN (Akebi) | Lokalne hasła, OIDC lub obie metody |
| `cloudflare` | Cloudflare Tunnel i Worker | Cloudflare Access lub natywne uwierzytelnianie (hasła, OIDC lub obie metody) |

- **OIDC.** Pozwala używać dostawcy tożsamości (IdP) Twojej organizacji.
- **Cloudflare Access.** Przygotuj aplikację Access w Cloudflare dla użytkowników.
- **Lokalne hasła.** Rejestruj użytkowników w panelu administracyjnym serwera bez zewnętrznego IdP.
- **Hasła i OIDC.** Włącz obie metody natywnego uwierzytelniania za pomocą `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` i `AUTH_OIDC_ENABLED=true`. W starszych konfiguracjach z jedną metodą użyj `AUTH_MODE`.

## Przygotowanie serwera {#準備するもの}

Instaluj narzędzia administracyjne z zaufanych pakietów w katalogach, w których tylko root ma prawo zapisu. Jeśli narzędzia [Node.js 24/26 i Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) zainstalowano osobno, zarejestruj je przed konfiguracją. Przy aktualizacji postępuj zgodnie z [instrukcją kontroli wstępnej](/pl/docs/updates/#update-preflight).

Zostaw 4 GiB wolnego miejsca dla programu Updater. Jeśli wysyłasz kopie zapasowe, ustaw `BACKUP_UPLOAD_EXECUTABLE` na ścieżkę do zaufanego programu poza `/usr/local/bin`.

- **Konto robocze.** Połącz się przez zwykłe konto bez uprawnień roota i uruchamiaj polecenia konfiguracji z `sudo`.
- **Dysk.** Wstępna kontrola wymaga **co najmniej 5 GiB wolnego miejsca** w każdym systemie plików zawierającym `/opt` lub `/var/lib`. Zapewnij dodatkowe miejsce na obrazy TeX, wydania, wyniki i zaszyfrowane kopie.
- **Docker Engine.** Zainstaluj Docker Engine i `docker-ce-rootless-extras` z oficjalnego repozytorium. Kreator przygotuje Docker bez uprawnień roota na potrzeby kompilacji. Zobacz oficjalne instrukcje dla [Debiana](https://docs.docker.com/engine/install/debian/) lub [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Zainstaluj za pomocą `sudo apt install nginx`. Nowa instalacja APT sprawdza obecność Nginx także przy dostępie publicznym przez Caddy, Apache lub Cloudflare.
- **Dostęp i TLS.** Dla własnego HTTPS przygotuj nazwę hosta, certyfikat i klucz prywatny, a także wolny adres i port dla wbudowanego HTTPS. Dla Cloudflare przygotuj Tunnel, DNS i Worker. Zobacz [wymagania HTTPS w sieci LAN](#lan-内の自動-https).
- **Dane dostępowe**
  - OIDC wymaga adresu URL wystawcy, identyfikatora i sekretu klienta oraz stabilnego `subject` pierwszego właściciela.
  - Cloudflare Access wymaga danych aplikacji Access i `subject` właściciela.
  - Do logowania hasłem przygotuj nazwę użytkownika i początkowe hasło właściciela.
- **Połączenia wychodzące.** Serwer musi mieć dostęp przez HTTPS do GitHub Releases i Attestations, GHCR (`ghcr.io`), archiwów TeX Live i repozytoriów pakietów Debiana lub Ubuntu.
- **Pakiet APT.** Zawiera Node.js. Zobacz [instrukcje APT](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Weryfikacja instalacji {#導入完了の確認}

1. Otwórz `/admin/` pod skonfigurowanym adresem HTTPS i zaloguj się jako właściciel zarejestrowany podczas instalacji.
2. Otwórz `/app/` pod tym samym adresem, wybierz [przykładowy `main.tex`](/pl/docs/#最短でpdfを作る) i kliknij **Konwertuj do PDF**.
3. Otwórz PDF na stronie wyniku i sprawdź, czy widać tekst z przykładu.

> [!DETAILS] Dodatkowe testy usług i wyników
>
> Administrator może uruchomić test konwersji przez publiczny adres URL. Klucz API wydany na potrzeby testu zostaje bezpośrednio po nim unieważniony.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Możesz również sprawdzić logowanie zwykłego użytkownika, publiczne przewodniki, obraz i języki wskazane w środowisku TeX oraz typowe wyniki, np. dokumenty japońskie lub SVG.

### Rejestrowanie użytkowników i wydawanie kluczy {#利用者と-api-キーの発行}

Po zalogowaniu jako właściciel do `/admin/` zarejestruj użytkowników. Jeśli jest kilka metod logowania, najpierw wybierz jedną.

- Aby logować się hasłem, wpisz co najmniej 12 znaków lub wybierz **Wygeneruj hasło**. Przed utworzeniem konta wybierz **Kopiuj** i zapisz hasło w bezpiecznym miejscu. Później nie będzie można go wyświetlić.
- **Cloudflare Access / OIDC** — Najpierw wyślij adres aplikacji. Po zalogowaniu wybierz **Poproś o dostęp**. W sekcji **Administracja → Użytkownicy** sprawdź tożsamość, wybierz rolę i zatwierdź lub odrzuć prośbę. Tylko właściciel może wybrać istniejące konto według nazwy lub adresu e-mail. Powiązanie daje wszystkie uprawnienia konta. Po zatwierdzeniu zaloguj się ponownie. Prośba wygasa po 14 dniach. Po odmowie odczekaj 7 dni. Jeśli prośby są wyłączone, podczas tworzenia użytkownika wybierz **Dodaj za pomocą identyfikatora**.
- **Aplikacja internetowa i Remote MCP.** Utwórz użytkownika w sekcji **Użytkownicy**, zarejestruj tożsamość dla wybranej metody logowania i przekaż mu adres aplikacji.
- **CLI, Local MCP i API HTTP.** Utwórz konto usługi powiązane z użytkownikiem. W **Klucze API → Wydaj klucz API** wydaj klucz renderowania z `render:create` i `render:read:own` (prefiks `lrk_...`) i przekaż go bezpiecznym kanałem. Klucze API nie działają, gdy konto jest wyłączone. Po włączeniu działają klucze, które nie wygasły i nie zostały unieważnione, jeśli właściciel jest aktywny.

### Zastępowanie klucza API, którego sekret nie dotarł {#発行済み-api-キーのシークレットを受け取れなかった場合}

Jeśli klucz wydano, ale pokazywany tylko raz sekret nie dotarł do odbiorcy, unieważnij klucz i utwórz nowy dla tego samego konta usługi z odpowiednimi uprawnieniami.

W Admin CLI odszukaj identyfikator wydanego klucza, konto usługi i uprawnienia. Przykład ponownie wydaje klucz do renderowania. Wstaw własne identyfikatory, nazwę i uprawnienia.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

W `/admin/` otwórz **Klucze API** i znajdź klucz po nazwie i prefiksie. W **Szczegóły** sprawdź identyfikator klucza, konto usługi i uprawnienia. W tym wierszu kliknij **Unieważnij** i potwierdź. Następnie wybierz **Wydaj klucz API**, konto usługi, typ klucza i odpowiednie uprawnienia, wpisz nazwę i kliknij **Wydaj**. Kliknij **Kopiuj**, zapisz klucz w bezpiecznym miejscu i kliknij **Zamknij**. Klucz pojawi się tylko raz. Przekaż go bezpiecznym kanałem.

## Połączenie Renderera z publiczną bramą {#ai-relay}

Administrator musi raz włączyć usługę przekazywania przez HTTPS lub agenta.

**HTTPS**

W ustawieniach serwera otwórz **Przekaźnik HTTPS**, aby sprawdzić adres publiczny. `/mcp` i `/.well-known/oauth-protected-resource/mcp` muszą być dostępne przez HTTPS na porcie 443.

Stan sprawdzisz też poleceniem `sudo n624-latex server ai https status --json`. Wyświetl podgląd zmiany poleceniem `sudo n624-latex server ai https enable` lub `sudo n624-latex server ai https disable`, a następnie powtórz je z `--approval ID`, aby zatwierdzić. Zwykle usługa Remote MCP uruchamia się ponownie. Jeśli jest zatrzymana lub uległa awarii, konfigurator zapisuje wyłączenie bez uruchamiania usługi. Przy następnym uruchomieniu przekaźnik pozostanie wyłączony. Wyłączenie przekaźnika zachowuje klucz współdzielony z agentem.

**Agent**

`server ai` działa też pod dawną nazwą `server chatgpt`. Użyj `--skip`, aby odłożyć konfigurację. Zarejestruj agenta poleceniem `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Osobno skonfiguruj i uruchom usługę. Sprawdź stan poleceniem `sudo n624-latex server ai --status`.

`--stop` zatrzymuje i wyłącza usługę. `--retire-key` najpierw unieważnia klucz, a potem zatrzymuje i wyłącza usługę. Aby zmienić klucz, dodaj `--rotate-agent-key` do polecenia rejestracji. Po pomyślnej zmianie klucza uruchom ponownie usługę agenta. Jeśli rejestrujesz ponownie po `--retire-key`, uruchom zamiast tego `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Dodawanie aplikacji](/pl/docs/ai-connections/#アプリを追加する)

### Załączniki w ChatGPT {#chatgpt-attachments}

Przy bezpośrednim połączeniu Remote MCP i przekazywaniu przez HTTPS pliki pobiera Renderer. Brak lub pusta wartość `REMOTE_MCP_FILE_ORIGINS` wyłącza import. Dla agenta obowiązują [ustawienia bramy](#public-mcp-gateway).

OpenAI nie podaje nazw hostów dostarczających pliki. Po ich zmianie stała lista może zablokować import (`ATTACHMENT_ORIGIN_INVALID`). W przypadku ChatGPT warto ustawić `REMOTE_MCP_FILE_ORIGINS=*` w `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Używaj `*` osobno. Lista mieszana uniemożliwia uruchomienie. Zalogowani użytkownicy z `mcp:render` mogą wtedy zlecać usłudze pobieranie z publicznych adresów HTTPS na porcie 443 w granicach czasu, rozmiaru i liczby równoczesnych wywołań.
>
> Oba tryby odrzucają dane logowania, fragmenty adresów, przekierowania, jawne adresy IP, adresy niepubliczne i znane nazwy Renderera i bramy. Nieznane aliasy mogą pozostać niewykryte. Nie zapisuj w dziennikach podpisanych adresów URL ani nazw hostów.

Wykonaj `sudo systemctl restart latex-renderer-remote-mcp.service`. Odśwież narzędzia w ChatGPT, sprawdź `attachmentImport` w `get_renderer_capabilities` i wypróbuj import ZIP oraz kontrolę PDF. Aby wyłączyć import, wyczyść `REMOTE_MCP_FILE_ORIGINS`, uruchom usługę ponownie i odśwież narzędzia.

Tylko dla dokładnej listy wywołaj `get_profile` z konta testowego bezpośrednio przez Remote MCP. Wpisz jego ID w `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, uruchom usługę ponownie i odśwież narzędzia. Dołącz próbkę w ChatGPT i wywołaj `verify_attachment_delivery_origin`. Narzędzie zwraca samo źródło HTTPS bez pobierania pliku. Publiczna brama go nie udostępnia.

Wpisz w `REMOTE_MCP_FILE_ORIGINS` zweryfikowane źródła HTTPS (nazwy DNS, port 443) oddzielone przecinkami. Usuń `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, uruchom usługę ponownie i odśwież narzędzia.

### Obsługa własnej publicznej bramy {#public-mcp-gateway}

Edytuj `/etc/latex-renderer-mcp-gateway/gateway.env`. Wstrzymaj nowe przesyłanie plików. Przed ponownym uruchomieniem bramy poczekaj, aż w tym samym procesie zakończą się wywołania, przesyłanie plików i ponowne próby finalizacji.

Przy połączeniu wychodzącym agenta pliki pobiera brama. Bez `GATEWAY_FILE_ORIGINS` dozwolony jest tylko adres `https://files.oaiusercontent.com`. Pusta wartość wyłącza import. Podaj zweryfikowane źródła oddzielone przecinkami lub ustaw `GATEWAY_FILE_ORIGINS=*` dla ChatGPT. Obowiązują te same [zasady dostępu i wykluczenia](#chatgpt-attachments). Po ponownym uruchomieniu odśwież narzędzia i sprawdź ZIP oraz PDF.

- [Limity załączników](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Przesyłanie przez agenta (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Wywołania dzielą limity `GATEWAY_MAX_OPERATIONS` (256 na proces) i `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (zwykle 32 na profil). `0` wyłącza dany limit. Aby przekroczyć dwa wywołania, zwiększ lub usuń stare ustawienie `GATEWAY_MAX_OPERATIONS=2`.
- `GATEWAY_QUEUE_WAIT_MS` zwykle pozwala czekać 10000 ms. `0` oznacza natychmiastową odmowę. Kolejkę ograniczają `GATEWAY_MAX_QUEUED` (łącznie 16) i `GATEWAY_MAX_QUEUED_PER_PROFILE` (zwykle 4 na profil). Gdy kolejka jest pełna lub minął czas oczekiwania, brama zwraca `gateway_busy`. Limit dotyczy też oczekiwania na rozpoczęcie pobierania.
- Odpowiedzi powyżej `GATEWAY_ORDINARY_RESPONSE_BYTES` (domyślnie 160 KiB) w całości wliczają się do `GATEWAY_LARGE_BUDGET_BYTES` (domyślnie 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` ogranicza każdą odpowiedź (w przykładzie 24 MiB). Po osiągnięciu limitu globalnego lub limitu profilu (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`) nowe wywołania i odczyty przez HTTPS oraz kanał plików agenta czekają. Nadal można anulować operacje. Jeśli odpowiedź zajmuje miejsce lub pamięć, domyślny czas na jej dostarczenie wynosi 60 sekund od chwili, gdy jest gotowa, niezależnie od jej rozmiaru (`GATEWAY_REPLY_DELIVERY_MS`). Zobacz [limity pamięci usług](#service-memory-limits) i [pełną tabelę ustawień](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` domyślnie ukrywa bezpośrednie przesyłanie. `test` udostępnia je wskazanym profilom, a `on` wszystkim. Oba tryby wymagają `mcp:render`. Przy pełnych uprawnieniach dostępne są domyślnie 74 narzędzia, a z przesyłaniem 77. Pobieranie i import z URL działają niezależnie.

Dla `test` wywołaj `get_profile` przez bramę z każdego konta. Skopiuj `structuredContent.id` do `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (co najmniej jeden unikatowy identyfikator, przecinki bez spacji). Dla `off` i `on` pozostaw listę pustą.

## Aktualizacje i wycofywanie {#更新とロールバック}

### Aktualizacja aplikacji {#アプリケーションを更新する}

[Przed aktualizacją](/pl/docs/updates/#update-preflight)

- Jako właściciel otwórz **Administracja → Aktualizacje**. Zobacz [Aktualizacja serwera i powrót do poprzedniej wersji](/pl/docs/updates/).
- Aby zmienić wersję lub zestaw języków TeX Live, otwórz **Administracja → Środowisko TeX**. Zobacz [Konfiguracja środowiska TeX](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migracja i szczególne przypadki odzyskiwania
>
> ### Migracja aktualizatora root v1.2.x do wersji z rozdzielonymi uprawnieniami {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Zobacz [instrukcję migracji aktualizatora](/pl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar przerywa rozpakowywanie z błędem Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Zobacz [procedurę obsługi błędów rozpakowywania](/pl/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Blokada zmian jest zajęta {#mutation-lockが使用中と表示される場合}
>
> Zobacz [Ustalanie procesu utrzymującego blokadę](/pl/docs/reference/#mutation-lockが使用中と表示される場合).

## Kopie zapasowe {#バックアップ}

Kopie okresowe, punkty sprzed aktualizacji, próby odtworzenia i odzyskiwanie opisuje [Tworzenie, weryfikowanie i odtwarzanie kopii zapasowych](/pl/docs/backups/). Gdy po odtworzeniu nie zgadza się pozycja eksportu audytu, zobacz [Odzyskiwanie dzienników audytu](/pl/docs/reference/#監査ログの復旧).

## Rozwiązywanie problemów {#問題が起きた場合}

| Objaw | Co sprawdzić najpierw |
| --- | --- |
| Brak dostępu do `/app/` | DNS, certyfikat TLS, konfiguracja Tunnel lub proxy i kolejność uruchomienia lokalnych usług |
| Tylko administratorzy nie mogą się zalogować | Jawnie zarejestrowana tożsamość lub dane dostępowe właściciela, `AUTH_MODE`, wystawca, odbiorca i role |
| Nie można pobrać obrazu TeX | Dostęp HTTPS do `ghcr.io`, widoczność pakietu i architektura znacznika |
| Zmiana TeX trwa długo | Identyfikator operacji i dzienniki Image Manager z ukrytymi danymi poufnymi |
| Aktualizacja została odrzucona | Niezmienność wydania, suma kontrolna archiwum, ścieżka aktualizacji i wolne miejsce |
| Przygotowanie hosta przerwane z powodu niebezpiecznej ścieżki | Sprawdź, czy `/var/lib/latex-renderer` należy do `root:latex-renderer` i ma uprawnienia `2770` |
| Nie działa tylko ekran aktualizacji | Obecność `client-dist/manifest.json` w dystrybucji i stan Admin Web |
| Konwersja się nie rozpoczyna | Stan kolejki, co najmniej 5 GiB wolnego miejsca, usługa robocza i gniazdo Dockera bez uprawnień roota |
| Problemy tuż po aktualizacji | Wstrzymaj przyjmowanie nowych zadań i sprawdź poprzednią oraz nową wersję aplikacji i środowiska przed podjęciem decyzji o wycofaniu |

Zanotuj identyfikator operacji, etap niepowodzenia i kod błędu, który możesz udostępnić. Zobacz [Rozwiązywanie problemów](/pl/docs/troubleshooting/), [Bezpieczeństwo kont i dokumentów](/pl/docs/security/) oraz [Konfiguracja wdrożenia i pliki konfiguracyjne (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Limity pamięci usług {#service-memory-limits}

Usługi działające stale mają wstępne limity pamięci i zadań. Wartości zostaną skorygowane po pomiarach na hostach produkcyjnych.

| Usługi | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Każda usługa ustawia też `TasksMax=256`, `MemorySwapMax=0` i `OOMPolicy=stop`. Jeśli jądro zakończy proces jednostki, aby zwolnić pamięć, systemd zatrzyma usługę i uruchomi ją ponownie.

Limity ograniczają pojedynczą usługę, która wymknie się spod kontroli. Obowiązują dla każdej jednostki osobno, nie rezerwują RAM i nie zapobiegają brakowi pamięci na całym hoście. Trzy API, zdalne MCP i serwis WWW mają łącznie `MemoryMax` około 7 GiB, a z samodzielną bramą 8 GiB. To już więcej niż RAM małych hostów. Publiczna brama MCP i agent na tym samym hoście dodają 2 GiB i 1 GiB. Na małych hostach obniż limity tak, aby zostało dość RAM dla workera renderowania, jego zadań i systemu operacyjnego.

Node.js dobiera wielkość sterty JavaScript na podstawie tych limitów. W praktyce `MemoryHigh` ogranicza stertę do nieco ponad połowy swojej wartości: około 432 MiB przy 768 MiB, 560 MiB przy 1 GiB i 864 MiB przy 1,5 GiB. Wcześniejsze wersje kierowały się pamięcią RAM hosta.

Aby je zmienić, uruchom `sudo systemctl edit UNIT` z nazwą faktycznie działającej jednostki, dodaj nowe wartości i uruchom usługę ponownie:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Na hostach zainstalowanych przed wprowadzeniem wspólnej usługi WWW nosi ona nazwę `latex-renderer-admin-web.service`. Utwórz drop-in pod tą nazwą. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` pokazuje, która jednostka jest załadowana. Pliki drop-in w `/etc/systemd/system/UNIT.d/` pozostają po aktualizacji aplikacji.

Limity publicznej bramy MCP i agenta muszą odpowiadać ich ustawionym limitom żądań. Zwiększając `GATEWAY_MAX_*` w `gateway.env` lub `RENDERER_RELAY_MAX_*` w `agent-limits.env`, zwiększ też `MemoryHigh` i `MemoryMax` tej samej usługi. Jak odróżnić rodzaje awarii, opisują [Limity pamięci usług](/pl/docs/troubleshooting/#service-memory-limits) w rozwiązywaniu problemów.

## Pamięć wyników renderowania {#output-storage}

Pamięć wyników przechowuje pliki tymczasowe podczas etapu renderowania. Przed przyjęciem wyników worker sprawdza też ich rozmiar logiczny oraz liczbę plików i katalogów. Zapisane dokumenty i wyniki mają osobne limity.

| Tryb | Wymagania hosta i ochrona wyników |
| --- | --- |
| `auto` — Automatyczny (zalecany) | Próbuje kolejno **Wolumin ext4** i **Limit projektu**. Oba limity systemu plików muszą być zweryfikowane. Jeśli żaden nie działa, używa trybu **Monitorowanie**, aby renderowanie mogło trwać na hostach bez dostępnych urządzeń loop i limitów projektów, na przykład w kontenerach LXC. |
| `ext4-volume` — Wolumin ext4 | **Pełna** po weryfikacji przez workera. Wymaga dostępnych urządzeń loop, miejsca na dysku oraz narzędzi `e2fsprogs` i `quota`. Usługa hosta przygotowuje osobny wolumin ext4 z limitem bajtów i i-węzłów. |
| `project-quota` — Limit projektu | **Pełna**, gdy worker potwierdzi egzekwowane twarde limity bajtów i i-węzłów w istniejącym systemie plików ext4 lub XFS. Konfigurator przypisuje je do osobnego katalogu. Przy limicie miękkim lub nieczytelnym dla workera dany limit pozostaje niezweryfikowany. XFS może używać `prjquota`. ext4 wymaga funkcji `project` i `quota` oraz włączonych limitów projektów. |
| `zfs-quota` — Limit ZFS | Najwyżej **Częściowa**. Wymaga narzędzi OpenZFS i obsługi POSIX ACL. Zweryfikowana wartość `quota` lub `refquota` zbioru danych może zapewnić wspólny limit bajtów. Limity bajtów i obiektów projektów ZFS są podawane osobno, ponieważ działają asynchronicznie. |
| `btrfs-quota` — Limit Btrfs | Najwyżej **Częściowa**. Wymaga `btrfs-progs`, osobnego podwoluminu i danych o limitach czytelnych dla workera. Zweryfikowana qgroup lub prosty limit może zapewnić wspólny limit bajtów. Btrfs nie zapewnia tu limitu liczby plików. Rozliczanie limitów może zwiększać obciążenie, zwłaszcza przy współdzielonych extentach i migawkach. |
| `external-storage` — Pamięć zewnętrzna | **Częściowa** lub **Tylko monitorowanie**, zależnie od tego, co worker może zweryfikować. Użyj przygotowanego punktu montowania lub katalogu, na przykład punktu montowania Proxmox LXC, osobnej partycji, woluminu LVM, zbioru danych, podwoluminu lub katalogu z limitem. Limity dotyczą wspólnego obszaru. |
| `tmpfs` — tmpfs (niezalecany) | **Pełna** po sprawdzeniu montowania przez workera. TeX i jego wyniki współdzielą RAM hosta, więc przy dużych dokumentach może zabraknąć pamięci. Konfigurator dodaje przydział wyników do limitu pamięci TeX i progu wolnej pamięci oraz ostrzega, gdy limit pamięci hosta nie wystarcza na oba. |
| `monitoring` — Monitorowanie | **Tylko monitorowanie**. Worker sprawdza wyniki podczas renderowania i zatrzymuje etapy przekraczające limit. Między sprawdzeniami użycie może być wyższe. |

**Pełna** oznacza, że system plików egzekwuje dla obszaru roboczego limit bajtów oraz limit i-węzłów dla plików i katalogów. **Częściowa** oznacza, że na wspólnym obszarze zweryfikowano co najmniej jeden właściwy limit. **Tylko monitorowanie** oznacza, że dla ustawionej ilości wyników nie zweryfikowano żadnego z tych limitów. Tryb automatyczny preferuje własny wolumin, bo może na nim ustawić oba limity bez zmiany istniejącego systemu plików. Z limitem projektu może użyć systemu plików, w którym takie limity są już włączone. Tryby ZFS, Btrfs i pamięci zewnętrznej korzystają ze wspólnego obszaru i trzeba je wybrać jawnie. Jawnie wybierz też `tmpfs` do pełnego renderowania. Gdy worker korzysta z dysku, etap z mniejszym przydziałem może użyć prywatnego tmpfs z własnym limitem bajtów i zaliczaną pamięcią.

Jeśli tryb wybrany jawnie stanie się niedostępny, stan pokaże przyczynę, a worker nie rozpocznie nowych renderowań, dopóki tryb nie zacznie działać. Tryb zmienisz w konfiguracji serwera.

Dla ZFS, Btrfs i pamięci zewnętrznej przygotuj w `/var/lib/latex-renderer/output-storage` osobną ścieżkę należącą do roota, bez prawa zapisu dla grupy i innych. Worker i przypisany UID kontenera Docker rootless muszą móc przechodzić przez katalogi nadrzędne. Konfigurator zarządza tam własnym obszarem roboczym i uprawnieniami. Nie zmienia partycji, systemów plików, montowań ani limitów hosta. Docker pozostaje w trybie rootless, także gdy host jest kontenerem LXC.

W panelu administracyjnym otwórz **System → Stan** i sprawdź **Skonfigurowany tryb wyników**, **Aktywny tryb wyników**, **System plików wyników**, oba limity, **Ochrona wyników** i **Ostatnie sprawdzenie wyników**, a jeśli jest widoczne, także **Powód trybu zastępczego lub błędu**. Te same dane zawiera `rendering.output` w `n624-latex admin system status --json`. Na hoście `sudo n624-latex server config status` podaje je jako `output`, a `sudo /usr/bin/n624-latex server setup --plan` zawiera stan wyników i ostrzeżenia.

Aby zmienić tryb, otwórz `sudo /usr/bin/n624-latex server setup --web` lub `--cui` i wybierz **Pojemność i terminy → Tryb przechowywania wyników**. Sprawdź i zastosuj zmianę, a potem zweryfikuj aktywny tryb i limity w panelu. Przy automatyzacji podejrzyj `--set runtime.outputMode=MODE` poleceniem `server config preview`, a następnie przekaż tę samą zmianę i zwrócony identyfikator `--approval` do `server config apply`.

## Zmiana środowiska TeX {#tex環境の初期設定}

Pierwsza konfiguracja przygotowuje środowisko kompilacji. Aby dodać języki lub zmienić wersję TeX Live, otwórz **Administracja → Środowisko TeX** (`/admin/tex-environment/`). Poniższy przykład obsługuje angielski i japoński.

| Ustawienie | Zalecana wartość |
| --- | --- |
| Metoda wyboru | `latest` (dla znaczników z ustaloną datą wybierz zgodny z architekturą) |
| Język | `collection-langenglish`, `collection-langjapanese` |
| Zwykłe aktualizacje automatyczne | `weekly` |

Wybierz **Metoda wyboru → Data** i wpisz `2026-12-03-r2` (`-r2`–`-r99`) w polu **Wersja**. Zwykłe aktualizacje przejdą w tryb ręczny. Brakujący obraz można zbudować lokalnie tylko dla daty bez przyrostka. Opcja jest domyślnie włączona. Ustawienie `operator.managerBuilder=true` wymaga opublikowanego obrazu bazowego.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Sprawdź `current.debianSnapshot` w wyniku polecenia `n624-latex admin tex status`.
- Znajdź identyfikator poleceniem `n624-latex admin tex history` i wyświetl szczegóły poleceniem `n624-latex admin tex operation <id>`.

Wybierz `daily`, `weekly`, `monthly` lub `manual` dla zwykłych aktualizacji. Tagi tygodniowe i miesięczne są stałe. Osobne włączenie aktualizacji zabezpieczeń pozwala zastosować podpisaną poprawkę także w trybie ręcznym lub przy przypiętym obrazie. Sprawdź wagę zagrożenia i proponowane poprawki poleceniem `n624-latex admin tex status`, a historię poleceniem `n624-latex admin tex history`.

- Z publicznego pakietu GHCR pobierany jest tylko **obraz bazowy** bez języków, przypięty do sumy kontrolnej. Serwer buduje **obraz wykonawczy** z wybranymi językami i aktualnym kodem renderera. Lokalny obraz z taką samą konfiguracją jest używany ponownie. Obrazy wykonawcze nie są publikowane na zewnątrz.
- Budowanie trwa po zamknięciu przeglądarki. Po zakończeniu sprawdź aktywne środowisko i języki w panelu administracyjnym. Jeśli pobieranie zawiedzie, sprawdź dostęp HTTPS do `ghcr.io` i zgodność architektury.

### Automatyczne czyszczenie dysku {#自動容量整理}

> [!DETAILS] Czyszczenie nieużywanych obrazów i pamięci podręcznej budowania
>
> Domyślnie Image Manager co 24 godziny czyści nieużywane zarządzane obrazy. Chroni bieżący obraz bazowy i środowisko, ich poprzednie wersje do wycofania i obrazy wskazane przez konfigurację. Pozostałe można usunąć po 24 godzinach od utworzenia. Czyszczenie przyjmuje 2 GiB jako cel dla nieużywanej pamięci podręcznej budowania. Nie jest to limit całego Dockera.
>
> Ustaw wartości w `/etc/latex-renderer/renderer.env` i zastosuj je poleceniem `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service`, gdy nie trwa aktualizacja TeX.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Zachowaj starsze obrazy do renderowania podglądów. Wyłącz, aby oszczędzić miejsce. Gdy brakuje oryginalnego obrazu, nowe podglądy korzystają z bieżącego obrazu i mogą wyglądać inaczej.
> - `INTERVAL_HOURS` przyjmuje `0`, aby wyłączyć czyszczenie, lub odstęp od `1` do `720` godzin. Od 5. minuty po starcie co 5 minut sprawdzany jest termin czyszczenia. Wspólna blokada odracza czyszczenie podczas aktualizacji i wdrożeń. Czyszczenie ręczne przez stronę lub CLI usuwa niechronione elementy bez czekania na upływ terminu przechowywania.
> - `RETENTION_HOURS` przyjmuje od `0` do `8760` godzin, a `BUILD_CACHE_MAX_GIB` od `0` do `1024` GiB.
> - Od `1.3.4-rc.2` metadane Buildx Dockera bez uprawnień roota znajdują się osobno w `.docker/buildx-worker` w katalogu domowym konta roboczego. Zapobiega to problemom z uprawnieniami przy budowaniu jako root. Automatyczne czyszczenie pomija obrazy starszych konfiguracji i katalogi odzyskiwania ręcznego. Poszczególne elementy usuwaj dopiero po sprawdzeniu, że są zbędne. Nigdy nie usuwaj bezpośrednio katalogu danych Dockera.

## Uprawnienia przy instalacji i działaniu {#sudoと通常運用の境界}

Podczas pierwszej instalacji za pomocą uprawnień administracyjnych przygotowywani są użytkownicy systemowi, katalogi, jednostki `systemd`, Docker bez uprawnień roota i pliki kluczy. Służy do tego `sudo`. **Podczas zwykłej pracy strona i administracyjne API nie otrzymują uprawnień `sudo`.**

- **Zmiany TeX.** Żądania są przekazywane do należącego do roota Image Manager przez gniazdo Unix o ograniczonych uprawnieniach.
- **Aktualizacje.** Gniazdo Unix łączy się z kontrolerem Update Manager bez uprawnień roota, który deleguje ustalone operacje krótkotrwałemu procesowi pomocniczemu roota.
- **Wzajemne wykluczanie.** Wspólna blokada zapewnia wykonywanie kolejno zmian TeX i aktualizacji. Strona i API nie mogą przekazać rootowi dowolnych poleceń, ścieżek ani adresów URL.

## Konfiguracja i sekrety {#設定と秘密情報}

Ustawienia i sekrety hosta są przechowywane poza aplikacją i drzewem roboczym Git, na przykład w `/etc/latex-renderer/`.

| Ścieżka | Zawartość | Zalecane uprawnienia |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Profil dostępu, adres URL, limity i niepoufne ustawienia IdP | `0640` |
| `/etc/latex-renderer/deployment.env` | Identyfikatory i tokeny używane wyłącznie w profilu Cloudflare | `0600` |
| `/etc/latex-renderer/update-manager.env` | Konto wdrożeniowe bez uprawnień roota | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Powiązania i trasy produkcyjnego Workera | `0600` |
| `/etc/cloudflared/config.yml` | Reguły ruchu przychodzącego Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper i dane dostępowe usług zarządzających | Zależnie od pliku |
| `/etc/latex-renderer/ticket-keys/` | Klucze podpisywania biletów (`TICKET_SIGNING_KEY_DIR`) | Folder `0750`, pliki kluczy `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Sekret klienta profilu OIDC | `0440` |

> [!WARNING]
> Nie umieszczaj w Git, zgłoszeniach ani prośbach o pomoc plików `.env`, tokenów Cloudflare, danych dostępowych Tunnel, kluczy API, baz SQLite, dokumentów, PDF ani prawdziwych dzienników bez usunięcia danych poufnych. Pliki `*.example` w repozytorium są wzorami pokazującymi poszczególne pola.

## Ręczna instalacja z archiwum tar i starsze wersje {#手動配置-旧版向けの構築手順-tarball-導入}

Przy użyciu APT i `sudo /usr/bin/n624-latex server setup` kreator wykonuje lub opisuje kroki rozpakowania, przygotowania hosta i rejestracji właściciela. Rozwiń poniższe instrukcje, jeśli wdrażasz ręcznie `v1.12.2` albo chcesz sprawdzić granice dostępu lub zmianę uwierzytelniania.

> [!DETAILS] Pobranie, weryfikacja, wdrożenie i rejestracja właściciela w v1.12.2
>
> Do nowej instalacji ręcznej użyj stabilnego wydania [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), archiwum `latex-renderer-server-1.12.2-managed.tar.gz`. Po publikacji znacznik i archiwa są niezmienne. Bezpośrednie wdrożenie z gałęzi deweloperskiej `main` i lokalny `docker build` dla TeX nie należą do obsługiwanych sposobów pracy.
>
> ### Pobranie i weryfikacja v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Dostosuj `asset=` do wartości `version=`. Od wersji v1.8 użyj `latex-renderer-server-$version-managed.tar.gz`. W starszych wersjach pomiń `-managed`.
>
> Przygotuj `curl`, `jq`, `tar`, `sha256sum` i GitHub CLI obsługujące `gh attestation verify`. Node.js i Corepack zostaną zainstalowane na późniejszym etapie przygotowania hosta.
>
> Jako zwykły użytkownik wykonaj poniższe polecenia w tej samej sesji Bash. Sprawdzają SHA-256 z GitHub Releases i podpis pochodzenia z GitHub Actions. Dane pochodzenia z publicznego API trafiają do `gh` bez konta i tokenu GitHub. Jeśli krok zawiedzie, `bundle_root` pozostanie niezdefiniowane. Usuń przyczynę i spróbuj ponownie.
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
> ### Przygotowanie hosta {#ホストを準備}
>
> Zainstaluj `setfacl` do uprawnień magazynu, `bsdtar` do rozpakowywania w ograniczonym aktualizatorze i `unzip` do kontroli ZIP. Zgodnie z oficjalną instrukcją zainstaluj Node.js 26 lub 24 (`/usr/local/bin/node` i `/usr/local/bin/corepack`) i narzędzia Dockera bez uprawnień roota. Dla `cloudflare` zainstaluj także `cloudflared`. Update Manager instaluje i weryfikuje wersję pnpm wskazaną dla użytkownika wdrożeniowego przez Corepack.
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
> Ze zwykłego konta wdrożeniowego zainicjuj host i skonfiguruj Docker bez uprawnień roota dla `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Tworzenie konfiguracji hosta {#ホスト固有設定を作成}
>
> Przy nowej instalacji ręcznej ustaw `RENDERER_OUTPUT_MODE` w `renderer.env`. Wartość domyślna to `auto`. Wymagania trybów i zmianę zarządzanej instalacji opisuje [Pamięć wyników renderowania](/pl/docs/self-hosting/#output-storage).
>
> Utwórz `renderer.env` dla każdego profilu i ustaw `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` i `AUTH_MODE`. Nie ma aliasu takiego jak `ADMIN_ALLOWED_ORIGINS`. Dozwolone źródło operacji przeglądarki musi dokładnie odpowiadać `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profil `cloudflare`.** Zastąp `example.com`, `REPLACE_*`, wszystkie UUID i odbiorcę Access wartościami swojej instalacji. Przy zdalnie zarządzanym Tunnel pomiń lokalny `config.yml` i najpierw potwierdź, że łącznik jest aktywny.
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
> - **Profil `standalone`.** Zainstaluj Nginx, Caddy lub Apache, skopiuj przykład z `deploy/reverse-proxy/` i podaj FQDN i ścieżki certyfikatów. Proxy usuwa przychodzące nagłówki `CF-Access-*` i nadpisuje adres IP klienta. Nie udostępniaj na zewnątrz lokalnych usług na portach 3100–3105.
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
> - **Przy `AUTH_MODE=oidc`.** Zarejestruj `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` w IdP. W `renderer.env` ustaw `OIDC_ISSUER` i `OIDC_CLIENT_ID`, a sekret zapisz w osobnym pliku bez końcowego znaku nowego wiersza. Zalogowanie trwa do wygaśnięcia tokenu ID wydanego przez IdP, najwyżej 8 godzin. Jeśli to za krótko, wydłuż ważność tokenu ID w IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Wdrożenie usług {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - Przy pierwszym uruchomieniu instalator ponownie pobiera i weryfikuje niezmienne opublikowane archiwum, oddziela drzewo sterowania roota od drzewa budowania bez uprawnień roota, buduje `client-dist` i wdraża je w `/opt/latex-renderer/releases/$release_id`. Odrzuca host z istniejącą bazą lub `current`. Po instalacji stosuj zwykłe aktualizacje.
> - Przed wdrożeniem sprawdzane są `renderer.env` (właściciel root, uprawnienia `0640`, brak powtarzających się kluczy), `PUBLIC_ORIGIN`, ustawienia uwierzytelniania oraz właściciel, uprawnienia i długość peppera i sekretów, bez ujawniania ich wartości.
> - Aktualizator znajduje się oddzielnie w `/opt/latex-renderer/updater`, zgodnie z opisem `docs/independent-updater.md` w repozytorium. Tylko grupa podstawowa użytkownika wdrożeniowego może przechodzić przez `/opt/latex-renderer/update-staging`. Każdy etap jest izolowany z uprawnieniami `0700` i czyszczony po zakończeniu lub, po przerwaniu, przy kolejnym starcie po upływie 24 godzin.
>
> ### Granice dostępu publicznego {#公開境界}
>
> - **`cloudflare-access`.** Chroń `/auth/*`, `/app/`, `/admin/` i `/oauth/authorize` tą samą aplikacją Access dla użytkowników i sprawdzaj odbiorcę także na serwerze źródłowym. Przy Cloudflare z OIDC lub hasłami zadbaj, aby Access nie blokował `/auth/*`. Dokumentacja i pliki do pobrania są publiczne. Worker Routes obsługują tylko publiczną część API renderowania. Uporządkuj reguły wejściowe Tunnel od konkretnych tras API i administracji, przez domyślną stronę, po końcowe `http_status:404`.
> - **`standalone`.** Odwrotny serwer proxy TLS rozdziela ruch według ścieżek między lokalne usługi. Do Standalone Gateway na porcie 3105 trafiają tylko małe operacje biletowe w JSON. Przykład Nginx ogranicza liczbę połączeń i częstość żądań logowania hasłem i API biletów. Caddy i Apache bez rozszerzeń nie zapewniają równoważnego limitu na klienta, dlatego należy zastosować go u dostawcy lub na równoważniku obciążenia. Zachowaj prywatność `/internal/*`, bazy i gniazd zarządzania.
>
> ### Pierwszy właściciel {#最初のowner}
>
> Tożsamość zewnętrzną wyznacza `provider + issuer + subject`, a tożsamość przy logowaniu hasłem `login name`. E-mail jest używany wyłącznie do wyświetlenia. System nie łączy kont po zgodności e-maila ani nie tworzy ich automatycznie przy logowaniu. Wykonaj procedurę wybranej metody tylko raz.
>
> **Cloudflare Access lub OIDC**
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
> **Hasło lokalne (przykład z nazwą `owner`)**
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
> ### Późniejsza zmiana AUTH_MODE {#後からauth-modeを変更する場合}
>
> Użyj tej procedury, gdy [kreator serwera](/pl/docs/server-setup/) jest niedostępny.
> Utwórz zaszyfrowaną kopię i zatrzymaj administracyjne API. Za pomocą niezmiennego ID z panelu administracyjnego lub z `users list` (format `user_...`) dodaj nową metodę uwierzytelniania. Nadpisywanie istniejących danych dostępowych jest odrzucane, a bieżące sesje są unieważniane. Następnie zmień `renderer.env` i uruchom ponownie API oraz stronę. Zachowaj starsze dane dostępowe, dopóki nie zweryfikujesz nowego logowania w oknie prywatnym.
>
> Najpierw wykonaj poniższe przygotowania, a potem tylko polecenia docelowej metody.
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
> **Przy przejściu na OIDC lub Cloudflare Access** podaj `oidc` lub `cloudflare-access`.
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
> **Przy przejściu na hasło** wpisz je w polu maskującym.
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
