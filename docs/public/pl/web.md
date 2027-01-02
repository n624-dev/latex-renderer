---
slug: web
category: Aplikacja internetowa
title: Konwersja dokumentów w przeglądarce
description: Utwórz PDF z pliku TeX lub archiwum ZIP i przeglądaj wyniki wcześniejszych konwersji.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "c34882b990f7"
translatedFrom: "7088d0fc72bc"
---

## Tworzenie PDF w przeglądarce {#ブラウザでpdfへ変換}

**Zatrzymanie awaryjne** — Nowe żądania, przeglądanie i pobieranie są zablokowane. Transfery są przerywane. Trwające zadania wracają do kolejki, aż administrator wznowi działanie usługi. Nawet krótkie zatrzymanie przywraca do kolejki podglądy, kontrole plików PDF i testy dokumentów.

1. Otwórz [aplikację internetową](/app/) i zaloguj się metodą wskazaną przez administratora.
2. Wybierz pliki lub przeciągnij je na stronę.
   - Jeśli cały dokument mieści się w jednym pliku, wybierz bezpośrednio plik `.tex`.
   - Jeśli zawiera ilustracje, bibliografię lub kilka plików `.tex` (np. dołączanych przez `\input`), wybierz wszystkie pliki razem albo wskaż folder w polu **Folder projektu**. Możesz też przeciągnąć je na stronę lub użyć jednego `.zip`. Zobacz [obsługiwane pliki i strukturę ZIP](/pl/docs/projects/).
   - Jeśli wybierzesz tylko pliki `.tex`, określ, czy każdy ma zostać przekonwertowany jako niezależny dokument, czy wszystkie razem jako jeden dokument. Gdy jest wśród nich `main.tex`, wstępnie wybrana jest konwersja razem.
   - Ukryte pliki i nieobsługiwane typy plików z folderu nie są wysyłane. Strona wymienia je przed konwersją.
3. Plik `main.tex` na najwyższym poziomie jest dokumentem głównym (punktem wejścia). Jeśli go brakuje, a plików `.tex` jest kilka, wskaż dokument główny.
   - Przed wysłaniem przeglądarka sprawdza, czy brakuje plików. Jeśli tak, pokazuje plik i wiersz z odwołaniem do brakującego pliku. Wybierz **Dodaj plik**, aby umieścić go we wskazanej lokalizacji, lub rozpocznij konwersję bez niego. Sprawdzanie może pominąć nazwy tworzone przez makra.
4. Kliknij **Konwertuj do PDF**. Po zakończeniu na stronie wyników pojawią się PDF i podglądy stron.

Wybierz folder lub ZIP i kliknij **Prześlij bez konwersji**, aby zapisać tymczasowy Source bez tworzenia projektu ani zadania. Historię możesz filtrować według stanu.

Do limitu trzech zadań wliczają się też te o nieznanym stanie. Jeśli dokumenty czekają, po przywróceniu połączenia wybierz **Wyślij ponownie**. Przeglądarka wznowi sprawdzanie przyjętych zadań.

Jeśli na telefonie konwertujesz kilka dokumentów osobno, w wierszu nieudanej konwersji otwórz **Więcej działań** i wybierz **Wybierz poprawione pliki**.

Aby użyć innego silnika niż LuaLaTeX, wybierz go w **Miejsce zapisu i opcje wyjściowe → Silnik**. [Środowisko renderowania](/app/environment/) pokazuje dostępne silniki i wyniki weryfikacji PDF i SVG. pLaTeX i upLaTeX wymagają kolekcji japońskiej na serwerze.

**Sprawdź czcionki** Otwórz przesłane źródło lub menu zapisanej wersji. Kontrola używa wybranego silnika i czcionek. Nie pobiera ani nie zastępuje czcionek. Zapisz zmiany jako nową wersję. **Przykładowy tekst (opcjonalnie)** Wpisz do 32 znaków. Niektóre znaki, np. emoji, liczą się podwójnie. Sama rejestracja nie potwierdza wczytania, kształtowania glifów ani osadzenia w PDF. Sprawdź dziennik i PDF.

**[Czcionki](/app/fonts/)** Sprawdź zajęte miejsce. Wybierz nazwę, aby zobaczyć odmiany, datę dodania i licencję. Przed udostępnieniem sprawdź ograniczenia osadzania każdej odmiany.

W [panelu zarządzania czcionkami](/admin/fonts/) rozwiń wiersz aktualizacji automatycznych, aby zobaczyć historię dodanej przez siebie czcionki udostępnionej. Pozostałe historie aktualizacji znajdziesz pod listą. Czcionki należące do zwykłych użytkowników nie są aktualizowane co tydzień.

**Jeśli odłożono usunięcie** Serwer zachował starą wersję. Przed kolejną próbą sprawdzi, czy można ją bezpiecznie usunąć.

Wybierz dozwolone źródło. W Google Fonts i Fontsource wyszukaj nazwę. W Fontsource wybierz podzbiór. Użyta zostanie najnowsza wersja w formacie WOFF2. W GitHub Releases wpisz `owner/repository` i wybierz plik. Domyślnie wybrana jest najnowsza stabilna wersja. Przesyłanie plików wymaga osobnego uprawnienia.

Wszystkie style i powiązane rodziny są dodawane razem. Wybierz czcionki w opcjach konwersji lub podczas zapisywania wersji w edytorze. Wymagany LuaLaTeX lub XeLaTeX. Czcionki zmienne wymagają LuaLaTeX. Wybierz do 16 grup. Łączny limit dla wszystkich stylów to 64 pliki i 64 MiB. Zapisz wersję, aby użyć czcionek w następnym podglądzie. Istniejące zadania zachowają tę wersję. Wyłączenie blokuje nowe konwersje. Nie można usunąć czcionki używanej przez zadanie lub zapisaną wersję. Po usunięciu projektu jego wersje nie blokują już usunięcia czcionki.

Przed ponowną konwersją sprawdź nazwy plików i wersje przypiętych czcionek w wyniku lub w menu historii. Pierwotny PDF pozostaje bez zmian. Bieżące wersje nie zastępują tych, których nie można potwierdzić. Szczegóły konwersji pokazują również rodzinę i styl czcionki, jeśli te informacje są dostępne. Czcionki użyte w PDF znajdziesz w szczegółach tworzenia.

Przesłane czcionki są prywatne. Tylko administratorzy mogą udostępniać własne czcionki. Inni użytkownicy mogą odczytać oryginał przez TeX. Udostępniaj tylko wtedy, gdy wolno rozpowszechniać plik.

Przed udostępnieniem sprawdź warunki każdego pliku. Wyświetlony zakaz nie blokuje tej czynności. Administrator musi ustalić, czy udostępnianie jest dozwolone.

## Edycja dokumentu w przeglądarce {#ブラウザーで文書を編集する}

1. Otwórz dokument w sekcji [Projekty](/app/projects/) i wybierz **Edytuj TeX**. Nowy projekt zawiera pusty `main.tex`. Możesz także wybrać szablon.
2. Zmiany są automatycznie zapisywane w szkicu. Użyj **Dołącz plik**, aby dodać ilustracje lub bibliografię.
3. Włącz **Automatyczna kompilacja**, aby PDF aktualizował się po przerwie w pisaniu. Aby zaktualizować go od razu, kliknij **Kompiluj**.
4. Kliknij **Zapisz wersję**, aby zachować źródła w historii. Polecenie **Edytuj od tej rewizji** pozwala kontynuować pracę od zapisanej wersji. Jeśli szkic już istnieje, aplikacja wymaga potwierdzenia przed jego zastąpieniem.

Dodaj pliki przez **⋯** w panelu kodu. Menu **⋯** obok przycisku kompilacji pozwala zapisać wersję i otworzyć ustawienia. Powiększenie i format PNG znajdziesz w menu widoku PDF.

W razie błędu kompilacji szkic i ostatni poprawny PDF pozostają dostępne. Wybierz błąd z nazwą pliku i numerem wiersza, aby przejść do tego wiersza. Na telefonie przełączaj się między **Kod**, **PDF** i **Błędy**. Jeśli PDF wolno się wyświetla, użyj **PNG (lekki podgląd)**.

Tymczasowy podgląd jest dostępny tylko w edytorze. Aby zachować PDF, pobierz go przyciskiem **Zapisz PDF**.

Edytor używa kodowania UTF-8. Pliki Shift_JIS lub EUC-JP otwórz w edytorze tekstowym z oryginalnym kodowaniem, sprawdź poprawność wyświetlania i zapisz kopię w UTF-8. Dołącz kopię pod tą samą nazwą i potwierdź zastąpienie.

## Uzyskiwanie wzorów i rysunków TikZ w formacie SVG {#数式や-tikz-を-svg-で取得する}

1. Przed konwersją otwórz **Miejsce zapisu i opcje wyjściowe** i zaznacz **Eksportuj też wzory i TikZ jako SVG**.
2. PDF możesz pobrać, gdy tylko będzie gotowy.
3. **Częściowy sukces** oznacza, że PDF jest gotowy, ale nie udało się wyodrębnić SVG. Najpierw zapisz PDF, a następnie w razie potrzeby kliknij **Ponów tylko SVG**.

Początkowo powstaje tylko podgląd PNG pierwszej strony. Kolejne są generowane podczas otwierania. Gotowy PDF można pobrać w trakcie przygotowywania podglądów. Zobacz [Pobieranie PDF, PNG i SVG](/pl/docs/outputs/).

## Otwieranie wcześniejszych dokumentów i wyników {#以前の文書や結果を開く}

Godziny są podane w strefie czasowej przeglądarki. Przy zmianie czasu porównaj znak ① lub ② obok godziny z oznaczeniami pod nagłówkiem.

- **[Historia](/app/history/)** pokazuje postęp i pliki wynikowe. Do tej samej strony wyników możesz wrócić po zamknięciu przeglądarki.
- W sekcji **[Projekty](/app/projects/)** znajdziesz zapisane dokumenty i rewizje. Aby ponownie przetworzyć wcześniejsze źródła, otwórz rewizję i kliknij **Konwertuj ponownie**.
- Otwórz [Miejsce](/app/storage/) w menu konta. Na początku listy są największe wyniki. Przed wybraniem wyników do usunięcia możesz też posortować je od najnowszych lub od najstarszych. Najpierw zapisz dane bez projektu.
- W sekcji **[Środowisko renderowania](/app/environment/)** możesz wyszukiwać pakiety LaTeX i czcionki dostępne na serwerze. Jeśli pojawi się ostrzeżenie o wykazie, wyniki pochodzą z niezweryfikowanej listy. Wyszukiwanie pakietów może też zwrócić nazwy dystrybucji i pliki pomocnicze.

Historia odświeża się automatycznie. PDF, podgląd i dziennik mogą wygasać osobno. Wygasłe konwersje pozostają do wygaśnięcia wpisu. Usunięte znikają. W razie błędu sprawdź oryginalny komunikat. W zapisanych wersjach odnośnik z plikiem i numerem wiersza otwiera edytor.

Otwórz konwersję w historii. Szczegóły pokazują czas etapów i oznaczają pliki oraz czcionki podane przez dokument. JSON zawiera wszystkie wpisy. Porównaj dwa pliki PDF z tego samego projektu. Metadane, wyodrębniony tekst i obrazy stron są sprawdzane oddzielnie. Niesprawdzone elementy nie oznaczają zgodności. Otwórz różniące się strony w obu podglądach.

Nazwy, osadzenie i podzbiory czcionek w PDF są porównywane oddzielnie od zarejestrowanych wersji przypiętych do każdego zadania. Nowa kontrola się nie rozpoczyna. Brakujące lub niepełne wpisy są pomijane.

Właściciel widzi powód i termin przechowywania w szczegółach projektu oraz konwersji. Przed zapisaniem wybierz **Sprawdź zmiany**. Porównaj obecny i nowy termin dla wybranego wyniku. Jeśli jakieś wyniki wygasną od razu, zobaczysz ich liczbę.

Otwórz projekt dla nowych konwersji lub szczegóły jednego niechronionego wyniku. W polu **Czas przechowywania (godziny)** wpisz liczbę całkowitą z podanego zakresu lub wybierz **Dziedzicz czas przechowywania**. Wynik dziedziczy czas z projektu. Na stronie pamięci nie można usuwać wersji końcowych ani wyników zachowanych oddzielnie.

Po wygaśnięciu wyniku możesz ponowić konwersję z historii, jeśli pierwotne dane wejściowe i zadanie są nadal dostępne i nadal masz uprawnienia do konwersji.

## Pobieranie wejścia {#source-downloads}

**Miejsce → Pliki wejściowe** — Szukaj według fragmentu ścieżki pliku, nazwy lub identyfikatora projektu albo daty utworzenia. Filtrów możesz używać osobno lub łącznie. Data odnosi się do strefy czasowej urządzenia. Wyszukiwanie obejmuje dane wejściowe projektów dostępne do osobnego pobrania.

Każda strona podaje liczbę źródeł pominiętych przy wyszukiwaniu po nazwie z powodu braku listy plików.

Zaloguj się jako właściciel wejścia. Otwórz szczegóły wejścia z wyniku zadania jednorazowego albo przejdź do `/app/sources/<sourceId>/`, jeśli znasz identyfikator. Strona pozwala pobrać oryginalny ZIP lub pojedynczy plik, dopóki wejście jest przechowywane i kwalifikuje się do pobrania.

Szczegóły wejścia pokazują Twoje konwersje tego wejścia od najnowszej. Dane wejściowe i wyniki mają osobne terminy ważności. Wybierz konwersję według daty i silnika, aby ją otworzyć lub zapisać dostępne pliki PDF i SVG albo wspólne archiwum ZIP. Starsze konwersje znajdziesz na następnej stronie.

**Pobierz źródło i wyniki jako ZIP** w wyniku zadania jednorazowego umieszcza oryginalny `source.zip` i dostępne wyniki w jednym pliku ZIP. ZIP ze źródłem zapisanej rewizji pobierzesz na stronie projektu.

W zapisanych projektach archiwum ZIP zawiera plik `source.zip` z wersji użytej w zadaniu.

## Informacje publiczne i prywatne {#公開される情報}

- **Strony wymagające logowania.** Zaloguj się do aplikacji internetowej (`/app/`), aby przejrzeć dokumenty i konwersje w historii lub na stronie wyników. Panel administracyjny (`/admin/`) jest dostępny tylko dla administratorów i właścicieli. Zobacz [Bezpieczeństwo kont i dokumentów](/pl/docs/security/).
- **Strony publiczne.** Jeśli nie możesz się zalogować, sprawdź [stan usługi](/status/) lub [rozwiązywanie problemów](/pl/docs/troubleshooting/). CLI znajdziesz w sekcji [Pobieranie](/downloads/), a specyfikacje integracji na stronie [Publiczne API](/pl/docs/api/).
