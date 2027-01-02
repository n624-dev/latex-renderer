---
slug: cli
category: CLI
title: Konwersja dokumentów i pobieranie wyników w CLI
description: Kompiluj TeX w terminalu i pobieraj PDF, dzienniki i podglądy.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "8763e9660583"
translatedFrom: "97c9b3fde5e1"
---

W katalogu zawierającym `main.tex` wykonaj `n624-latex main.tex`, aby zapisać PDF w tym samym katalogu. Przy pierwszym użyciu [zainstaluj CLI](/pl/docs/client/) i skonfiguruj połączenie.

Aby wyświetlić pomoc w języku terminala, uruchom `n624-latex render --help` lub `n624-latex admin --help`. Na serwerze użyj `sudo n624-latex server config --help --format text`. Konfiguracja serwera domyślnie zwraca JSON. W skryptach dodaj `--json` do poleceń obsługi dokumentów i administracji.

W terminalu uruchom `n624-latex` bez argumentów lub użyj `n624-latex menu` (`latex-render menu`). Wpisz numer. Esc wraca do poprzedniego menu. Ctrl+C lub koniec danych zamyka menu. Połączenie zmienia się tylko na tę sesję. Naciśnij Enter, aby odmówić usunięcia lub zastąpienia. Menu nie otwiera się z opcją `--json` ani po przekierowaniu wejścia lub wyjścia.

W terminalu możesz pominąć ID w `n624-latex jobs download` i `n624-latex admin api-keys rotate`. Przesuń `>` strzałkami i naciśnij Enter lub wpisz numer. Przed usunięciem lub wymianą sprawdź nazwę.

W CLI administratora `api-keys get` pokazuje wszystkie klucze, `revoke` obejmuje też wygasłe klucze, których nie unieważniono, a `rotate` pokazuje tylko aktywne klucze. Jeśli lista i szczegóły zwracają kod 403, sprawdź wpisany identyfikator przed zatwierdzeniem zmiany. Przed zatwierdzeniem logowania sprawdź nazwę, e-mail i dostawcę tożsamości. Bez identyfikacji wnioskodawcy nie można zatwierdzić wniosku. Przy łączeniu sprawdź też nazwę i e-mail istniejącego konta.

Przed zatwierdzeniem lub odrzuceniem CLI porównuje szczegóły wybranego wniosku z listą. Sprawdź dostawcę logowania i identyfikator u tego dostawcy. Aby zatwierdzić, sprawdź, czy konto zostanie utworzone czy połączone, zweryfikuj rolę i wpisz małe y.

Wybierz Project, wersję, Job lub Source z listy. **Więcej** otwiera następną stronę. Filtruj zadania konta według stanu, w tym zadania jednorazowe. Podglądy szkiców są pomijane. Wybierz Source, aby zobaczyć pliki. Ostatnio wybrany lub utworzony element jest pierwszy do czasu zmiany połączenia.

W menu możesz dodać brakujące pliki lub kontynuować. Jeśli brakuje pliku, `--check-files` zatrzymuje konwersję przed wysłaniem. Powtórz `--add-file` dla każdej podanej ścieżki. Zmienia się tylko wysyłana kopia.

Przed potwierdzeniem sprawdź usuwanie lub integracje w menu instalacji. Połączenia, klucze i umiejętności są domyślnie zachowywane.

Przy zmianie szkicu lub wymagań menu pokazuje i stosuje bieżącą wersję. W razie konfliktu porównaj i scal obie kopie przed ponowną próbą. Po renderowaniu lub próbie sprawdź stan i pobierz wyniki albo wyświetl błąd. Przy porządkowaniu wybierz wersje i sprawdź, co zostanie usunięte, a co zachowane.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Uwierzytelnianie {#認証}

Otwórz konfigurację w przeglądarce, aby zapisać klucz API.

```sh
n624-latex setup --gui
```

Jeśli nie możesz otworzyć przeglądarki, np. w sesji SSH, przekaż klucz przez **standardowe wejście**, aby nie pojawił się w argumentach polecenia. W Bash lub Zsh uruchom pierwszy wiersz, wklej klucz, naciśnij Enter i wykonaj pozostałe wiersze.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

W Windows możesz również użyć [maskowanego pola instalatora](/pl/docs/windows/#インストール).

Pierwsze polecenie sprawdza, czy zapisano klucz, a drugie usuwa zapisany klucz.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` pokazuje adres używanego serwera i źródło danych uwierzytelniających: nazwę zapisanego profilu, zmienną środowiskową `LATEX_RENDER_API_KEY` lub brak danych. Opcja `--json` udostępnia pola `origin` i `credentialSource`.

- Jeśli nie wybrano jawnie połączenia, `LATEX_RENDER_API_KEY` ma pierwszeństwo przed zapisanym kluczem.
- `logout` usuwa wybrany profil i wyświetla ścieżkę do starego pliku poświadczeń, jeśli nadal istnieje (JSON: `legacyCredentialPath`). Po pomyślnym wykonaniu polecenia `removed` zawsze ma wartość true. Pola `profileRemoved` i `legacyRemoved` pokazują, co usunięto.
- `n624-latex auth logout --remove-legacy` usuwa też ten plik, nawet bez profilu. Inne profile zachowują swoje kopie. Lokalny serwer MCP sprawdza poświadczenia przy każdym wywołaniu. Rozpoczęte operacje mogą się zakończyć. W razie potrzeby osobno usuń zmienną środowiskową lub unieważnij klucz na serwerze.

### Wybór serwera {#接続先サーバー}

Uruchom **`n624-latex connection`**, aby zarządzać połączeniami z menu w terminalu.

1. Dodaj połączenie, podając nazwę, adres HTTPS swojego serwera i klucz API wydany przez ten serwer. Klucz nie jest widoczny podczas wpisywania.
2. Jeśli masz kilka połączeń, ustaw najczęściej używane jako domyślne.

`n624-latex main.tex` używa połączenia domyślnego. Polecenie `n624-latex --profile work main.tex` wybiera inne tylko na czas tego polecenia. Dla Local MCP ustaw `LATEX_RENDER_PROFILE=work` w jego środowisku uruchomieniowym.

Aby użyć klucza zapisanego przez starszą wersję, wybierz **Import saved key** i potwierdź serwer, do którego należy. W automatyzacji uruchom `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Zapisany klucz jest używany tylko z potwierdzonym serwerem.

Aby zarejestrować serwer bez pytań, przekaż klucz przez standardowe wejście.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

W CI możesz ustawić razem `LATEX_RENDER_BASE_URL` i `LATEX_RENDER_API_KEY`. Jeśli jawnie wybierzesz połączenie, użyty zostanie zapisany w nim klucz.

## Konfiguracja i diagnostyka {#セットアップと診断}

Otwórz ustawienia połączenia i integracji za pomocą `n624-latex setup`. Jeśli nie możesz się połączyć, najpierw sprawdź stan poniższymi poleceniami. Jeśli nie znaleziono `n624-latex`, zobacz [Instalacja i PATH](/pl/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` sprawdza instalację i dane dostępowe w trybie tylko do odczytu. Nie wyświetla wartości klucza API. Jeśli wykryje problemy, zwraca kod zakończenia `2`.

| Sposób instalacji | Aktualizacja i naprawa |
| --- | --- |
| APT | [Zaktualizuj pakiety przez APT](/pl/docs/client/#apt-版の更新) lub [zainstaluj ponownie](/pl/docs/client/#状態確認と修復) uszkodzone pakiety. [Zarejestruj Local MCP ręcznie](/pl/docs/mcp/#local-mcpの登録). |
| Homebrew | [Zaktualizuj przez Homebrew](/pl/docs/client/#homebrew-版の更新) lub [zainstaluj ponownie](/pl/docs/client/#状態確認と修復) uszkodzone pakiety. Skonfiguruj integracje AI przez `n624-latex setup`. |
| Pobrany instalator | [Zaktualizuj w ustawieniach](/pl/docs/client/#配布インストーラー版の更新). Napraw zarządzane integracje i programy uruchamiające za pomocą `n624-latex setup repair`. |

Aby odinstalować program, skorzystaj z [instrukcji dla swojej metody instalacji](/pl/docs/client/#アンインストール). Interfejs konfiguracji działa lokalnie i zamyka się po wyjściu z CLI.

## Renderowanie {#レンダリング}

### Bezpośrednia konwersja pliku TeX {#tex-ファイルを直接変換する}

Wskaż plik `.tex` w katalogu projektu, aby utworzyć PDF. Obrazy, bibliografię i lokalne pliki `.sty` możesz wskazywać za pomocą ścieżek względnych.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Jeśli pominiesz `-o`, PDF o tej samej nazwie bazowej, na przykład `main.pdf`, zostanie zapisany w katalogu, z którego uruchamiasz polecenie.
- W razie błędu LaTeX wyświetlane są rozpoznane nazwa pliku, numer wiersza i identyfikator zadania. Błąd kompilacji lub pobierania nie usuwa ostatniego poprawnie zapisanego pliku PDF.

#### Wybór silnika LaTeX {#latex-のエンジンを選ぶ}

Aby użyć XeLaTeX, wpisz nazwę silnika przed nazwą pliku.

```sh
n624-latex xelatex main.tex
```

Jeśli nie wskażesz silnika, CLI szuka na początku dokumentu dyrektywy `% !TeX program = xelatex` lub
`% !TEX TS-program = xelatex`. Jeśli jej nie znajdzie, odczyta
`.n624-latex.json` z katalogu głównego projektu. Możesz udostępnić ten plik
przez Git, aby korzystać z tego samego silnika na innych komputerach.

```json
{"engine":"xelatex"}
```

Domyślnym silnikiem jest LuaLaTeX. Silniki pLaTeX i upLaTeX wymagają,
aby środowisko wykonawcze serwera zawierało japońską kolekcję językową.

| Silnik | Co sprawdzić przy przenoszeniu dokumentu |
| --- | --- |
| LuaLaTeX | Sprawdź konfigurację dokumentów korzystających z `fontspec` lub LuaTeX-ja. |
| pdfLaTeX | Nie obsługuje `fontspec`. Użyj ustawień czcionek dla pdfLaTeX. |
| XeLaTeX | Obsługuje `fontspec`. Sprawdź, czy dokument korzysta z pakietów przeznaczonych wyłącznie dla LuaTeX. |
| pLaTeX / upLaTeX | Użyj japońskiej klasy dokumentu zgodnej z silnikiem. Przy `jsarticle` w upLaTeX podaj opcję klasy `uplatex`. |

Przetwarzanie bibliografii zależy od pakietów i konfiguracji dokumentu. Dołącz pliki `.bib` oraz własne `.bst`. Dokumenty BibTeX w pLaTeX i upLaTeX korzystają odpowiednio z pBibTeX i upBibTeX. Informacje o weryfikacji PDF i SVG znajdziesz w opisie [środowiska renderowania](/app/environment/).

### Konwersja ZIP i pobieranie wielu plików wynikowych {#zip-複数の出力を指定する}

Użyj podpolecenia `render`, aby przekonwertować ZIP lub pobrać zestaw wyników obejmujący dzienniki, podglądy i SVG.

Użyj `--engine xelatex` z `render` lub `projects save`. Domyślnym silnikiem jest LuaLaTeX. `projects render` używa zapisanego silnika w bieżącym środowisku. `jobs get` pokazuje `runtimeDigest`, a po zmianie środowiska także `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Przykłady**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Domyślna ścieżka wskazuje bieżący katalog, a domyślną wartością `--entrypoint` jest `main.tex`. CLI przygotowuje dane wejściowe obejmujące do 500 plików i czeka na ukończenie zadania. Plik główny możesz wskazać ścieżką względną do `.tex`. Serwer sprawdzi bezpieczeństwo ścieżki i istnienie pliku.
- Opcja `--svg` pozwala dodatkowo wyodrębnić najbardziej zewnętrzne wyrażenia matematyczne i rysunki TikZ najwyższego poziomu jako osobne pliki SVG. Jeśli nie ma wzorów ani diagramów do wyodrębnienia, konwersja kończy się powodzeniem, a wynik SVG zawiera tylko `manifest.json`.

### Jedno źródło dla wielu dokumentów {#同じ入力から複数の文書を作る-source-の再利用}

Jeśli katalog lub ZIP zawiera kilka dokumentów głównych, prześlij dane wejściowe raz za pomocą `source upload` i wykorzystuj ponownie ich identyfikator. Każdemu zadaniu przypisz osobny katalog wyników (`--output`).

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Możesz też sprawdzić, kiedy wygasają przesłane dane wejściowe, wyświetlić ich pliki oraz zapisać oryginalny ZIP lub pojedynczy plik. Jeśli plik o tej nazwie już istnieje, polecenie kończy działanie bez zastępowania go. Dla rewizji zapisanego projektu użyj `projects source`.

Szukaj według fragmentu ścieżki, nazwy lub ID projektu i daty utworzenia (UTC). Możesz łączyć filtry. Zachowaj filtry i użyj `nextCursor` nawet na pustej stronie.

Zamiast `--date` podaj dwa znaczniki czasu UTC. Zakres obejmuje początek `--created-from`, ale nie obejmuje końca `--created-before`.

`skippedFileNameCount` — Każda strona podaje liczbę źródeł pominiętych przy wyszukiwaniu po nazwie z powodu braku listy plików.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Czyszczenie katalogu docelowego, wykluczenia i powtarzające się przesyłanie
>
> - Używaj osobnego katalogu na wyniki. Klient sprawdza miejsce docelowe przed przesłaniem plików lub zleceniem zadania i ponownie przy zapisie. Kopiuje zawartość pozostałych plików i zastępuje cały katalog. Numery i-węzłów się zmieniają, więc uruchom ponownie monitorowanie plików. Pliki z wieloma dowiązaniami twardymi są odrzucane. W systemach POSIX nowe katalogi mają uprawnienia 0700. Klient przywraca znaczniki czasu plików, jeśli system plików na to pozwala, ale ich dokładność może się zmniejszyć.
> - **Usuwanie wcześniejszych wyników.** Przy ponownym pobieraniu wyników tego samego zadania lokalne pliki pozostają na miejscu, nawet jeśli serwer już ich nie wyświetla. Jeśli upłynął okres przechowywania wszystkich wyników pomyślnie zakończonego zadania, polecenie kończy się kodem `1` i nie zmienia plików. W przypadku innego zadania usuwane są tylko wygenerowane pliki wymienione w poprzednim pliku `job.json`, których brakuje w nowym wyniku.
> - **Weryfikacja miejsca docelowego.** Ścieżki zawierające dowiązania symboliczne są odrzucane. W systemach POSIX sprawdzany jest również właściciel i uprawnienia do zapisu dla grupy i innych użytkowników. W Windows pomijane jest sprawdzenie bitów uprawnień POSIX.
> - **Wykluczanie katalogu wyników.** Jeśli `--output` wskazuje podkatalog projektu, dokładnie ten katalog zostanie pominięty w kolejnym ZIP. Katalogi o podobnych nazwach będą uwzględnione. Katalog główny projektu nie może być miejscem docelowym.
> - **Ponowne przesłanie tych samych danych.** Jeśli serwer ma prawidłowy ZIP tego samego właściciela i o tej samej sumie SHA-256, zwraca `uploadRequired: false` i pomija przesyłanie. Tylko właściciel może użyć identyfikatora wejścia w kolejnych zadaniach.

## Zapisane projekty i rewizje {#保存projectと改訂}

Używaj CLI do zarządzania projektami i rewizjami na serwerze oraz do ich ponownej kompilacji. Aplikacja internetowa, API, MCP i inne klucze tego samego użytkownika współdzielą projekty. Operacje tymczasowe `render` i `source upload` nie wymagają zapisania projektu.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Jeśli nie otrzymasz odpowiedzi, powtórz `projects create` w ciągu 24 godzin z tą samą nazwą i kluczem `--idempotency-key`. Jeśli pominiesz klucz, CLI wygeneruje go i wyświetli przy błędzie połączenia.
- **`save`** przygotowuje katalog lub ZIP jako dane wejściowe i zapisuje w projekcie niezmienną rewizję. Opcja `--svg` ustawia PDF i SVG jako początkowe formaty wyjściowe rewizji.
- **`render`** tworzy zadanie z zapisanej rewizji. Tylko `--svg` nadpisuje ustawienia wyników. Jeśli odpowiedź na wysłanie nie dotrze, powtórz polecenie w ciągu 24 godzin z tymi samymi opcjami i wartością `--idempotency-key` podaną w błędzie. Aby zlecić nowe zadanie, użyj nowego klucza.
- **`list`, `get` i `jobs`** przyjmują `--cursor`, aby pobrać kolejną stronę.
- **`delete`** ukrywa projekt na liście. Istniejące zadania nie są natychmiast usuwane. Po usunięciu nie pobierzesz archiwów ZIP ze źródłami wersji. Najpierw zapisz potrzebne archiwa.

### Wspólny szkic {#cli-draft}

Użyj wersji z `show`. Pobierz tekst UTF-8 do nowego pliku, edytuj go i wyślij parami ścieżki szkicu i pliki lokalne. Użyj zwróconej wersji do podglądu lub zapisu. W razie konfliktu pobierz osobną kopię i najpierw scal zmiany.

`draft show` — Aby podzielić listę plików szkicu na strony, ustaw `--page-size` (1–50). Przekazuj `nextCursor` jako `--cursor`, aż `nextCursor` przyjmie wartość `null`. Po błędzie `DRAFT_VERSION_CONFLICT` odrzuć poprzednie strony i zacznij od nowa bez `--cursor`.

`draft put` — Do 100 plików na zmianę, po 1 MiB każdy, łącznie 4 MiB.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Wymagania dokumentu {#cli-requirements}

Dla `edit` podaj całą tablicę `conditions.entries` i wersję (0, gdy brak). Dla `check` podaj żądanie sprawdzenia środowiska.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Możliwości, pakiety i czcionki środowiska {#cli-renderer}

Wyniki oznaczone jako `not_checked` nie zostały zweryfikowane. Wyszukiwanie pakietów może też zwrócić nazwy dystrybucji i pliki pomocnicze.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Zmień zasady przechowywania wyników {#project-output-retention}

`cleanup` — Usuń niechronione wyniki. Potwierdź każdą stronę w ciągu 15 minut. Chronione wyniki pozostaną. Pozostałe od razu staną się niedostępne. Miejsce zostanie zwolnione podczas czyszczenia.

`hours` ustawia czas dla nowych zadań. `inherit` przywraca bieżącą wartość domyślną. Przy użyciu `target` sprawdź `plan.job` przed zmianą zadania. Skrócenie czasu może spowodować natychmiastowe wygaśnięcie.

[Pokaż zasady przechowywania wyników projektu](/pl/docs/projects/#project-output-retention). Sprawdź i wyjaśnij skutki. Powtórz z `--plan-hash` dopiero po potwierdzeniu. Po zdjęciu ochrony wyniki mogą od razu wygasnąć. `release-all` usuwa wszystkie dodatkowe zabezpieczenia. Wersja końcowa pozostaje chroniona. Przed użyciem `pin` włącz tryb `individual`. Polecenie `release` działa w każdym trybie.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Wersja końcowa projektu {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Wersja końcowa projektu](/pl/docs/projects/#project-final-version)

### Sprawdzanie miejsca i czyszczenie rewizji {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

W terminalu możesz pominąć `--plan-hash` dla `cleanup` i `set-retention`. Sprawdź nowy plan i wpisz y, aby go zastosować. Z opcją `--plan-hash` podaj identyfikatory projektu i wszystkich celów. W menu wybierz czyszczenie zlecone w tej sesji. W innym przypadku podaj pierwotny `planHash`.

- **`storage`** pokazuje rozmiar źródeł, wyników i rezerwacji, rewizje, szkice i zadania używające każdego źródła oraz limit konta. Rzeczywiste użycie dysku nie jest mierzone.
- **`plan-cleanup`** tylko sprawdza wybrane rewizje i niczego nie usuwa. Można usunąć rewizję z pustym polem `reasons`. `estimatedSourceBytes` to miejsce, które można później odzyskać. `sharedSourceBytes` pozostaje zajęte, ponieważ tych samych źródeł używają inne rewizje, szkice lub zadania.
- **Zachowywane rewizje.** Nie można usunąć najnowszej i przyjętej rewizji, rewizji chronionych poleceniem `protect`, rewizji z zapisaną kontrolą PDF, rewizji początkowej szkicu ani rewizji nadal powiązanych z historią zadań.
- **`cleanup`** wymaga tych samych rewizji co plan oraz jego `planHash`. Jeśli odwołania lub ochrona zmieniły się od tego czasu, nic nie zostanie usunięte, a polecenie pokaże powody. Miejsce zwalnia się po upływie okresu przechowywania i ochrony kopii zapasowych. `cleanup-status` pokazuje wynik przez 24 godziny.
- **Uprawnienia.** Sprawdzanie i planowanie wymagają `render:project:read`, `cleanup` wymaga `render:project:delete`, a zmiana ochrony `render:create`.

## Operacje na zadaniach {#ジョブ操作}

W menu Jobs możesz sprawdzić szczegóły tworzenia dokumentu. Podczas porównywania plików PDF pozostaw pole SHA-256 puste, aby odczytać wartość z manifestu. Polecenie wymaga obu skrótów.

`jobs list` wymaga `render:read:own`. Aby pobrać kolejną stronę, użyj `--cursor <nextCursor>`. Ustaw `--page-size` od 1 do 100 (domyślnie 50).

Po automatycznym czyszczeniu zadania pozostają w historii do wygaśnięcia wpisu. Gdy `status` i `detailAccess` mają wartość `expired`, szczegóły są niedostępne.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Sprawdź dane wejściowe, warunki i pomiary etapów. Ustaw `--limit` i przekaż `page.nextOffset` jako `--offset` dla kolejnej strony. Uprawnienie `render:pdf:inspect` pozwala też odczytać zapisane komunikaty qpdf. PDF może się otworzyć nawet wtedy, gdy kontrola struktury wykaże błąd. Po `projects render` lub `jobs retry` wykonaj `jobs manifest <jobId>` w tym samym połączeniu z otrzymanym ID zadania. `fontEvidence.pinned` pokazuje przypięte wersje i identyfikatory. Jeśli serwer zwróci te dane przy przyjęciu zadania, pojawią się automatycznie na standardowym wyjściu błędów terminala lub w wyniku w menu bez dodatkowego zapytania. Wybór nie potwierdza użycia czcionek w PDF.
  - **Kontrola struktury PDF**
    - `passed` — Zaliczona
    - `failed` — Niezaliczona
    - `requires_review` — Wymaga sprawdzenia
    - `not_checked` — Nie udało się sprawdzić struktury PDF. Przed wersją 8 błąd odczytu mógł oznaczać negatywny wynik kontroli. Poproś o nowy raport.
- `jobs compare` (`render:pdf:inspect`) — Najpierw zleć sprawdzenie obu plików PDF i poczekaj na oba raporty. Porównaj raporty według identyfikatorów zadań i sum SHA-256 plików PDF. Sprawdź osobno metadane, tekst i obrazy stron. Sam skrót nie gwarantuje powtarzalności. PDF i SVG mogą się różnić.
  Nazwy, osadzenie i podzbiory czcionek w PDF są porównywane oddzielnie od zarejestrowanych wersji przypiętych do każdego zadania. Nowa kontrola się nie rozpoczyna. Brakujące lub niepełne wpisy są pomijane.

- **Pobieranie i oczekiwanie.** Te polecenia używają klucza API do odnowienia krótkotrwałego tokenu. `jobs download` czeka na ukończenie zadania przed zastąpieniem zapisanego zestawu. Jeśli oczekiwanie się nie powiedzie lub zostanie przerwane, poprzedni zestaw pozostaje na dysku. `delete` dotyczy wyłącznie zakończonych zadań.
- **Zapis danych wejściowych razem z wynikami.** `jobs download --include-source` zapisuje obok wyników oryginalny ZIP danych wejściowych jako `<sourceId>.zip`. Jeśli dane wejściowe są niedostępne, polecenie podaje przyczynę i niczego nie zapisuje.
- **`--bundle`** — Zapisz oryginał i wyniki w jednym pliku ZIP. `manifest.json` podaje zadanie, silnik, czas, warunki generowania, rozmiary plików, skróty SHA-256 i przyczyny pominięć. `source.zip` pozostaje bez zmian.
  W zapisanych projektach archiwum ZIP zawiera plik `source.zip` z wersji użytej w zadaniu. Pobranie tej wersji wymaga też uprawnienia `render:project:read`. W przypadku szkiców pole `omitted` zawiera powód `unsaved_draft` i instrukcję odzyskania plików. Jeśli wersja nadal jest aktualna, zapisz ją jako rewizję i pobierz.
- **Ponowienie całego zadania.** `jobs retry` dodaje do kolejki nowe zadanie z danymi wejściowymi, plikiem głównym, silnikiem i wynikami zakończonego zadania. Dane wejściowe muszą być nadal przechowywane, a aktywny klucz renderowania zadania (także jego następca po zmianie) musi mieć uprawnienie `render:create`. Powtórzenie w ciągu 24 godzin tego samego identyfikatora zadania i `--idempotency-key` zwraca to samo nowe zadanie. Klucz ma 16–200 liter ASCII, cyfr oraz znaków `.`, `_`, `:` lub `-` i zaczyna się literą lub cyfrą. Jeśli go pominiesz, CLI utworzy klucz i poda go w błędzie, gdy nie może potwierdzić przyjęcia. Z `--json` wynik zawiera `jobId`, `retryOfJobId` i bieżący `status`. Kod zakończenia `0` oznacza przyjęcie lub udane powtórzenie żądania, `1` błąd CLI lub API, a `130` naciśnięcie Ctrl+C podczas wysyłania. Ukończenie sprawdzisz poleceniem `jobs get` z nowym identyfikatorem.
- **Limit czasu operacji.** Przesyłanie, renderowanie i pobieranie mają łączny limit 30 minut. Serwer może potem nadal przetwarzać przyjęte zadanie. Kontynuuj z tym samym identyfikatorem zadania przez `jobs get` lub `jobs download`.
- **Pobieranie dodatkowych podglądów PNG.** Na początku generowana jest tylko pierwsza strona. Zwykłe pobieranie obejmuje istniejące PNG. Użyj na przykład `--preview-page 2 5`, aby wygenerować wskazane strony, sprawdzić ich rozmiar i SHA-256 i je zapisać. Operacja nie kompiluje ponownie PDF ani nie przedłuża przechowywania.
- **Wcześniejsze pobranie PDF i ponowienie SVG.** Przy zadaniu PDF i SVG użyj `--pdf-only`, by pobrać PDF przed ukończeniem SVG. Jeśli zawiedzie tylko SVG, PDF zostaje zachowany, a wynik jest częściowy. `retry-svg` ponawia samo wyodrębnianie. Limit wynosi 8 prób łącznie z pierwszą, bez przedłużania czasu przechowywania. Jeśli środowisko wykonawcze uległo zmianie, utwórz nowe zadanie. Zobacz [Pobranie gotowego PDF i ponowienie SVG](/pl/docs/api/#pdfの先行公開とsvgの再試行).
- **Ponowienia przy problemach z siecią.** Przejściowe błędy sprawdzania stanu powodują ponowienie próby. Błędy uwierzytelniania i uprawnień są zwracane od razu. Serwer może kontynuować pracę po zakończeniu oczekiwania przez CLI. Sprawdź ten sam `<jobId>` przed utworzeniem kolejnego zadania. Zobacz [Oczekiwanie i ponowienia w CLI](/pl/docs/reference/#cliの待機と再試行).

## Pliki wyjściowe {#成果物}

Aby wcześniej pobrać PDF, wybrać strony PNG lub ponowić SVG, zobacz [Pobieranie PDF, PNG i SVG](/pl/docs/outputs/).

| Ścieżka | Zawartość |
| --- | --- |
| `.render/result.pdf` | Poprawnie wygenerowany PDF |
| `.render/compile.log` | Dziennik kompilacji LaTeX |
| `.render/errors.json` | Błędy i ostrzeżenia ze wszystkich przebiegów. Wcześniejsze ostrzeżenia są liczone osobno. |
| `.render/job.json` | Końcowy stan zadania |
| `.render/previews/page-N.png` | Podglądy maksymalnie 100 stron |
| `.render/svg/manifest.json` | Powiązanie SVG z pozycją w źródle i współrzędnymi PDF |
| `.render/svg/objects/*.svg` | Osobny SVG dla wyrażenia matematycznego lub rysunku TikZ |

## Wynik w formacie JSON {#json出力}

Dodaj `--json` do dowolnego polecenia, aby zapisać na standardowym wyjściu jeden obiekt JSON bez komunikatów o postępie. Zawiera ten sam wynik `client-core` co zwykły widok, z pominięciem kluczy API i krótkotrwałych tokenów.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Schematy wyników i błędów oraz kody zakończenia znajdziesz w [opisie formatu JSON CLI](/pl/docs/reference/#cliのjson形式).

## Dodatkowe czcionki {#追加フォント}

Przesłane czcionki są prywatne. Tylko administratorzy mogą udostępniać własne czcionki. Inni użytkownicy mogą odczytać oryginał przez TeX. Udostępniaj tylko wtedy, gdy wolno rozpowszechniać plik.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Wybierz według ID. Powtórz, aby dodać kolejne. Dodatkowe czcionki wymagają LuaLaTeX lub XeLaTeX. Wybierz najwyżej 16 czcionek (64 MiB).

Można użyć osobnych plików Regular i Bold z jednej rodziny. Nazwy plików i stylów muszą być różne. Musi się różnić grubość, pochylenie lub szerokość. Czcionkę zmienną wybierz bez innych czcionek z tej rodziny.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Lista i szczegóły czcionek
- `render:fonts:write` — Przesyłanie, wyłączanie i usuwanie czcionek
- `render:fonts:share` — Udostępnij wszystkim (tylko administratorzy)

- Sprawdź wymagane czcionki (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnostyka źródła lub rewizji tylko do odczytu — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Z `--diagnosis` podaj jedną próbkę o długości 1–32 jednostek kodowych UTF-16. Sprawdzane są tylko pojedyncze znaki przy jednoznacznym rozpoznaniu odmiany kroju w Runtime. Niesprawdzone znaki mogą być dostępne.
  - `tex_environment` — Poproś administratora o sprawdzenie pakietów TeX i obsługi języków, potem spróbuj ponownie.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Tylko administratorzy (`render:fonts:write` + `render:fonts:share`)
  - Eksportuj pakiet czcionek — `fonts export pack.bin <id> [ids...]`
  - Importuj pakiet czcionek — `fonts import pack.bin`
  - Sprawdź magazyn czcionek — `fonts diagnose` → `plan`
  - Usuń wygasłe przesyłania — `fonts diagnose --repair <plan>`

Sprawdź, czy licencja pozwala na użycie na serwerze, osadzanie i udostępnianie. Przesyłaj pliki pojedynczo, bez archiwum.

Do fontów zmiennych użyj LuaLaTeX. Fonty kolorowe nie są obsługiwane. `fonts show <id>` → `engines`.

## Dziennik audytu {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` wyświetla błędy, także odrzucenia i przekroczenia czasu. JSON zachowuje każde zdarzenie i dodaje `outcome`.

Jeśli klucz właściciela pozwala odczytać dziennik audytu i stan systemu, wynik tekstowy może wskazać, że podczas nieudanej próby utworzenia kopii zapasowej przybyło danych.
