---
slug: ai-connections
category: AI i MCP
title: Połączenia z usługami AI (Własny serwer)
description: Połącz ChatGPT lub Claude z własnym serwerem Renderer i zarządzaj dostępem.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "0de48465962f"
translatedFrom: "73262aaff6c1"
---

Ten poradnik opisuje łączenie się z własnym serwerem przez publiczną bramę. [Połączenia z usługami AI (Ta strona)](/pl/docs/mcp/)

Hostowana brama przekazuje żądania. Do przetwarzania dokumentów potrzebne jest konto na własnym serwerze LaTeX Renderer z włączonymi połączeniami z AI. Dokumenty, zadania i wyniki są przechowywane na podłączonym serwerze Renderer.

## Dodawanie aplikacji {#アプリを追加する}

Administrator musi raz włączyć usługę przekazywania przez HTTPS lub agenta. Adres URL w obu tabelach należy do **publicznej bramy**.

**ChatGPT** — W ustawieniach aplikacji w wersji internetowej włącz tryb deweloperski i utwórz aplikację.

| Pole | Wartość |
| --- | --- |
| Nazwa | Dowolna nieużywana wcześniej nazwa |
| URL serwera MCP | `https://latex-mcp.n624.jp/mcp` |
| Uwierzytelnianie | OAuth |
| Identyfikator i sekret klienta | Pozostaw oba pola puste |

**Claude** — W sekcji wtyczek otwórz menu dodawania i wybierz własny łącznik.

| Pole | Wartość |
| --- | --- |
| URL serwera | `https://latex-mcp.n624.jp/mcp` |
| Nazwa | Dowolna nazwa |
| Metoda logowania | OAuth (wykrywana automatycznie) |
| Klient OAuth | `Claude's OAuth client (CIMD)` |
| Dodatkowe nagłówki | Brak |

Integracji nie ma jeszcze w żadnym katalogu. Sprawdź plan i ustawienia obszaru roboczego.

W obu przypadkach na stronie bramy podaj **adres własnego serwera LaTeX Renderer**, np. `latex.example.com`. Zaloguj się na swoje konto LaTeX Renderer. W przypadku serwera prywatnego użyj kodu połączenia.

Sprawdź, kto prosi o dostęp i dokąd wróci przeglądarka. Jeśli domeny są takie same, domena pojawia się tylko raz. Nie polegaj wyłącznie na **Nazwa podana przez aplikację (niezweryfikowana)**. Jeśli prośba lub przekierowanie do lokalnej aplikacji jest nieoczekiwane, wybierz **Anuluj**.

## Wybór sposobu połączenia {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Jeśli administrator włączył publiczny dostęp HTTPS na porcie 443, w polu **Adres Twojego serwera LaTeX Renderer** wpisz nazwę hosta, np. `latex.example.com`, lub wklej adres strony z przeglądarki. Wybierz **Dalej**, zaloguj się do Renderera i zatwierdź dostęp.

### Agent {#エージェント}

Upewnij się, że możesz otworzyć Renderer, np. w sieci lokalnej lub przez VPN.

1. Na prywatnym serwerze administrator musi zarejestrować i uruchomić agenta, który łączy się z bramą. Wybierz **Mój serwer jest niedostępny z internetu** → **Pobierz kod połączenia**.
2. Zaloguj się do Renderera i otwórz **Połączenia z usługami AI** w menu konta. Jeśli nie ma takiej opcji, dodaj `/oauth/relay` na końcu adresu serwera i otwórz ten adres. Wpisz osiem cyfr w polu **Kod połączenia** i wybierz **Dalej**. Domyślnie masz pięć minut na zatwierdzenie dostępu od otwarcia strony zgody. Po tym czasie kod wygasa.
3. Sprawdź aplikację i uprawnienia. Wybierz **Zezwól na dostęp**, a w pierwotnej przeglądarce **Sprawdź zatwierdzenie**.

### Uprawnienia {#権限}

Domyślne uprawnienia to `mcp:read` i `mcp:render`. W Rendererze osobno zezwól na anulowanie zadań i usuwanie zapisanych projektów oraz wyników. Obie opcje są domyślnie wyłączone. Usuwanie wymaga prawa do odczytu lub renderowania, które możesz nadać jednocześnie. Połącz się ponownie, aby dodać uprawnienia. Lista zawiera tylko dozwolone narzędzia. Jeśli jest nieaktualna, odśwież ją w aplikacji.

- **Przeglądanie dokumentów i wyników** (`mcp:read`) — Aplikacja może też czytać dzienniki i ustawienia oraz pobierać pliki.
- **Tworzenie, edycja i konwersja dokumentów** (`mcp:render`) — Aplikacja może też dodawać i usuwać pliki w dokumencie.
- **Zezwól na zatrzymywanie konwersji** (`mcp:cancel`) — Może zatrzymywać konwersje oczekujące i trwające.
- **Zezwól na usuwanie projektów i wyników konwersji** (`mcp:delete`) — Może też usuwać rewizje, zmieniać okres przechowywania wyników i wybierać wersję końcową.

W przypadku starszych wersji Renderer przez HTTPS brama pokazuje niezaznaczone pole anulowania tylko na żądanie aplikacji. Usuwanie wymaga wyraźnego żądania i wcześniejszego dostępu do odczytu lub renderowania.

Jeśli pojawi się prośba o wybór uprawnienia, wróć i wybierz jedno. Przy połączeniu kodem przez starszego agenta Renderer pokazuje domyślnie niezaznaczone pole anulowania tylko na prośbę aplikacji. W ten sposób nie można zezwolić na usuwanie.

Na bramie sprawdź **Serwer**, **Konto** i **Uprawnienia**. Wybierz **Potwierdź połączenie**.

**Pierwsza wiadomość do sprawdzenia połączenia**

> Czy mogę używać LuaLaTeX i TikZ na tym serwerze? Sprawdź to, zanim cokolwiek skompilujesz.

## Załączniki i pobieranie {#添付とダウンロード}

Jeśli import z ChatGPT jest włączony, dołącz jedno archiwum ZIP ze źródłami TeX, 2–100 osobnych plików lub jeden PDF do analizy (maksymalnie 20 MiB). PDF i raport są dostępne przez godzinę od przyjęcia.

Domyślny limit Renderera to 20 MiB na ZIP, a po rozpakowaniu łącznie 100 MiB i najwyżej 500 plików.

Przy HTTPS załączniki pobiera Renderer, a przy połączeniu przez agenta pobiera je brama.

Natywny transfer plików w Claude wymaga wpisu w katalogu, zatwierdzenia hosta i odpowiedniego konta. Gdy przesyłanie jest dostępne, Claude przyjmuje jednorazowo jeden ZIP, od 1 do 10 niepustych plików lub jeden PDF do analizy. W odpowiedzi można pobrać do dziesięciu plików.

Przykładowa konfiguracja dopuszcza łącznie 20 MiB na import przez agenta i 200 MiB na pobierany plik. Obowiązują też limity klienta i serwera. Chronione linki do PDF i ZIP otwieraj w przeglądarce użytej do zatwierdzenia. Nie udostępniaj ich. Po wygaśnięciu (domyślnie dziesięć minut) poproś o nowy link. Duże pliki pobieraj w aplikacji internetowej Renderera.

## Zarządzanie połączeniami {#接続を管理する}

Otwórz [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) w przeglądarce użytej do zatwierdzenia. Gdy dostęp wygaśnie (maksymalnie 30 dni), połącz się ponownie z aplikacji.

- **Rozłącz** — Kończy ten dostęp i zachowuje dokumenty. Następnie usuń wpis opcją **Zapomnij połączenie**.
- **Zmień sposób połączenia** — Potwierdź drugą metodę na tej samej instalacji i tym samym koncie. Nie można zwiększyć uprawnień ani wydłużyć dostępu.
- **Zaloguj się ponownie** — Na żądanie przy HTTPS zatwierdź dotychczasowe uprawnienia na pierwotnym koncie i wybierz **Potwierdź logowanie**.

Brama przechowuje dane połączeń, identyfikatory kont, nazwy wyświetlane udostępnione przez Renderer (jeśli są dostępne), zgody i zaszyfrowane dane uwierzytelniające HTTPS. Klucz prywatny agenta pozostaje na serwerze. Brama przesyła źródła, załączniki i wyniki bez trwałego zapisu. Sprawdź też zasady prywatności usługi AI.

## Rozwiązywanie problemów {#接続できないとき}

- **Nie udało się zweryfikować połączenia z Rendererem** — Sprawdź publiczny adres HTTPS, wersję Renderera i ustawienia przekazywania, a następnie spróbuj ponownie.
- `agent_upgrade_required` / `renderer_upgrade_required` — Poproś administratora o aktualizację agenta i Renderera.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Poproś administratora o sprawdzenie ustawień importu. Jeśli link wygaśnie, przed ponownym załączeniem tych samych plików sprawdź, czy import się powiódł.
- Przy `invalid_client` sprawdź adres i ponownie zarejestruj aplikację.
- Jeśli kod jest nieprawidłowy, zacznij od nowa. Przy **Brak połączenia** poproś o sprawdzenie agenta.
- Przy **Przerwa techniczna** lub `429` poczekaj. Po przerwie sprawdź zadanie przed ponowieniem.

## Administracja serwerem {#管理者向けの操作}

W ustawieniach serwera otwórz **Przekaźnik HTTPS**, aby sprawdzić adres publiczny. `/mcp` i `/.well-known/oauth-protected-resource/mcp` muszą być dostępne przez HTTPS na porcie 443.

Stan sprawdzisz też poleceniem `sudo n624-latex server ai https status --json`. Wyświetl podgląd zmiany poleceniem `sudo n624-latex server ai https enable` lub `sudo n624-latex server ai https disable`, a następnie powtórz je z `--approval ID`, aby zatwierdzić. Zwykle usługa Remote MCP uruchamia się ponownie. Jeśli jest zatrzymana lub uległa awarii, konfigurator zapisuje wyłączenie bez uruchamiania usługi. Przy następnym uruchomieniu przekaźnik pozostanie wyłączony. Wyłączenie przekaźnika zachowuje klucz współdzielony z agentem.

`server ai` działa też pod dawną nazwą `server chatgpt`. Użyj `--skip`, aby odłożyć konfigurację. Zarejestruj agenta poleceniem `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Osobno skonfiguruj i uruchom usługę. Sprawdź stan poleceniem `sudo n624-latex server ai --status`.

`--stop` zatrzymuje i wyłącza usługę. `--retire-key` najpierw unieważnia klucz, a potem zatrzymuje i wyłącza usługę. Aby zmienić klucz, dodaj `--rotate-agent-key` do polecenia rejestracji. Po pomyślnej zmianie klucza uruchom ponownie usługę agenta. Jeśli rejestrujesz ponownie po `--retire-key`, uruchom zamiast tego `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
