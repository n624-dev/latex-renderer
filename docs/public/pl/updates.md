---
slug: updates
category: Własny serwer
title: Aktualizacja serwera i powrót do poprzedniej wersji
description: Jak zastosować wydanie stabilne, sprawdzić wynik i wybrać metodę odzyskiwania po awarii.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Przed aktualizacją {#更新する前に}

| Co chcesz zmienić | Gdzie to zrobić |
| --- | --- |
| Aplikacja serwera | **Administracja → Aktualizacje** |
| Wersja TeX Live lub języki | **Administracja → Środowisko TeX**. Zobacz [Zmiana środowiska TeX](/pl/docs/self-hosting/#tex環境の初期設定). |
| Lokalny pakiet APT `n624-latex` | [Aktualizacja pakietu APT](/pl/docs/client/#apt-版の更新) |

[≤ v1.6.9](/pl/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Utwórz i zweryfikuj zaszyfrowaną kopię zapasową](/pl/docs/backups/#手動で作成する).
2. Wybierz porę, gdy trwa niewiele zadań konwersji.
3. Pozostaw tryb konserwacji w stanie `normal`. Aktualizator zatrzyma i uruchomi odpowiednie usługi oraz wykona konwersję testową.

## Przed aktualizacją (v1.7.4–v1.7.8) {#update-preflight}

1. Zainstaluj [`n624-latex`](/pl/docs/client/#debian-ubuntu-の-apt-パッケージ) z podpisanego repozytorium APT. Sama instalacja pakietu nie zmienia niczego na serwerze. [Przygotowanie serwera](/pl/docs/self-hosting/#準備するもの)
2. Uruchom `sudo /usr/bin/n624-latex server update-preflight`, a następnie `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Zamiast `VERSION` wpisz numer opublikowanej wersji docelowej.
3. Po aktywacji programu Updater zainstaluj tę samą wersję aplikacji ([`VERSION`](#正式版を適用する)). Tryb **Tylko sprawdzaj i powiadamiaj** pozostanie włączony do czasu ponownego włączenia automatycznej instalacji.

Kontrola wstępna automatycznie rejestruje narzędzia zainstalowane osobno, jeśli plik wykonywalny Node.js i cały pakiet Corepack są zgodne z zawartością wskazanych oficjalnych archiwów. Jeśli używasz innych obsługiwanych wersji lub serwer nie ma dostępu do internetu, [zarejestruj zweryfikowane narzędzia ręcznie](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) i powtórz kontrolę. Jeśli podczas kontroli wstępnej nie można ponownie użyć wymaganej wersji GitHub CLI, serwer musi mieć dostęp do GitHub Releases, aby ją pobrać.

## Starsze wersje

Po każdym kroku sprawdź aktywną wersję Updatera.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Zapisz kopię · v1.7.2](/pl/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [kroki powyżej](#update-preflight)

## Gdy aktualizacja się zatrzyma {#更新が失敗した場合}

W szczegółowym dzienniku sprawdź identyfikator operacji i etap błędu.

- Komunikat `Release vX has no latex-renderer-server-X.tar.gz asset` na starej stronie oznacza, że potrzebna jest kontrola wstępna. Po próbie instalacji upewnij się, że wyszukiwanie aktualizacji kończy się pomyślnie.
- `Update preflight paused.` Jeśli kontrola się zatrzyma, dokończ bieżące zadania lub wymagane odzyskiwanie i powtórz kontrolę. Napraw wskazane narzędzie lub zainstaluj je ponownie z zaufanego pakietu i spróbuj jeszcze raz.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Sprawdź, czy trwają prace konserwacyjne, i przed rozpoczęciem aktualizacji przywróć tryb `normal`.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Postępuj zgodnie z instrukcją [sprawdzania punktu odzyskiwania po awarii](/pl/docs/backups/#更新失敗後の復旧点を確認する).

## Zastosowanie wydania stabilnego {#正式版を適用する}

1. Zaloguj się jako właściciel i otwórz **Administracja → Aktualizacje** (`/admin/updates/`).
2. Przy każdej aktualizacji wpisz dokładną wersję docelową i wybierz **Sprawdź aktualizacje**. Wpisz ją ponownie tuż przed instalacją i sprawdź w oknie dialogowym.
3. Wybierz **Pobierz, zweryfikuj i zaktualizuj**, wpisz powód zmiany i wybierz **Rozpocznij aktualizację**.
4. Zanotuj **identyfikator operacji** i sprawdź, czy stan wskazuje na pomyślne zakończenie.
   - Jeśli aplikacja jest już aktualna, ale trzeba jeszcze zmienić aktualizator, sprawdź wynik tej samej operacji i szczegóły aktualizatora.
   - Operacja trwa także po zamknięciu przeglądarki. Jeśli podczas restartu pojawi się `502`, poczekaj na ponowne połączenie interfejsu.
5. Zaloguj się w innej przeglądarce lub oknie prywatnym. Przekonwertuj typowy dokument, sprawdź pobieranie PDF oraz wersje aplikacji i aktualizatora.

## Powiadomienia i aktualizacje automatyczne {#通知と自動更新}

W zasadach aktualizacji możesz wybrać sprawdzanie z powiadomieniem (domyślnie) lub automatyczne stosowanie po weryfikacji.

- Automatyczne stosowanie obejmuje wyłącznie wydania stabilne.
- Aby przetestować wersję kandydującą w oddzielnym środowisku testowym, podaj jej opublikowany znacznik w formacie `vX.Y.Z-rc.N`.

## Powrót do poprzedniej wersji {#前の版へ戻す}

W tej wersji nie można cofnąć aktualizacji samej aplikacji. Przywróć bazę danych i całą zawartość magazynu ze zweryfikowanego punktu odzyskiwania sprzed aktualizacji wraz ze wskazaną w manifeście punktu odzyskiwania wersją o potwierdzonym pochodzeniu. [odtwarzania danych](/pl/docs/backups/#データを復旧する場合)

Najwyższa wartość `schema_migrations.version` musi odpowiadać numerowi ostatniego pliku w katalogu `deploy/migrations` tej wersji (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Te wersje obsługują podpisane komunikaty bezpieczeństwa TeX. Usuń pozostałe nadpisania Runtime dla v1.7.2. Jeśli ochrona jest wstrzymana, Image Manager wznowi ją po ponownej kontroli. Wstrzymanie może trwać do czasu opublikowania katalogu komunikatów. W takim przypadku kończy się po publikacji lub po aktualizacji do v1.8 albo nowszej.

Tylko przy powrocie do **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** zachowaj Runtime przez nadpisanie ustawień i zapisz dane wyjściowe `--record-recovery-pause` w dzienniku odzyskiwania.

Zobacz [Migracja i odzyskiwanie wcześniejszych wydań](/pl/docs/reference/#旧版からの移行と特殊復旧) oraz [Specyfikacja aktualizatora i zasady przechowywania](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
