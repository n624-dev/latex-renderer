---
slug: updates
category: Własny serwer
title: Aktualizacja serwera i powrót do poprzedniej wersji
description: Jak zastosować wydanie stabilne, sprawdzić wynik i wybrać metodę odzyskiwania po awarii.
navOrder: 68
updated: "2026-12-22"
since: "v1.3.6"
---

## Przed aktualizacją {#更新する前に}

| Co chcesz zmienić | Gdzie to zrobić |
| --- | --- |
| Aplikacja serwera | **Administracja → Aktualizacje** |
| Wersja TeX Live lub języki | **Administracja → Środowisko TeX**. Zobacz [Zmiana środowiska TeX](/pl/docs/self-hosting/#tex環境の初期設定). |
| Lokalny pakiet APT `n624-latex` | [Aktualizacja pakietu APT](/pl/docs/client/#apt-版の更新) |

Zanim zaczniesz, sprawdź trzy rzeczy.

1. [Utwórz i zweryfikuj zaszyfrowaną kopię zapasową](/pl/docs/backups/#手動で作成する).
2. Wybierz porę, gdy trwa niewiele zadań konwersji.
3. Pozostaw tryb konserwacji w stanie `normal`. Aktualizator zatrzyma i uruchomi odpowiednie usługi oraz wykona konwersję testową.

## Przed aktualizacją (v1.7.4–v1.7.8) {#update-preflight}

1. Zainstaluj [`n624-latex`](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ) z podpisanego repozytorium APT. Sama instalacja pakietu nie zmienia niczego na serwerze. [Przygotowanie serwera](/pl/docs/self-hosting/#準備するもの)
2. Uruchom `sudo /usr/bin/n624-latex server update-preflight`, a następnie `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Zamiast `VERSION` wpisz numer opublikowanej wersji docelowej.
3. Poczekaj na aktywację programu Updater i dopiero wtedy zaktualizuj serwer. Tryb **Tylko sprawdzaj i powiadamiaj** pozostanie włączony do czasu ponownego włączenia automatycznej instalacji.

W wersji v1.7.2 lub starszej najpierw zainstaluj v1.7.3 i poczekaj na aktywację programu Updater. W v1.7.3 wybierz ręcznie v1.7.4, zainstaluj ją i ponownie poczekaj na aktywację przed kontrolą wstępną.

Komunikat `Release vX has no latex-renderer-server-X.tar.gz asset` na starej stronie oznacza, że potrzebna jest kontrola wstępna. Po próbie instalacji upewnij się, że wyszukiwanie aktualizacji kończy się pomyślnie.

Jeśli kontrola się zatrzyma, dokończ bieżące zadania lub wymagane odzyskiwanie i powtórz kontrolę. Napraw wskazane narzędzie lub zainstaluj je ponownie z zaufanego pakietu i spróbuj jeszcze raz.

## Zastosowanie wydania stabilnego {#正式版を適用する}

1. Zaloguj się jako właściciel i otwórz **Administracja → Aktualizacje** (`/admin/updates/`).
2. Pozostaw puste pole wersji i kliknij **Sprawdź aktualizacje**, aby zobaczyć aktualną oraz dostępną wersję stabilną.
3. Wybierz **Pobierz, zweryfikuj i zaktualizuj**, wpisz powód zmiany i wybierz **Rozpocznij aktualizację**.
4. Zanotuj **identyfikator operacji** i sprawdź, czy stan wskazuje na pomyślne zakończenie.
   - Jeśli aplikacja jest już aktualna, ale trzeba jeszcze zmienić aktualizator, sprawdź wynik tej samej operacji i szczegóły aktualizatora.
   - Operacja trwa także po zamknięciu przeglądarki. Jeśli podczas restartu pojawi się `502`, poczekaj na ponowne połączenie interfejsu.
5. Zaloguj się w innej przeglądarce lub oknie prywatnym. Przekonwertuj typowy dokument, sprawdź pobieranie PDF oraz wersje aplikacji i aktualizatora.

## Powiadomienia i aktualizacje automatyczne {#通知と自動更新}

W zasadach aktualizacji możesz wybrać sprawdzanie z powiadomieniem (domyślnie) lub automatyczne stosowanie po weryfikacji.

- Automatyczne stosowanie obejmuje wyłącznie wydania stabilne.
- Aby przetestować wersję kandydującą w oddzielnym środowisku testowym, podaj jej opublikowany znacznik w formacie `vX.Y.Z-rc.N`.

## Gdy aktualizacja się nie powiedzie {#更新が失敗した場合}

W szczegółowym dzienniku sprawdź identyfikator operacji i etap błędu. Sprawdź wersję aplikacji i aktualizatora, logowanie, konwersję i informację o konieczności przeglądu punktu odzyskiwania. Sam numer wersji nie wystarczy.

- **`UPDATE_MAINTENANCE_ACTIVE`.** Sprawdź, czy trwają prace konserwacyjne, i przed rozpoczęciem aktualizacji przywróć tryb `normal`.
- **`RECOVERY_REVIEW_REQUIRED`.** Postępuj zgodnie z instrukcją [sprawdzania punktu odzyskiwania po awarii](/pl/docs/backups/#更新失敗後の復旧点を確認する).

## Powrót do poprzedniej wersji {#前の版へ戻す}

Powrót do v1.7.4 wymaga, aby `/usr/local/bin/gh` był zwykłym plikiem wykonywalnym w obsługiwanej wersji, należącym do użytkownika root.

- **Jeśli wystarczy wycofać aplikację**, sprawdź wersję docelową w **Administracja → Aktualizacje** i wybierz **Wycofaj do poprzedniej wersji**, jeśli ta opcja jest dostępna. Następnie przetestuj logowanie i konwersję do PDF.
- **Jeśli zmiana bazy danych jest niezgodna**, odtwórz bazę i magazyn plików z tego samego punktu odzyskiwania. Skorzystaj z instrukcji [odtwarzania danych](/pl/docs/backups/#データを復旧する場合).

Zobacz [Migracja i odzyskiwanie wcześniejszych wydań](/pl/docs/reference/#旧版からの移行と特殊復旧) oraz [Specyfikacja aktualizatora i zasady przechowywania](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
