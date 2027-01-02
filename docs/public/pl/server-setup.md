---
slug: server-setup
category: Własny serwer
title: Kreator konfiguracji serwera
description: Skonfiguruj uwierzytelnianie, HTTPS i limity wykonania na przygotowanym serwerze w przeglądarce lub terminalu.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "b56e13b9c117"
translatedFrom: "8d2377fb6e50"
---

## Wybór procedury {#どの手順を使うか}

Przy pierwszej instalacji [przygotuj serwer](/pl/docs/self-hosting/#準備するもの) i otwórz kreator w **przeglądarce**. W działającej instalacji ten sam kreator pozwala zmienić sposób logowania i limity wykonania.

- Uruchom `sudo /usr/bin/n624-latex server setup --plan` na serwerze, aby sprawdzić wymagane pakiety i wolne miejsce. Uzupełnij zgłoszone braki i powtórz sprawdzanie.
- Pierwsza konfiguracja ma pięć etapów. Po instalacji sprawdź stan w podsumowaniu i stosuj po jednej grupie ustawień. Opcja `--ingress` otwiera bezpośrednio ustawienia sieci i HTTPS. Automatyczne kontrole nie przedłużają sesji. Kończy się ona po 10 minutach bezczynności lub po 30 minutach od rozpoczęcia.
- Jeśli na minimalnym hoście Docker zgłosi brak modułów jądra, wykonaj podane instrukcje i spróbuj ponownie. Na przykład jeśli brakuje `nf_tables`, administrator powinien uruchomić `sudo modprobe nf_tables`.

## Uruchomienie w przeglądarce {#ブラウザで開く}

Połącz się przez SSH na konto wdrożeniowe bez uprawnień roota i wykonaj poniższe polecenie. **Pozostaw terminal otwarty do zakończenia konfiguracji.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Przy pierwszej instalacji przejrzyj zadania przygotowawcze i wpisz `PREPARE`, aby kontynuować. Poczekaj na pobranie podpisanej wersji, przygotowanie usług oraz utworzenie i zweryfikowanie pierwszego środowiska TeX.
2. Odczytaj z terminala jednorazowy adres URL. Jest ważny przez **5 minut**.
3. Otwórz go na serwerze lub użyj **przekierowania portu SSH**, aby połączyć się z tym samym portem z własnego komputera. Jeśli wyświetlany port to `41234`, wykonaj poniższe polecenie w drugim lokalnym terminalu i otwórz w przeglądarce adres podany przez kreator.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Nie udostępniaj adresu kreatora i nie wystawiaj jego portu w Internecie ani przez odwrotny serwer proxy.

## Sprawdzenie i zastosowanie konfiguracji {#プレビューから適用まで}

1. **Wybierz metodę dostępu i logowania.** Przy pierwszej instalacji skonfiguruj HTTPS i konto pierwszego właściciela. Hasła i sekrety klienta OIDC wpisz w pola maskujące treść.
2. **Sprawdź podgląd.** Zweryfikuj publiczny URL i sposób dostępu. Jeśli zmieniasz metodę, przygotuj tożsamość właściciela dla nowej metody, póki możesz się jeszcze zalogować.
3. **Zastosuj zmiany.** Poczekaj na uruchomienie lub ponowne uruchomienie usług.
4. **Zaloguj się i utwórz PDF.** W osobnym oknie przeglądarki [sprawdź instalację](/pl/docs/self-hosting/#導入完了の確認).

Jeśli przy pierwszej instalacji włączasz hasła i OIDC, najpierw zarejestruj właściciela z hasłem, a następnie dodaj do jego konta wartości OIDC `issuer` i `subject`. W limitach wykonania próg uruchomienia oznacza ilość wolnej pamięci RAM wymaganą do rozpoczęcia zadania, a limit działania oznacza ilość RAM dostępną dla kontenera.

Domyślnie włączone dla Access i wyłączone dla OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Zatwierdzenie wiąże tylko zweryfikowaną tożsamość. Prośba wymaga tego samego pochodzenia i nie tworzy sesji.

Jeśli kreator ostrzega, że nie udało się zapisać wpisu w dzienniku audytu, sprawdź wynik operacji. Błąd zapisu nie cofa wprowadzonych zmian.

Na działającym serwerze autonomicznym otwórz **Aktualizuj konfigurację HTTPS zarządzaną przez kreator** w przeglądzie w przeglądarce lub w menu terminala. Po potwierdzeniu zarządzania konfiguracją dedykowanego Nginx możesz wyłączyć i ponownie włączyć aktualizacje. Starszy plik bez wpisu wymaga pełnej zgodności i jednorazowego potwierdzenia administratora. Jeśli zarządzasz nim samodzielnie, nie potwierdzaj. Wybór dotyczy przyszłych aktualizacji. Aktywna konfiguracja Nginx pozostaje bez zmian.

[Admin Web](/admin/system/) — **Zarządzanie konfiguracją HTTPS**

`n624-latex admin system status --json` pokazuje stan zarządzania HTTPS. Jeśli usługa aktualizacji nie może potwierdzić bieżącego stanu, pojawia się `unavailable`. Sam stan `managed` nie zezwala na automatyczne aktualizacje. Nadal zarządzaj własnym serwerem proxy oddzielnie.

- Sprawdź zasady na serwerze — `sudo n624-latex server config ingress-policy status --format text`
- Sprawdź po przerwaniu konfiguracji — `sudo n624-latex server config status`
- Tylko gdy trzeba odzyskać konfigurację — `sudo n624-latex server config recover`

Jeśli ponowne wczytanie oczekuje lub zapisy są sprzeczne, przerwij pracę i zachowaj zapisy do lokalnej weryfikacji.

## Sprawdzenie przerwanej zmiany {#中断した変更を確認する}

- Jeśli po rozpoczęciu stosowania zmian połączenie zostanie zerwane, najpierw sprawdź wynik tej samej operacji.
- Jeśli zakończył się proces kreatora, uruchom go ponownie dla tego samego celu i wybierz **Recover** w przeglądarce lub **`RECOVER`** w terminalu. Jeśli rejestracja właściciela już nastąpiła, kreator wykorzysta istniejący wpis i przejdzie do potwierdzenia. Odzyskiwanie konfiguracji nie przywraca starszej kopii bazy danych.
- Pliki odzyskiwania mogą zawierać sekrety TLS lub OIDC. Nie edytuj ich ręcznie. Zgłaszając problem, podaj tylko wyświetlony kod błędu i etap.

## Uruchomienie w terminalu {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Otwórz kategorię i wybierz ustawienia, które chcesz zmienić. Naciśnij Enter, aby zachować wartość. Wróć do menu, aby przejrzeć zmiany. Automatyczny HTTPS w sieci LAN znajdziesz w kategorii sieci i HTTPS.

Przy pierwszej konfiguracji zobaczysz wymagania i wolne miejsce. Możesz zarejestrować agenta lub pominąć ten krok. Na zainstalowanym serwerze sprawdź gotowość i odzyskiwanie po aktualizacji, zarządzaj agentem lub wybierz odzyskiwanie lokalne. Sprawdź cel przed wpisaniem `APPLY`. Unieważnienie wszystkich kluczy zewnętrznych wyłącza też klucze renderowania. Aby zobaczyć powody i wyniki, wybierz `tex` → `history` w `n624-latex admin`.

W terminalu możesz pominąć `--approval` przy `config apply`, zmianach przekaźnika HTTPS oraz wymianie lub usuwaniu kluczy biletów. Sprawdź plan i wpisz `y`, aby go zastosować. Przy `restore apply` wpisz dokładną nazwę kopii.

Po przerwaniu przywracania wybierz `RECOVER` w menu przywracania i wpisz `RECOVER`, aby potwierdzić, nawet jeśli lista się nie ładuje.

### Konfiguracja nieinteraktywna {#non-interactive-server-settings}

Użyj poleceń do pierwszej instalacji z własnym HTTPS lub Cloudflare oraz do zmiany logowania, publikacji, limitów i działania po okresie bezczynności. Sprawdź schemat, różnice i skutki. Zapisz zwrócony identyfikator w `approval` i powtórz tę samą zmianę.

Podczas [pierwszej konfiguracji](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`) pomiń `--reason`. Ten przykład zmienia limit kolejki na istniejącym serwerze.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Domyślny format to JSON. Użyj `--format text`, aby wyświetlić tabele. Kody wyjścia to 0 przy powodzeniu, 2 przy nieprawidłowych danych lub zatwierdzeniu, 3 przy braku uwierzytelnienia lub uprawnień, 4 przy błędzie i 5, gdy potrzebne jest odzyskiwanie. Po przerwaniu sprawdź `server config status` i w razie potrzeby użyj `server config recover`. Przed zmianą metody przygotuj właściciela przez `server auth prepare-owner`. Sekrety podawaj przez standardowe wejście lub prywatne pliki. [Pierwsza instalacja, dane poufne i format JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interaktywne przywracanie logowania {#interactive-auth-recovery}

Sprawdź stan OIDC poleceniem `server auth oidc status`. W terminalu użyj `server auth oidc confirm --owner-id ID`, aby potwierdzić nowe logowanie właściciela, lub `server auth oidc discard`, aby usunąć poprzednią kopię lokalną. W razie wycieku natychmiast unieważnij sekret u dostawcy. Usuń zachowaną kopię lokalną.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Użyj prywatnego terminala root bez nagrywania. Dla OIDC najpierw wyłącz rejestrowanie treści żądań, parametrów zapytań, nagłówków i odpowiedzi na serwerach brzegowych. Wpisz `POLICY`, aby przywrócić poprzednie zasady logowania, lub `RETAINED`, aby przywrócić potwierdzony poprzedni sekret OIDC. Wpisywane znaki są ukryte. `Ctrl+C` anuluje operację przed zatwierdzeniem.

**OIDC**  W oknie prywatnym otwórz `/login/recovery/` w zaufanej witrynie publicznej. Sprawdź host i port HTTPS przed wpisaniem kodu jednorazowego. Przed logowaniem sprawdź adres dostawcy.

### Zmiana limitu kolejki na działającym serwerze {#稼働中のキュー上限を変更する}

`system config` pokazuje dla każdego ustawienia wartość obowiązującą, źródło, wartość domyślną hosta, jednostkę i dozwolony zakres. Aby na przykład ograniczyć wszystkie niezakończone zadania, oczekujące i uruchomione, do 50, wykonaj te polecenia.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

To polecenie usuwa zmianę i przywraca wartość domyślną hosta.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Ustawienia](/admin/settings/) → **Maksymalna długość kolejki** → **Edytuj**. Aby usunąć zmianę, wybierz **Przywróć wartość domyślną hosta**, podaj powód i potwierdź. Ustawienie i usunięcie zmiany wymaga prawa zapisu w Admin API. Tylko właściciel może zwiększyć limit.

W panelu administracyjnym w menu użytkownika wybierz **Wykorzystanie i limity**. Zobaczysz zajęte miejsce, niezakończone zadania, limity i ich źródło. Tylko właściciel może podnieść limit, również przez przywrócenie ustawień. Obniżenie limitu zachowuje pliki i przyjęte zadania. Własne limity można sprawdzić w widoku pamięci lub poleceniem `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Warunki rozpoczęcia renderowania {#start-conditions}

Przed rozpoczęciem Worker sprawdza wolną pamięć RAM, presję pamięci, presję we/wy dysku i wolne miejsce w pamięci masowej. Dopóki któryś warunek nie jest spełniony, nowe zadania pozostają w kolejce. Zaczynają się automatycznie po spełnieniu wszystkich warunków. Trwające zadania są kontynuowane. Te kontrole nie rezerwują pamięci ani nie zmieniają limitu pamięci trwającego renderowania.

Presja (PSI w systemie Linux) to część ostatnich 10 sekund, w której wszystkie aktywne procesy stały, czekając na pamięć lub we/wy dysku. Domyślne limity to 10% dla pamięci i 50% dla we/wy dysku. Podaj wartość procentową większą od 0 i nie większą niż 100 albo `off`, aby pominąć daną kontrolę. Kontrola wolnej pamięci RAM nadal obowiązuje.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Klucz dla presji pamięci to `renderer_memory_psi_limit_percent`. Przy wysokim limicie lub wartości `off` praca może się rozpocząć, gdy hostowi brakuje pamięci albo jego pamięć masowa jest przeciążona. Renderowanie może wtedy spowolnić inne usługi lub wyczerpać pamięć. Tylko Owner może podnieść limit lub wyłączyć kontrolę. Na hostach bez PSI te kontrole są pomijane.

Zaplanowane kopie zapasowe, zaplanowane aktualizacje TeX, automatyczne czyszczenie obrazów i dodatkowe czyszczenie wygasłych plików również sprawdzają to obciążenie przed rozpoczęciem. Kopia zapasowa i praca na obrazach nie rozpoczynają się też jednocześnie. Zaplanowana kopia zapasowa czeka do 30 minut. Aktualizacje TeX i czyszczenie obrazów czekają do 24 godzin. Potem rozpoczynają się nawet pod obciążeniem, ale aktualizacja TeX zgłasza błąd, jeśli nadal brakuje wolnego miejsca. Dodatkowe czyszczenie plików przejmuje czyszczenie cogodzinne, które zawsze się odbywa. Aktualizacje zabezpieczeń, odzyskiwanie, aktualizacje aplikacji i zadania uruchomione ręcznie nie czekają. [Strona System](/admin/system/) pokazuje oczekujące zadania i przyczyny.

### Stany działania i metryki {#operating-states}

Panel **Stany działania** na stronie System w administracji oraz `health` w `n624-latex admin system status --json` pokazują oddzielnie usługi, Workera, Dockera, przyjmowanie nowych zadań i rozpoczynanie renderowania.

- Gotowość to normalne zatrzymanie. Następne żądanie lub zadanie uruchamia usługę.
- Gdy na hoście brakuje zasobów, renderowanie czeka i rozpoczyna się samo, gdy zasoby znów wystarczają. To nie jest awaria i żadnej usługi nie trzeba uruchamiać ponownie.
- **Nie sprawdzono** oznacza brak aktualnych informacji. Docker jest sprawdzany tylko wtedy, gdy używa go Worker.

Serwer może też udostępniać metryki Prometheus systemowi monitorowania. Domyślnie są wyłączone. Po włączeniu mogą je odczytać tylko administratorzy tego hosta przez lokalne gniazdo. Nie są dostępne w witrynie ani przez API. Serwer nie przechowuje historii i niczego nie wysyła na zewnątrz. Zastosowanie ustawienia uruchamia ponownie Workera.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Znaczenie wartości, przykład dla node exportera Prometheus i ograniczenia opisuje strona [stany działania i metryki (w języku angielskim)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md).

### Buduj za pomocą Image Manager {#runtime-builder}

Domyślnie wyłączone. Przed włączeniem przygotuj środowisko budowania. Aktywny Runtime pozostaje w użyciu. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Zachowaj starsze obrazy do renderowania podglądów {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Wyłącz, aby oszczędzić miejsce. Gdy brakuje oryginalnego obrazu, nowe podglądy korzystają z bieżącego obrazu i mogą wyglądać inaczej. Zapisane pliki PDF i istniejące podglądy pozostają bez zmian.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Ograniczanie nowych zadań podczas długiego braku zasobów {#shortage-limit}

Domyślnie serwer przyjmuje zadania także przy braku zasobów i pozostawia je w oczekiwaniu. Może też przestać przyjmować nowe zadania, gdy przez określoną liczbę kolejnych minut żadne zadanie nie mogło się rozpocząć. Podaj od 5 do 1440 minut. Wartość domyślna `0` wyłącza ograniczenie.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Gdy ograniczenie jest aktywne, nowe zadania, nowe podglądy wersji roboczych i ponowienia zwracają `503 RESOURCE_SHORTAGE`. Przyjęte zadania nadal czekają, a zadania można wciąż sprawdzać i anulować oraz pobierać ich wyniki. Ograniczenie kończy się, gdy pomiar wykaże, że praca może się rozpocząć, gdy nie można odczytać zasobów albo gdy przez dwie minuty nie było pomiaru. Uaktywnia się ponownie dopiero po upływie całego czasu od nowa. Tryby konserwacji są niezależne i ograniczenie nigdy ich nie zmienia.

[Strona System](/admin/system/) pokazuje, czy ograniczenie jest aktywne. Tylko właściciel może ustawić dłuższy czas lub wyłączyć ograniczenie. Podane wyżej 30 minut to przykład, a nie zalecenie oparte na pomiarach. Obserwuj **Czas oczekiwania** na tej stronie i wybierz czas dłuższy niż typowe okresy braku zasobów na Twoim hoście.

### Przechowywanie wyników i wejść {#render-retention-controls}

**Zastosuj okres przechowywania do istniejących danych** — `POST /system/retention`, `admin:jobs:write`

- **Dane do zmiany** — Wyniki (`outputs`) / Pliki wejściowe (`sources`)
- **Zakres** — Jeden użytkownik (`--user <user-id>`) / Wszyscy użytkownicy

W panelu administracyjnym możesz pominąć stronę bez wprowadzania zmian. Skrócone zostaną tylko terminy uwzględnione w liczniku na tej stronie. Jeśli dane się zmienią, sprawdź tę samą stronę ponownie i zatwierdź nowy plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Ustaw godziny i zgodę na długie przechowywanie w limitach użytkownika. Tylko właściciel może wydłużyć okres historii, także przy resetowaniu.

- Następne czyszczenie — Przechowywanie historii danych wejściowych (`source_history_retention_days`), Przechowywanie dziennika audytu (`audit_log_retention_days`).
- Nowe projekty (`project_output_mode`) — Czasowo `timed`, Tylko wersja końcowa `final`, Wybrane konwersje `individual`, Ostatnia udana konwersja `latest`, Wszystkie udane konwersje `all`
- Zezwól na bezterminowe przechowywanie wyników konwersji (`allow_project_artifact_pinning`) — Tak `allow`, Nie `deny`

Jeśli serwer lub konto nie pozwala na bezterminowe przechowywanie, wyniki nowych projektów wygasają niezależnie od ustawień domyślnych.

Użyj `--user`, aby ustawić limit użytkownika w granicach limitu serwera. Ustawienie `allow_project_artifact_pinning` na `deny` blokuje nowe zapisy długoterminowe. Dotychczasowe pozostają. Tylko właściciel może znieść blokadę.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

W [sekcji Ustawienia panelu administracyjnego](/admin/settings/) sprawdź bieżące ustawienia i wpływ zmian. W terminalu użyj `n624-latex admin system config preview <key> [value]`. Ustaw osobne okresy dla jednorazowych wyników, wyników projektów i jednorazowych wejść. Nowe zadania zapisują je przy przyjęciu. Ustawienia są też zapisywane przy przyjęciu podglądu szkicu. Dotyczy nowo przyjętych zadań. Przy czyszczeniu starszych pozycji bez zapisanej wartości obowiązuje wartość domyślna hosta. Zobacz [przechowywanie i ochronę trwających pobrań](/pl/docs/api/#render-retention).

### Starsze wersje i instalacje ręczne {#旧版-手動配置の場合}

> [!DETAILS] Bezpośrednie uruchamianie server-setup.mjs
>
> Jeśli serwer został przygotowany bez APT, z osobnym użytkownikiem, Node.js i Dockerem bez uprawnień roota, a zweryfikowane wydanie znajduje się w `/opt/latex-renderer/current`, uruchom bezpośrednio `server-setup.mjs`. Aby przygotować nowy host, zobacz [instrukcję ręcznej instalacji](/pl/docs/self-hosting/#現在の提供状況).
>
> | Zadanie                                           | Argument startowy | Warunki                                                                                     |
> | ------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------- |
> | Zmiana istniejącego uwierzytelniania lub limitów  | `--existing`      | Zarejestrowany właściciel i działające usługi                                               |
> | Konfiguracja i rejestracja pierwszego właściciela | `--initial`       | Przygotowana dystrybucja i środowisko, bez działającej konfiguracji i wcześniejszej bazy    |
> | Zmiana zarządzanego dedykowanego HTTPS            | `--ingress`       | Dedykowany HTTPS w trybie standalone. Migracja ze współdzielonego Nginx to osobna operacja. |
>
> - **Interfejs terminalowy**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Interfejs przeglądarkowy**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Zobacz [Specyfikacja danych wejściowych i odzyskiwania kreatora](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Klucze podpisywania biletów {#ticket-keys}

Zmień klucz w konfiguracji serwera. `server setup --web` / `server setup --cui`. Ponowne uruchomienie API zajmie kilka minut. Trwające renderowanie będzie kontynuowane. Zwykle stary klucz można usunąć po 35 minutach. W razie wycieku właściciel musi natychmiast unieważnić klucz w sekcji Administracja → System. Otwarte bilety z tym podpisem stracą ważność.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Oczekujące odzyskiwanie — `sudo n624-latex server config recover`

## Ustawienia i wymagania dotyczące czcionek {#font-status}

Na zainstalowanym serwerze opcja **Ustawienia i wymagania dotyczące czcionek** w menu terminala wyjaśnia, jak sprawdzić aktualizacje.

**Zaloguj się jako administrator → [Czcionki](/admin/fonts/) → Pobieranie czcionek z zewnątrz**

Pobieranie i dostęp dla zwykłych użytkowników są domyślnie wyłączone także na istniejących serwerach. Początkowo wybrana jest tylko usługa Google Fonts. Zapisanie ustawień nie uruchamia pobierania ani automatycznych aktualizacji. Pliki można dodawać nawet przy wyłączonym pobieraniu.

Wybierz źródła, zezwól na pobieranie i zapisz ustawienia. Dostęp dla zwykłych użytkowników włącz osobno.

Administrator zezwala na pobieranie ze źródła. Właściciel włącza cel i zwykłe cotygodniowe aktualizacje. Kontrole bezpieczeństwa są automatyczne. Przypięte wersje i wstrzymanie po przywróceniu pozostają w mocy.

Starsze wersje pozostają chronione, dopóki nie minie 30 dni bez odwołań. Serwer sprawdza, czy zakończono tworzenie, kontrolę i publikację archiwum oraz czy proces tworzenia kopii zakończył odczyt czcionek. To samo archiwum musi pomyślnie przejść weryfikację w bieżącej generacji.

Usuwanie nie czeka na zakończenie wysyłania. Nadal otrzymasz powiadomienie o błędzie wysyłania.

Aby sprawdzić własne cele aktualizacji i ich historię, wykonaj to polecenie. Użyj własnego klucza administratora z uprawnieniem do odczytu informacji o systemie `admin:system:read`. Stała wartość usuwania starych wersji nie wskazuje, czy usuwanie jest aktywne.

`n624-latex admin system font-updates --format text`

## Wysyłanie powiadomień {#notification-delivery}

Wysyłanie jest domyślnie wyłączone. Po instalacji właściciel serwera może w przeglądarce lub terminalu wybrać zdarzenia dla każdego celu, zapisać ustawienia i wysłać test. Użyj HTTPS z kluczem HMAC o długości co najmniej 32 znaków lub SMTP. Dla SMTP wybierz TLS od początku połączenia (zwykle port 465) lub STARTTLS (zwykle port 587).

Wybierz każde zdarzenie dotyczące czcionek osobno. Nazwy prywatnych czcionek, plików, dokumentów i projektów są pomijane.

Wybierz zdarzenia. Pozostaw wszystkie pola celu puste, aby go zachować. Zmiana lub wyłączenie celu usuwa oczekujące wiadomości. Jeśli zachowasz cel, usunięte zostaną tylko oczekujące wiadomości dotyczące odznaczonych zdarzeń.

Test trafia do zapisanego celu. Najpierw zastosuj zmiany kanału. Przed potwierdzeniem sprawdź identyfikator. Zmienia się po zastąpieniu celu i nie ujawnia adresu.

Test w kolejce oznacza, że serwer go przyjął. Sprawdź odbiór u adresata. Jeśli przyjęcie testu jest niepewne, przed ponowną próbą sprawdź stan dostarczenia w powiadomieniach panelu administracyjnego.

Jeśli podczas sprawdzania zmieni się zapisany cel lub wybór zdarzeń dla tego kanału, kreator anuluje zapis, wyłączenie lub test. Otwórz ponownie ustawienia wysyłania powiadomień i sprawdź aktualne wartości.

Serwer zgłasza wystąpienie i rozwiązanie problemu, podejmując do pięciu prób. Właściciele mogą sprawdzić błędy i długość kolejki, poprawić ustawienia i wysłać test.

**Webhook (JSON)**

| Pole | Znaczenie |
| --- | --- |
| `id` | ID zdarzenia |
| `kind` | Typ powiadomienia |
| `state` | Stan |
| `severity` | Waga |
| `time` | Czas zdarzenia |
| `text` | Treść |
| `link` | Link do powiadomień |
| `backupFailure` | [Przyczyna błędu (opcjonalnie)](/pl/docs/backups/). Przykład — `data_growth` (Podczas tworzenia kopii zapasowej przybyło danych) |
| `nextBackupAt` | Następna automatyczna kopia (UTC, opcjonalnie) |

Dwa ostatnie pola mogą wystąpić tylko dla `backup_failed` w stanie `opened`.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
