---
slug: api
category: API
title: API pública
description: Envía un ZIP por HTTP, consulta el estado de la conversión y descarga el PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "b5d7d5a14116"
translatedFrom: "ce91cc588729"
---

## Flujo de trabajo {#利用の流れ}

Prepara una clave de API de renderizado (`lrk_...`) y un [ZIP compatible](/es/docs/projects/#構成). Para probar el flujo completo, consulta el [ejemplo con curl](#curlの例).

1. **Reserva la entrada.** Calcula el tamaño del ZIP en bytes y su SHA-256. Reserva el conjunto de archivos (Source) con `POST /api/v1/source-tickets`.
2. **Sube el ZIP.** Solo si `uploadRequired` es `true`, usa la URL devuelta y el `uploadTicket` de corta duración para enviar el ZIP mediante `PUT`. Si ya existe un ZIP idéntico y válido del mismo usuario, se reutiliza.
3. **Crea el trabajo.** Usa el `sourceId` preparado y la ruta relativa del documento principal (`entrypoint`) en `POST /api/v1/render-tickets`. Para una sola conversión, también puedes usar el [flujo anterior](#ジョブ作成) que agrupa los pasos 1 a 3.
4. **Consulta el estado y descarga.** Usa el `jobTicket` de corta duración para consultar `GET /api/v1/jobs/{jobId}` periódicamente y obtener el PDF y demás archivos al finalizar.

Las definiciones OpenAPI cubren [reservas y creación de trabajos (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) y [cargas y descarga de resultados (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Autenticación y alcances {#認証とスコープ}

Envía todas las credenciales en la cabecera HTTP `Authorization: Bearer <TOKEN>`.

- **Clave de API (`lrk_...`).** Se usa para reservar entradas, crear trabajos, operar con proyectos, reemitir tokens de trabajo (`job-tickets`) y reintentar SVG.
  - `render:create` permite crear trabajos, crear, renombrar y eliminar proyectos, guardar revisiones y configurar su protección.
  - `render:read:own` permite renovar tokens de corta duración de trabajos propios y consultar proyectos e historial.
  - `render:project:read` — Leer archivos, diferencias y ZIP de Source de revisiones guardadas, consultar el almacenamiento del proyecto y planificar la limpieza de revisiones. Selecciónalo expresamente al emitir la clave.
  - `render:project:state:read` — Leer las condiciones del documento, la revisión adoptada y los registros de revisión del PDF.
  - `render:project:state:write` — Cambiar las condiciones del documento, adoptar una revisión y registrar una revisión del PDF.
  - `render:project:delete` — Aplicar la limpieza de revisiones guardadas.
  - `render:draft:read` — Leer los metadatos y archivos del borrador compartido.
  - `render:draft:write` — Abrir, editar y guardar borradores compartidos.
  - `render:pdf:inspect` — Solicitar y leer inspecciones de PDF de los trabajos que pertenecen a esa clave.
  - `render:fonts:prepare` — Local MCP solo podrá obtener y registrar las fuentes privadas del titular de la clave. Si no se marca la opción, la herramienta no aparecerá en la lista. También se requieren `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. La rotación, las actualizaciones y la reconexión no añaden el permiso a las claves existentes. [Cambios de permisos desde v1.12.2 Stable](/es/docs/updates/#permission-changes)
- **Tokens de corta duración (`uploadTicket` y `jobTicket`).** Se usan para subir el ZIP, consultar estado, cancelar, descargar archivos o eliminar un trabajo. Para cancelar o eliminar con un ticket renovado, la clave también necesita `render:create`.

Selecciona expresamente, al emitir la clave, los permisos para leer o cambiar el estado del documento y para aplicar la limpieza de revisiones.

> [!WARNING]
> Mantén la clave de API, `uploadTicket` y `jobTicket` fuera de registros, cadenas de consulta de URL y ZIP de entrada.

Al rotar una clave de API en la administración, la nueva clave puede renovar tokens, recuperar la respuesta de creación con la misma `Idempotency-Key` y reintentar la extracción de SVG de los trabajos existentes. La clave anterior y sus tokens caducan de inmediato. Los trabajos en cola pueden continuar si la nueva clave tiene permiso de renderizado. Esto se aplica a las rotaciones realizadas después de la actualización.

Las claves emitidas por separado reciben `404` en estas operaciones, aunque pertenezcan a la misma cuenta de servicio. Revoca una clave si se ha visto comprometida. Un usuario comparte las entradas y los proyectos guardados entre sus claves y puede crear un trabajo nuevo a partir de una entrada compartida. Si un elemento del historial tiene `detailAccess: "different_connection"`, usa la conexión propietaria del trabajo para abrir los detalles.

## Endpoints de la API {#apiエンドポイント}

| Método | Ruta | Objetivo |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Historial de trabajos (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Comprobar si el gateway responde. No requiere autenticación. HEAD no devuelve contenido. |
| `GET` | `/api/v1/source-tickets` | Consultar los límites actuales de ZIP con una clave de API de renderizado |
| `POST` | `/api/v1/source-tickets` | Reservar una entrada o reutilizar un ZIP del mismo usuario |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Subir y verificar el ZIP de entrada |
| `GET` | `/api/v1/sources/downloads/list` | Listar las fuentes de renderizados puntuales, de la más reciente a la más antigua (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Obtener el estado, la caducidad y la lista de archivos de una fuente de un renderizado puntual |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Descargar el ZIP original de una fuente de un renderizado puntual |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Descargar los bytes originales de un archivo mediante `path` |
| `POST` | `/api/v1/render-tickets` | Crear un trabajo desde una entrada, reintentar SVG o reservar una carga para un único trabajo |
| `POST` | `/api/v1/job-tickets/{jobId}` | Reemitir un `jobTicket` para un trabajo propio |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Obtener los resultados de un trabajo terminado en un ZIP (con la fuente si se añade `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Subir el ZIP directamente en el flujo anterior de un solo trabajo |
| `GET` | `/api/v1/jobs/{jobId}` | Obtener el estado y los errores del trabajo |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Cancelar un trabajo en cola o en curso |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Obtener PDF, registros, errores estructurados o SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Obtener una vista previa `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Marcar un trabajo finalizado para su eliminación |
| `GET` / `POST` | `/api/v1/projects` | Listar o crear proyectos guardados |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Consultar detalles y revisiones, renombrar o eliminar el proyecto (ocultar el registro) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Obtener los metadatos y la lista de archivos del borrador compartido |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Leer texto de la versión indicada del borrador |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Abrir un borrador compartido |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Aplicar un conjunto de cambios a la versión exacta del borrador |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Generar o reutilizar una vista previa en PDF de la versión indicada |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Guardar un borrador como revisión inmutable |

### Entorno, fuentes y diagnóstico {#api-environment}

Los resultados marcados como `not_checked` no están verificados. La búsqueda de paquetes también puede incluir nombres de distribuciones y archivos auxiliares.

| Método | Ruta | Objetivo |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Consultar el entorno de renderizado y los límites |
| `GET` | `/api/v1/environment/profiles` | Consultar los perfiles de redacción y su estado de verificación |
| `POST` | `/api/v1/environment/packages/check` | Comprobar si los paquetes indicados están instalados |
| `GET` | `/api/v1/environment/packages/search` | Buscar nombres de paquetes |
| `GET` | `/api/v1/fonts` | Listar fuentes (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Comprobar fuentes necesarias (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importar un paquete de fuentes (Solo administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Exportar un paquete de fuentes (Solo administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Revisar el almacén de fuentes (Solo administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Subir una fuente (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Ver detalles de la fuente (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Compartir con todos (solo administradores) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Desactivar una fuente (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Eliminar una fuente (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Comprobar si las fuentes indicadas están instaladas |
| `GET` | `/api/v1/environment/fonts/search` | Buscar nombres de fuentes |
| `POST` | `/api/v1/environment/requirements/check` | Comparar los requisitos del documento con la Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Poner en cola un pequeño documento de prueba o leer su resultado |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Poner en cola un trabajo nuevo con la entrada y los ajustes conservados de un trabajo finalizado |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Leer una parte de los diagnósticos |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Leer el registro por posición en bytes o número de línea |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Leer los identificadores de las entradas, la Runtime y las salidas del trabajo |
| `POST` | `/api/v1/pdf-inspections/compare` | Comparar los resultados de inspección de dos PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Leer o solicitar la inspección del PDF indicado |

Usa `Prefer: render-production-v1` para obtener los detalles de ejecución o `Prefer: render-production-v2` para incluir también información sobre las fuentes. Los servidores antiguos pueden ignorar una preferencia que no admiten y devolver HTTP 200. Si con v2 falta `production` en el manifiesto o `executionComparison` en la comparación de PDF, repite esa solicitud con v1.

`fontEvidence` / `fontDiff` — Los nombres, la incrustación y los subconjuntos de fuentes del PDF se comparan por separado de las versiones registradas fijadas para cada tarea. No se inicia otra inspección. Se omiten los registros ausentes o incompletos.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Consulta las entradas, las condiciones y las mediciones por etapa. Usa `limit` y pasa `page.nextOffset` como `offset` para la página siguiente. (`Prefer: render-production-v5`) Con `render:pdf:inspect` también puedes leer los mensajes guardados de qpdf. El PDF puede abrirse aunque falle la comprobación de la estructura.
  - **Comprobación de la estructura del PDF**
    - `passed` — Superada
    - `failed` — Fallida
    - `requires_review` — Requiere revisión
    - `not_checked` — No se pudo comprobar la estructura del PDF. Antes de la versión 8, un error de lectura podía figurar como un fallo de la comprobación. Solicita otro informe.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — El informe muestra hasta seis líneas de qpdf e indica si falta alguna parte. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Solicita primero una inspección por PDF y espera ambos informes. Compara ambos informes por ID de trabajo y SHA-256 del PDF. Revisa por separado los metadatos, el texto y las imágenes de las páginas. El hash por sí solo no garantiza la reproducción. El PDF y el SVG pueden diferir.

### Revisiones y almacenamiento {#api-revisions}

| Método | Ruta | Objetivo |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Guardar una entrada lista como revisión inmutable |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Obtener el historial de trabajos de una revisión |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Listar los archivos de una revisión guardada o leer texto indicando `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Comparar un archivo entre dos revisiones guardadas del mismo proyecto. Continúa con `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Volver a convertir una revisión |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Leer las condiciones, la adopción y, si se pide, el historial de cambios de revisiones |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Sustituir las condiciones en la versión esperada |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Establecer o quitar la revisión adoptada |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Ver la conservación de resultados del proyecto](/es/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Eliminar resultados sin protección (`plan.cleanup`). Revisa y explica el efecto. Repite con `planHash` solo tras la confirmación. Al dejar de conservar un resultado, puede caducar de inmediato. `release-all` quita todas las protecciones adicionales. La versión final sigue protegida. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Versión final de un proyecto](/es/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Versión final de un proyecto](/es/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Listar o registrar revisiones de PDF del proyecto |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Consultar el almacenamiento del proyecto, las referencias de Source visibles para el propietario y la cuota de la cuenta |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Establecer o quitar la protección explícita de una revisión guardada |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planificar la limpieza de las revisiones guardadas seleccionadas |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Aplicar la limpieza con el hash del plan actual. Repite la misma selección y el mismo hash antes de 24 horas para recuperar el resultado original. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Pasa `planHash` como parámetro de consulta para saber, durante las 24 horas posteriores a la limpieza, qué revisiones se eliminaron. Si el resultado falta o ha caducado, devuelve `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Descargar el ZIP exacto de Source guardado |

> [!DETAILS] Proyectos guardados y modos de mantenimiento
>
> - **Vista previa del borrador compartido.** Con una clave de API que tenga `render:create` y `render:draft:write`, envía `version`. Al obtener el token del `jobId` devuelto, el mismo usuario puede leer el estado y las salidas de la vista previa. Los tokens de vistas previas compartidas no permiten cancelar ni eliminar.
> - Usa `cursor` y `pageSize` en las listas. Para guardar una revisión, envía `sourceId`, `entrypoint`, `displayName` y `originalFilename` a `POST .../revisions`. Esta operación reutiliza una revisión del mismo proyecto sin perfil de autoría si coinciden `sourceId`, `entrypoint`, `engine`, `outputs` y `fontIds`. El renderizado de una revisión (`POST .../render`) requiere una `Idempotency-Key` de 16 a 200 caracteres. Si omites `outputs`, se usan los ajustes iniciales.
> - **Restricciones de mantenimiento**
>   - `reject-new-jobs` permite ver, renombrar y eliminar proyectos, guardar revisiones y preparar entradas. Se rechazan los trabajos nuevos.
>   - `read-only` — Permite consultas. Bloquea los cambios en proyectos y la escritura de archivos fuente, incluidas las cargas ya reservadas.
>   - `lockdown` (`503 LOCKDOWN`) — Se bloquean las nuevas solicitudes, las consultas y las descargas. Las transferencias se detienen. Los trabajos en curso vuelven a la cola hasta que un administrador reanude el servicio. Incluso con una parada breve, las vistas previas, las revisiones de PDF y las pruebas de documentos vuelven a la cola.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Para ver los archivos del borrador por páginas, indica `pageSize` (1–50). Pasa `nextCursor` como `cursor` hasta que `nextCursor` sea `null`. Si recibes `DRAFT_VERSION_CONFLICT`, descarta las páginas anteriores y vuelve a empezar sin `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtra por estado los trabajos de la cuenta, incluidos los puntuales. Se excluyen las vistas previas de borradores. Página siguiente — `status=failed&cursor=<nextCursor>`.

Tras la limpieza automática, los trabajos siguen en el historial hasta que caduca el registro. Si `status` y `detailAccess` valen `expired`, los detalles ya no están disponibles.

**`POST /api/v1/projects`** La cabecera `Idempotency-Key` es opcional. Repite la solicitud con el mismo nombre y clave en 24 horas para recuperar el ID del proyecto. Si cambias `displayName`, el servidor devuelve `409 IDEMPOTENCY_CONFLICT`. Si se eliminó el proyecto, devuelve `410 IDEMPOTENT_RESOURCE_GONE`.

## Descargar una fuente de un renderizado puntual {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Busca por parte de la ruta, nombre o ID del proyecto o fecha de creación (UTC). Puedes combinar filtros. Mantén los filtros y usa `nextCursor` aunque la página esté vacía. `nextCursor` → `cursor`.

En lugar de `date`, indica dos horas en UTC. Se incluye el inicio `createdFrom` y se excluye el final `createdBefore`.

`skippedFileNameCount` — Cada página indica cuántas fuentes se omitieron en la búsqueda por nombre por falta de una lista de archivos.

`retentionReason=project` — Se conserva mientras un proyecto lo use. `retentionReason=job` — Se conserva mientras una tarea lo use.

`retention.state=none`, `retention.reasons=["revision"]` — Se conserva mientras un proyecto lo use. `retention.reasons=["job"]` — Se conserva mientras una tarea lo use.

Usa una clave API de renderizado con el permiso `render:read:own` y el ID de la fuente, que puedes obtener de la reserva, del estado del trabajo o del resultado de `create_source` (`source.id`) en una conexión directa de Remote MCP. Puedes descargar una fuente propia ya preparada para un renderizado puntual mientras se conserve, incluso sin un trabajo asociado o tras un trabajo fallido. La posibilidad de descargarla se registra al crearla. Usa las API de proyectos para las fuentes creadas al editar o guardar un proyecto.

`create_source` da prioridad a las coincidencias que se pueden descargar. Si la única coincidencia es una fuente antigua de origen desconocido, guarda una copia descargable si la cuota de almacenamiento del propietario lo permite. Si la copia superaría la cuota, devuelve la fuente antigua con el campo opcional `source.downloadUnavailableReason` igual a `"legacy_origin"`. El ID sigue sirviendo para renderizar, pero ambas rutas de descarga devuelven `404 SOURCE_NOT_FOUND`.

Para descargar un archivo, codifica para URL la ruta relativa completa dentro del ZIP como valor del parámetro de consulta `path`. Conserva el nombre exacto, incluidas las mayúsculas y minúsculas. Ambas rutas devuelven un adjunto con `Content-Digest` SHA-256, un `ETag` con el SHA-256 hexadecimal entre comillas y `X-Source-Download-Size` en bytes. Puedes volver a subir el ZIP.

`404` indica que la fuente es desconocida o inaccesible, o que falta el archivo. `409 SOURCE_NOT_READY` indica que la subida aún no ha terminado. `410` distingue `SOURCE_EXPIRED`, `SOURCE_DELETED` y `SOURCE_ARCHIVE_UNAVAILABLE` (falta el archivo ZIP o no pasó la comprobación de integridad). `429 SOURCE_DOWNLOAD_LIMIT` indica que el propietario o el servicio ha alcanzado el límite de descargas simultáneas. Reintenta cuando termine una transferencia.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` devuelve en un solo ZIP los resultados de un trabajo terminado y su fuente original (`source.zip`). Necesita la clave de API de renderizado propietaria del trabajo, con `render:read:own`. No hace falta un `jobTicket`. Sin `includeSource`, el ZIP contiene solo los resultados. Incluye los resultados que aún se conservan; las vistas previas y los registros pueden caducar antes que el PDF. Todos los archivos se comprueban antes de iniciar la transferencia y, si alguno no está disponible, falla toda la solicitud. Un trabajo en curso devuelve `409 JOB_NOT_FINISHED` y los resultados no disponibles, `410 ARTIFACT_NOT_AVAILABLE`. Si la conexión se corta antes de terminar, el ZIP está incompleto. Descártalo e inténtalo de nuevo.

`manifest.json` indica la tarea, el motor, las horas, los datos de producción, los tamaños, los códigos SHA-256 y por qué faltan archivos. `source.zip` se conserva intacto.

Para proyectos guardados, el ZIP contiene el `source.zip` de la revisión usada en el trabajo. Descargar esa revisión también requiere `render:project:read`. Para borradores, `omitted` indica `unsaved_draft` y cómo obtener los archivos. Si la versión sigue vigente, guárdela como revisión y descárguela.

## Crear un trabajo {#ジョブ作成}

### Método 1. Preparar una entrada reutilizable antes de crear el trabajo (recomendado) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reserva la entrada.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Al repetir `POST` para la misma operación con la misma clave `Idempotency-Key` vigente**

Tamaño o SHA-256 distinto → `409 IDEMPOTENCY_CONFLICT`. Si la solicitud es idéntica, la respuesta depende del estado de la Source.

- Reserva activa con un nonce válido → `200` (`uploadRequired: true`, `uploadTicket`)
- Carga en curso → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP guardado con el tamaño registrado → `200` (`uploadRequired: false`)
- `ready` — Falta el ZIP o su tamaño difiere del registrado → `409 SOURCE_NOT_READY`. Vuelve a reservar con una clave nueva.

2. Sube el ZIP solo cuando `uploadRequired: true`. Debe coincidir exactamente con el tamaño y SHA-256 de la reserva. Si `PUT` se completa correctamente, devuelve HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Crea el trabajo con el `sourceId` listo. `entrypoint` toma por defecto `main.tex` y `outputs` toma `["pdf"]`. No se admite solicitar solo `["svg"]`. Si el espacio libre es inferior al mínimo configurado, las nuevas solicitudes de trabajo devuelven `503 STORAGE_PRESSURE`. También ocurre con la conversión de revisiones guardadas, las nuevas vistas previas de borradores y los reintentos solo de SVG. Las reservas del flujo anterior de un solo trabajo comprueban el espacio durante la carga. Si un administrador ha activado el límite automático, las solicitudes de trabajos nuevos devuelven `503 RESOURCE_SHORTAGE` durante una falta prolongada de recursos. No afecta a los trabajos aceptados ni a las solicitudes repetidas con la misma `Idempotency-Key`.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

La respuesta omite `uploadTicket` y `uploadUrl` porque el ZIP ya está disponible.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Método 2. Reservar y subir directamente para un solo trabajo {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Envía el ZIP a la `uploadUrl` devuelta (`/api/v1/jobs/{jobId}/source`) usando el `uploadTicket` y el método `PUT`. La respuesta correcta es HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Conservación de entradas e Idempotency-Key
>
> - **Entradas huérfanas y referencias.** Se aplica el plazo más tardío entre el original (1 hora por defecto, ajustable entre 5 minutos y 24 horas con `source_orphan_retention_minutes`) y el de conservación asociado al renderizado, si existe. Al aceptar un trabajo puntual, se registra el periodo de conservación de la entrada (7 días por defecto). Un trabajo puntual posterior puede ampliar el plazo de una entrada compartida. Las revisiones guardadas, las entradas de borradores y los trabajos antiguos sin una política de conservación de entradas pueden permitir su reutilización después del vencimiento. Si el plazo ya venció cuando desaparece la última de esas referencias, la entrada queda inaccesible y puede eliminarse. Una referencia no devuelve al estado listo una entrada que se está subiendo o eliminando.
> - **Significado de `expiresAt`.** Si `uploadRequired` vale `true`, el ticket de entrada indica cuándo vence la reserva de subida (10 minutos). Para una entrada lista, indica el plazo efectivo descrito arriba. Los metadatos de descarga de la [página de la entrada en la aplicación web](/es/docs/web/#source-downloads) usan el mismo plazo. En esos datos, `expiresAt` vale `null` si las referencias permiten seguir reutilizando la entrada o si no se puede descargar. Un `sourceRef` de MCP dura como máximo 15 minutos y no amplía la conservación.
> - La posibilidad de descargar una fuente puntual depende de cómo se creó. Las fuentes antiguas también se pueden descargar si consta que son de origen puntual. Una fuente antigua de origen desconocido puede seguir sirviendo para renderizar. Descarga las entradas de las revisiones mediante la API de proyectos.
> - **Tratamiento de `Idempotency-Key`.** Al reutilizar un ZIP idéntico, la clave se registra durante 24 horas desde la aceptación. Retransmitir no amplía el plazo. Dentro del plazo, usar otro contenido devuelve `409`, una entrada original caducada devuelve `410`, una eliminada devuelve `404` y una carga en curso devuelve `409`. Tras 24 horas puedes reutilizar la clave sin esperar a la limpieza periódica. Esto no restaura la entrada original.

### Disponibilidad anticipada del PDF y reintentos de SVG {#pdfの先行公開とsvgの再試行}

Para instrucciones de web y CLI, consulta [Obtener PDF, PNG y SVG](/es/docs/outputs/).

- **Acceso anticipado y `stages`.** En un trabajo PDF y SVG se puede obtener el PDF verificado y las vistas previas antes de terminar SVG. El `status` global indica el resultado del conjunto. `stages.pdf` (con `sha256`) y `stages.svg` (con `attempt`) informan del estado, la hora de finalización y los errores de cada fase. No se infieren estos campos para trabajos antiguos.
- **Reintentar solo SVG.** Usa `POST /api/v1/render-tickets` con autenticación por clave de API (no admite `jobTicket`), el cuerpo `{"retrySvgJobId":"job_..."}` y una `Idempotency-Key`. Devuelve el `jobTicket` original y repite la extracción sin recompilar el PDF ni ampliar su conservación. Se admiten hasta 8 intentos incluido el inicial si coinciden entrada, PDF y entorno de ejecución. Los diagnósticos SVG están en `svg/compile.log`, `svg/errors.json` y `svg/dependencies.json`.

> [!DETAILS] Coordenadas y esquema de svg/manifest.json (schemaVersion 2)
>
> Los SVG se guardan como `svg/objects/math-NNNNNN.svg` o `tikz-NNNNNN.svg` con `Content-Type: image/svg+xml` y `Content-Disposition: attachment`. Si no coincide el número de objetos o hay contenido activo (referencias externas, scripts o atributos de eventos), falla el trabajo entero. `svg/manifest.json` establece las correspondencias. Las salidas nuevas usan siempre `schemaVersion: 2` y se mantiene la lectura de la versión `1`. Si no se extrae nada, `objects` es un arreglo vacío.
>
> - **Coordenadas (`coordinateSystem`).** `id` y `page` comienzan en 1. La unidad es el punto PDF (1/72 de pulgada), con origen en la esquina superior izquierda, eje x hacia la derecha e y hacia abajo.
> - **Posición conocida (`placementStatus: "known"`)**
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
> - **Posición desconocida (`placementStatus: "unknown"`).** Si SyncTeX no distingue, por ejemplo, varias expresiones en una línea, se omiten `page`, `x` e `y` en lugar de estimar coordenadas. En ese caso `width` y `height` miden el SVG extraído, no su posición en el PDF. Comprueba `schemaVersion` y `placementStatus` antes de superponer el objeto sobre el PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Subir el ZIP {#zipアップロード}

Este endpoint sube un ZIP a un trabajo reservado mediante el flujo anterior. Para una entrada preparada por separado usa `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Estados del trabajo {#ジョブ状態}

| Estado | Significado | Qué debe hacer el cliente |
| --- | --- | --- |
| `reserved` / `uploading` | Reservado o en carga | Enviar el ZIP antes de la caducidad |
| `queued` / `validating` / `running` | En cola, validación o compilación | Esperar entre consultas |
| `succeeded` | Correcto | Descargar el PDF y los archivos necesarios |
| `failed` / `timeout` / `rejected` | Fallo, tiempo agotado o rechazo | Comprobar los errores |
| `canceled` | Cancelado | Crear un trabajo nuevo si hace falta |
| `deleting` / `deleted` / `expired` | En eliminación, eliminado o caducado | Crear otro si hace falta |

### Conservación y protección de descargas en curso {#render-retention}

`retention.deadline`, `retention.reasons` — Plazo y motivos de conservación de la entrada o del resultado. El enlace caduca por separado. `none` = Sin vencimiento, `unknown` = Desconocido.

Tras la limpieza automática de resultados puntuales, puedes reintentar mientras estén disponibles el Source y el historial del trabajo.

Los resultados de trabajos nuevos caducan por defecto a los 7 días en renderizados puntuales y a los 30 días en renderizados de revisiones de proyectos. El plazo comienza al publicar el PDF o, si no consta, al finalizar o actualizar el trabajo por última vez. Tras el vencimiento, no se pueden iniciar descargas aunque sigan existiendo archivos pendientes de limpieza. Esto rige para la web, la API, el renderizador y Remote MCP. Las descargas, recuperaciones de ZIP y lecturas MCP iniciadas a tiempo renuevan una reserva contra eliminación solo mientras se transfieren datos. Se libera al terminar o desconectar. Si la transferencia se interrumpe de forma anómala, caduca a los 5 minutos de la última renovación. Si la renovación falla, se cancela la transferencia sin reactivar archivos caducados.

Cada trabajo nuevo guarda la configuración de retención en el momento de su admisión. Los cambios se aplican a los trabajos nuevos. La [versión final de un proyecto](/es/docs/projects/#project-final-version) conserva sin caducidad el PDF seleccionado y las salidas SVG publicadas. Consulta los [controles de retención de administración](/es/docs/server-setup/#render-retention-controls). Las protecciones independientes se mantienen al cambiar la versión final. Quita ambas antes de eliminar un trabajo o proyecto o de reintentar el SVG.

## Errores habituales {#共通エラー}

Al comunicar un error, incluya el valor de la cabecera de respuesta `X-Request-Id`. En los errores JSON estándar, `error.requestId` contiene el mismo valor. Para MCP y OAuth, consulte la cabecera.

Las API HTTP devuelven esta cabecera tanto si la solicitud se procesa correctamente como si falla. Admiten identificadores de 1 a 128 caracteres ASCII (letras, dígitos, `_`, `-`, `=`). Si el identificador falta, no es válido o coincide con un formato de credenciales conocido, generan un UUID. La cabecera se guarda en los registros, por lo que nunca debe incluir credenciales ni contenido de documentos. La pasarela MCP pública siempre asigna un UUID nuevo y lo envía a Renderer en las llamadas HTTPS autenticadas.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Estado HTTP | Significado | Cuándo reintentar |
| --- | --- | --- |
| `400` | Entrada, cabeceras o contenido ZIP no válidos | Corregir los datos antes de enviar |
| `401` / `403` | Token no válido, caducado o sin alcance suficiente | Comprobar credenciales y permisos |
| `404` / `410` | Falta el trabajo o el archivo, pertenece a otra clave o ha caducado la entrada | Crear un trabajo si es necesario |
| `408` | `UPLOAD_TIMEOUT` | Vuelve a subir el archivo |
| `409` | Estado incompatible o conflicto de `Idempotency-Key` | Consultar el estado actual |
| `429` / `503` | Límite de frecuencia, falta de capacidad, cola llena o mantenimiento | Esperar antes de reintentar |

## Ejemplo con curl {#curlの例}

Este ejemplo completo para Bash en Linux reserva, sube `source.zip`, consulta el estado cada 2 segundos hasta 60 veces y guarda el PDF. Ejecútalo en el directorio del ZIP. Requiere `curl`, `jq`, `sha256sum` y `uuidgen`. Para alojamiento propio cambia `base`.

> [!DETAILS] Subir un ZIP y descargar el PDF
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

Si después de 60 consultas sigue pendiente, usa el `jobId` mostrado para consultar el mismo trabajo después. Si caduca `jobTicket`, llama a `POST /api/v1/job-tickets/{jobId}` con la clave de API que creó el trabajo. Los siguientes ejemplos cubren la reserva y la carga del ZIP.

## PowerShell {#powershell}

> [!DETAILS] Ejemplo de PowerShell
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

> [!DETAILS] Ejemplo de JavaScript / TypeScript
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

> [!DETAILS] Ejemplo de Python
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

## Fuentes adicionales {#追加フォント}

Las fuentes son privadas al subirlas. Solo los administradores pueden compartir las suyas. Otros usuarios pueden leer el original con TeX. Comparte solo si se permite redistribuirlo.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Envía un archivo TTF, OTF, TTC u OTC de hasta 32 MiB a `POST /api/v1/fonts` como `application/octet-stream`. El límite de `licenseText` es 64 KiB. El servidor registra el nombre original `.otc` y guarda el archivo como `.ttc`. Un conflicto de nombres detiene toda la importación. En todos los formatos se comparan los nombres finales sin distinguir mayúsculas y minúsculas.

Usa un nombre de archivo ASCII de hasta 128 bytes, incluida la extensión.
Envía una línea JSON en UTF-8, LF y los bytes de la fuente. Indica el tamaño total en Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Usa `fontIds` al renderizar un Source o guardar una revisión. Las ediciones y la vista previa del borrador heredan la selección. MCP no permite subir fuentes. Las fuentes adicionales requieren LuaLaTeX o XeLaTeX. Selecciona hasta 16 fuentes (64 MiB). `"fontIds": ["font_…"]`

Al reintentar guardar un borrador, el orden de `fontIds` es indiferente. Omite el campo para heredar las fuentes o envía `[]` para quitar la selección.

Puedes usar archivos Regular y Bold de la misma familia. Usa nombres de archivo y de estilo distintos. Debe variar el grosor, la inclinación o el ancho. Usa una fuente variable sin otras de su familia.

Para comprobar las fuentes, envía `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` o `{"projectId":"project_…","revisionId":"revision_…"}` a `POST /api/v1/fonts/check`. La respuesta incluye `items`, `candidates`, `unavailable`, `truncated`.

Añade `"diagnosis":{"characters":"A字"}` para recibir el diagnóstico local en `diagnosis.items` en el mismo orden. La muestra admite hasta 32 unidades de código UTF-16. `not_checked` significa que no se ha podido verificar. No se descargan ni se seleccionan fuentes.

Envía `GET /api/v1/job-tickets/{jobId}/diagnostics` con `Prefer: diagnostics-fonts` para obtener `diagnostics.missingFonts`.

Los administradores pueden enviar `{"fontIds":["font_…"]}` a `/fonts/export` y pasar el archivo `application/octet-stream` recibido a `/fonts/import` (≤ 16 fuentes, 32 MiB). Para limpiar las cargas caducadas, envía `{}` a `/fonts/diagnose` y usa el `plan` recibido en `{"repair":"…"}`.

Al guardar también se comprueba si las fuentes heredadas son compatibles con el motor elegido. Cada proceso puede exportar dos paquetes a la vez. `503 FONT_EXPORT_BUSY` indica que debes esperar los segundos indicados en `Retry-After` antes de volver a intentarlo.

Comprueba que la licencia permite el uso en el servidor, la incrustación y el uso compartido. Sube un archivo sin comprimir cada vez.

Usa LuaLaTeX para fuentes variables. No se admiten fuentes de color. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

En `faces[]`, `version` indica la versión del archivo o una cadena vacía si se desconoce. `licenseName` y `licenseText` solo aparecen si se pueden leer. Puedes registrar fuentes con `fsType` distinto de cero. Si se impide la incrustación durante la conversión, el diagnóstico puede mostrar `font-embedding-restricted`.
