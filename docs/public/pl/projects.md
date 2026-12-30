---
slug: projects
category: Projekty
title: Przygotowanie plików TeX i ZIP
description: Wybierz pliki do wysłania, sprawdź limity i skonfiguruj szablony oraz bibliografię dla każdego silnika.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "21231974348a"
translatedFrom: "e33ba17897df"
---

## Struktura projektu {#構成}

- **Dokument jednoplikowy.** Prześlij `.tex` bezpośrednio w aplikacji internetowej lub wykonaj `n624-latex main.tex` w CLI.
- **Dokument z ilustracjami, bibliografią lub kilkoma plikami źródłowymi.** Zachowaj ścieżki względne. W aplikacji internetowej wybierz pliki razem lub cały folder. Możesz też zebrać wszystko w **jednym archiwum ZIP**. W CLI można bezpośrednio wskazać katalog.
- **Tworzenie ZIP.** Zaznacz do spakowania zawartość katalogu, np. `main.tex` i `images/`. Jeśli spakujesz katalog nadrzędny, podczas konwersji musisz podać ścieżkę wejściową w rodzaju `project/main.tex`.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Punkt wejścia i ścieżki względne**
Domyślny dokument główny to `main.tex` w katalogu głównym projektu. Nawet jeśli wskażesz plik `.tex` w podkatalogu, np. `docs/main.tex`, **katalogiem roboczym kompilacji zawsze jest katalog główny projektu**. Aby z `docs/main.tex` dołączyć plik `body.tex` leżący w tym samym katalogu, wpisz `\input{docs/body.tex}`. Przy zapisie `\input{body.tex}` kompilator będzie szukał `body.tex` w katalogu głównym.

## Minimalny przykład z tekstem japońskim {#日本語の最小例}

Domyślnym silnikiem jest **LuaLaTeX**. Aby przetestować dokument japoński, zapisz poniższy tekst jako `main.tex` w kodowaniu UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Dostępne pakiety i czcionki znajdziesz w [środowisku renderowania](/app/environment/). Lista powstaje na podstawie kontenera serwera podczas wdrażania i jest używana również do wyszukiwania przez Remote MCP. Jeśli brakuje pakietu, przekaż administratorowi odpowiedni komunikat z `compile.log`.

- **Pakiety i klasy** — `\documentclass{article}`, `\usepackage{tikz}`
- **Czcionki** — `Harano Aji`

## Szablony i bibliografia według silnika {#エンジン別のテンプレートと書誌}

Zacznij od pliku `main.tex` w UTF-8. Dla pustego dokumentu edytor udostępnia szablony `article` i `report`. Po wybraniu pLaTeX lub upLaTeX dostępny jest także japoński szablon `jsarticle`. Pokazana wyżej klasa LuaLaTeX `ltjsarticle` wymaga środowiska z kolekcją japońską.

| Silnik | Przykładowa klasa dokumentu | Przykładowa konfiguracja czcionek | Tradycyjna bibliografia BibTeX | Bibliografia Biber z `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` lub `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Mapy czcionek w japońskim środowisku uruchomieniowym | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Mapy czcionek w japońskim środowisku uruchomieniowym | pBibTeX, `jplain` | Biber |

pLaTeX i upLaTeX wymagają kolekcji japońskiej. `fontspec` działa z LuaLaTeX i XeLaTeX. Przykłady z tabeli są testowane w UTF-8. Jeśli chcesz edytować w edytorze pliki Shift_JIS lub EUC-JP, zobacz, [jak przygotować kopię w UTF-8](/pl/docs/web/#ブラウザーで文書を編集する).

Sposób przetwarzania bibliografii określa dokument. Tradycyjna bibliografia używa `\bibliographystyle{plain}` (w przykładach japońskich `jplain`) i `\bibliography{references}`. W przypadku Bibera umieść w preambule `\usepackage[backend=biber]{biblatex}` i `\addbibresource{references.bib}`, a w treści `\printbibliography`. W obu przypadkach potrzebne są `\cite{sample}` i plik `.bib` z odpowiednim wpisem. Kombinacje z tabeli to reprezentatywne przykłady, dla których CI obrazu renderera sprawdza rozwiązane cytowania i bibliografię.

## Zapisane projekty i rewizje {#保存projectと改訂}

Przed ponowną konwersją sprawdź w menu rewizji zapisane nazwy plików, wersje i identyfikatory czcionek. Rozwiń dodatkowe czcionki w historii konwersji lub podczas sprawdzania czcionek. Jeśli ten sam wpis jest dostępny, zobaczysz też rodzinę i styl. Bieżące wersje nie zastępują niezweryfikowanych.

Dokumenty konwertowane w aplikacji internetowej (`/app/`) są zapisywane w projektach.

- **Automatyczny zapis rewizji.** Każde nowe połączenie treści, dokumentu głównego, silnika i formatów wyjściowych zostaje zapisane jako rewizja projektu. Wcześniejsze rewizje pozostają w historii. Zmiana wybranych czcionek lub profilu tworzenia dokumentu również tworzy nową rewizję.
- **Konwersja wcześniejszej rewizji.** Kliknij **Konwertuj ponownie**, aby użyć zapisanego dokumentu i silnika. Jeśli na tym etapie zmienisz format wyjściowy, wynik trafi do historii konwersji tej samej rewizji.
- **Współdzielenie i usuwanie.** Aplikacja internetowa, CLI, API HTTP i MCP korzystają ze wspólnych projektów i rewizji użytkownika. Usunięcie projektu ukrywa jego wpis. Istniejące źródła i wyniki są usuwane zgodnie z okresem przechowywania. Aby usunąć je natychmiast i w całości, skontaktuj się z administratorem. Źródła wskazywane przez aktywne rewizje wliczają się do limitu użytkownika. Zobacz [Współdzielenie i przechowywanie](/pl/docs/reference/#保存プロジェクトの共有-保持). Po usunięciu nie pobierzesz archiwów ZIP ze źródłami wersji. Najpierw zapisz potrzebne archiwa.

W menu wersji (…) znajdziesz konwersje i wybierzesz wersję końcową. Usunięcie projektu usuwa szkic. ZIP najnowszej wersji pomija niezapisane zmiany.

**[Miejsce i porządkowanie wersji](/app/storage/)**

W razie potrzeby wybierz projekt i usuń stare wersje. Wersje znikną natychmiast i trwale. Miejsce zwolni się po upływie terminu i ochrony kopii.

### Zmień zasady przechowywania wyników {#project-output-retention}

**Usuń niechronione wyniki** — Potwierdź w ciągu 15 minut. Tylko wyniki oznaczone do usunięcia na tej stronie od razu staną się niedostępne. Miejsce może się zwolnić później podczas czyszczenia. Na każdej stronie widać termin zastosowania zmian. Termin przechowywania każdego wyniku jest wyświetlany osobno.

Opcja **Następna strona bez usuwania** pozostawia tę stronę bez zmian. Przycisk usuwania pokazuje liczbę wyników do usunięcia tylko z tej strony. Po potwierdzeniu sprawdź, ile wyników usunięto. Jeśli jest kolejna strona, wybierz **Sprawdź pozostałe wyniki**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` ustawia czas dla nowych zadań. `inherit` przywraca bieżącą wartość domyślną. Przy użyciu `target` sprawdź `plan.job` przed zmianą zadania. Skrócenie czasu może spowodować natychmiastowe wygaśnięcie.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Tryb dotyczy nowych zadań. Dotychczasowa ochrona trwa do jej zdjęcia. Wersja końcowa pozostaje w każdym trybie. Błąd ani częściowy sukces nie zastępują ostatniego sukcesu. Kopia zapasowa obejmuje tylko chronione wyniki. Dzienniki i podglądy wygasają osobno.

- `timed` — Na czas
- `final` — Tylko wersja końcowa (domyślnie)
- `latest` — Spośród udanych zadań objętych tą samą regułą zachowane zostaje ostatnie przyjęte. Wcześniejsze zadanie ukończone później zachowuje pierwotny termin. `immediate=true` — Po pomyślnym zakończeniu nowszego zadania poprzedni wynik trafia do kolejki usuwania, chyba że jest wersją końcową lub ma recenzję PDF.
- `all` — Wszystkie sukcesy
- `individual` — Przed użyciem `pin` włącz tryb `individual`. Polecenie `release` działa w każdym trybie.

Jeśli administrator zablokuje długoterminowe przechowywanie nowych wyników, bieżący tryb pozostanie widoczny. Możesz wybrać `timed` lub `final` i wyłączyć ochronę zapisanych wyników.

Jeśli serwer lub konto nie pozwala na bezterminowe przechowywanie, wyniki nowych projektów wygasają niezależnie od ustawień domyślnych. Wyniki już zapisane bezterminowo pozostają bez zmian.

Sprawdź i wyjaśnij skutki. Powtórz z `planHash` dopiero po potwierdzeniu. Po zdjęciu ochrony wyniki mogą od razu wygasnąć. `release-all` usuwa wszystkie dodatkowe zabezpieczenia. Wersja końcowa pozostaje chroniona.

`{"change":"release-all"}` — Przed usunięciem projektu sprawdź w `plan.releaseAll` sumy ze wszystkich stron. Zobaczysz liczbę zadań (`count`), liczbę bajtów (`bytes`) i liczbę zadań wygasających natychmiast (`expireNow`). Tryb pozostaje bez zmian. Jeśli lista się zmieni, ponów podgląd.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Wersja końcowa projektu {#project-final-version}

Właściciel może oznaczyć ukończone zadanie konkretnej zapisanej rewizji jako wersję końcową, jeśli jego opublikowany PDF nadal jest dostępny. PDF i opublikowane pliki SVG są przechowywane bezterminowo, dopóki zadanie jest wybrane. Zmiana wersji końcowej nie usuwa osobnej ochrony. Wyłącz oba zabezpieczenia przed usunięciem zadania lub projektu albo ponowną próbą utworzenia SVG.

Na stronie projektu w aplikacji internetowej wybierz **Ustaw jako wersję końcową** w historii konwersji albo **Cofnij wersję końcową**, aby usunąć wybór. Bez innej ochrony znów obowiązuje pierwotny termin. Po jego upływie pliki mogą zostać od razu usunięte. W MCP odczytaj wybór za pomocą `get_project_final_version`, a zmień go za pomocą `update_project_final_version`. Zmiany przez bezpośredni Remote MCP i publiczny MCP wymagają `mcp:delete`. Klient AI musi wyjaśnić skutek i uzyskać Twoje potwierdzenie, zanim zastąpi lub cofnie wybór.

Odczytaj `selectionRevision` za pomocą [`projects final`](/pl/docs/cli/#project-final-version). Przekaż tę wartość do `projects mark-final`, aby zmienić wybór, lub do [`projects unmark-final`](/pl/docs/cli/#project-final-version), aby go cofnąć. Podczas oznaczania możesz pominąć token tylko wtedy, gdy wybór nigdy się nie zmienił.

Właściciel może też użyć `GET` i `PATCH` pod `/api/v1/projects/{projectId}/final-version` z kluczem API lub pod `/app/api/v1/projects/{id}/final-version` z sesją przeglądarki. Klucz API wymaga uprawnienia `render:project:state:read` do odczytu i `render:project:state:write` do wprowadzania zmian. Przy żądaniu PATCH w sesji przeglądarki aplikacja wymaga zgodnego pochodzenia w nagłówku `Origin` i tokenu CSRF w nagłówku `X-CSRF-Token`. W PATCH prześlij odczytaną wartość jako `expectedSelectionRevision` (`null`, jeśli wybór nigdy się nie zmienił) oraz `target` z polami `revisionId` i `jobId`. Aby cofnąć wybór, użyj `target: null`. Po błędzie `409 FINAL_VERSION_CHANGED` odczytaj wybór ponownie.

### Dostęp do zadań w projektach współdzielonych {#共有-project-の-job-アクセス}

Tabela dotyczy zwykłych zadań przypisanych do zapisanej rewizji. Właściciel projektu widzi w historii zadania utworzone na wszystkie cztery sposoby. W historii MCP i HTTP wartość `detailAccess: "different_connection"` oznacza zadanie, którego szczegółów nie można otworzyć w bieżącym połączeniu. Zadania i projekty innych użytkowników są niedostępne. Wpis oznaczony jako `available` nadal wymaga uprawnienia do danej operacji oraz stanu zadania, który na nią pozwala.

| Sposób dostępu        | Historia rewizji               | Stan zadania                                                                              | Pliki wynikowe                             | Operacje na istniejących zadaniach                                                                                                                                                                            |
| --------------------- | ------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplikacja internetowa | Zalogowany właściciel projektu | Wszystkie zadania danego użytkownika                                                      | Wszystkie zadania danego użytkownika       | Użytkownik może anulować lub usuwać własne zadania. Ponowienie wymaga aktywnych danych uwierzytelniających używanych do renderowania zadania, w tym wewnętrznej tożsamości Remote MCP, jeśli ma zastosowanie. |
| Remote MCP            | `mcp:read`                     | `mcp:read` i dedykowane konto usługi Remote MCP danego użytkownika                        | Takie same wymagania jak dla odczytu stanu | To samo konto usługi z `mcp:cancel` do anulowania, `mcp:delete` do usuwania lub `mcp:render` do ponawiania.                                                                                                   |
| Local MCP             | `render:read:own`              | Token zadania odnowiony kluczem z tego samego łańcucha zmian co pierwotny klucz zadania | Takie same wymagania jak dla odczytu stanu | Ten sam łańcuch zmian. Anulowanie i usuwanie wymagają odnowionego tokenu zadania, a ponawianie wymaga `render:create`.                                                                                      |
| API HTTP              | `render:read:own`              | Ważny token danego zadania                                                                | Takie same wymagania jak dla odczytu stanu | Anulowanie i usuwanie wymagają ważnego tokenu zadania. Ponowienie wymaga `render:create` i klucza z tego samego łańcucha zmian co pierwotny klucz zadania.                                                  |

Aby anulować lub usunąć zadanie za pomocą odnowionego biletu, klucz potrzebuje też `render:create`.

Odnowienie tokenu przez HTTP wymaga `render:read:own` i klucza z tego samego łańcucha zmian co pierwotny klucz zadania. Podczas tworzenia zadania można wydać token z użyciem `render:create`. Przy zwykłej zmianie klucza API po wprowadzeniu rejestrowania zmian aktywny klucz zastępczy przejmuje dostęp w zakresie swoich uprawnień. Stary klucz i jego tokeny przestają działać. Niezależnie wydane klucze tego samego konta usługi mogą odczytywać wspólną historię z uprawnieniem do odczytu oraz tworzyć nowe zadania ze współdzielonych rewizji z uprawnieniem do tworzenia. Operacje na istniejących zadaniach są zastrzeżone dla pierwotnego łańcucha zmian. Samo unieważnienie klucza nie przenosi dostępu. Dostęp nie jest również dziedziczony w wyniku zmian sprzed wprowadzenia ich rejestrowania.

Nadal obowiązują ograniczenia wynikające ze stanu zadania i okresu przechowywania plików wynikowych. Podglądy wersji roboczych mają odrębne reguły odczytu.

### Edycja w przeglądarce {#ブラウザーで編集する}

Otwórz zapisany projekt i wybierz **Edytuj TeX**. Zmiany są zapisywane w szkicu. Po przerwie w pisaniu rozpoczyna się kompilacja, a jeśli się powiedzie, PDF jest odświeżany. Gdy podgląd zawiedzie, możesz sprawdzić ostatni dostępny PDF i odpowiadającą mu wersję szkicu.

Nowe projekty otwierają się z pustym plikiem `main.tex`. Dopóki główny dokument jest pusty, możesz zacząć od szablonu. Wybierz **Edytuj od tej rewizji**, aby kontynuować od zapisanej wersji. Jeśli szkic już istnieje, potwierdź jego zastąpienie.

Aby kompilować tylko na żądanie, wyłącz **Automatyczna kompilacja** i używaj **Kompiluj**. Wybierz **⋯** → **Zapisz wersję** → **Wyniki zapisanej wersji** i kliknij **Zapisz wersję**, aby zachować szkic z jego ustawieniami. Jeśli potrzebujesz SVG, otwórz zapisaną rewizję i kliknij **Konwertuj ponownie**.
Podczas pracy edytor pokazuje stan kompilacji i podgląd.

## Pliki wykluczone z wysyłania {#送信から除外されるもの}

- **Automatyczne wykluczenia.** CLI pomija `.git`, `node_modules`, `.n624-latex.json`, `.render` oraz pomocnicze pliki LaTeX, takie jak `.aux`. Dowiązania symboliczne są odrzucane.
- **Nieobsługiwane pliki.** Jeśli wysyłany katalog zawiera nieobsługiwane rozszerzenia, CLI wypisze ścieżkę i przerwie działanie. Aby pozostawić w projekcie plik taki jak `README.md`, lecz go nie wysyłać, dodaj do `.latexrenderignore` w katalogu głównym wiersz z `README.md`. Serwer sprawdza rozszerzenia w ZIP według tych samych reguł.
- **Dozwolone rozszerzenia** (wielkość liter nie ma znaczenia)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  Pliki `.bst` są stylami bibliografii BibTeX i mogą znajdować się w podkatalogach. Jeśli niestandardowy styl ma rozszerzenie spoza listy, przed jego zmianą zapytaj administratora.

## Limity {#制限}

- **Liczba plików.** Najwyżej 500.
- Ścieżka może mieć do 10 części wraz z nazwą pliku. Każda nazwa może mieć do 200 znaków i 255 bajtów UTF-8. Zmień nazwy ścieżek różniących się tylko wielkością liter lub normalizacją Unicode.
- **Domyślne rozmiary.** 20 MiB na ZIP, 100 MiB łącznie po rozpakowaniu i 20 MiB na plik.
- **Punkt wejścia.** Względna ścieżka do pliku `.tex` w źródłach. Domyślnie `main.tex` w katalogu głównym.
- **Bezpieczeństwo.** Dostęp do powłoki z TeX (w tym `\write18`), wykonywanie poleceń zewnętrznych i zewnętrzne połączenia sieciowe są wyłączone. Funkcje pakietów uruchamiające zewnętrzne programy są niedostępne.
- **Zasoby.** Administrator ustala limity czasu, miejsca na użytkownika i czasu przechowywania wyników.
