---
slug: updates
category: Własny serwer
title: Aktualizacja serwera i powrót do poprzedniej wersji
description: Jak zastosować wydanie stabilne, sprawdzić wynik i wybrać metodę odzyskiwania po awarii.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "f07bf5dacb8c"
translatedFrom: "ca25b516d907"
---

## Zmiany uprawnień od v1.12.2 Stable {#permission-changes}

Dwa opcjonalne uprawnienia dotyczą wyłącznie pobierania i rejestrowania własnych prywatnych czcionek. Nie obejmują czcionek udostępnionych ani cudzych. Domyślnie są wyłączone. Aktualizacja, ponowne połączenie ani wymiana klucza nie dodają ich automatycznie do dotychczasowych zgód, starszych uprawnień `mcp` ani kluczy.

- W przypadku Remote MCP i publicznego MCP połącz się ponownie, zaznacz **Zezwól na pobieranie i rejestrowanie osobistych czcionek** (`mcp:fonts:prepare`) na stronie zgody w Rendererze, zatwierdź i odśwież listę narzędzi.
- `render:fonts:prepare` — Local MCP będzie pobierać i rejestrować tylko prywatne czcionki właściciela klucza. Bez tego uprawnienia narzędzie nie pojawi się na liście. Dopóki narzędzie nie będzie dostępne, to uprawnienie nie pojawi się w formularzu wydawania kluczy w panelu administracyjnym. Wymagane są też `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Zmiana klucza, aktualizacja ani ponowne połączenie nie dodają uprawnienia do istniejących kluczy.

Bez tego uprawnienia narzędzie pozostanie ukryte nawet po publikacji. Zapisywany jest tylko wybór.

Administratorzy mogą zapisać wszystkie ustawienia czcionek zewnętrznych jednym żądaniem do API administracyjnego. Pobieranie i dostęp dla zwykłych użytkowników są domyślnie wyłączone także na istniejących serwerach. Początkowo wybrana jest tylko usługa Google Fonts. Zapisanie ustawień nie uruchamia pobierania ani automatycznych aktualizacji.

Aby administratorzy serwera widzieli termin następnej automatycznej kopii zapasowej, tylko `backup request` otrzymuje prawo odczytu czterech właściwości zegara `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`). Nie może zmieniać zegarów, sprawdzać innych zegarów ani wyświetlać listy zadań. Przy starszych zasadach termin może być niedostępny.

Po uruchomieniu `latex-renderer-ingress-completion.service` sprawdza przywrócenie HTTPS. Jedynym wyjątkiem dla zapisu jest `/etc/latex-renderer/installation-transaction`. Użytkownicy nie zyskują uprawnień.

## Przed aktualizacją {#更新する前に}

W [panelu administracyjnym](/admin/fonts/) wybierz źródła i sprawdź wspólne czcionki oraz wynik ostatniej aktualizacji. Zużycie miejsca znajdziesz w sekcji [Czcionki](/app/fonts/).

Aby wyłączyć lub usunąć udostępnioną czcionkę, otwórz menu na końcu wiersza. Rozwiń nazwę czcionki, aby sprawdzić, dlaczego automatyczne aktualizacje są wyłączone. Czcionki dodane ręcznie nie są aktualizowane automatycznie.

Pliki można dodawać nawet przy wyłączonym pobieraniu. Użycie miejsca na koncie obejmuje aktywne rezerwacje. Pozostały limit nie gwarantuje wolnego miejsca na dysku.

Administrator zezwala na pobieranie ze źródła. Właściciel włącza cel i zwykłe cotygodniowe aktualizacje. Kontrole bezpieczeństwa są automatyczne. Przypięte wersje i wstrzymanie po przywróceniu pozostają w mocy.

Jeśli aktualizację anulowano z powodu zmiany miejsca zapisu, historia operacji zawiera tę informację.

Udana aktualizacja pozostaje w historii. Po usunięciu wersji w historii pojawia się informacja, że nie można do niej wrócić.

Starsze wersje pozostają chronione, dopóki nie minie 30 dni bez odwołań. Serwer sprawdza, czy zakończono tworzenie, kontrolę i publikację archiwum oraz czy proces tworzenia kopii zakończył odczyt czcionek. To samo archiwum musi pomyślnie przejść weryfikację w bieżącej generacji.

Usuwanie nie czeka na zakończenie wysyłania. Nadal otrzymasz powiadomienie o błędzie wysyłania.

Nawet przy skróconej historii dla każdego celu może być widoczny ostatni zapisany powód odroczenia i czas kontroli. Bieżący stan kopii zapasowej pozostaje nieznany. Brak wpisu nie potwierdza odroczenia ani bezpieczeństwa usuwania.

Polecenie pokazuje do 10 celów i 10 ostatnich operacji dla każdego z nich. Stała wartość usuwania starych wersji nie wskazuje, czy usuwanie jest aktywne.

`n624-latex admin system font-updates --format text`

Wybierz własny istniejący cel. Przykład włącza cel i zwykłe cotygodniowe aktualizacje, a wyłącza aktualizacje zabezpieczeń. Wszystkie trzy opcje są domyślnie wyłączone. Zastąp identyfikator, rewizję i powód. W razie konfliktu sprawdź ponownie. Zapis nie uruchamia aktualizacji. Automatycznie mogą się uruchamiać tylko zwykłe aktualizacje cotygodniowe. Do zapisania ustawień potrzebujesz `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Co chcesz zmienić | Gdzie to zrobić |
| --- | --- |
| Aplikacja serwera | **Administracja → Aktualizacje oprogramowania** |
| Wersja TeX Live lub języki | **Administracja → Środowisko TeX**. Zobacz [Zmiana środowiska TeX](/pl/docs/self-hosting/#tex環境の初期設定). |
| Lokalny pakiet APT `n624-latex` | [Aktualizacja pakietu APT](/pl/docs/client/#apt-版の更新) |

[≤ v1.6.9](/pl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Utwórz i zweryfikuj zaszyfrowaną kopię zapasową](/pl/docs/backups/#手動で作成する).
2. Wybierz porę, gdy trwa niewiele zadań konwersji.
3. Pozostaw tryb konserwacji w stanie `normal`. Aktualizator zatrzyma i uruchomi odpowiednie usługi oraz wykona konwersję testową.

## Przed aktualizacją (v1.7.4–v1.7.8) {#update-preflight}

1. Zainstaluj [`n624-latex`](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ) z podpisanego repozytorium APT. Sama instalacja pakietu nie zmienia niczego na serwerze. [Przygotowanie serwera](/pl/docs/self-hosting/#準備するもの)
2. Uruchom `sudo /usr/bin/n624-latex server update-preflight`, a następnie `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Zamiast `VERSION` wpisz numer opublikowanej wersji docelowej.
3. Po aktywacji programu Updater zainstaluj tę samą wersję aplikacji ([`VERSION`](#正式版を適用する)). Kontrola wstępna wstrzymuje wcześniej włączone aktualizacje automatyczne do czasu udanej aktualizacji aplikacji i programu Updater. Zapisanie zasad lub ręczne wycofanie wersji anuluje automatyczne wznowienie.

Kontrola wstępna automatycznie rejestruje narzędzia zainstalowane osobno, jeśli plik wykonywalny Node.js i cały pakiet Corepack są zgodne z zawartością wskazanych oficjalnych archiwów. Jeśli używasz innych obsługiwanych wersji lub serwer nie ma dostępu do internetu, [zarejestruj zweryfikowane narzędzia ręcznie](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) i powtórz kontrolę. Jeśli podczas kontroli wstępnej nie można ponownie użyć wymaganej wersji GitHub CLI, serwer musi mieć dostęp do GitHub Releases, aby ją pobrać.

## Starsze wersje {#旧版からの更新}

Po każdym kroku sprawdź aktywną wersję Updatera.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Zapisz kopię, v1.7.2](/pl/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [kroki powyżej](#update-preflight)

## Gdy aktualizacja się zatrzyma {#更新が失敗した場合}

Strona pokazuje **Nieudany krok** lub **Ostatni potwierdzony krok**, przyczynę, bieżącą wersję i dalsze możliwości. W sekcji **Szczegółowy dziennik** możesz zobaczyć i skopiować identyfikator operacji, błąd techniczny i dziennik.

- Komunikat `Release vX has no latex-renderer-server-X.tar.gz asset` na starej stronie oznacza, że potrzebna jest kontrola wstępna. Po próbie instalacji upewnij się, że wyszukiwanie aktualizacji kończy się pomyślnie.
- `Update preflight paused.` Jeśli kontrola się zatrzyma, dokończ bieżące zadania lub wymagane odzyskiwanie i powtórz kontrolę. Napraw wskazane narzędzie lub zainstaluj je ponownie z zaufanego pakietu i spróbuj jeszcze raz.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Sprawdź, czy trwają prace konserwacyjne, i przed rozpoczęciem aktualizacji przywróć tryb `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Postępuj zgodnie z instrukcją [sprawdzania punktu odzyskiwania po awarii](/pl/docs/backups/#更新失敗後の復旧点を確認する).

## Zastosowanie wydania stabilnego {#正式版を適用する}

1. Zaloguj się jako właściciel i otwórz **Administracja → Aktualizacje oprogramowania** (`/admin/updates/`).
2. Wybierz **Sprawdź aktualizacje**. Sprawdzanie tylko wyszukuje nowszą wersję. Odświeżenie listy może uruchomić automatyczną aktualizację.
3. Wybierz proponowaną wersję lub użyj **Podaj wersję**, aby wpisać i sprawdzić dokładną wersję. Sprawdź cel, podaj powód i wybierz **Pobierz, zweryfikuj i zaktualizuj**.
4. Śledź kroki i czas, który upłynął, aż pojawi się stan **Zakończono pomyślnie**. Identyfikator operacji znajduje się obok czasu trwania.
   - Jeśli aplikacja jest już aktualna, ale trzeba jeszcze zmienić aktualizator, sprawdź wynik tej samej operacji i szczegóły aktualizatora.
   - Operacja trwa także po zamknięciu przeglądarki. Jeśli podczas restartu pojawi się `502`, poczekaj na ponowne połączenie interfejsu. Do tego czasu strona pokazuje ostatni potwierdzony postęp.
   - Jeśli aktualizator wykonujący operację nie zapisuje jeszcze kroków, widoczne są tylko stan i dziennik. Aktualizacje i wycofania środowiska TeX w panelu administracyjnym pokazują postęp w ten sam sposób.
   - Jeśli odpowiedź nie dotarła, widoczną operację mógł rozpocząć inny właściciel lub mechanizm automatycznej aktualizacji. Przed ponowną próbą sprawdź bieżącą wersję i dziennik.
5. Zaloguj się w innej przeglądarce lub oknie prywatnym. Przekonwertuj typowy dokument, sprawdź pobieranie PDF oraz wersje aplikacji i aktualizatora.

Polecenie `n624-latex admin update status --json` pokazuje w `toolchain.node` wersję Node.js używaną przez działający Updater oraz obsługiwane wersje główne. `toolchain.corepack` podaje zainstalowaną wersję Corepack albo `null`, jeśli nie można jej ustalić.

### Samodzielne odwrotne proxy przy aktualizacji z v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Updater aplikacji nie zmienia zainstalowanych reguł proxy. Zaktualizowane Renderer API przekazuje do samodzielnej bramy żądania dotyczące środowiska, porównywania plików PDF i jednorazowego pobierania Source, które proxy z v1.7.2 nadal wysyła na port 3100. Ta ścieżka przyjmuje 120 żądań na minutę z chwilowym limitem 20 na adres klienta, a potem zwraca HTTP `429`.

Przy regułach proxy do wersji v1.10.x włącznie API Renderera przekazuje też żądania dotyczące czcionek. Podczas przesyłania plików zachowaj `Content-Length`.

Jeśli pulpit lub ekran systemu w panelu administracyjnym, `n624-latex admin system status` albo stan systemu w Admin API zgłasza, że **konfiguracja odwrotnego proxy jest nieaktualna**, odśwież reguły. Gdy dostępem zarządza konfigurator, także przy Akebi LAN HTTPS, uruchom ponownie `sudo /usr/bin/n624-latex server setup --web --ingress` i zastosuj sprawdzone ustawienia.

Jeśli samodzielnie zarządzasz serwerem Nginx, Caddy lub Apache, przenieś odpowiednie reguły z przykładu w `deploy/reverse-proxy/` nowej wersji, sprawdź konfigurację i przeładuj proxy. Nowe reguły kierują `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` i `/api/v1/sources/downloads/*` bezpośrednio do `127.0.0.1:3105`. Zachowaj nazwę hosta, ustawienia TLS i kontrolę dostępu.

## Powiadomienia i aktualizacje automatyczne {#通知と自動更新}

W zasadach aktualizacji możesz wybrać sprawdzanie z powiadomieniem (domyślnie) lub automatyczne stosowanie po weryfikacji.

- Automatyczne stosowanie obejmuje wyłącznie wydania stabilne.
- Po uruchomieniu automatycznej aktualizacji jej usługa systemd czeka na zakończenie. Kończy się powodzeniem po przełączeniu aplikacji i Updatera, a gdy aktualizacja się zatrzyma lub nie powiedzie, zapisuje błąd.
- Aby przetestować wersję kandydującą w oddzielnym środowisku testowym, podaj jej opublikowany znacznik w formacie `vX.Y.Z-rc.N`.

## Powrót do poprzedniej wersji {#前の版へ戻す}

W tej wersji nie można cofnąć aktualizacji samej aplikacji. Przywróć bazę danych i całą zawartość magazynu ze zweryfikowanego punktu odzyskiwania sprzed aktualizacji wraz ze wskazaną w manifeście punktu odzyskiwania wersją o potwierdzonym pochodzeniu. [odtwarzania danych](/pl/docs/backups/#データを復旧する場合)

Najwyższa wartość `schema_migrations.version` musi odpowiadać numerowi ostatniego pliku w katalogu `deploy/migrations` tej wersji (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Te wersje obsługują podpisane komunikaty bezpieczeństwa TeX. Usuń pozostałe nadpisania Runtime dla v1.7.2. Jeśli ochrona jest wstrzymana, Image Manager wznowi ją po ponownej kontroli. Wstrzymanie może trwać do czasu opublikowania katalogu komunikatów. W takim przypadku kończy się po publikacji lub po aktualizacji do v1.8 albo nowszej.

Tylko przy powrocie do **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** zachowaj Runtime przez nadpisanie ustawień i zapisz dane wyjściowe `--record-recovery-pause` w dzienniku odzyskiwania.

Dopóki działa v1.7.2, wstrzymane są sprawdzanie podpisanych komunikatów bezpieczeństwa TeX, zabezpieczenia przy aktywacji, automatyczne poprawki i ponowne próby oraz automatyczne sprawdzanie obrazów. Unikaj opcji **Sprawdź najnowszą wersję**, **Zastosuj zmiany** oraz wycofywania środowiska TeX. Te ręczne operacje mogą wymienić Runtime bez sprawdzenia podpisanych komunikatów.

Aby przywrócić ochronę, zaktualizuj do wersji v1.8 lub nowszej. W wersjach v1.7.3–v1.7.8 wstrzymanie może trwać do czasu opublikowania katalogu komunikatów. Wynik ponownego sprawdzenia znajdziesz w **Administracja → Środowisko TeX**. Image Manager porównuje aktywne Runtime z bieżącym podpisanym punktem kontrolnym. Jeśli nie może bezpiecznie wymienić Runtime, którego dotyczy komunikat, konwersja działa dalej i pojawia się ostrzeżenie. Automatyczne aktualizacje bezpieczeństwa ponawiają próbę, jeśli są włączone.

Przy budowaniu i uruchamianiu Runtime TeX zaufaniem objęte są konto workera i jego demon Docker działający w trybie rootless. Konwersja korzysta z tego samego demona, więc naruszenie konta lub demona podważa także dowody podpisanych poprawek, które Image Manager z niego odczytał. Builder należący do Image Managera zaplanowano w [zgłoszeniu #553](https://github.com/n624-dev/latex-renderer/issues/553).

Zobacz [Migracja i odzyskiwanie wcześniejszych wydań](/pl/docs/reference/#旧版からの移行と特殊復旧) oraz [Specyfikacja aktualizatora i zasady przechowywania](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
