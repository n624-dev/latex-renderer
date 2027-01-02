---
slug: api
category: API
title: Публичный API
description: Отправьте ZIP по HTTP, проверьте состояние преобразования и скачайте PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "5819066f700a"
translatedFrom: "ce91cc588729"
---

## Порядок работы {#利用の流れ}

Подготовьте ключ API рендеринга (`lrk_...`) и [совместимый ZIP-архив](/ru/docs/projects/#構成). Полный процесс можно проверить с помощью [примера с curl](#curlの例).

1. **Зарезервируйте исходники.** Вычислите размер ZIP в байтах и его SHA-256. Зарезервируйте набор файлов (Source) с помощью `POST /api/v1/source-tickets`.
2. **Загрузите ZIP.** Только если `uploadRequired` имеет значение `true`, отправьте ZIP по возвращённому URL с краткоживущим `uploadTicket` методом `PUT`. Если у того же пользователя уже есть действительный идентичный ZIP, он будет использован повторно.
3. **Создайте задание.** Передайте в запрос подготовленный `sourceId` и относительный путь к главному документу (`entrypoint`) на `POST /api/v1/render-tickets`. Для разовой операции также подходит [прежний порядок](#ジョブ作成), объединяющий шаги с 1 по 3.
4. **Проверьте состояние и скачайте результат.** Используйте краткоживущий `jobTicket` для периодического опроса `GET /api/v1/jobs/{jobId}` и получения PDF и других файлов по завершении.

Определения OpenAPI описывают [резервирование и создание заданий (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) и [загрузку исходников и скачивание результатов (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Аутентификация и области доступа {#認証とスコープ}

Передавайте все учётные данные в HTTP-заголовке `Authorization: Bearer <TOKEN>`.

- **Ключ API (`lrk_...`).** Нужен для резервирования исходников, создания заданий, работы с проектами, повторной выдачи токенов заданий (`job-tickets`) и повторного извлечения SVG.
  - `render:create` позволяет создавать задания, создавать, переименовывать и удалять проекты, сохранять версии и настраивать их защиту.
  - `render:read:own` позволяет обновлять краткоживущие токены собственных заданий и просматривать проекты и историю.
  - `render:project:read` — чтение файлов, различий и ZIP Source сохранённых версий, просмотр объёма хранилища проекта и планирование очистки версий. Выберите это право явно при выпуске ключа.
  - `render:project:state:read` — чтение условий документа, принятой версии и записей о проверке PDF.
  - `render:project:state:write` — изменение условий документа, принятие версии и запись о проверке PDF.
  - `render:project:delete` — выполнение очистки сохранённых версий.
  - `render:draft:read` — чтение метаданных и файлов общего черновика.
  - `render:draft:write` — открытие, изменение и сохранение общих черновиков.
  - `render:pdf:inspect` — запрос и чтение результатов инспекции PDF для заданий этого ключа.
  - `render:fonts:prepare` — Local MCP сможет получать и регистрировать только личные шрифты владельца ключа. Без этого разрешения инструмент не появится в списке. Также нужны `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. При замене ключа, обновлении или повторном подключении разрешение к существующим ключам не добавляется. [Изменения прав с версии v1.12.2 Stable](/ru/docs/updates/#permission-changes)
- **Краткоживущие токены (`uploadTicket` и `jobTicket`).** Используются для загрузки ZIP, проверки состояния, отмены, скачивания файлов и удаления задания. Для отмены или удаления по обновлённому билету ключу также нужно право `render:create`.

Права на чтение или изменение состояния документа и на очистку версий выберите явно при выпуске ключа.

> [!WARNING]
> Не включайте ключ API, `uploadTicket` и `jobTicket` в журналы, строки запросов URL и входные ZIP-архивы.

После смены ключа API в интерфейсе администрирования новый ключ может для существующих заданий обновлять токены, повторно получать ответ о создании с тем же `Idempotency-Key` и повторять извлечение SVG. Старый ключ и его токены сразу перестают действовать. Задания в очереди могут продолжиться, если у нового ключа есть право на рендеринг. Это относится к сменам, выполненным после обновления.

Независимо выпущенные ключи получают для этих операций `404`, даже если принадлежат той же сервисной учётной записи. Если ключ скомпрометирован, отзовите его. Исходники и сохранённые проекты пользователя общие для всех его ключей, и из общих исходников можно создать новое задание. Если у записи в истории указано `detailAccess: "different_connection"`, откройте подробности через подключение, которому принадлежит задание.

## Конечные точки API {#apiエンドポイント}

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | История заданий (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Проверить, отвечает ли шлюз. Аутентификация не нужна. HEAD не возвращает тело ответа. |
| `GET` | `/api/v1/source-tickets` | Получить текущие ограничения ZIP с ключом API для рендеринга |
| `POST` | `/api/v1/source-tickets` | Зарезервировать исходники или использовать имеющийся ZIP того же пользователя |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Загрузить и проверить входной ZIP |
| `GET` | `/api/v1/sources/downloads/list` | Список исходных файлов для разовых сборок, сначала новые (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Получить состояние, срок хранения и список файлов для разовой сборки |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Скачать исходный ZIP-архив для разовой сборки |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Скачать исходные байты файла, указанного в `path` |
| `POST` | `/api/v1/render-tickets` | Создать задание из подготовленных исходников, повторить SVG или зарезервировать загрузку для одного задания |
| `POST` | `/api/v1/job-tickets/{jobId}` | Повторно выдать `jobTicket` для своего задания |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Получить результаты завершённого задания одним ZIP (с исходниками при `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Загрузить ZIP напрямую в прежнем процессе для одного задания |
| `GET` | `/api/v1/jobs/{jobId}` | Получить состояние и ошибки задания |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Отменить задание в очереди или в работе |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Получить PDF, журналы, структурированные ошибки или SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Получить изображение для предварительного просмотра `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Пометить завершённое задание для удаления |
| `GET` / `POST` | `/api/v1/projects` | Перечислить или создать сохранённые проекты |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Посмотреть детали и версии, переименовать или удалить проект (скрыть запись) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Получить метаданные и список файлов общего черновика |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Прочитать текст из указанной версии черновика |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Открыть общий черновик |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Применить набор изменений к точно указанной версии черновика |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Создать или повторно использовать предпросмотр PDF указанной версии |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Сохранить черновик как неизменяемую версию |

### Среда, шрифты и диагностика {#api-environment}

Результаты с пометкой `not_checked` не проверены. Поиск пакетов также может найти названия дистрибутивов и вспомогательные файлы.

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Получить сведения о среде рендеринга и ограничениях |
| `GET` | `/api/v1/environment/profiles` | Получить профили подготовки документов и состояние их проверки |
| `POST` | `/api/v1/environment/packages/check` | Проверить, установлены ли указанные пакеты |
| `GET` | `/api/v1/environment/packages/search` | Найти названия пакетов |
| `GET` | `/api/v1/fonts` | Список шрифтов (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Проверить необходимые шрифты (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Импортировать пакет шрифтов (Только для администраторов, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Экспортировать пакет шрифтов (Только для администраторов, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Проверить хранилище шрифтов (Только для администраторов, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Загрузить шрифт (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Сведения о шрифте (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Открыть доступ всем (только администраторы) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Отключить шрифт (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Удалить шрифт (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Проверить, установлены ли указанные шрифты |
| `GET` | `/api/v1/environment/fonts/search` | Найти названия шрифтов |
| `POST` | `/api/v1/environment/requirements/check` | Сравнить требования документа с Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Поставить в очередь небольшой пробный документ или прочитать результат |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Поставить в очередь новое задание с сохранёнными исходниками и настройками завершённого задания |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Прочитать часть диагностики |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Прочитать журнал по смещению в байтах или номеру строки |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Прочитать идентификаторы исходников, Runtime и результатов задания |
| `POST` | `/api/v1/pdf-inspections/compare` | Сравнить результаты инспекции двух PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Прочитать или запросить инспекцию указанного PDF |

Для получения сведений о выполнении укажите `Prefer: render-production-v1`. Если нужны и сведения о шрифтах, укажите `Prefer: render-production-v2`. Старые серверы могут проигнорировать неизвестный параметр и вернуть HTTP 200. Если при использовании v2 в манифесте нет поля `production` или в сравнении PDF нет поля `executionComparison`, повторите соответствующий запрос с v1.

`fontEvidence` / `fontDiff` — Названия шрифтов, встраивание и подмножества в PDF сравниваются отдельно от зарегистрированных версий, закреплённых за каждым заданием. Новая проверка не запускается. Отсутствующие и неполные записи пропускаются.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Проверьте входные данные, условия и замеры по этапам. Задайте `limit` и передайте `page.nextOffset` в `offset` для следующей страницы. (`Prefer: render-production-v5`) С правом `render:pdf:inspect` можно также прочитать сохранённые сообщения qpdf. PDF может открываться даже при ошибке проверки структуры.
  - **Проверка структуры PDF**
    - `passed` — Пройдена
    - `failed` — Не пройдена
    - `requires_review` — Нужна проверка
    - `not_checked` — Не удалось проверить структуру PDF. До версии 8 ошибка чтения могла отображаться как отрицательный результат проверки. Запросите новый отчёт.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Отчёт содержит до шести строк сообщений qpdf. Сокращения отмечены. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Сначала запросите проверку каждого PDF и дождитесь обоих отчётов. Укажите ID заданий и SHA-256 файлов PDF для сравнения двух отчётов. Проверьте отдельно метаданные, текст и изображения страниц. Один лишь хеш не гарантирует воспроизводимость. PDF и SVG могут различаться.

### Версии и хранилище {#api-revisions}

| Метод | Путь | Назначение |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Сохранить подготовленные исходники как неизменяемую версию |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Получить историю заданий версии |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Получить список файлов сохранённой версии или прочитать текст, указав `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Сравнить один файл в двух сохранённых версиях одного проекта. Продолжить с помощью `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Повторно преобразовать версию |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Прочитать условия, сведения о принятии и при необходимости историю изменений версий |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Заменить условия в ожидаемой версии |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Назначить или снять принятую версию |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Показать настройки хранения результатов проекта](/ru/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Удалить незащищённые результаты (`plan.cleanup`). Проверьте и объясните последствия. Повторите с `planHash` только после подтверждения. При снятии защиты срок может истечь сразу. `release-all` снимает всю дополнительную защиту. Итоговая версия остаётся под защитой. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Окончательная версия проекта](/ru/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Окончательная версия проекта](/ru/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Получить список проверок PDF проекта или записать новую |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Получить объём хранилища проекта, видимые владельцу ссылки на Source и квоту учётной записи |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Установить или снять явную защиту сохранённой версии |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Спланировать очистку выбранных сохранённых версий |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Выполнить очистку с хешем текущего плана. Повтор того же выбора и хеша в течение 24 часов возвращает исходный результат. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Передайте `planHash` в параметре запроса, чтобы в течение 24 часов после очистки узнать, какие версии удалены. Если результата нет или срок истёк, возвращается `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Скачать именно сохранённый ZIP Source |

> [!DETAILS] Сохранённые проекты и режимы обслуживания
>
> - **Предпросмотр общего черновика.** С ключом API, у которого есть `render:create` и `render:draft:write`, отправьте `version`. Получив токен для возвращённого `jobId`, тот же пользователь может читать состояние и результаты предпросмотра. Токены общих предпросмотров не дают права на отмену и удаление.
> - Для списков используйте `cursor` и `pageSize`. Чтобы сохранить версию, передайте в `POST .../revisions` поля `sourceId`, `entrypoint`, `displayName` и `originalFilename`. Операция повторно использует версию того же проекта без профиля подготовки документа, если совпадают `sourceId`, `entrypoint`, `engine`, `outputs` и `fontIds`. Рендеринг версии (`POST .../render`) требует `Idempotency-Key` длиной от 16 до 200 символов. Если `outputs` опущен, действуют начальные параметры.
> - **Ограничения при обслуживании**
>   - `reject-new-jobs` разрешает просматривать, переименовывать и удалять проекты, сохранять версии и подготавливать исходники. Новые задания отклоняются.
>   - `read-only` — Чтение доступно. Изменения проектов и запись исходников запрещены, включая ранее зарезервированные загрузки.
>   - `lockdown` (`503 LOCKDOWN`) — Новые запросы, просмотр и скачивание заблокированы. Передача файлов прерывается. Текущие задания возвращаются в очередь и ждут, пока администратор не возобновит работу. Даже при краткой остановке создание предпросмотров, проверки PDF и тесты документов возвращаются в очередь.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Чтобы читать список файлов черновика по страницам, задайте `pageSize` (1–50). Передавайте `nextCursor` в `cursor`, пока `nextCursor` не станет `null`. При ошибке `DRAFT_VERSION_CONFLICT` отбросьте полученные страницы и начните заново без `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Фильтр по состоянию охватывает все задания учётной записи, включая разовые. Предпросмотры черновиков исключены. Следующая страница — `status=failed&cursor=<nextCursor>`.

После автоматической очистки задания остаются в истории до конца срока хранения записи. Если `status` и `detailAccess` имеют значение `expired`, подробности недоступны.

**`POST /api/v1/projects`** Заголовок `Idempotency-Key` необязателен. Повторно отправьте то же имя и ключ в течение 24 часов, чтобы получить ID проекта. При изменении `displayName` сервер вернёт `409 IDEMPOTENCY_CONFLICT`. Если проект удалён, сервер вернёт `410 IDEMPOTENT_RESOURCE_GONE`.

## Скачивание исходника для разовой сборки {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Ищите по части пути, названию или ID проекта и дате создания (UTC). Фильтры можно сочетать. Сохраните фильтры и используйте `nextCursor` даже на пустой странице. `nextCursor` → `cursor`.

Вместо `date` можно задать интервал в UTC от `createdFrom` включительно до `createdBefore` исключительно.

`skippedFileNameCount` — На каждой странице указано, сколько исходных архивов пропущено при поиске по имени из-за отсутствия списка файлов.

`retentionReason=project` — Хранится, пока используется в проекте. `retentionReason=job` — Хранится, пока используется в задании.

`retention.state=none`, `retention.reasons=["revision"]` — Хранится, пока используется в проекте. `retention.reasons=["job"]` — Хранится, пока используется в задании.

Используйте ключ API для сборки с разрешением `render:read:own` и идентификатор исходника. Его можно получить при резервировании исходника, из статуса задания или из результата `create_source` (`source.id`) при прямом подключении к Remote MCP. Готовый исходник, который принадлежит вам и доступен для разового скачивания, можно скачать, пока он хранится, в том числе без задания или после неудачной сборки. Возможность скачивания фиксируется при создании. Исходники, созданные при изменении или сохранении проекта, скачивайте через API проектов.

`create_source` прежде всего использует подходящий исходник, доступный для скачивания. Если подходит только старый исходник неизвестного происхождения, инструмент сохраняет копию для скачивания, если позволяет квота владельца. Иначе он возвращает старый исходник и записывает `"legacy_origin"` в необязательное поле `source.downloadUnavailableReason`. Идентификатор по-прежнему годится для сборки, но оба маршрута скачивания возвращают `404 SOURCE_NOT_FOUND`.

Чтобы скачать отдельный файл, закодируйте его полный относительный путь внутри ZIP-архива для URL и укажите его в параметре `path`. Сохраните точное написание и регистр. Оба маршрута возвращают вложение с SHA-256 в заголовке `Content-Digest`, шестнадцатеричным SHA-256 в кавычках в `ETag` и размером в байтах в `X-Source-Download-Size`. ZIP-архив можно загрузить повторно.

`404` означает, что исходник неизвестен или недоступен либо файл отсутствует. `409 SOURCE_NOT_READY` означает, что загрузка ещё не завершена. `410` различает `SOURCE_EXPIRED`, `SOURCE_DELETED` и `SOURCE_ARCHIVE_UNAVAILABLE` (архив отсутствует или не прошёл проверку целостности). `429 SOURCE_DOWNLOAD_LIMIT` означает, что достигнут предел одновременных скачиваний для владельца или сервиса. Повторите попытку после завершения одной из передач.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` возвращает результаты завершённого задания и исходные файлы (`source.zip`) в одном ZIP. Нужен ключ API для рендеринга, которому принадлежит задание, с правом `render:read:own`. `jobTicket` не требуется. Без `includeSource` в ZIP входят только результаты. Включаются результаты, которые ещё хранятся; срок хранения превью и журналов может истечь раньше, чем у PDF. Все файлы проверяются до начала передачи, и если хотя бы один недоступен, весь запрос завершается ошибкой. Для выполняющегося задания возвращается `409 JOB_NOT_FINISHED`, для недоступных результатов — `410 ARTIFACT_NOT_AVAILABLE`. Если соединение прервалось, ZIP неполный. Удалите его и повторите запрос.

В `manifest.json` указаны задание, движок, время, параметры создания, размеры файлов, хеши SHA-256 и причины отсутствия файлов. `source.zip` остаётся без изменений.

Для сохранённых проектов ZIP содержит `source.zip` именно той ревизии, которая использовалась в задании. Для скачивания этой ревизии также нужно право `render:project:read`. Для черновика в `omitted` указаны причина `unsaved_draft` и способ получения файлов. Если версия ещё актуальна, сохраните её как ревизию и скачайте.

## Создание задания {#ジョブ作成}

### Способ 1. Подготовить повторно используемые исходники перед созданием задания (рекомендуется) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Зарезервируйте исходники.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**При повторном запросе `POST` для той же операции с тем же действующим ключом `Idempotency-Key`**

Изменился размер или SHA-256 → `409 IDEMPOTENCY_CONFLICT`. Для идентичного запроса ответ зависит от состояния Source.

- Резервирование активно и nonce доступен → `200` (`uploadRequired: true`, `uploadTicket`)
- Идёт загрузка → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP сохранён и его размер совпадает с записанным → `200` (`uploadRequired: false`)
- `ready` — ZIP отсутствует или его размер отличается от записанного → `409 SOURCE_NOT_READY`. Повторите резервирование с новым ключом.

2. Загружайте ZIP только при `uploadRequired: true`. Размер и SHA-256 должны в точности совпасть с резервированием. Успешный запрос `PUT` возвращает HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Создайте задание с подготовленным `sourceId`. Значение `entrypoint` по умолчанию — `main.tex`, значение `outputs` — `["pdf"]`. Запрашивать только `["svg"]` нельзя. Если свободного места меньше заданного минимума, новые запросы на задания возвращают `503 STORAGE_PRESSURE`. Это относится и к преобразованию сохранённых версий, новым предпросмотрам черновиков и повтору только SVG. Резервирования в прежнем порядке с одним заданием проверяют место при загрузке. Если администратор включил автоматическое ограничение, при длительной нехватке ресурсов новые запросы заданий возвращают `503 RESOURCE_SHORTAGE`. Это не касается принятых заданий и повторных запросов с тем же `Idempotency-Key`.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

Ответ не включает `uploadTicket` и `uploadUrl`, так как ZIP уже доступен.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Способ 2. Зарезервировать и загрузить напрямую для одного задания {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Отправьте ZIP по возвращённому `uploadUrl` (`/api/v1/jobs/{jobId}/source`) с помощью `uploadTicket` методом `PUT`. Успешный ответ — HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Хранение исходников и Idempotency-Key
>
> - **Исходники без ссылок.** Действует более поздний из двух сроков: исходный (по умолчанию 1 час, настраивается от 5 минут до 24 часов параметром `source_orphan_retention_minutes`) и срок хранения, заданный рендерингом, если он есть. При приёме разового задания сохраняется период хранения исходников (по умолчанию 7 дней). Следующее разовое задание может продлить срок хранения общих исходников. Сохранённые версии, исходники черновиков и старые задания без правил хранения исходников могут сохранять исходники доступными для повторного использования и после этого срока. Если срок уже истёк к моменту удаления последней такой ссылки, исходники становятся недоступны и могут быть удалены. Ссылка не возвращает исходники в состояние готовности, если они загружаются или удаляются.
> - **Значение `expiresAt`.** Если `uploadRequired` равно `true`, билет исходника указывает срок действия резерва на загрузку (10 минут). Для готового исходника билет указывает срок хранения, описанный выше. Этот же срок используется в метаданных скачивания на [странице исходника в веб-приложении](/ru/docs/web/#source-downloads). В этих метаданных `expiresAt` равно `null`, если ссылки позволяют повторно использовать исходник или если он недоступен для скачивания. MCP-ссылка `sourceRef` действует не более 15 минут и не продлевает хранение.
> - Возможность скачивания зависит от способа создания исходника. Старые исходники с подтверждённым разовым происхождением можно скачать. Исходник неизвестного происхождения может по-прежнему подходить для сборки. Исходники версий скачивайте через API проекта.
> - **Обработка `Idempotency-Key`.** При повторном использовании идентичного ZIP ключ регистрируется на 24 часа с момента принятия. Повторный запрос не продлевает срок. В этот период запрос с другим содержимым возвращает `409`, для просроченных исходников возвращается `410`, для удалённых — `404`, для текущей загрузки — `409`. Через 24 часа ключ можно использовать заново, не дожидаясь периодической очистки. Исходные данные при этом не восстанавливаются.

### Доступность PDF до окончания задания и повторное извлечение SVG {#pdfの先行公開とsvgの再試行}

Для веб-приложения и CLI см. [Получение PDF, PNG и SVG](/ru/docs/outputs/).

- **Ранний доступ и `stages`.** В задании PDF и SVG проверенный PDF и предварительный просмотр доступны до окончания SVG. Общий `status` обозначает совокупный результат. `stages.pdf` (с `sha256`) и `stages.svg` (с `attempt`) указывают состояние, время завершения и ошибки каждого этапа. Для старых заданий эти поля не восстанавливаются по косвенным данным.
- **Повтор только SVG.** Используйте `POST /api/v1/render-tickets` с аутентификацией ключом API (`jobTicket` не принимается), телом `{"retrySvgJobId":"job_..."}` и `Idempotency-Key`. Возвращается исходный `jobTicket`. Извлечение повторяется без перекомпиляции PDF и без продления срока хранения. При совпадении исходников, PDF и среды выполнения разрешено до 8 попыток, включая первую. Диагностика SVG содержится в `svg/compile.log`, `svg/errors.json` и `svg/dependencies.json`.

> [!DETAILS] Координаты и схема svg/manifest.json (schemaVersion 2)
>
> SVG сохраняются как `svg/objects/math-NNNNNN.svg` или `tikz-NNNNNN.svg` с `Content-Type: image/svg+xml` и `Content-Disposition: attachment`. При несовпадении числа объектов или наличии активного содержимого (внешних ссылок, скриптов, атрибутов событий) всё задание завершается ошибкой. `svg/manifest.json` описывает соответствия. Новые результаты всегда используют `schemaVersion: 2`, чтение версии `1` сохраняется. Если ничего не извлечено, `objects` содержит пустой массив.
>
> - **Координаты (`coordinateSystem`).** `id` и `page` отсчитываются от 1. Единица — пункт PDF (1/72 дюйма), начало координат в левом верхнем углу, x растёт вправо, y — вниз.
> - **Позиция известна (`placementStatus: "known"`)**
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
> - **Позиция неизвестна (`placementStatus: "unknown"`).** Если SyncTeX не различает, например, несколько выражений на одной строке, поля `page`, `x` и `y` опускаются без оценки координат. В этом случае `width` и `height` обозначают размер извлечённого SVG, а не его положение в PDF. Перед наложением объекта на PDF проверьте `schemaVersion` и `placementStatus`.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Загрузка ZIP {#zipアップロード}

Эта конечная точка загружает ZIP для задания, зарезервированного по прежней схеме. Для отдельно подготовленных исходников используйте `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Состояния задания {#ジョブ状態}

| Состояние | Значение | Действие клиента |
| --- | --- | --- |
| `reserved` / `uploading` | Зарезервировано или загружается | Отправить ZIP до истечения срока |
| `queued` / `validating` / `running` | В очереди, проверяется или компилируется | Выдерживать интервал между запросами |
| `succeeded` | Успех | Скачать PDF и нужные файлы |
| `failed` / `timeout` / `rejected` | Ошибка, превышено время или отклонено | Проверить сведения об ошибке |
| `canceled` | Отменено | При необходимости создать новое задание |
| `deleting` / `deleted` / `expired` | Удаляется, удалено или срок истёк | При необходимости создать новое задание |

### Хранение и защита начатых скачиваний {#render-retention}

`retention.deadline`, `retention.reasons` — Срок и причины хранения исходника или результата. У ссылки свой срок действия. `none` = Бессрочно, `unknown` = Неизвестно.

После автоматической очистки результатов разового задания его можно повторить, пока доступны Source и история задания.

Результаты новых заданий по умолчанию хранятся 7 дней для разового рендеринга и 30 дней для рендеринга версий проекта. Срок отсчитывается с публикации PDF, а при её отсутствии с завершения или последнего обновления задания. После истечения срока новые скачивания не начинаются, даже если файлы ещё ожидают очистки. Это касается веб-приложения, API, рендерера и Remote MCP. Начатые вовремя скачивания, получение ZIP и чтение ресурсов MCP продлевают защиту от удаления только во время передачи данных. Защита снимается при завершении или отключении. При аварийном обрыве она истекает через 5 минут после последнего продления. Если продление не удалось, передача прерывается без восстановления доступа к просроченным файлам.

При приёме каждой новой задачи сохраняются настройки хранения. Изменения применяются к новым задачам. [Окончательная версия проекта](/ru/docs/projects/#project-final-version) бессрочно хранит выбранный PDF и опубликованные SVG. [настройки хранения в панели администратора](/ru/docs/server-setup/#render-retention-controls). При смене итоговой версии отдельная защита сохраняется. Снимите оба вида защиты перед удалением задания или проекта либо повторным созданием SVG.

## Распространённые ошибки {#共通エラー}

При сообщении об ошибке укажите значение заголовка ответа `X-Request-Id`. В стандартных сообщениях об ошибках в формате JSON поле `error.requestId` содержит то же значение. Для MCP и OAuth используйте заголовок.

HTTP API возвращают этот заголовок и при успехе, и при ошибке. Допустимы идентификаторы длиной от 1 до 128 символов ASCII (буквы, цифры, `_`, `-`, `=`). Если идентификатор отсутствует, недопустим или соответствует известному формату учётных данных, API генерирует UUID. Значение заголовка записывается в журнал, поэтому никогда не включайте в него учётные данные или содержимое документов. Публичный шлюз MCP всегда назначает новый UUID и передаёт его сервису Renderer при вызовах по HTTPS с аутентификацией.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Статус HTTP | Значение | Когда повторить |
| --- | --- | --- |
| `400` | Недопустимые данные, заголовки или содержимое ZIP | Исправить данные перед отправкой |
| `401` / `403` | Недействительный, просроченный или недостаточно полномочный токен | Проверить учётные данные и разрешения |
| `404` / `410` | Задание или файл отсутствует, задание принадлежит другому ключу либо просрочены исходники | При необходимости создать новое задание |
| `408` | `UPLOAD_TIMEOUT` | Повторите загрузку |
| `409` | Несовместимое состояние или конфликт `Idempotency-Key` | Узнать текущее состояние |
| `429` / `503` | Ограничение частоты, нехватка ресурсов, заполненная очередь или обслуживание | Подождать перед новой попыткой |

## Пример с curl {#curlの例}

Полный пример для Bash в Linux резервирует исходники, загружает `source.zip`, проверяет состояние каждые 2 секунды до 60 раз и сохраняет PDF. Запустите его в каталоге с ZIP. Понадобятся `curl`, `jq`, `sha256sum` и `uuidgen`. Для собственного сервера измените `base`.

> [!DETAILS] Загрузка ZIP и скачивание PDF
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

Если после 60 проверок задание не завершено, используйте отображённый `jobId`, чтобы проверить то же задание позднее. По истечении срока `jobTicket` вызовите `POST /api/v1/job-tickets/{jobId}` с ключом API, создавшим задание. Следующие примеры показывают резервирование и загрузку ZIP.

## PowerShell {#powershell}

> [!DETAILS] Пример PowerShell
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

> [!DETAILS] Пример JavaScript / TypeScript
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

> [!DETAILS] Пример Python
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

## Дополнительные шрифты {#追加フォント}

Загруженные шрифты личные. Только администраторы могут делиться своими шрифтами. Другие пользователи смогут прочитать оригинал через TeX. Открывайте доступ только при разрешённом распространении.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Отправьте файл TTF, OTF, TTC или OTC размером до 32 MiB в запросе `POST /api/v1/fonts` с типом `application/octet-stream`. Ограничение для `licenseText` составляет 64 KiB. Сервер записывает исходное имя `.otc` и сохраняет файл как `.ttc`. При совпадении имён весь импорт отменяется. Для всех форматов имена сохранённых файлов сравниваются без учёта регистра.

Имя файла в ASCII может занимать до 128 байт вместе с расширением.
Отправьте строку JSON в UTF-8, LF и байты шрифта. В Content-Length укажите общий размер в байтах.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Укажите `fontIds` при рендеринге Source и сохранении версии. Правки и предпросмотр черновика наследуют выбор. Через MCP загрузить шрифты нельзя. Для дополнительных шрифтов нужен LuaLaTeX или XeLaTeX. Выберите не более 16 шрифтов (64 MiB). `"fontIds": ["font_…"]`

При повторной попытке сохранить черновик порядок `fontIds` не важен. Пропустите поле, чтобы унаследовать шрифты, или отправьте `[]`, чтобы снять выбор.

Можно использовать отдельные файлы Regular и Bold одного семейства. Имена файлов и названия начертаний должны различаться. Должны отличаться насыщенность, наклон или ширина. Вариативный шрифт выбирайте без других шрифтов того же семейства.

Для проверки шрифтов отправьте `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` или `{"projectId":"project_…","revisionId":"revision_…"}` в запросе `POST /api/v1/fonts/check`. Ответ содержит `items`, `candidates`, `unavailable`, `truncated`.

Добавьте `"diagnosis":{"characters":"A字"}`, чтобы получить результаты локальной диагностики в `diagnosis.items` в том же порядке. Образец может содержать до 32 кодовых единиц UTF-16. `not_checked` означает, что проверка не выполнена. Шрифты не загружаются и не выбираются.

Добавьте заголовок `Prefer: diagnostics-fonts` к запросу `GET /api/v1/job-tickets/{jobId}/diagnostics`, чтобы получить `diagnostics.missingFonts`.

Администраторы могут отправить `{"fontIds":["font_…"]}` на `/fonts/export` и передать полученный файл `application/octet-stream` на `/fonts/import` (≤ 16 шрифтов, 32 MiB). Для очистки просроченных загрузок отправьте `{}` на `/fonts/diagnose` и используйте полученный `plan` в `{"repair":"…"}`.

При сохранении также проверяется совместимость унаследованных шрифтов с выбранным движком. Каждый процесс может экспортировать два пакета одновременно. `503 FONT_EXPORT_BUSY` означает, что перед повторной попыткой нужно подождать указанное в `Retry-After` число секунд.

Проверьте, разрешает ли лицензия использование на сервере, встраивание и общий доступ. Загружайте файлы по одному без архива.

Для вариативных шрифтов используйте LuaLaTeX. Цветные шрифты не поддерживаются. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

В `faces[]` поле `version` содержит версию из файла или пустую строку, если версия неизвестна. `licenseName` и `licenseText` возвращаются только при успешном чтении. Шрифт можно зарегистрировать и при ненулевом `fsType`. Если при конвертации встраивание запрещено, в диагностике может появиться `font-embedding-restricted`.
