---
slug: ai-connections
category: AI i MCP
title: Połączenia z usługami AI
description: Połącz ChatGPT lub Claude z własnym serwerem Renderer i zarządzaj dostępem.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "b7c7ddcf931a"
translatedFrom: "893d60f9aa8c"
---

Hostowana brama przekazuje żądania. Do przetwarzania dokumentów potrzebne jest konto na własnym serwerze LaTeX Renderer z włączonymi połączeniami z AI. Dokumenty, zadania i wyniki są przechowywane na podłączonym serwerze Renderer.

## Dodawanie aplikacji {#アプリを追加する}

- **ChatGPT** · W ustawieniach aplikacji w wersji internetowej w razie potrzeby włącz tryb deweloperski i utwórz własną aplikację.
- **Claude** · Dodaj własny łącznik w ustawieniach łączników.

Integracji nie ma jeszcze w żadnym katalogu. Sprawdź plan i ustawienia obszaru roboczego. Jako adres serwera MCP wpisz `https://latex-mcp.n624.jp/mcp` i rozpocznij połączenie przez OAuth.

Sprawdź domenę w polu **Po zatwierdzeniu powrót do** i ewentualnie **Żądanie od**. Nie polegaj wyłącznie na **Nazwa podana przez aplikację (niezweryfikowana)**. Jeśli prośba lub przekierowanie do lokalnej aplikacji jest nieoczekiwane, wybierz **Anuluj**.

## Wybór sposobu połączenia {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Jeśli administrator skonfigurował publiczny dostęp dla bramy przez HTTPS na porcie 443, w polu **Adres HTTPS Renderera** wpisz adres serwera zakończony na `/mcp`, np. `https://renderer.example.com/mcp`. Wybierz **Połącz przez HTTPS**, zaloguj się do Renderera i zatwierdź dostęp.

### Agent {#エージェント}

Upewnij się, że możesz otworzyć Renderer, np. w sieci lokalnej lub przez VPN.

1. Na prywatnym serwerze administrator musi zarejestrować i uruchomić agenta, który łączy się z bramą. Wybierz **Użyj kodu połączenia**.
2. Zaloguj się do Renderera i otwórz **Połączenia z usługami AI** pod adresem `/oauth/relay`. Wpisz osiem cyfr w polu **Kod połączenia** i wybierz **Dalej**. Domyślnie masz pięć minut na zatwierdzenie dostępu od otwarcia strony zgody. Po tym czasie kod wygasa.
3. Sprawdź aplikację i uprawnienia. Wybierz **Zezwól na dostęp**, a w pierwotnej przeglądarce **Sprawdź zatwierdzenie**.

### Uprawnienia {#権限}

Domyślne uprawnienia to **Odczytywanie dokumentów** i **Tworzenie, edycja i renderowanie dokumentów**. Zaznacz **Zezwól na anulowanie zadań renderowania**, jeśli opcja jest dostępna i potrzebna. **Usuwanie zapisanej zawartości** wymaga osobnej zgody po przyznaniu prawa do odczytu lub renderowania.

Na bramie sprawdź **Instalacja**, **Konto** i **Uprawnienia**. Wybierz **Potwierdź połączenie**.

## Załączniki i pobieranie {#添付とダウンロード}

Jeśli import z ChatGPT jest włączony, dołącz jedno archiwum ZIP ze źródłami TeX, 2–100 osobnych plików lub jeden PDF do analizy (maksymalnie 20 MiB). PDF i raport są dostępne przez godzinę od przyjęcia.

Domyślny limit Renderera to 20 MiB na ZIP, a po rozpakowaniu łącznie 100 MiB i najwyżej 500 plików.

Przy HTTPS załączniki pobiera Renderer, a przy połączeniu przez agenta pobiera je brama.

Natywny transfer plików w Claude wymaga wpisu w katalogu, zatwierdzenia hosta i odpowiedniego konta. Gdy przesyłanie jest dostępne, Claude przyjmuje jednorazowo jeden ZIP, od 1 do 10 niepustych plików lub jeden PDF do analizy. W odpowiedzi można pobrać do dziesięciu plików.

Przykładowa konfiguracja dopuszcza łącznie 20 MiB na import przez agenta i 200 MiB na pobierany plik. Obowiązują też limity klienta i serwera. Chronione linki do PDF i ZIP otwieraj w przeglądarce użytej do zatwierdzenia. Nie udostępniaj ich. Po wygaśnięciu (domyślnie dziesięć minut) poproś o nowy link. Duże pliki pobieraj w aplikacji internetowej Renderera.

## Zarządzanie połączeniami {#接続を管理する}

Otwórz [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) w przeglądarce użytej do zatwierdzenia. Gdy dostęp wygaśnie (maksymalnie 30 dni), połącz się ponownie z aplikacji.

- **Rozłącz** · Kończy ten dostęp i zachowuje dokumenty. Następnie usuń wpis opcją **Zapomnij połączenie**.
- **Zmień sposób połączenia** · Potwierdź drugą metodę na tej samej instalacji i tym samym koncie. Nie można zwiększyć uprawnień ani wydłużyć dostępu.
- **Zaloguj się ponownie** · Na żądanie przy HTTPS zatwierdź dotychczasowe uprawnienia na pierwotnym koncie i wybierz **Potwierdź logowanie**.

Brama przechowuje dane połączeń, identyfikatory kont, zgody i zaszyfrowane dane uwierzytelniające HTTPS. Klucz prywatny agenta pozostaje na serwerze. Brama przesyła źródła, załączniki i wyniki bez trwałego zapisu. Sprawdź też zasady prywatności usługi AI.

## Rozwiązywanie problemów {#接続できないとき}

- **Nie udało się zweryfikować połączenia z Rendererem** · Sprawdź publiczny adres HTTPS, wersję Renderera i ustawienia przekazywania, a następnie spróbuj ponownie.
- `agent_upgrade_required` / `renderer_upgrade_required` · Poproś administratora o aktualizację agenta i Renderera.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Poproś administratora o sprawdzenie ustawień importu. Jeśli link wygaśnie, przed ponownym załączeniem tych samych plików sprawdź, czy import się powiódł.
- Przy `invalid_client` sprawdź adres i ponownie zarejestruj aplikację.
- Jeśli kod jest nieprawidłowy, zacznij od nowa. Przy **Brak połączenia** poproś o sprawdzenie agenta.
- Przy **Przerwa techniczna** lub `429` poczekaj. Po przerwie sprawdź zadanie przed ponowieniem.

## Administracja serwerem {#管理者向けの操作}

`server ai` działa też pod dawną nazwą `server chatgpt`. Użyj `--skip`, aby odłożyć konfigurację. Zarejestruj agenta poleceniem `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Osobno skonfiguruj i uruchom usługę. Sprawdź stan poleceniem `sudo n624-latex server ai --status`.

`--stop` zatrzymuje i wyłącza usługę. `--retire-key` najpierw unieważnia klucz, a potem zatrzymuje i wyłącza usługę. Aby wymienić klucz, dodaj `--rotate-agent-key` do polecenia rejestracji. Po pomyślnej wymianie klucza uruchom ponownie usługę agenta. Jeśli rejestrujesz ponownie po `--retire-key`, uruchom zamiast tego `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
