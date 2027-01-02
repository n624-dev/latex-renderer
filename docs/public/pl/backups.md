---
slug: backups
category: Własny serwer
title: Tworzenie, weryfikowanie i odtwarzanie kopii zapasowych
description: Czym różnią się kopie okresowe od punktów odzyskiwania aktualizacji, jak zweryfikować archiwum i odtworzyć dane.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "9f69e236a15e"
translatedFrom: "225ea26d73c0"
---

## Zawartość kopii {#何が保存されるか}

Zaplanowane kopie zapasowe zawierają oryginalne pliki PDF i SVG przechowywane długoterminowo. Po usunięciu plików roboczych pozostają one w istniejących kopiach do czasu ich wygaśnięcia.

| Rodzaj | Zawartość | Zastosowanie |
| --- | --- | --- |
| **Kopia okresowa** | Baza SQLite i wejściowe archiwa ZIP wskazane przez aktywne rewizje, szkice i tworzone podglądy, pliki PDF i SVG zachowane bezterminowo w projektach | Ochrona bazy danych, projektów i edytowanych dokumentów |
| **Punkt odzyskiwania aktualizacji** | SQLite tuż przed aktualizacją, cały magazyn aplikacji i informacje o wcześniejszych wersjach | Badanie awarii i odtwarzanie poprzedniego stanu |
| **Osobna kopia konfiguracji hosta** | Pliki takie jak `/etc/latex-renderer/`, klucze prywatne, certyfikaty TLS i stan Akebi | Odbudowa hosta po awarii |

- W podglądzie przywracania `finalFiles` zlicza każdy plik tylko raz.
- Po odtworzeniu kopii okresowej otwórz projekt w edytorze, aby ponownie wygenerować podgląd. Wyniki zadań tymczasowych oraz robocze pamięci podręczne nie wchodzą w skład kopii.
- Zabezpiecz osobno konfigurację, certyfikaty i klucz deszyfrujący (tożsamość age). **Przechowuj zaszyfrowane kopie i klucz w różnych bezpiecznych miejscach, by jedno zdarzenie nie pozbawiło Cię obu.**

## Ręczne tworzenie kopii {#手動で作成する}

1. Zaloguj się jako właściciel i otwórz **[Administracja → Kopie zapasowe](/admin/backups/)**.
2. Wybierz **Utwórz kopię zapasową** i potwierdź. W sekcji **Najnowsza kopia** sprawdź godzinę i rozmiar.
3. Jeśli na serwerze jest klucz deszyfrujący, serwer domyślnie automatycznie weryfikuje każdą nową kopię. Aby ponowić weryfikację, wybierz **Zweryfikuj najnowszą kopię**. Sprawdź godzinę w sekcji **Ostatnia udana weryfikacja**. W sekcji **Zapisane kopie** sprawdź datę utworzenia kopii ze stanem **Zweryfikowano**.
4. W sekcji **Następne czyszczenie** sprawdź daty kopii do usunięcia. Przed zapisaniem limitów sprawdź daty w sekcjach **Kopie do usunięcia** i **Kopie do zachowania**.

### Tworzenie i sprawdzanie kopii z wiersza poleceń {#コマンドで作成-検証する}

Skonfiguruj w kliencie klucz Admin API właściciela, a następnie zleć utworzenie kopii.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Strona administracyjna i terminal pokazują terminy następnej kopii, weryfikacji i czyszczenia systemu według systemd. [Zmiany uprawnień od v1.12.2 Stable](/pl/docs/updates/#permission-changes)

Właściciele widzą przyczynę na stronie kopii i w otwartych powiadomieniach. Błąd pozostaje widoczny podczas oczekiwania i tworzenia następnej kopii. Znika po udanym wykonaniu kopii. Czas następnego automatycznego uruchomienia widać tylko wtedy, gdy jest znany.

| Pole | Znaczenie |
| --- | --- |
| `insufficient_space` | Zabrakło wolnego miejsca. |
| `timeout` | Upłynął limit czasu tworzenia kopii zapasowej. |
| `mismatch` | Porównanie wykazało niezgodność. |
| `key` | Wystąpił problem z kluczem kopii zapasowej. |
| `conflict` | Wystąpił konflikt z inną operacją. |
| `data_growth` | Podczas tworzenia kopii zapasowej przybyło danych. |
| `other` | Tworzenie kopii zapasowej nie powiodło się z innego powodu. |

Aby ponowić weryfikację, uruchom `n624-latex admin backup verify`. Poleceniem `n624-latex admin backup status` sprawdź nazwę pliku i czas w `latestVerification`. Serwer zapisuje kopię w `BACKUP_DIRECTORY`, domyślnie `/var/lib/latex-renderer/backups`. W starszych klientach bez polecenia `backup` użyj opisanej wyżej strony administracyjnej.

W sekcji **Pojemność i terminy** konfiguracji serwera wybierz codziennie o 02:15 (domyślnie), co 12 godzin o 02:15 i 14:15 albo co tydzień w niedzielę o 02:15. Godziny podano w strefie czasowej serwera.

Przy pierwszej instalacji kreator może utworzyć pierwszą kopię i na podstawie jej rozmiaru oraz wolnego miejsca zaproponować limity przechowywania. Sprawdź i zatwierdź limity oraz listę do usunięcia, aby włączyć czyszczenie. Możesz też zakończyć konfigurację i wrócić do tego kroku później. Przy instalacji nieinteraktywnej użyj [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` pokazuje ustawiony harmonogram, proponowane limity i bieżący plan lokalnego przechowywania. Podaj razem `--max-age-days`, `--max-generations` i `--max-total-bytes`, aby zobaczyć podgląd listy do usunięcia i ostrzeżeń. Po sprawdzeniu użyj `backup retention set` z tymi samymi limitami, zwróconym `previewToken` w `--preview-token`, `--reason` i `--yes`. Po aktualizacji również istniejące zasady czekają na to zatwierdzenie. Zatwierdzenie od razu uruchamia czyszczenie, a potem powtarza je po każdej udanej kopii. Najnowsze archiwum oraz najnowsze archiwum ze sprawdzonym odtworzeniem są chronione. Przesłane kopie podlegają własnym zasadom przechowywania.

Aby pozostawić wolne miejsce dla innych zadań, otwórz w konfiguracji serwera **Pojemność i terminy** → **Ustawienia zaawansowane** i podaj w bajtach rezerwy dla obszaru roboczego i miejsca docelowego kopii. Obie wynoszą domyślnie `0` i są dodawane do szacowanego miejsca. Jeśli obie lokalizacje są w tym samym systemie plików, kontrola sumuje oba oszacowania i stosuje większą rezerwę. Ustawienia obowiązują od następnej kopii. Odpowiednie ustawienia `sudo n624-latex server config` opisano w [dokumentacji konfiguracji serwera](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Sprawdzenie na innym hoście {#別のホストで検証する}

1. Skopiuj archiwum `.tar.age` na host weryfikacyjny z systemem Linux. Przygotuj GNU `tar`, `age`, obsługiwaną wersję Node.js (24 lub 26) z `node:sqlite` oraz klucz deszyfrujący. Przy długim przechowywaniu umieść archiwum i klucz osobno.
2. [Pobierz, zweryfikuj i rozpakuj dystrybucję serwera](/pl/docs/self-hosting/#v1-6-9をダウンロードして検証) w wersji użytej do utworzenia kopii. Dostosuj `asset=` do wartości `version=`. Podaj tę wersję w pierwszym `version=`, ustaw `release_dir` na rozpakowany katalog i uruchom skrypt z dystrybucji.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Komunikat `restore_test.completed` wskazuje na zakończenie weryfikacji. Test sprawdza spójność SQLite i wejściowych ZIP rozpakowanych w miejscu tymczasowym. W nowszych kopiach `application.version` i `application.commit` wskazują wersję, która utworzyła kopię. W przypadku starszych kopii z `application: null` sprawdź używaną wtedy wersję we własnych zapisach. Możesz też sprawdzić kopię zewnętrzną, pobierając ją z miejsca przechowywania.

- `projectFinalArtifactCount` — pliki PDF i SVG zachowane bezterminowo w projektach

## v1.7.2 Zapisz kopię {#save-172}

Po pierwszej aktualizacji do v1.7.3 skopiuj sprawdzony punkt przywracania v1.7.2 poza katalog objęty automatycznym czyszczeniem, zanim przejdziesz dalej. Domyślnie zachowywane są dwa punkty. Zastąp `POINT_ID` identyfikatorem dla `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Sprawdzanie punktu odzyskiwania po awarii {#更新失敗後の復旧点を確認する}

Jeśli po nieudanej aktualizacji widzisz `RECOVERY_REVIEW_REQUIRED`, sprawdź stan punktu odzyskiwania z uprawnieniami administratora.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Sprawdzanie stanu w starszych wersjach
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Przed kontrolą wstępną)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Porównaj identyfikator punktu (`POINT_ID`), wersje aplikacji i aktualizatora, schemat bazy oraz stan usług. Jeśli musisz odtworzyć dane, najpierw zabezpiecz archiwum i bieżącą konfigurację w innym miejscu.
2. Uruchom `acknowledge` dopiero po ustaleniu, że odtwarzanie danych jest zbędne i można zwolnić ochronę punktu.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Przed kontrolą wstępną)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` kończy przegląd i wznawia usługi, gdy są spełnione warunki. Jeśli zamierzasz odtworzyć dane, pozostaw ochronę punktu i przejdź dalej.

## Odtwarzanie danych {#データを復旧する場合}

**Przywróć kopię zapasową**

`sudo n624-latex server setup --cui`

Używaj tylko lokalnego archiwum z zaufanej lokalizacji. Odszyfrowanie za pomocą `age` i sprawdzenie integralności nie dowodzą, kto utworzył archiwum.

Zastępuje bazę danych, konta, zadania i dane wejściowe. Późniejsze zmiany i pliki spoza kopii zostaną utracone. Na serwerze podaj nazwę lokalnej kopii z tej samej wersji. Sprawdź `lostOrChanged` i zastąp `ID` wartością `approval`. Po przerwaniu uruchom `recover`. Sprawdź dostęp przed zdjęciem blokady.

`server restore` zastępuje `storage/fonts/` zweryfikowanymi zarejestrowanymi czcionkami z tej samej kopii co baza danych. Jeśli starsza kopia nie zawiera czcionek, podgląd pokazuje `restoreFonts: false`, a obecne czcionki pozostają bez zmian.

Jeśli w wyniku widnieje `fontsourcePaused: true`, może brakować danych z pierwszej kontroli. Wstrzymane są tylko pobieranie i aktualizacje z Fontsource. Przywrócone czcionki i dokumenty nadal działają.

Może brakować wpisów utworzonych po wykonaniu kopii zapasowej. Jeśli nie zachował się wpis dla danej wersji pliku, następne pobranie, które przejdzie kontrolę, zostanie uznane za pierwsze. Wszystkie zachowane skróty nadal muszą się zgadzać.

W panelu administracyjnym otwórz [Czcionki](/admin/fonts/) i sprawdź zapisane pliki lub uruchom `n624-latex admin system preview-fontsource`. Po pomyślnej kontroli potwierdź raz w tym samym interfejsie. W wierszu poleceń użyj `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` ze zwróconym tokenem. Niezgodność blokuje potwierdzenie.

`BACKUP_INPUT_UNAVAILABLE` — Anulowano zadanie, ponieważ w kopii zapasowej brakowało danych wejściowych.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Zmiany wprowadzone po wykonaniu kopii zostaną utracone. W tej wersji nie można cofnąć aktualizacji samej aplikacji. Przećwicz odtwarzanie na hoście testowym przed wykonaniem go w środowisku produkcyjnym.

1. **Wybierz punkt docelowy i zabezpiecz stan bieżący.** Znajdź kopię i wersję aplikacji zgodną z jej schematem. Przed zmianami w środowisku produkcyjnym zachowaj oddzielnie bieżącą bazę, magazyn plików i konfigurację.
2. **Zatrzymaj usługi.** Używając wspólnej blokady administracyjnej, zatrzymaj wszystkie usługi i czasomierze zapisujące do bazy lub magazynu, aby uniknąć konfliktu z aktualizacją lub czyszczeniem.
3. **Rozpakuj i zweryfikuj.** Odszyfruj i rozpakuj archiwum do pustego prywatnego katalogu i sprawdź jego integralność. W przypadku punktu aktualizacji porównaj także zarządzany przez roota `summary.json` z manifestem wewnątrz archiwum.
4. **Przywróć jeden stan z przeszłości.** SQLite oraz magazyn plików wejściowych i wyników muszą pochodzić z **tego samego punktu odzyskiwania**. W przypadku kopii okresowej umieść każdy ZIP w zweryfikowanym położeniu `storage_key` wskazanym przez odtworzoną bazę. Użyj odpowiednich wersji, plików konfiguracyjnych, właścicieli i uprawnień. Przywróć każdy plik z `projectFinalArtifacts` pod zweryfikowaną ścieżką `storagePath` względem katalogu głównego magazynu.
5. **Przywróć zarejestrowane czcionki.** Przywróć każdą czcionkę z `manifest.fonts` pod zweryfikowaną ścieżką `storagePath` względem katalogu głównego magazynu. Ustaw tego samego właściciela i takie same uprawnienia jak dla pozostałych plików w magazynie. W przypadku starszej kopii bez czcionek pozostaw `storage/fonts/` bez zmian.
6. **Uruchom i sprawdź.** Sprawdź logowanie, konwersję zapisanego projektu, pobieranie wyników i utworzenie kolejnej kopii. Jeśli eksport dziennika audytu zatrzyma się z powodu niezgodności pozycji, skorzystaj z [odzyskiwania dzienników audytu](/pl/docs/reference/#監査ログの復旧).

Zobacz [Format i weryfikacja kopii operacyjnych](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) oraz [Projekt punktów odzyskiwania aktualizacji](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Klucze podpisywania biletów {#ticket-keys}

Przywracanie zachowuje klucze serwera docelowego i późniejszy termin końca blokady z obu baz danych.
