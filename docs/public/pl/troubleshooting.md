---
slug: troubleshooting
category: Rozwiązywanie problemów i bezpieczeństwo
title: Rozwiązywanie problemów
description: Jak ustalić przyczynę problemów z logowaniem, instalacją, konwersją i pobieraniem.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "eef0d187feb2"
translatedFrom: "ff0af188ed88"
---

## Od czego zacząć {#確認する順序}

1. **Sprawdź [stan usługi](/status/)**, aby ustalić, czy trwa awaria lub przerwa techniczna.
2. **Sprawdź istniejące zadanie.** Jeśli konwersja już się rozpoczęła, otwórz to samo zadanie w **Historia** lub wykonaj `n624-latex jobs get <jobId>` w CLI.
3. **Przejrzyj diagnostykę i dziennik.** W przeglądarce otwórz diagnostykę na stronie wyniku. W CLI sprawdź `.render/errors.json` i szczegółowy dziennik `.render/compile.log`. W przypadku błędu w wygenerowanym pliku popraw plik źródłowy wskazany w diagnostyce.

W menu administracji otwórz [Powiadomienia](/admin/notifications/), aby zobaczyć otwarte problemy i historię. Liczba oznacza nieprzeczytane otwarte powiadomienia. Link w powiadomieniu prowadzi do miejsca, w którym można zbadać problem. Oznaczenie jako przeczytane dla wszystkich nie zamyka problemu.

Tylko właściciele widzą powiadomienia o czcionkach. Chwilowe błędy z ostatnich 24 godzin są oddzielone od potwierdzonych uszkodzeń. Licencje i bezpieczeństwo wymagają przeglądu. Uszkodzenia i zmiany zgodności wymagają pomyślnej ponownej kontroli. Po błędzie automatycznym potrzebna jest udana próba lub świadoma interwencja.

Administratorzy mogą uruchomić `n624-latex admin notifications list` lub wybrać `notifications` w menu `n624-latex admin`. Dodaj `--all`, aby zobaczyć historię. `n624-latex admin notifications get ID` wyświetla szczegóły. `n624-latex admin notifications seen ID --yes` oznacza powiadomienie jako przeczytane dla wszystkich. Zamyka się ono po usunięciu problemu. Tylko właściciele widzą powiadomienia o kopiach zapasowych.

[Wysyłanie powiadomień](/pl/docs/server-setup/#notification-delivery) — Serwer zgłasza wystąpienie i rozwiązanie problemu, podejmując do pięciu prób. Właściciele mogą sprawdzić błędy i długość kolejki, poprawić ustawienia i wysłać test.

## Typowe problemy {#代表的な問題}

### Instalacja i logowanie {#インストール-ログイン}

- **Nie znaleziono `n624-latex`.**
  Otwórz nowy terminal lub okno PowerShell. Jeśli problem się powtarza, sprawdź [PATH w systemie Linux lub macOS](/pl/docs/client/#linux-macos) bądź [instrukcje instalacji w Windows](/pl/docs/windows/#インストール).
- **Nie można zalogować się w aplikacji internetowej.**
  Użyj zarejestrowanego konta i metody wskazanej przez administratora (hasło, OIDC lub Cloudflare Access). Jeśli połączenie z ChatGPT lub Claude utknęło, zobacz [sprawdzanie połączenia Remote MCP](/pl/docs/mcp/#chatgptなどの接続を確認する).
- **CLI zwraca `401` lub `403`.**
  Uruchom `n624-latex auth status` i sprawdź zapisany klucz. Poproś administratora o potwierdzenie, że klucz jest aktywny i ma uprawnienia `render:create` oraz `render:read:own`. W razie potrzeby [zapisz klucz ponownie](/pl/docs/cli/#認証). Przy własnej instalacji sprawdź też [adres serwera (`LATEX_RENDER_BASE_URL`)](/pl/docs/cli/#接続先サーバー).

### Przesyłanie i konwersja {#アップロード-変換}

- **W archiwum ZIP nie znaleziono głównego dokumentu.**
  Domyślnym plikiem wejściowym jest `main.tex` w katalogu głównym. Sprawdź, czy archiwum nie zawiera dodatkowego katalogu nadrzędnego, lub podaj ścieżkę względną dokumentu. Zobacz [Przygotowanie archiwum ZIP](/pl/docs/projects/#構成).
- **Plik został odrzucony ze względu na rozmiar lub rozszerzenie.**
  Usuń zbędne pliki wygenerowane i pliki nieobsługiwane lub skonfiguruj `.latexrenderignore`. Sprawdź [obsługiwane pliki i limity](/pl/docs/projects/#制限).
- **Konwersja czeka w kolejce lub połączenie zostało zerwane.**
  Serwer może nadal przetwarzać zadanie. Zanim utworzysz kolejne, otwórz ponownie tę samą stronę wyniku lub sprawdź ten sam identyfikator zadania.
- **Brakuje pakietów lub czcionek albo upłynął limit czasu.**
  Sprawdź nazwy dostępne w [środowisku renderowania](/app/environment/). Jeśli upłynął limit czasu, przyjrzyj się złożonym makrom, dużym obrazom i rysunkom TikZ w pobliżu miejsca, w którym urwał się dziennik.

### Pobieranie plików {#成果物の取得}

- **Jest PDF, ale brakuje SVG.**
  Jeśli widzisz **Częściowy sukces**, zapisz najpierw PDF i wybierz **Ponów tylko SVG**. Zobacz [Ponawianie wyodrębniania SVG](/pl/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **Podgląd PNG jest nadal przygotowywany.**
  Poczekaj chwilę lub ponownie otwórz tę samą stronę. Gotowy PDF można pobrać od razu.
- **Plik docelowy jest używany lub wyświetla się `OUTPUT_BUSY`.**
  Zamknij przeglądarkę wyświetlającą wynikowy PDF lub poczekaj, aż proces zakończy zapis w katalogu, i ponów pobieranie.
- **Wynik wygasł lub brakuje miejsca.**
  Jeśli wynik wygasł, przekonwertuj ponownie zapisaną rewizję lub pliki lokalne. Jeśli wyczerpiesz swój przydział, usuń zbędne zakończone zadania. Jeśli pełny jest dysk serwera, poinformuj administratora. Możesz też [zaplanować i usunąć zapisane rewizje](/pl/docs/cli/#revision-cleanup), których już nie potrzebujesz.

## Pamięć wyników renderowania na własnym serwerze {#output-storage}

Otwórz **System → Stan** w panelu administracyjnym lub uruchom `n624-latex admin system status --json`. Porównaj **Skonfigurowany tryb wyników** z **Aktywny tryb wyników**, a następnie sprawdź **Ochrona wyników**, oba limity i **Ostatnie sprawdzenie wyników**. Jeśli przyczyna jest znana, znajdziesz ją w polu **Powód trybu zastępczego lub błędu**. Te same informacje pokazują podsumowanie konfiguracji, `sudo n624-latex server config status` oraz `sudo /usr/bin/n624-latex server setup --plan`.

- **Tryb automatyczny pokazuje Monitorowanie.** Renderowanie może trwać dalej. Worker zatrzymuje zadanie po wykryciu przekroczenia limitu, ale do tego czasu użycie może przekroczyć limit. Sprawdź, czy host ma dostępne urządzenia loop albo istniejący system plików ext4 lub XFS z egzekwowanymi limitami projektów. Niektóre kontenery LXC nie mają żadnej z tych możliwości. Pozostaw Docker w trybie rootless i użyj trybu, który host może zweryfikować.
- **Tryb wybrany jawnie pokazuje Niedostępne lub ostatnie sprawdzenie się nie powiodło.** Przeczytaj przyczynę oraz dzienniki usługi wyników i workera. W przypadku przygotowanej pamięci sprawdź, czy jest zamontowana i zapisywalna oraz czy worker i przypisany UID kontenera mają dostęp do obszaru roboczego. Napraw wybrany tryb lub wybierz inny w konfiguracji serwera. Worker sam nie zmienia trybu wybranego jawnie.
- **ZFS, Btrfs lub pamięć zewnętrzna pokazuje Częściowa albo Tylko monitorowanie.** Sprawdź podane limity współdzielone i to, czy są egzekwowane dla ustawionej ilości wyników. Zbyt duży przydział, asynchroniczne rozliczanie projektów w ZFS lub dane o limitach ukryte przez host kontenera mogą sprawić, że podczas zapisu pozostanie tylko bieżące monitorowanie.
- **tmpfs ostrzega o pamięci lub duży dokument się nie udaje.** Kontrola wstępna dodaje przydział wyników tmpfs do limitu pamięci TeX i do progu uruchomienia, a potem porównuje obie wartości z limitem pamięci hosta. Po wybraniu **Automatyczny (zalecany)** wyniki nie trafiają do tmpfs.

Po spełnieniu wymagań hosta uruchom te polecenia jako root. Skrypt pomocniczy zatrzymuje gniazdo aktywacji przed workerem, a potem zależnie od ustawionego trybu uruchamia workera lub jego gniazdo.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Ponownie sprawdź aktywny tryb i wynik. Zmianę trybu i wymagania opisuje [Pamięć wyników renderowania](/pl/docs/self-hosting/#output-storage).

## Usługa uruchamia się ponownie z powodu limitu pamięci {#service-memory-limits}

Uruchom `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` i przeczytaj dziennik usługi poleceniem `journalctl -u UNIT`. Publiczna brama MCP zapisuje do własnej przestrzeni nazw dziennika, więc dodaj dla niej `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Jądro zakończyło proces jednostki. Może to spowodować brak pamięci na całym hoście, nawet gdy jednostka jest poniżej `MemoryMax`.
- **Dziennik zawiera `Reached heap limit` lub `JavaScript heap out of memory`.** Node.js wyczerpał stertę JavaScript ograniczoną przez `MemoryHigh`. Proces zatrzymuje się sam, dlatego `Result` pokazuje `core-dump` lub `signal` zamiast `oom-kill`.
- **Usługa zwalnia, ale się nie restartuje.** Użycie pamięci utrzymuje się powyżej `MemoryHigh`, a jądro odzyskuje od niej pamięć.

Po zakończeniu z braku pamięci porównaj zmiany w `/sys/fs/cgroup/system.slice/<unit>/memory.events` z dziennikiem jądra (`journalctl -k`) z chwili ponownego uruchomienia. Licznik `oom_kill` obejmuje oba rodzaje braku pamięci. Wzrost `max` oznacza nacisk na twardy limit jednostki. Po ponownym utworzeniu cgroup liczniki mogą zostać wyzerowane.

- Jeśli dziennik zawiera `Memory cgroup out of memory`, sprawdź, czy ograniczoną cgroup jest sama jednostka. Zwiększ `MemoryHigh` i `MemoryMax` plikiem drop-in tylko wtedy, gdy przekroczyła własny limit, a host ma wolną pamięć RAM.
- Jeśli zawiera globalne `Out of memory`, zmniejsz obciążenie lub dodaj RAM. Zwiększenie limitu jednostki nie pomoże.

W przypadku publicznej bramy MCP i agenta sprawdź też, czy zwiększono `GATEWAY_MAX_*` lub `RENDERER_RELAY_MAX_*`. Zobacz [Limity pamięci usług](/pl/docs/self-hosting/#service-memory-limits).

## Zadania czekają na zasoby serwera {#resource-wait}

Zadanie czekające na zasoby serwera pozostaje w kolejce i zaczyna się automatycznie po spełnieniu warunków. Samo oczekiwanie nie powoduje błędu. Jeśli zadanie nie jest już potrzebne, możesz je anulować.

Gdy Worker jest bezczynny i żadne zadanie nie czeka, starszy wynik pomiaru jest normalny. Przed następną konwersją zasoby zostaną ponownie zmierzone.

Administratorzy znajdą niespełnione warunki, wartości zmierzone i wymagane oraz czas pomiaru w pozycji **Warunek rozpoczęcia** na [stronie System](/admin/system/) lub w `rendering.admission` w wyniku `n624-latex admin system status --json`. Stan hosta sprawdzisz tymi poleceniami.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Mało wolnej pamięci RAM.** Zatrzymaj niepotrzebne usługi lub dodaj pamięć RAM. Jeśli wymagana wolna pamięć RAM przekracza pamięć RAM hosta, żadne zadanie się nie rozpocznie. Pojawia się wtedy ostrzeżenie i trzeba sprawdzić ustawienie.
- **Presja jest wysoka.** Za pomocą `vmstat 5` sprawdź kopie zapasowe, duże operacje kopiowania i użycie swapu. Znajdź przyczynę, zanim podniesiesz limit.
- **Pomiar się nie udaje.** Jeśli nie można odczytać PSI, zadania czekają do 30 sekund, a potem zaczynają się bez tej kontroli. Strona pokazuje **Brak pomiaru**.

## Uzyskiwanie pomocy {#問い合わせ}

- **Administrator serwera.** Podaj godzinę zdarzenia, operację, która się zatrzymała, kod błędu oraz identyfikator zadania (`job_...`), jeśli go masz.
- **Zgłoś błąd lub zaproponuj ulepszenie** w [publicznym rejestrze zgłoszeń](https://github.com/n624-dev/latex-renderer/issues). Opisz wykonywaną czynność, kroki i warunki potrzebne do odtworzenia problemu oraz kod błędu, jeśli się pojawił. Usuń poufne informacje.
- **Prywatną pomoc dotyczącą oficjalnej wtyczki ChatGPT** uzyskasz pod adresem [contact@n624.jp](mailto:contact@n624.jp). Pisz tam również w sprawach prywatności i usunięcia danych połączenia. W pierwszej wiadomości opisz operację i podaj kod błędu, jeśli go masz.

Nie umieszczaj kluczy API, plików cookie, oryginalnych dokumentów, plików PDF ani pełnych, nieedytowanych dzienników w publicznych zgłoszeniach ani w pierwszym e-mailu.
