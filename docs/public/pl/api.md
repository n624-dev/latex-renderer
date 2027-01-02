---
slug: api
category: API
title: Publiczne API
description: Prześlij ZIP przez HTTP, sprawdź stan konwersji i pobierz PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "cfdacc05cd59"
translatedFrom: "ce91cc588729"
---

## Przebieg operacji {#利用の流れ}

Przygotuj klucz API renderowania (`lrk_...`) oraz [obsługiwane archiwum ZIP](/pl/docs/projects/#構成). Aby sprawdzić cały proces, zobacz [przykład z curl](#curlの例).

1. **Zarezerwuj wejście.** Oblicz rozmiar ZIP w bajtach i sumę SHA-256. Zarezerwuj zestaw plików źródłowych (Source) przez `POST /api/v1/source-tickets`.
2. **Prześlij ZIP.** Tylko gdy `uploadRequired` ma wartość `true`, użyj zwróconego adresu URL i krótkotrwałego `uploadTicket`, aby wysłać ZIP metodą `PUT`. Prawidłowe identyczne archiwum tego samego użytkownika zostanie użyte ponownie.
3. **Utwórz zadanie.** Użyj przygotowanego `sourceId` i ścieżki względnej głównego dokumentu (`entrypoint`) w `POST /api/v1/render-tickets`. Przy pojedynczej konwersji możesz również skorzystać z [wcześniejszej procedury](#ジョブ作成) łączącej kroki 1–3.
4. **Sprawdź stan i pobierz wynik.** Użyj krótkotrwałego `jobTicket`, aby regularnie odpytywać `GET /api/v1/jobs/{jobId}`, a po zakończeniu pobrać PDF i pozostałe pliki.

Definicje OpenAPI opisują [rezerwacje i tworzenie zadań (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) oraz [przesyłanie danych i pobieranie wyników (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Uwierzytelnianie i zakresy uprawnień {#認証とスコープ}

Wszystkie dane dostępowe przesyłaj w nagłówku HTTP `Authorization: Bearer <TOKEN>`.

- **Klucz API (`lrk_...`).** Służy do rezerwacji wejścia, tworzenia zadań, obsługi projektów, ponownego wydawania tokenów zadania (`job-tickets`) i ponawiania SVG.
  - `render:create` zezwala na tworzenie zadań, tworzenie i usuwanie projektów, zmianę ich nazw, zapis rewizji i ustawianie ich ochrony.
  - `render:read:own` zezwala na odnawianie krótkotrwałych tokenów własnych zadań i odczyt projektów oraz historii.
  - `render:project:read` — odczyt plików, różnic i archiwów ZIP Source zapisanych rewizji, sprawdzanie miejsca zajętego przez projekt i planowanie czyszczenia rewizji. Wybierz je jawnie podczas wydawania klucza.
  - `render:project:state:read` — odczyt warunków dokumentu, przyjętej rewizji i zapisów o sprawdzeniu PDF.
  - `render:project:state:write` — zmiana warunków dokumentu, przyjęcie rewizji i zapis sprawdzenia PDF.
  - `render:project:delete` — wykonanie czyszczenia zapisanych rewizji.
  - `render:draft:read` — odczyt metadanych i plików wspólnej wersji roboczej.
  - `render:draft:write` — otwieranie, edycja i zapis wspólnych wersji roboczych.
  - `render:pdf:inspect` — zlecanie i odczyt inspekcji PDF dla zadań należących do tego klucza.
  - `render:fonts:prepare` — Local MCP będzie pobierać i rejestrować tylko prywatne czcionki właściciela klucza. Bez tego uprawnienia narzędzie nie pojawi się na liście. Wymagane są też `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Zmiana klucza, aktualizacja ani ponowne połączenie nie dodają uprawnienia do istniejących kluczy. [Zmiany uprawnień od v1.12.2 Stable](/pl/docs/updates/#permission-changes)
- **Krótkotrwałe tokeny (`uploadTicket` i `jobTicket`).** Służą do przesyłania ZIP, sprawdzania stanu, anulowania, pobierania plików lub usuwania zadania. Aby anulować lub usunąć zadanie za pomocą odnowionego biletu, klucz potrzebuje też `render:create`.

Uprawnienia do odczytu lub zmiany stanu dokumentu oraz do czyszczenia rewizji wybierz jawnie podczas wydawania klucza.

> [!WARNING]
> Nie umieszczaj klucza API, `uploadTicket` ani `jobTicket` w dziennikach, parametrach zapytań URL ani wejściowych ZIP.

Po zmianie klucza API w panelu administracyjnym nowy klucz może dla istniejących zadań odnawiać tokeny, ponownie pobrać odpowiedź utworzenia z tym samym `Idempotency-Key` i ponowić wyodrębnianie SVG. Stary klucz i jego tokeny natychmiast tracą ważność. Zadania w kolejce mogą być kontynuowane, jeśli nowy klucz ma uprawnienie do renderowania. Dotyczy to zmian wykonanych po aktualizacji.

Klucze wydane niezależnie otrzymują przy tych operacjach `404`, nawet jeśli należą do tego samego konta usługi. Unieważnij klucz, jeśli doszło do jego ujawnienia. Użytkownik współdzieli dane wejściowe i zapisane projekty między swoimi kluczami i może utworzyć nowe zadanie ze wspólnych danych wejściowych. Jeśli wpis w historii ma `detailAccess: "different_connection"`, otwórz szczegóły przez połączenie, do którego należy zadanie.

## Punkty końcowe API {#apiエンドポイント}

| Metoda | Ścieżka | Cel |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Historia zadań (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Sprawdzenie, czy brama odpowiada. Nie wymaga uwierzytelnienia. HEAD nie zwraca treści. |
| `GET` | `/api/v1/source-tickets` | Odczyt bieżących limitów ZIP za pomocą klucza API do renderowania |
| `POST` | `/api/v1/source-tickets` | Rezerwacja zestawu wejściowego lub ponowne użycie ZIP tego samego użytkownika |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Przesłanie i weryfikacja wejściowego ZIP |
| `GET` | `/api/v1/sources/downloads/list` | Lista wejść do jednorazowego renderowania, od najnowszych (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Pobierz stan, termin wygaśnięcia i listę plików wejścia do jednorazowego renderowania |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Pobierz oryginalny ZIP wejścia do jednorazowego renderowania |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Pobierz oryginalne bajty pliku wskazanego przez `path` |
| `POST` | `/api/v1/render-tickets` | Utworzenie zadania z wejścia, ponowienie SVG lub rezerwacja przesyłania dla pojedynczego zadania |
| `POST` | `/api/v1/job-tickets/{jobId}` | Ponowne wydanie `jobTicket` dla własnego zadania |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Pobranie wyników zakończonego zadania w jednym pliku ZIP (z danymi wejściowymi przy `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Bezpośrednie przesłanie ZIP w starszej procedurze dla pojedynczego zadania |
| `GET` | `/api/v1/jobs/{jobId}` | Pobranie stanu i błędów zadania |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Anulowanie zadania oczekującego lub wykonywanego |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Pobranie PDF, dzienników, ustrukturyzowanych błędów lub SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Pobranie podglądu `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Oznaczenie zakończonego zadania do usunięcia |
| `GET` / `POST` | `/api/v1/projects` | Wyświetlenie listy lub utworzenie zapisanego projektu |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Odczyt szczegółów i rewizji, zmiana nazwy lub usunięcie projektu (ukrycie wpisu) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Pobranie metadanych i listy plików wspólnej wersji roboczej |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Odczyt tekstu ze wskazanej wersji szkicu |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Otwarcie wspólnej wersji roboczej |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Zastosowanie zestawu zmian do dokładnie wskazanej wersji szkicu |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Utworzenie lub ponowne użycie podglądu PDF wskazanej wersji |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Zapisanie wersji roboczej jako niezmiennej rewizji |

### Środowisko, czcionki i diagnostyka {#api-environment}

Wyniki oznaczone jako `not_checked` nie zostały zweryfikowane. Wyszukiwanie pakietów może też zwrócić nazwy dystrybucji i pliki pomocnicze.

| Metoda | Ścieżka | Cel |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Odczyt środowiska renderowania i limitów |
| `GET` | `/api/v1/environment/profiles` | Odczyt profili tworzenia dokumentów i stanu ich weryfikacji |
| `POST` | `/api/v1/environment/packages/check` | Sprawdzenie, czy wskazane pakiety są zainstalowane |
| `GET` | `/api/v1/environment/packages/search` | Wyszukiwanie nazw pakietów |
| `GET` | `/api/v1/fonts` | Lista czcionek (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Sprawdź wymagane czcionki (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importuj pakiet czcionek (Tylko administratorzy, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Eksportuj pakiet czcionek (Tylko administratorzy, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Sprawdź magazyn czcionek (Tylko administratorzy, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Prześlij czcionkę (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Pokaż szczegóły czcionki (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Udostępnij wszystkim (tylko administratorzy) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Wyłącz czcionkę (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Usuń czcionkę (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Sprawdzenie, czy wskazane czcionki są zainstalowane |
| `GET` | `/api/v1/environment/fonts/search` | Wyszukiwanie nazw czcionek |
| `POST` | `/api/v1/environment/requirements/check` | Porównanie wymagań dokumentu z Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Dodanie małego dokumentu próbnego do kolejki lub odczyt wyniku |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Dodanie do kolejki nowego zadania z zachowanymi danymi wejściowymi i ustawieniami zakończonego zadania |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Odczyt fragmentu diagnostyki |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Odczyt dziennika według pozycji w bajtach lub numeru wiersza |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Odczyt identyfikatorów danych wejściowych, Runtime i wyników zadania |
| `POST` | `/api/v1/pdf-inspections/compare` | Porównanie wyników inspekcji dwóch plików PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Odczyt lub zlecenie inspekcji wskazanego pliku PDF |

Użyj `Prefer: render-production-v1`, aby uzyskać szczegóły wykonania, lub `Prefer: render-production-v2`, aby otrzymać także informacje o czcionkach. Starsze serwery mogą zignorować nieobsługiwaną preferencję i zwrócić HTTP 200. Jeśli w odpowiedzi v2 brakuje pola `production` w manifeście lub `executionComparison` w porównaniu plików PDF, ponów to żądanie z v1.

`fontEvidence` / `fontDiff` — Nazwy, osadzenie i podzbiory czcionek w PDF są porównywane oddzielnie od zarejestrowanych wersji przypiętych do każdego zadania. Nowa kontrola się nie rozpoczyna. Brakujące lub niepełne wpisy są pomijane.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Sprawdź dane wejściowe, warunki i pomiary etapów. Ustaw `limit` i przekaż `page.nextOffset` jako `offset` dla kolejnej strony. (`Prefer: render-production-v5`) Uprawnienie `render:pdf:inspect` pozwala też odczytać zapisane komunikaty qpdf. PDF może się otworzyć nawet wtedy, gdy kontrola struktury wykaże błąd.
  - **Kontrola struktury PDF**
    - `passed` — Zaliczona
    - `failed` — Niezaliczona
    - `requires_review` — Wymaga sprawdzenia
    - `not_checked` — Nie udało się sprawdzić struktury PDF. Przed wersją 8 błąd odczytu mógł oznaczać negatywny wynik kontroli. Poproś o nowy raport.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Raport zawiera do sześciu wierszy komunikatów qpdf i wskazuje pominięcia. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Najpierw zleć sprawdzenie obu plików PDF i poczekaj na oba raporty. Porównaj raporty według identyfikatorów zadań i sum SHA-256 plików PDF. Sprawdź osobno metadane, tekst i obrazy stron. Sam skrót nie gwarantuje powtarzalności. PDF i SVG mogą się różnić.

### Wersje i miejsce na dane {#api-revisions}

| Metoda | Ścieżka | Cel |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Zapisanie gotowego wejścia jako niezmiennej rewizji |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Pobranie historii zadań rewizji |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Lista plików zapisanej rewizji lub odczyt tekstu po podaniu `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Porównanie jednego pliku w dwóch zapisanych rewizjach tego samego projektu. Kontynuuj za pomocą `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Ponowna konwersja rewizji |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Odczyt warunków, przyjęcia i opcjonalnie historii zmian rewizji |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Zastąpienie warunków w oczekiwanej wersji |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Ustawienie lub usunięcie przyjętej rewizji |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Pokaż zasady przechowywania wyników projektu](/pl/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Usuń niechronione wyniki (`plan.cleanup`). Sprawdź i wyjaśnij skutki. Powtórz z `planHash` dopiero po potwierdzeniu. Po zdjęciu ochrony wyniki mogą od razu wygasnąć. `release-all` usuwa wszystkie dodatkowe zabezpieczenia. Wersja końcowa pozostaje chroniona. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Wersja końcowa projektu](/pl/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Wersja końcowa projektu](/pl/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Lista lub zapis sprawdzeń PDF projektu |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Odczyt miejsca zajętego przez projekt, odwołań do Source widocznych dla właściciela i limitu konta |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Ustawienie lub usunięcie jawnej ochrony zapisanej rewizji |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planowanie czyszczenia wybranych zapisanych rewizji |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Wykonanie czyszczenia z bieżącym skrótem planu. Powtórzenie tego samego wyboru i skrótu w ciągu 24 godzin zwraca pierwotny wynik. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Podaj `planHash` jako parametr zapytania, aby w ciągu 24 godzin od czyszczenia sprawdzić, które rewizje usunięto. Brakujący lub wygasły wynik zwraca `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Pobranie dokładnie tego ZIP Source, który zapisano |

> [!DETAILS] Zapisane projekty i tryby konserwacji
>
> - **Podgląd wspólnej wersji roboczej.** Kluczem API z uprawnieniami `render:create` i `render:draft:write` wyślij `version`. Po pobraniu tokenu dla zwróconego `jobId` ten sam użytkownik może odczytać stan i wyniki podglądu. Tokeny wspólnych podglądów nie pozwalają anulować ani usuwać.
> - Listy stronicuj za pomocą `cursor` i `pageSize`. Aby zapisać rewizję, wyślij `sourceId`, `entrypoint`, `displayName` i `originalFilename` do `POST .../revisions`. Ta operacja ponownie wykorzystuje rewizję tego samego projektu bez profilu tworzenia dokumentu, jeśli zgadzają się `sourceId`, `entrypoint`, `engine`, `outputs` i `fontIds`. Renderowanie rewizji (`POST .../render`) wymaga `Idempotency-Key` o długości od 16 do 200 znaków. Po pominięciu `outputs` są używane początkowe ustawienia.
> - **Ograniczenia konserwacji**
>   - `reject-new-jobs` zezwala na przeglądanie i usuwanie projektów, zmianę ich nazw, zapisywanie rewizji i przygotowanie wejść. Blokuje nowe zadania.
>   - `read-only` — Odczyt jest możliwy. Zmiany projektów i zapis źródeł są zablokowane, także w przypadku wcześniej zarezerwowanych przesyłań.
>   - `lockdown` (`503 LOCKDOWN`) — Nowe żądania, przeglądanie i pobieranie są zablokowane. Transfery są przerywane. Trwające zadania wracają do kolejki, aż administrator wznowi działanie usługi. Nawet krótkie zatrzymanie przywraca do kolejki podglądy, kontrole plików PDF i testy dokumentów.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Aby podzielić listę plików szkicu na strony, ustaw `pageSize` (1–50). Przekazuj `nextCursor` jako `cursor`, aż `nextCursor` przyjmie wartość `null`. Po błędzie `DRAFT_VERSION_CONFLICT` odrzuć poprzednie strony i zacznij od nowa bez `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtruj zadania konta według stanu, w tym zadania jednorazowe. Podglądy szkiców są pomijane. Następna strona — `status=failed&cursor=<nextCursor>`.

Po automatycznym czyszczeniu zadania pozostają w historii do wygaśnięcia wpisu. Gdy `status` i `detailAccess` mają wartość `expired`, szczegóły są niedostępne.

**`POST /api/v1/projects`** Nagłówek `Idempotency-Key` jest opcjonalny. Wyślij ponownie tę samą nazwę i klucz w ciągu 24 godzin, aby odzyskać ID projektu. Po zmianie `displayName` serwer zwraca `409 IDEMPOTENCY_CONFLICT`. Jeśli projekt został usunięty, zwraca `410 IDEMPOTENT_RESOURCE_GONE`.

## Pobieranie wejścia do jednorazowego renderowania {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Szukaj według fragmentu ścieżki, nazwy lub ID projektu i daty utworzenia (UTC). Możesz łączyć filtry. Zachowaj filtry i użyj `nextCursor` nawet na pustej stronie. `nextCursor` → `cursor`.

Zamiast `date` podaj dwa znaczniki czasu UTC. Zakres obejmuje początek `createdFrom`, ale nie obejmuje końca `createdBefore`.

`skippedFileNameCount` — Każda strona podaje liczbę źródeł pominiętych przy wyszukiwaniu po nazwie z powodu braku listy plików.

`retentionReason=project` — Przechowywane, dopóki projekt z tego korzysta. `retentionReason=job` — Przechowywane, dopóki zadanie z tego korzysta.

`retention.state=none`, `retention.reasons=["revision"]` — Przechowywane, dopóki projekt z tego korzysta. `retention.reasons=["job"]` — Przechowywane, dopóki zadanie z tego korzysta.

Użyj klucza API do renderowania z uprawnieniem `render:read:own` i identyfikatora wejścia z rezerwacji, ze stanu zadania albo z wyniku `create_source` (`source.id`) przy bezpośrednim połączeniu Remote MCP. Gotowe wejście należące do Ciebie, które kwalifikuje się do pobrania jako wejście jednorazowe, można pobrać przez cały okres przechowywania, także bez zadania lub po jego niepowodzeniu. Kwalifikacja jest zapisywana przy tworzeniu. Wejścia powstałe przy edycji lub zapisie projektu pobieraj przez API projektów.

`create_source` w pierwszej kolejności używa pasującego wejścia, które można pobrać. Jeśli pasuje tylko starsze wejście o nieznanym pochodzeniu, narzędzie zapisuje kopię do pobrania, o ile pozwala na to limit miejsca właściciela. W przeciwnym razie zwraca starsze wejście z opcjonalnym polem `source.downloadUnavailableReason` ustawionym na `"legacy_origin"`. Identyfikator nadal służy do renderowania, ale obie trasy pobierania zwracają `404 SOURCE_NOT_FOUND`.

Aby pobrać jeden plik, zakoduj pełną ścieżkę względną w ZIP-ie jako wartość parametru URL `path`. Zachowaj oryginalną pisownię, w tym wielkość liter. Obie trasy zwracają załącznik z nagłówkiem `Content-Digest` SHA-256, szesnastkowym SHA-256 w cudzysłowie w nagłówku `ETag` oraz rozmiarem w bajtach w `X-Source-Download-Size`. ZIP można przesłać ponownie.

`404` oznacza nieznane lub niedostępne wejście albo brak pliku. `409 SOURCE_NOT_READY` oznacza, że przesyłanie jeszcze się nie zakończyło. `410` rozróżnia `SOURCE_EXPIRED`, `SOURCE_DELETED` i `SOURCE_ARCHIVE_UNAVAILABLE` (brak archiwum lub nieudana weryfikacja integralności). `429 SOURCE_DOWNLOAD_LIMIT` oznacza osiągnięcie limitu równoczesnych pobrań dla właściciela lub usługi. Spróbuj ponownie po zakończeniu jednego z transferów.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` zwraca w jednym pliku ZIP wyniki zakończonego zadania i oryginalne dane wejściowe (`source.zip`). Potrzebny jest klucz API do renderowania, do którego należy zadanie, z uprawnieniem `render:read:own`. `jobTicket` nie jest potrzebny. Bez `includeSource` plik ZIP zawiera tylko wyniki. Obejmuje wyniki, które są jeszcze przechowywane; podglądy i logi mogą wygasnąć wcześniej niż PDF. Wszystkie pliki są sprawdzane przed rozpoczęciem przesyłania, a jeśli któryś jest niedostępny, całe żądanie kończy się błędem. Dla trwającego zadania zwracany jest kod `409 JOB_NOT_FINISHED`, a dla niedostępnych wyników `410 ARTIFACT_NOT_AVAILABLE`. Jeśli połączenie zostanie przerwane, ZIP jest niekompletny. Usuń go i spróbuj ponownie.

`manifest.json` podaje zadanie, silnik, czas, warunki generowania, rozmiary plików, skróty SHA-256 i przyczyny pominięć. `source.zip` pozostaje bez zmian.

W zapisanych projektach archiwum ZIP zawiera plik `source.zip` z wersji użytej w zadaniu. Pobranie tej wersji wymaga też uprawnienia `render:project:read`. W przypadku szkiców pole `omitted` zawiera powód `unsaved_draft` i instrukcję odzyskania plików. Jeśli wersja nadal jest aktualna, zapisz ją jako rewizję i pobierz.

## Tworzenie zadania {#ジョブ作成}

### Metoda 1. Przygotowanie wejścia wielokrotnego użytku przed utworzeniem zadania (zalecane) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Zarezerwuj wejście.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Przy ponowieniu żądania `POST` dla tej samej operacji z tym samym ważnym kluczem `Idempotency-Key`**

Inny rozmiar lub inna suma SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Przy identycznym żądaniu odpowiedź zależy od stanu Source.

- Aktywna rezerwacja z dostępną wartością nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Przesyłanie w toku → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — Plik ZIP istnieje i ma zarejestrowany rozmiar → `200` (`uploadRequired: false`)
- `ready` — Brak pliku ZIP lub rozmiar różni się od zarejestrowanego → `409 SOURCE_NOT_READY`. Ponów rezerwację z nowym kluczem.

2. Prześlij ZIP tylko wtedy, gdy `uploadRequired: true`. Jego rozmiar i SHA-256 muszą dokładnie odpowiadać rezerwacji. Udane żądanie `PUT` zwraca HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Utwórz zadanie z gotowego `sourceId`. Domyślna wartość `entrypoint` to `main.tex`, a `outputs` to `["pdf"]`. Żądanie samego `["svg"]` jest niedozwolone. Gdy wolne miejsce spadnie poniżej ustawionego minimum, nowe żądania zadań zwracają `503 STORAGE_PRESSURE`. Dotyczy to także konwersji zapisanych rewizji, nowych podglądów wersji roboczych i ponawiania samego SVG. Rezerwacje w starszym procesie z jednym zadaniem sprawdzają miejsce podczas wysyłania. Jeśli administrator włączył automatyczne ograniczenie, podczas długiego braku zasobów nowe żądania zadań zwracają `503 RESOURCE_SHORTAGE`. Nie dotyczy to przyjętych zadań ani żądań powtórzonych z tym samym `Idempotency-Key`.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Odpowiedź pomija `uploadTicket` i `uploadUrl`, ponieważ ZIP jest już dostępny.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Metoda 2. Rezerwacja i bezpośrednie przesłanie dla pojedynczego zadania {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Prześlij ZIP pod zwrócony adres `uploadUrl` (`/api/v1/jobs/{jobId}/source`) z użyciem `uploadTicket` i metody `PUT`. Poprawna odpowiedź to HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Przechowywanie wejść i Idempotency-Key
>
> - **Osierocone wejścia i odwołania.** Obowiązuje późniejszy z pierwotnego terminu wygaśnięcia (domyślnie po 1 godzinie, ustawienie `source_orphan_retention_minutes` pozwala wybrać od 5 minut do 24 godzin) i ewentualnego terminu przechowywania związanego z renderowaniem. Przy przyjęciu jednorazowego zadania zapisywany jest okres przechowywania wejścia (domyślnie 7 dni). Późniejsze jednorazowe zadanie może wydłużyć termin dla współdzielonego wejścia. Zapisane rewizje, dane wejściowe szkiców i starsze zadania bez zasad przechowywania wejścia mogą pozwolić na ponowne użycie po tym terminie. Jeśli termin upłynął przed zniknięciem ostatniego takiego odwołania, wejście staje się niedostępne i może zostać usunięte. Samo odwołanie nie przywraca gotowości wejścia w trakcie przesyłania lub usuwania.
> - **Znaczenie `expiresAt`.** Gdy `uploadRequired` ma wartość `true`, bilet wejścia podaje termin wygaśnięcia rezerwacji na przesłanie (10 minut). Dla gotowego wejścia bilet podaje termin opisany powyżej. Metadane pobierania na [stronie wejścia w aplikacji webowej](/pl/docs/web/#source-downloads) korzystają z tego samego terminu. Pole `expiresAt` ma tam wartość `null`, gdy odwołania pozwalają nadal korzystać z wejścia lub nie można go pobrać. `sourceRef` w MCP jest ważny najwyżej 15 minut i nie wydłuża przechowywania.
> - Możliwość pobrania wejścia zależy od sposobu jego utworzenia. Starsze wejścia o potwierdzonym jednorazowym pochodzeniu też można pobierać. Wejście o nieznanym pochodzeniu może nadal służyć do renderowania. Wejścia rewizji pobieraj przez interfejs projektów.
> - **Obsługa `Idempotency-Key`.** Przy ponownym użyciu identycznego ZIP klucz jest zapisywany na 24 godziny od przyjęcia. Ponowne wysłanie nie przedłuża tego okresu. W tym czasie inna treść zwraca `409`, wygaśnięcie pierwotnego wejścia `410`, usunięte wejście `404`, a przesyłanie w toku `409`. Po 24 godzinach możesz ponownie użyć klucza bez oczekiwania na okresowe czyszczenie. Nie przywraca to pierwotnego wejścia.

### Wcześniejszy dostęp do PDF i ponowienia SVG {#pdfの先行公開とsvgの再試行}

Instrukcje dla strony i CLI znajdziesz w [Pobieranie PDF, PNG i SVG](/pl/docs/outputs/).

- **Wcześniejszy dostęp i `stages`.** W zadaniu PDF i SVG można pobrać zweryfikowany PDF i podglądy przed zakończeniem SVG. Ogólne `status` opisuje wynik całego zestawu. `stages.pdf` (z `sha256`) oraz `stages.svg` (z `attempt`) podają stan, czas zakończenia i błędy poszczególnych etapów. Dla starszych zadań pola te nie są wyznaczane na podstawie innych danych.
- **Ponawianie tylko SVG.** Wywołaj `POST /api/v1/render-tickets` z uwierzytelnieniem kluczem API (`jobTicket` nie jest obsługiwany), treścią `{"retrySvgJobId":"job_..."}` i `Idempotency-Key`. Zwracany jest pierwotny `jobTicket`, a wyodrębnianie odbywa się ponownie bez kompilacji PDF ani przedłużenia czasu przechowywania. Dopuszczalnych jest do 8 prób łącznie z pierwszą, o ile wejście, PDF i środowisko wykonawcze są zgodne. Diagnostykę SVG zawierają `svg/compile.log`, `svg/errors.json` i `svg/dependencies.json`.

> [!DETAILS] Współrzędne i schemat svg/manifest.json (schemaVersion 2)
>
> SVG są zapisywane jako `svg/objects/math-NNNNNN.svg` lub `tikz-NNNNNN.svg` z `Content-Type: image/svg+xml` i `Content-Disposition: attachment`. Niezgodna liczba obiektów lub treść aktywna (odwołania zewnętrzne, skrypty, atrybuty zdarzeń) powodują niepowodzenie całego zadania. `svg/manifest.json` określa powiązania. Nowe wyniki zawsze używają `schemaVersion: 2`, a odczyt wersji `1` pozostaje obsługiwany. Jeśli nic nie wyodrębniono, `objects` jest pustą tablicą.
>
> - **Współrzędne (`coordinateSystem`).** `id` i `page` są numerowane od 1. Jednostką jest punkt PDF (1/72 cala). Początek znajduje się w lewym górnym rogu, oś x biegnie w prawo, a y w dół.
> - **Znane położenie (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Nieznane położenie (`placementStatus: "unknown"`).** Jeśli SyncTeX nie rozróżnia np. kilku wyrażeń w jednym wierszu, pola `page`, `x` i `y` są pomijane bez szacowania współrzędnych. Wtedy `width` i `height` opisują wymiary wyodrębnionego SVG, a nie jego położenie w PDF. Przed nałożeniem obiektu na PDF sprawdź `schemaVersion` i `placementStatus`.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Przesyłanie ZIP {#zipアップロード}

Ten punkt końcowy przesyła ZIP do zadania zarezerwowanego starszą procedurą. Dla osobno przygotowanego wejścia użyj `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Stany zadania {#ジョブ状態}

| Stan | Znaczenie | Działanie klienta |
| --- | --- | --- |
| `reserved` / `uploading` | Zarezerwowano lub trwa przesyłanie | Wyślij ZIP przed wygaśnięciem |
| `queued` / `validating` / `running` | W kolejce, weryfikacja lub kompilacja | Odczekaj między zapytaniami |
| `succeeded` | Sukces | Pobierz PDF i potrzebne pliki |
| `failed` / `timeout` / `rejected` | Błąd, przekroczony czas lub odrzucenie | Sprawdź błędy |
| `canceled` | Anulowano | W razie potrzeby utwórz nowe zadanie |
| `deleting` / `deleted` / `expired` | Trwa usuwanie, usunięto lub wygasło | W razie potrzeby utwórz nowe zadanie |

### Przechowywanie i ochrona trwającego pobierania {#render-retention}

`retention.deadline`, `retention.reasons` — Termin i powody przechowywania źródła lub wyniku. Link wygasa osobno. `none` = Bez terminu, `unknown` = Nieznane.

Po automatycznym usunięciu jednorazowych wyników można ponowić zadanie, dopóki dostępne są Source i historia zadania.

Wyniki nowych zadań wygasają domyślnie po 7 dniach dla renderowania jednorazowego i po 30 dniach dla renderowania wersji projektu. Termin liczy się od publikacji PDF, a w razie braku tej informacji od ukończenia lub ostatniej aktualizacji zadania. Po wygaśnięciu nie można rozpocząć pobierania, nawet jeśli pliki czekają jeszcze na usunięcie. Dotyczy to strony, API, renderera i Remote MCP. Pobieranie, odzyskiwanie ZIP i odczyty MCP rozpoczęte w terminie odnawiają ochronę przed usunięciem wyłącznie podczas przesyłania danych. Ochrona kończy się po ukończeniu lub rozłączeniu. Jeśli przesyłanie zostanie nietypowo przerwane, ochrona wygasa 5 minut po ostatnim odnowieniu. Błąd odnowienia przerywa transfer bez przywracania wygasłych plików.

Każde nowe zadanie zapisuje ustawienia przechowywania przy przyjęciu. Zmiany dotyczą nowych zadań. [Wersja końcowa projektu](/pl/docs/projects/#project-final-version) zachowuje wybrany PDF i opublikowane pliki SVG bezterminowo. Zobacz [ustawienia przechowywania w panelu administracyjnym](/pl/docs/server-setup/#render-retention-controls). Zmiana wersji końcowej nie usuwa osobnej ochrony. Wyłącz oba zabezpieczenia przed usunięciem zadania lub projektu albo ponowną próbą utworzenia SVG.

## Typowe błędy {#共通エラー}

Zgłaszając błąd, podaj wartość nagłówka odpowiedzi `X-Request-Id`. W standardowych błędach JSON pole `error.requestId` zawiera tę samą wartość. W przypadku MCP i OAuth sprawdź nagłówek.

Interfejsy HTTP API zwracają ten nagłówek zarówno w przypadku powodzenia, jak i błędu. Akceptują identyfikatory o długości od 1 do 128 znaków ASCII (litery, cyfry, `_`, `-`, `=`). Jeśli brakuje identyfikatora, jest on nieprawidłowy lub ma rozpoznawalny format danych uwierzytelniających, generują UUID. Nagłówek jest zapisywany w dzienniku, dlatego nigdy nie umieszczaj w nim danych uwierzytelniających ani treści dokumentów. Publiczna brama MCP zawsze przypisuje nowy UUID i przekazuje go do usługi Renderer w uwierzytelnionych wywołaniach HTTPS.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Stan HTTP | Znaczenie | Kiedy ponowić |
| --- | --- | --- |
| `400` | Niepoprawne dane wejściowe, nagłówki lub zawartość ZIP | Popraw dane przed ponownym wysłaniem |
| `401` / `403` | Niepoprawny lub wygasły token albo niedostateczny zakres | Sprawdź dane dostępowe i uprawnienia |
| `404` / `410` | Brak zadania lub pliku, inny klucz właściciela albo wygasłe wejście | W razie potrzeby utwórz zadanie |
| `408` | `UPLOAD_TIMEOUT` | Ponów przesyłanie |
| `409` | Niezgodny stan lub konflikt `Idempotency-Key` | Sprawdź bieżący stan |
| `429` / `503` | Limit żądań, brak zasobów, pełna kolejka lub konserwacja | Odczekaj przed ponowieniem |

## Przykład z curl {#curlの例}

Ten kompletny przykład dla Bash w systemie Linux rezerwuje wejście, przesyła `source.zip`, sprawdza stan co 2 sekundy do 60 razy i zapisuje PDF. Uruchom go w katalogu zawierającym ZIP. Wymaga `curl`, `jq`, `sha256sum` i `uuidgen`. W przypadku własnego serwera zmień `base`.

> [!DETAILS] Przesłanie ZIP i pobranie PDF
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

Jeśli po 60 zapytaniach zadanie nadal trwa, użyj wyświetlonego `jobId`, aby sprawdzić je później. Jeśli `jobTicket` wygaśnie, wywołaj `POST /api/v1/job-tickets/{jobId}` z kluczem API, który utworzył zadanie. Kolejne przykłady obejmują rezerwację i przesłanie ZIP.

## PowerShell {#powershell}

> [!DETAILS] Przykład w PowerShell
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] Przykład w JavaScript / TypeScript
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Przykład w Pythonie
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Dodatkowe czcionki {#追加フォント}

Przesłane czcionki są prywatne. Tylko administratorzy mogą udostępniać własne czcionki. Inni użytkownicy mogą odczytać oryginał przez TeX. Udostępniaj tylko wtedy, gdy wolno rozpowszechniać plik.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Wyślij plik TTF, OTF, TTC lub OTC do 32 MiB na `POST /api/v1/fonts` w formacie `application/octet-stream`. Limit dla `licenseText` wynosi 64 KiB. Serwer zapisuje pierwotną nazwę `.otc` i przechowuje plik jako `.ttc`. Konflikt nazw zatrzymuje cały import. We wszystkich formatach końcowe nazwy plików są porównywane bez rozróżniania wielkości liter.

Użyj nazwy pliku w ASCII o długości do 128 bajtów wraz z rozszerzeniem.
Wyślij jeden wiersz JSON w UTF-8, LF i bajty czcionki. W Content-Length podaj łączny rozmiar.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Użyj `fontIds` przy renderowaniu Source i zapisie wersji. Zmiany i podgląd szkicu dziedziczą wybór. MCP nie pozwala przesyłać czcionek. Dodatkowe czcionki wymagają LuaLaTeX lub XeLaTeX. Wybierz najwyżej 16 czcionek (64 MiB). `"fontIds": ["font_…"]`

Przy ponawianiu zapisu szkicu kolejność `fontIds` nie ma znaczenia. Pomiń pole, aby odziedziczyć czcionki, lub wyślij `[]`, aby wyczyścić wybór.

Można użyć osobnych plików Regular i Bold z jednej rodziny. Nazwy plików i stylów muszą być różne. Musi się różnić grubość, pochylenie lub szerokość. Czcionkę zmienną wybierz bez innych czcionek z tej rodziny.

Aby sprawdzić czcionki, wyślij `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` lub `{"projectId":"project_…","revisionId":"revision_…"}` na `POST /api/v1/fonts/check`. Odpowiedź zawiera `items`, `candidates`, `unavailable`, `truncated`.

Dodaj `"diagnosis":{"characters":"A字"}`, aby otrzymać wyniki lokalnej diagnostyki w `diagnosis.items` w tej samej kolejności. Próbka może zawierać do 32 jednostek kodowych UTF-16. `not_checked` oznacza brak weryfikacji. Czcionki nie są pobierane ani wybierane.

Wyślij `GET /api/v1/job-tickets/{jobId}/diagnostics` z nagłówkiem `Prefer: diagnostics-fonts`, aby uzyskać `diagnostics.missingFonts`.

Administratorzy mogą wysłać `{"fontIds":["font_…"]}` na `/fonts/export` i przesłać otrzymany plik `application/octet-stream` na `/fonts/import` (≤ 16 czcionek, 32 MiB). Aby usunąć wygasłe przesłane pliki, wyślij `{}` na `/fonts/diagnose` i użyj zwróconego `plan` w `{"repair":"…"}`.

Zapis sprawdza też zgodność odziedziczonych czcionek z wybranym silnikiem. Każdy proces może eksportować dwa pakiety jednocześnie. `503 FONT_EXPORT_BUSY` oznacza, że przed kolejną próbą należy odczekać liczbę sekund podaną w `Retry-After`.

Sprawdź, czy licencja pozwala na użycie na serwerze, osadzanie i udostępnianie. Przesyłaj pliki pojedynczo, bez archiwum.

Do fontów zmiennych użyj LuaLaTeX. Fonty kolorowe nie są obsługiwane. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

W `faces[]` pole `version` zawiera wersję z pliku lub pusty ciąg, jeśli wersja jest nieznana. `licenseName` i `licenseText` pojawiają się tylko wtedy, gdy można je odczytać. Czcionkę można zarejestrować, nawet jeśli `fsType` jest różne od zera. Jeśli podczas konwersji osadzanie zostanie zablokowane, diagnostyka może wskazać `font-embedding-restricted`.
