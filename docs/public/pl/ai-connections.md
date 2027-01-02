---
slug: ai-connections
category: AI i MCP
title: Połączenia z usługami AI (Własny serwer)
description: Połącz ChatGPT lub Claude z własnym serwerem Renderer i zarządzaj dostępem.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "15d3d972b4fd"
translatedFrom: "dfd0754ec736"
---

Ten poradnik opisuje łączenie się z własnym serwerem przez publiczną bramę. [Połączenia z usługami AI (Ta strona)](/pl/docs/mcp/)

Hostowana brama przekazuje żądania. Do przetwarzania dokumentów potrzebne jest konto na własnym serwerze LaTeX Renderer z włączonymi połączeniami z AI. Dokumenty, zadania i wyniki są przechowywane na podłączonym serwerze Renderer.

## Dodawanie aplikacji {#アプリを追加する}

Administrator musi raz włączyć usługę przekazywania przez HTTPS lub agenta.

### Dodawanie z katalogu Claude {#claude-のディレクトリから追加する}

1. Otwórz [LaTeX Renderer w katalogu Claude](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) i dodaj go. W zestawie jest umiejętność, która pokazuje Claude, jak z niego korzystać.
2. Połącz dołączony konektor. Gdy otworzy się strona bramy, przejdź do sekcji [Wybór sposobu połączenia](#renderer-への接続方式を選ぶ).

### Rejestracja ręczna {#手動で登録する}

W przypadku ChatGPT lub gdy nie możesz użyć katalogu Claude, zarejestruj adres URL publicznej bramy. Przy połączeniu HTTPS adres swojego serwera podasz później na stronie bramy.

| Pole | ChatGPT | Claude |
| --- | --- | --- |
| Pierwszy krok | W ustawieniach aplikacji w wersji internetowej włącz tryb deweloperski i utwórz aplikację. | W sekcji wtyczek otwórz menu dodawania i wybierz własny łącznik. |
| Nazwa | Dowolna nieużywana wcześniej nazwa | Dowolna nazwa |
| URL serwera MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Uwierzytelnianie | OAuth | OAuth (wykrywana automatycznie) |
| Identyfikator i sekret klienta | Pozostaw oba pola puste | — |
| Klient OAuth | — | `Claude's OAuth client (CIMD)` |
| Dodatkowe nagłówki | — | Brak |

Integracji nie ma jeszcze w katalogu ChatGPT. Sprawdź plan i ustawienia obszaru roboczego.

## Wybór sposobu połączenia {#renderer-への接続方式を選ぶ}

Sprawdź, kto prosi o dostęp i dokąd wróci przeglądarka. Jeśli domeny są takie same, domena pojawia się tylko raz. Nie polegaj wyłącznie na **Nazwa podana przez aplikację (niezweryfikowana)**. Jeśli prośba lub przekierowanie do lokalnej aplikacji jest nieoczekiwane, wybierz **Anuluj**.

### HTTPS {#https}

Jeśli administrator włączył publiczny dostęp HTTPS na porcie 443, w polu **Adres Twojego serwera LaTeX Renderer** wpisz nazwę hosta, np. `latex.example.com`, lub wklej adres strony z przeglądarki. Wybierz **Dalej**, zaloguj się do Renderera. Przed zatwierdzeniem sprawdź konto w prawym górnym rogu.

### Agent {#エージェント}

Upewnij się, że możesz otworzyć Renderer, np. w sieci lokalnej lub przez VPN.

1. Na prywatnym serwerze administrator musi zarejestrować i uruchomić agenta, który łączy się z bramą. Wybierz **Pobierz kod połączenia**.
2. Zaloguj się do Renderera i otwórz **Połączenia z usługami AI** w menu konta. Jeśli nie ma takiej opcji, dodaj `/oauth/relay` na końcu adresu serwera i otwórz ten adres. Wpisz osiem cyfr w polu **Kod połączenia** i wybierz **Dalej**. Domyślnie masz pięć minut na zatwierdzenie dostępu od otwarcia strony zgody. Po tym czasie kod wygasa.
3. Sprawdź aplikację i uprawnienia. Wybierz **Zezwól na dostęp**, a w pierwotnej przeglądarce **Sprawdź zatwierdzenie**.

### Uprawnienia {#権限}

Domyślne uprawnienia to `mcp:read` i `mcp:render`.

- **Przeglądanie dokumentów i wyników** (`mcp:read`) — Aplikacja może też czytać dzienniki i ustawienia oraz pobierać pliki.
- **Tworzenie, edycja i konwersja dokumentów** (`mcp:render`) — Aplikacja może też dodawać i usuwać pliki w dokumencie.
- **Zezwól na zatrzymywanie konwersji** (`mcp:cancel`) — Może zatrzymywać konwersje oczekujące i trwające.
- **Zezwól na usuwanie projektów i wyników konwersji** (`mcp:delete`) — Może też usuwać rewizje, zmieniać okres przechowywania wyników i wybierać wersję końcową.
- **Zezwól na pobieranie i rejestrowanie osobistych czcionek** (`mcp:fonts:prepare`) — Aplikacja może tylko pobierać i rejestrować Twoje osobiste czcionki. Jeśli nie zaznaczysz tej opcji, powiązane narzędzia nie pojawią się na liście. Opcja jest domyślnie wyłączona. Ta wersja tylko zapisuje wybór. Nie pobiera ani nie rejestruje czcionek. [Zmiany uprawnień od v1.12.2 Stable](/pl/docs/updates/#permission-changes)

W Rendererze osobno zezwól na anulowanie zadań i usuwanie zapisanych projektów oraz wyników. Obie opcje są domyślnie wyłączone. Usuwanie wymaga prawa do odczytu lub renderowania, które możesz nadać jednocześnie. Połącz się ponownie, aby dodać uprawnienia. Lista zawiera tylko dozwolone narzędzia. Jeśli jest nieaktualna, odśwież ją w aplikacji.

W przypadku starszych wersji Renderer przez HTTPS brama pokazuje niezaznaczone pole anulowania tylko na żądanie aplikacji. Usuwanie wymaga wyraźnego żądania i wcześniejszego dostępu do odczytu lub renderowania.

Jeśli pojawi się prośba o wybór uprawnienia, wróć i wybierz jedno. Przy połączeniu kodem przez starszego agenta Renderer pokazuje domyślnie niezaznaczone pole anulowania tylko na prośbę aplikacji. W ten sposób nie można zezwolić na usuwanie.

Na bramie sprawdź **Serwer**, **Konto** i **Uprawnienia**. Jeśli brakuje adresu lub nazwy konta, rozwiń wpis i sprawdź identyfikator. Jeśli wszystko się zgadza, wybierz **Zezwól na połączenie**.

**Pierwsza wiadomość do sprawdzenia połączenia**

> Czy mogę używać LuaLaTeX i TikZ na tym serwerze? Sprawdź to, zanim cokolwiek skompilujesz.

## Załączniki i pobieranie {#添付とダウンロード}

**ChatGPT** wymaga importu z adresów URL plików. Przy HTTPS załączniki pobiera Renderer, a przy połączeniu przez agenta pobiera je brama.

Dołącz jedno archiwum ZIP ze źródłami TeX, 2–100 osobnych plików lub jeden PDF do analizy (maksymalnie 20 MiB). PDF i raport są dostępne przez godzinę od przyjęcia.

[Odzyskiwanie wyniku importu załącznika](/pl/docs/mcp/#添付の取り込み結果を確認する) / [Kontrola PDF załączonego w ChatGPT](/pl/docs/mcp/#chatgptに添付したpdfを検査する)

Natywny transfer plików w **Claude** wymaga wpisu w katalogu, zatwierdzenia hosta i odpowiedniego konta. Sam własny łącznik nie wystarczy. Włącz przesyłanie plików w Claude. Bezpośrednie przesyłanie jest domyślnie wyłączone i wymaga dopuszczonego przez bramę profilu z `mcp:render`.

Gdy przesyłanie jest dostępne, Claude przyjmuje jednorazowo jeden ZIP, od 1 do 10 niepustych plików lub jeden PDF do analizy. W odpowiedzi można pobrać do dziesięciu plików.

Jeśli nie możesz dołączyć plików, prześlij ZIP w [aplikacji internetowej Renderera](/pl/docs/web/) lub [wyślij go w częściach](/pl/docs/mcp/#chunked-upload).

Domyślny limit Renderera to 20 MiB na ZIP, a po rozpakowaniu łącznie 100 MiB i najwyżej 500 plików.

Przykładowa konfiguracja dopuszcza łącznie 20 MiB na import przez agenta i 200 MiB na pobierany plik. Obowiązują też limity klienta i serwera. Chronione linki do PDF i ZIP otwieraj w przeglądarce użytej do zatwierdzenia. Nie udostępniaj ich. Po wygaśnięciu (domyślnie dziesięć minut) poproś o nowy link. Duże pliki pobieraj w aplikacji internetowej Renderera.

## Zarządzanie połączeniami {#接続を管理する}

Otwórz [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) w przeglądarce użytej do zatwierdzenia. Gdy dostęp wygaśnie (maksymalnie 30 dni), połącz się ponownie z aplikacji.

- **Rozłącz** — Kończy ten dostęp i zachowuje dokumenty. Następnie usuń wpis opcją **Zapomnij połączenie**.
- **Zmień sposób połączenia** — Potwierdź drugą metodę na tej samej instalacji i tym samym koncie. Nie można zwiększyć uprawnień ani wydłużyć dostępu.
- **Zaloguj się ponownie** — Na żądanie przy HTTPS zatwierdź dotychczasowe uprawnienia na pierwotnym koncie i wybierz **Potwierdź logowanie**.

Brama przechowuje dane połączeń, identyfikatory kont, nazwy wyświetlane udostępnione przez Renderer (jeśli są dostępne), zgody i zaszyfrowane dane uwierzytelniające HTTPS. Klucz prywatny agenta pozostaje na serwerze. Brama przesyła źródła, załączniki i wyniki bez trwałego zapisu. Sprawdź też zasady prywatności usługi AI.

## Rozwiązywanie problemów {#接続できないとき}

- Jeśli po zalogowaniu przez HTTPS otworzą się jednocześnie dwie identyczne strony potwierdzenia, potwierdź połączenie tylko na jednej z nich.
- **Nie udało się zweryfikować połączenia z Rendererem** — Sprawdź publiczny adres HTTPS, wersję Renderera i ustawienia przekazywania, a następnie spróbuj ponownie.
- `agent_upgrade_required` / `renderer_upgrade_required` — Poproś administratora o aktualizację agenta i Renderera.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Import jest wyłączony. Poproś administratora o jego włączenie. [Załączniki w ChatGPT](/pl/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Sprawdź, czy źródło pliku jest dozwolone. [Załączniki w ChatGPT](/pl/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Jeśli link wygaśnie, przed ponownym załączeniem tych samych plików sprawdź, czy import się powiódł. [Odzyskiwanie wyniku importu załącznika](/pl/docs/mcp/#添付の取り込み結果を確認する)
- Po błędzie `gateway_busy` odczekaj `retryAfterSeconds` sekund. Jeśli odpowiedź nie dotarła, sprawdź wynik przed powtórzeniem zapisu.
- `SVG_NOT_RETRYABLE` — Ponów tworzenie SVG tylko wtedy, gdy powstał PDF, a tworzenie SVG się nie powiodło.
- `RETENTION_CONFLICT` — Sprawdź tryb przechowywania i aktywne zabezpieczenia. Przypinać można tylko niechronione wyniki w trybie indywidualnym. Zdjąć można tylko istniejącą ochronę. Termin ważności zmieniaj tylko dla dostępnych, niechronionych wyników, które nie są już używane.
- Przy `invalid_client` sprawdź adres i ponownie zarejestruj aplikację.
- Jeśli kod jest nieprawidłowy, zacznij od nowa. Przy **Brak połączenia** poproś o sprawdzenie agenta.
- Przy **Przerwa techniczna** lub `429` poczekaj. Po przerwie sprawdź zadanie przed ponowieniem.

## Administracja serwerem {#管理者向けの操作}

- [Połączenie Renderera z publiczną bramą](/pl/docs/self-hosting/#ai-relay)
- [Załączniki w ChatGPT](/pl/docs/self-hosting/#chatgpt-attachments)
- [Obsługa własnej publicznej bramy](/pl/docs/self-hosting/#public-mcp-gateway)
