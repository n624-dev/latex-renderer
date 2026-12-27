---
slug: cli
category: CLI
title: Преобразование документов и скачивание результатов с помощью CLI
description: Компилируйте TeX в терминале и скачивайте PDF, журналы и изображения страниц.
navOrder: 30
updated: "2026-12-26"
since: "v1.0.0"
revision: "4dd7e91dcfa3"
translatedFrom: "844e98857a91"
---

В папке с файлом `main.tex` выполните `n624-latex main.tex`, чтобы сохранить там же PDF. При первом использовании [установите CLI](/ru/docs/client/) и настройте подключение.

В терминале запустите `n624-latex` без аргументов или выполните `n624-latex menu` (`latex-render menu`). Введите номер действия. Esc или Ctrl+C возвращает назад или закрывает меню. Подключение меняется только на этот сеанс. Нажмите Enter, чтобы отказаться от удаления или замены. При перенаправлении ввода или вывода и с параметром `--json` меню не открывается.

Выберите Project, версию, Job или Source из списка. Нажмите **Ещё** для перехода на следующую страницу. Фильтр по состоянию охватывает все задания учётной записи, включая разовые. Предпросмотры черновиков исключены. Выберите Source для просмотра файлов. Последний выбранный или созданный элемент идёт первым до смены подключения.

В меню можно добавить недостающие файлы или продолжить. Если файла нет, `--check-files` останавливает преобразование до отправки. Повторите `--add-file` для каждого указанного пути. Меняется только отправляемая копия.

В меню установки проверьте параметры удаления или интеграции перед подтверждением. По умолчанию подключения, ключи и навыки сохраняются.

При изменении черновика или требований меню показывает и использует текущую версию. При конфликте сравните и объедините обе копии перед повторной попыткой. После обычного или пробного рендеринга проверьте статус и скачайте результаты или посмотрите ошибку. Для очистки выберите версии и проверьте, что будет удалено и что останется.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Аутентификация {#認証}

Откройте настройки в браузере, чтобы сохранить ключ API.

```sh
n624-latex setup --gui
```

Если открыть браузер нельзя, например в сеансе SSH, зарегистрируйте ключ через **стандартный ввод**, чтобы он не появился в аргументах команды. В Bash или Zsh выполните первую строку, вставьте ключ, нажмите Enter и выполните оставшиеся строки.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

В Windows также доступен [скрытый ввод в установщике](/ru/docs/windows/#インストール).

Следующие команды соответственно проверяют наличие сохранённого ключа и удаляют его.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` показывает адрес фактически используемого сервера и источник учётных данных: имя сохранённого профиля, переменную окружения `LATEX_RENDER_API_KEY` или отсутствие данных. С флагом `--json` доступны поля `origin` и `credentialSource`.

- Если подключение не выбрано явно, `LATEX_RENDER_API_KEY` имеет приоритет перед сохранённым ключом.
- `logout` удаляет выбранный профиль и выводит путь к старому файлу учётных данных, если он остался (JSON: `legacyCredentialPath`). При успешном выполнении `removed` всегда равно true. Поля `profileRemoved` и `legacyRemoved` показывают, что именно удалено.
- `n624-latex auth logout --remove-legacy` удаляет также этот файл, даже если профиля нет. Другие профили сохраняют свои копии. Локальный сервер MCP проверяет учётные данные при каждом вызове. Начатые операции могут завершиться. При необходимости отдельно удалите переменную окружения или отзовите ключ на сервере.

### Выбор сервера {#接続先サーバー}

Команда **`n624-latex connection`** открывает в терминале меню управления подключениями.

1. Добавьте подключение: укажите имя, HTTPS-адрес своего сервера и ключ API, выданный этим сервером. При вводе ключ не отображается.
2. Если подключений несколько, назначьте самое используемое подключением по умолчанию.

`n624-latex main.tex` использует подключение по умолчанию. Команда `n624-latex --profile work main.tex` выбирает другое подключение только для одного запуска. Для Local MCP задайте `LATEX_RENDER_PROFILE=work` в среде его запуска.

Чтобы использовать ключ, сохранённый прежней версией, выберите **Import saved key** и подтвердите сервер, к которому он относится. Для автоматизации выполните `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Сохранённый ключ используется только с подтверждённым сервером.

Чтобы зарегистрировать сервер без запросов, передайте ключ через стандартный ввод.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

В CI можно вместе задать `LATEX_RENDER_BASE_URL` и `LATEX_RENDER_API_KEY`. Если подключение выбрано явно, используется сохранённый в нём ключ.

## Настройка и диагностика {#セットアップと診断}

Откройте настройки подключения и интеграций с помощью `n624-latex setup`. При проблемах с подключением сначала проверьте состояние следующими командами. Если `n624-latex` не найдена, см. [Установка и PATH](/ru/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` проверяет установку и учётные данные в режиме чтения и не выводит значение ключа API. При обнаружении проблем возвращается код выхода `2`.

| Установка | Обновление и восстановление |
| --- | --- |
| APT | [Обновите через APT](/ru/docs/client/#apt-版の更新) или [переустановите](/ru/docs/client/#状態確認と修復) повреждённые пакеты. [Зарегистрируйте Local MCP вручную](/ru/docs/mcp/#local-mcpの登録). |
| Homebrew | [Обновите через Homebrew](/ru/docs/client/#homebrew-版の更新) или [переустановите](/ru/docs/client/#状態確認と修復) повреждённые пакеты. Настройте интеграции ИИ с помощью `n624-latex setup`. |
| Загружаемый установщик | [Обновите из настроек](/ru/docs/client/#配布インストーラー版の更新). Восстановите управляемые интеграции и сценарии запуска с помощью `n624-latex setup repair`. |

Для удаления воспользуйтесь [инструкцией для вашего способа установки](/ru/docs/client/#アンインストール). Интерфейс настройки работает локально и закрывается при выходе из CLI.

## Рендеринг {#レンダリング}

### Прямое преобразование файла TeX {#tex-ファイルを直接変換する}

Укажите `.tex` в каталоге проекта, чтобы создать PDF. Ссылайтесь на изображения, библиографию и локальные `.sty` по относительным путям.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Если не указать `-o`, PDF с тем же базовым именем, например `main.pdf`, сохранится в каталоге запуска команды.
- При ошибке LaTeX выводятся файл, строка и идентификатор задания, которые удалось определить. Если компиляция или скачивание не удались, последний успешно сохранённый PDF остаётся на месте.

#### Выбор движка LaTeX {#latex-のエンジンを選ぶ}

Чтобы использовать XeLaTeX, запишите имя движка перед именем файла.

```sh
n624-latex xelatex main.tex
```

Если движок не указан, CLI ищет в начале документа `% !TeX program = xelatex` или
`% !TEX TS-program = xelatex`. Если директив нет, проверяется
`.n624-latex.json` в корне проекта. Этот файл можно хранить
в Git, чтобы на разных компьютерах использовался один и тот же движок.

```json
{"engine":"xelatex"}
```

По умолчанию используется LuaLaTeX. Для pLaTeX и upLaTeX
в среде выполнения сервера должна быть установлена коллекция для японского языка.

| Движок | Что проверить при переносе документа |
| --- | --- |
| LuaLaTeX | Проверьте настройки документов, использующих `fontspec` или LuaTeX-ja. |
| pdfLaTeX | `fontspec` не поддерживается. Используйте настройки шрифтов для pdfLaTeX. |
| XeLaTeX | Поддерживает `fontspec`. Проверьте, нет ли пакетов, рассчитанных только на LuaTeX. |
| pLaTeX / upLaTeX | Используйте японский класс документа для выбранного движка. Для `jsarticle` в upLaTeX укажите опцию класса `uplatex`. |

Обработка библиографии зависит от пакетов и конфигурации документа. Включите `.bib` и собственные `.bst`. В документах BibTeX для pLaTeX и upLaTeX используются соответственно pBibTeX и upBibTeX. Результаты проверки PDF, SVG и координат SVG приведены в [среде рендеринга](/app/environment/).

### Преобразование ZIP или получение нескольких выходных файлов {#zip-複数の出力を指定する}

Используйте подкоманду `render` для преобразования ZIP или скачивания полного набора результатов, включая журналы, изображения страниц и SVG.

Добавьте `--engine xelatex` к `render` или `projects save`. По умолчанию используется LuaLaTeX. `projects render` запускает сохранённый движок в текущей среде. `jobs get` показывает `runtimeDigest`, а при смене среды также `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Примеры**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Путь по умолчанию — текущий каталог, значение `--entrypoint` по умолчанию — `main.tex`. CLI подготавливает входной набор из не более чем 500 файлов и ожидает завершения. Точкой входа может служить относительный путь к файлу `.tex`. Сервер проверяет безопасность пути и наличие файла.
- С `--svg` также извлекаются внешние математические выражения и рисунки TikZ верхнего уровня в виде отдельных SVG.

### Повторное использование исходников для нескольких документов {#同じ入力から複数の文書を作る-source-の再利用}

Если в каталоге или ZIP несколько главных документов, загрузите исходники один раз с помощью `source upload` и повторно используйте их идентификатор. Для каждого задания указывайте отдельную выходную папку (`--output`).

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Можно также узнать срок хранения загруженных исходников, просмотреть список файлов и сохранить исходный ZIP или один файл. Если файл с таким именем уже есть, команда завершится, не заменяя его. Для версии сохранённого проекта используйте `projects source`.

```sh
n624-latex source list [--cursor <nextCursor>]
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Очистка каталога назначения, исключения и повторные загрузки
>
> - Используйте отдельный каталог для результатов. Клиент проверяет путь перед загрузкой файлов или отправкой задания и повторно при сохранении. Он копирует содержимое остальных файлов и заменяет весь каталог. Номера inode меняются, поэтому перезапустите наблюдение за файлами. Файлы с несколькими жёсткими ссылками не принимаются. В системах POSIX новые каталоги получают права доступа 0700. Если файловая система поддерживает восстановление временных меток файлов, клиент восстанавливает их с возможной потерей точности.
> - **Очистка прошлых результатов.** При повторной загрузке результатов того же задания локальные файлы сохраняются, даже если сервер больше не показывает их в списке. Если срок хранения всех результатов успешного задания истёк, команда завершается с кодом `1`, оставляя файлы без изменений. Для другого задания удаляются только созданные программой файлы, которые указаны в предыдущем `job.json` и отсутствуют в новом результате.
> - **Проверка места назначения.** Пути с символическими ссылками отклоняются. В системах POSIX проверяются также владелец и права записи для группы и прочих пользователей. В Windows проверка битов режима POSIX пропускается.
> - **Исключение выходного каталога.** Если `--output` обозначает подкаталог проекта, из следующего ZIP исключается именно этот каталог. Папки с похожими именами остаются в архиве. Корень проекта нельзя использовать в качестве места назначения.
> - **Повторные загрузки.** Если сервер хранит действительный ZIP с тем же владельцем и SHA-256, он вернёт `uploadRequired: false` и пропустит передачу. Только этот владелец может использовать идентификатор исходников в дальнейших заданиях.

## Сохранённые проекты и версии {#保存projectと改訂}

С помощью CLI можно управлять сохранёнными на сервере проектами и версиями и повторно их компилировать. Проекты общие для веб-приложения, API, MCP и других ключей того же пользователя. Для временных операций `render` и `source upload` не требуется сохранять проект.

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

- **`create`** Если ответ потерян, повторите `projects create` в течение 24 часов с тем же именем и ключом `--idempotency-key`. Если ключ не указан, CLI создаёт его и показывает при ошибке соединения.
- **`save`** подготавливает каталог или ZIP в качестве входного набора и сохраняет в проекте неизменяемую версию. С `--svg` начальные форматы вывода версии — PDF и SVG.
- **`render`** создаёт задание из сохранённой версии. Только `--svg` переопределяет параметры вывода. Если ответ на отправку потерян, в течение 24 часов повторите команду с теми же параметрами и значением `--idempotency-key` из сообщения об ошибке. Для нового задания используйте новый ключ.
- **`list`, `get` и `jobs`** принимают `--cursor` для получения следующей страницы.
- **`delete`** скрывает проект в списке. Существующие задания не удаляются немедленно.

### Общий черновик {#cli-draft}

Используйте версию из `show`. Скачайте текст UTF-8 в новый файл, отредактируйте его и передайте парами пути в черновике и локальные файлы. Для просмотра или сохранения используйте полученную версию. При конфликте скачайте отдельную копию и объедините изменения.

`draft show` — Чтобы читать список файлов черновика по страницам, задайте `--page-size` (1–50). Передавайте `nextCursor` в `--cursor`, пока `nextCursor` не станет `null`. При ошибке `DRAFT_VERSION_CONFLICT` отбросьте полученные страницы и начните заново без `--cursor`.

`draft put` — До 100 файлов за раз, до 1 МиБ на файл и 4 МиБ в сумме.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Требования к документу {#cli-requirements}

Для `edit` укажите весь массив `conditions.entries` и версию (0, если не задана). Для `check` передайте запрос на проверку среды.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Возможности, пакеты и шрифты среды {#cli-renderer}

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Изменить хранение результатов {#project-output-retention}

`hours` задаёт срок для новых заданий. `inherit` возвращает текущее значение по умолчанию. С `target` проверьте `plan.job` перед изменением задания. При сокращении срока он может истечь сразу.

[Показать настройки хранения результатов проекта](/ru/docs/projects/#project-output-retention). Проверьте и объясните последствия. Повторите с `--plan-hash` только после подтверждения. При снятии защиты срок может истечь сразу. `release-all` снимает всю дополнительную защиту. Итоговая версия остаётся под защитой. Перед `pin` включите режим `individual`. Команда `release` доступна в любом режиме.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Окончательная версия проекта {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Окончательная версия проекта](/ru/docs/projects/#project-final-version)

### Проверка хранилища и очистка версий {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

- **`storage`** показывает объём исходных файлов, результатов и резерва, версии, черновики и задания, использующие каждый набор исходных файлов, и лимит вашей учётной записи. Фактическое использование диска не измеряется.
- **`plan-cleanup`** только проверяет выбранные версии и ничего не удаляет. Версию можно удалить, если поле `reasons` пустое. `estimatedSourceBytes` — объём, который можно освободить позже. `sharedSourceBytes` останется занятым, потому что те же исходные файлы используют другие версии, черновики или задания.
- **Сохраняемые версии.** Нельзя удалить последнюю и принятую версии, версии, защищённые командой `protect`, версии с записанной проверкой PDF, начальную версию черновика и версии, на которые ещё ссылается история заданий.
- **`cleanup`** требует те же версии, что и план, и его `planHash`. Если ссылки или защита с тех пор изменились, команда ничего не удалит и покажет причины. Место освобождается после окончания срока хранения и защиты резервных копий. `cleanup-status` показывает результат в течение 24 часов.
- **Права.** Для проверки и плана нужно `render:project:read`, для `cleanup` — `render:project:delete`, для изменения защиты — `render:create`.

## Операции с заданиями {#ジョブ操作}

В меню Jobs можно посмотреть сведения о сборке. При сравнении PDF оставьте поле SHA-256 пустым, чтобы прочитать значение из манифеста. Для команды нужны оба хеша.

Для `jobs list` требуется `render:read:own`. Для следующей страницы используйте `--cursor <nextCursor>`. Задайте `--page-size` от 1 до 100 (по умолчанию 50).

После автоматической очистки задания остаются в истории до конца срока хранения записи. Если `status` и `detailAccess` имеют значение `expired`, подробности недоступны.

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
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Проверьте входные данные, условия и замеры по этапам. Задайте `--limit` и передайте `page.nextOffset` в `--offset` для следующей страницы.
- `jobs compare` (`render:pdf:inspect`) — Сначала запросите проверку каждого PDF и дождитесь обоих отчётов. Укажите ID заданий и SHA-256 файлов PDF для сравнения двух отчётов. Проверьте отдельно метаданные, текст и изображения страниц. Один лишь хеш не гарантирует воспроизводимость. PDF и SVG могут различаться.

- **Скачивание и ожидание.** Эти команды обновляют краткоживущий токен с помощью ключа API. `jobs download` ждёт окончания задания, прежде чем заменить сохранённый набор. Если ожидание не удалось или было прервано, прежний набор сохраняется. `delete` применяется только к завершённым заданиям.
- **Сохранение исходников вместе с результатами.** `jobs download --include-source` сохраняет исходный ZIP как `<sourceId>.zip` рядом с результатами. Если исходники недоступны, команда сообщает причину и ничего не сохраняет.
- **Повтор всего задания.** `jobs retry` ставит в очередь новое задание с исходниками, главным файлом, движком и форматами вывода завершённого задания. Исходники должны ещё храниться, а действующий ключ рендеринга этого задания (в том числе полученный при смене ключа) должен иметь право `render:create`. Если в течение 24 часов повторить тот же ID задания и `--idempotency-key`, вернётся то же новое задание. Ключ состоит из 16–200 букв ASCII, цифр и символов `.`, `_`, `:` или `-` и начинается с буквы или цифры. Если ключ не указан, CLI создаёт его и показывает в ошибке, когда не может подтвердить отправку. С `--json` результат содержит `jobId`, `retryOfJobId` и текущий `status`. Код выхода `0` означает приём или успешный повтор запроса, `1` — ошибку CLI или API, `130` — нажатие Ctrl+C во время отправки. Завершение проверяйте командой `jobs get` с новым ID.
- **Предельное время операции.** На загрузку, рендеринг и скачивание вместе отводится 30 минут. Сервер может продолжить обработку принятого задания и после этого. Продолжайте с тем же ID задания через `jobs get` или `jobs download`.
- **Получение дополнительных PNG.** Изначально создаётся только первая страница. Обычное скачивание возвращает уже созданные PNG. Используйте, например, `--preview-page 2 5` для создания указанных страниц, проверки их размера и SHA-256 и сохранения. Это не перекомпилирует PDF и не продлевает срок хранения.
- **Досрочное скачивание PDF и повтор SVG.** В заданиях PDF и SVG используйте `--pdf-only` для получения PDF до готовности SVG. Если ошибкой завершилось только извлечение SVG, PDF сохраняется, а результат считается частичным. `retry-svg` повторяет только извлечение. Доступно 8 попыток, включая первую, без продления срока хранения. Если среда выполнения изменилась, создайте новое задание. См. [Доступность PDF до окончания задания и повторное извлечение SVG](/ru/docs/api/#pdfの先行公開とsvgの再試行).
- **Повторные попытки при сетевых сбоях.** При временных ошибках опрос состояния повторяется. Ошибки аутентификации и доступа возвращаются немедленно. Если CLI перестал ждать, сервер может продолжать работу. Проверьте тот же `<jobId>`, прежде чем создавать новое задание. См. [Ожидание и повторные запросы CLI](/ru/docs/reference/#cliの待機と再試行).

## Выходные файлы {#成果物}

О раннем скачивании PDF, выборе страниц PNG и повторном извлечении SVG см. [Получение PDF, PNG и SVG](/ru/docs/outputs/).

| Путь | Содержимое |
| --- | --- |
| `.render/result.pdf` | Успешно созданный PDF |
| `.render/compile.log` | Журнал компиляции LaTeX |
| `.render/errors.json` | Структурированные сведения об ошибках |
| `.render/job.json` | Итоговое состояние задания |
| `.render/previews/page-N.png` | Предварительный просмотр не более чем 100 страниц |
| `.render/svg/manifest.json` | Соответствие SVG положениям в исходниках и координатам PDF |
| `.render/svg/objects/*.svg` | Отдельный SVG для выражения или рисунка TikZ |

## Вывод JSON {#json出力}

Добавьте `--json` к любой команде, чтобы вывести в стандартный поток один объект JSON без сообщений о ходе выполнения. Используется тот же результат `client-core`, что и при обычном выводе. Ключи API и краткоживущие токены исключены.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Схемы для успеха и ошибок, а также коды выхода см. в разделе [Формат JSON в CLI](/ru/docs/reference/#cliのjson形式).

## Дополнительные шрифты {#追加フォント}

Загруженные шрифты личные. Только администраторы могут делиться своими шрифтами. Другие пользователи смогут прочитать оригинал через TeX. Открывайте доступ только при разрешённом распространении.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Выберите шрифт по ID. Можно указать несколько раз. Для дополнительных шрифтов нужен LuaLaTeX или XeLaTeX. Выберите не более 16 шрифтов (64 MiB).

Можно использовать отдельные файлы Regular и Bold одного семейства. Имена файлов и названия начертаний должны различаться. Должны отличаться насыщенность, наклон или ширина. Вариативный шрифт выбирайте без других шрифтов того же семейства.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Список и сведения о шрифтах
- `render:fonts:write` — Загрузка, отключение и удаление шрифтов
- `render:fonts:share` — Открыть доступ всем (только администраторы)

- Проверить необходимые шрифты (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Только для администраторов (`render:fonts:write` + `render:fonts:share`)
  - Экспортировать пакет шрифтов — `fonts export pack.bin <id> [ids...]`
  - Импортировать пакет шрифтов — `fonts import pack.bin`
  - Проверить хранилище шрифтов — `fonts diagnose` → `plan`
  - Очистить просроченные загрузки — `fonts diagnose --repair <plan>`

Проверьте, разрешает ли лицензия использование на сервере, встраивание и общий доступ. Загружайте файлы по одному без архива.

Для вариативных шрифтов используйте LuaLaTeX. Цветные шрифты не поддерживаются. `fonts show <id>` → `engines`.

## Журнал аудита {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` показывает ошибки, включая отказы и превышение времени. JSON сохраняет каждое событие и добавляет `outcome`.
