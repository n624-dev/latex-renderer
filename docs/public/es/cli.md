---
slug: cli
category: CLI
title: Convertir documentos y descargar resultados con la CLI
description: Compila TeX en una terminal y descarga PDF, registros y vistas previas.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "969915421f4d"
translatedFrom: "97c9b3fde5e1"
---

En la carpeta que contiene `main.tex`, ejecuta `n624-latex main.tex` para guardar el PDF en esa misma carpeta. Si es tu primera vez, [instala la CLI](/es/docs/client/) y configura la conexión.

Para ver la ayuda en el idioma del terminal, ejecuta `n624-latex render --help` o `n624-latex admin --help`. En el servidor usa `sudo n624-latex server config --help --format text`. La configuración del servidor devuelve JSON por defecto. En scripts añade `--json` a los comandos de documentos y administración.

En una terminal, ejecuta `n624-latex` sin argumentos o usa `n624-latex menu` (`latex-render menu`). Elige un número. Esc vuelve al menú anterior. Ctrl+C o el fin de la entrada cierra el menú. El cambio de conexión solo dura esta sesión. Pulsa Intro para rechazar el borrado o la sustitución. El menú no se abre con `--json` ni al redirigir la entrada o la salida.

En la terminal puedes omitir el ID en `n624-latex jobs download` o `n624-latex admin api-keys rotate`. Mueve `>` con las flechas y pulsa Enter o escribe un número. Comprueba el nombre antes de eliminar o rotar.

En la CLI de administración, `api-keys get` muestra todas las claves, `revoke` incluye las caducadas sin revocar y `rotate` solo muestra las activas. Si la lista y los detalles devuelven 403, revisa el ID introducido antes de confirmar el cambio. Antes de aprobar el acceso, compruebe el nombre, el correo y el proveedor. Sin identificar al solicitante no se puede aprobar. Si vincula una cuenta existente, compruebe también su nombre y correo.

Antes de aprobar o rechazar, la CLI compara los datos de la solicitud elegida con la lista. Compruebe el proveedor de acceso y el ID en ese proveedor. Para aprobar, compruebe si se creará o vinculará una cuenta, revise el rol y escriba y en minúscula.

Elige un Project, una revisión, un Job o un Source de la lista. Pulsa **Ver más** para pasar de página. Filtra por estado los trabajos de la cuenta, incluidos los puntuales. Se excluyen las vistas previas de borradores. Selecciona un Source para ver sus archivos. Lo último que elegiste o creaste aparece primero hasta que cambies de conexión.

El menú permite añadir archivos o continuar. Si falta alguno, `--check-files` detiene la conversión antes de la subida. Repite `--add-file` para cada ruta indicada. Solo cambia la copia que se envía.

Revisa la eliminación o las integraciones en el menú de instalación antes de confirmar. Por defecto se conservan conexiones, claves y habilidades.

El menú muestra y usa la versión actual al cambiar el borrador o los requisitos. Si hay un conflicto, compara y combina ambas copias antes de reintentar. Tras un renderizado o una prueba, consulta el estado y descarga los resultados o mira el error. Para la limpieza, elige revisiones y revisa qué se elimina y qué se conserva.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Autenticación {#認証}

Abre la pantalla de configuración en un navegador para guardar la clave de API.

```sh
n624-latex setup --gui
```

Si no puedes abrir un navegador, por ejemplo en una sesión SSH, registra la clave por la **entrada estándar** para evitar que aparezca en los argumentos del comando. En Bash o Zsh, ejecuta la primera línea, pega la clave, pulsa Enter y continúa con las siguientes líneas.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

En Windows también puedes usar la [entrada oculta del instalador](/es/docs/windows/#インストール).

Estos comandos comprueban si hay una clave guardada y la eliminan, respectivamente.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` muestra el origen efectivo de la conexión y de dónde se obtiene la credencial: del perfil guardado que indica por nombre, de la variable de entorno `LATEX_RENDER_API_KEY` o de ninguna fuente. Con `--json`, consulta `origin` y `credentialSource`.

- Si no has elegido expresamente una conexión, `LATEX_RENDER_API_KEY` tiene prioridad sobre la clave guardada.
- `logout` elimina el perfil seleccionado y muestra la ruta del archivo de credenciales anterior si aún existe (JSON: `legacyCredentialPath`). Si la operación tiene éxito, `removed` siempre vale true. `profileRemoved` y `legacyRemoved` indican qué se eliminó.
- `n624-latex auth logout --remove-legacy` elimina también ese archivo, incluso sin perfil. Los demás perfiles conservan sus copias. MCP local comprueba las credenciales en cada llamada. Las operaciones en curso pueden finalizar. Desactiva la variable de entorno o revoca la clave en el servidor por separado cuando sea necesario.

### Elegir el servidor {#接続先サーバー}

Ejecuta **`n624-latex connection`** para gestionar las conexiones desde un menú en el terminal.

1. Añade una conexión con un nombre, la URL HTTPS de tu servidor y una clave de API emitida por ese servidor. La clave no se muestra mientras la escribes.
2. Si tienes varias conexiones, define como predeterminada la que más uses.

`n624-latex main.tex` usa la conexión predeterminada. Con `n624-latex --profile work main.tex` eliges otra para un solo comando. En Local MCP, define `LATEX_RENDER_PROFILE=work` en su entorno de inicio.

Para reutilizar una clave guardada por una versión anterior, elige **Import saved key** y confirma el servidor al que pertenece. Para automatizarlo, ejecuta `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Una clave guardada solo se usa con el servidor confirmado.

Para registrar un servidor sin preguntas, pasa la clave por la entrada estándar.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

En CI puedes definir juntas `LATEX_RENDER_BASE_URL` y `LATEX_RENDER_API_KEY`. Si eliges expresamente una conexión, se usa la clave guardada de esa conexión.

## Configuración y diagnóstico {#セットアップと診断}

Abre la configuración de conexión e integraciones con `n624-latex setup`. Si no puedes conectar, comprueba primero el estado con los comandos siguientes. Si no se encuentra `n624-latex`, consulta [Instalación y PATH](/es/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` inspecciona la instalación y las credenciales en modo de solo lectura y omite el valor de la clave de API. Si encuentra problemas, devuelve el código de salida `2`.

| Instalación | Actualización y reparación |
| --- | --- |
| APT | [Actualiza con APT](/es/docs/client/#apt-版の更新) o [reinstala](/es/docs/client/#状態確認と修復) los paquetes dañados. [Registra Local MCP manualmente](/es/docs/mcp/#local-mcpの登録). |
| Homebrew | [Actualiza con Homebrew](/es/docs/client/#homebrew-版の更新) o [reinstala](/es/docs/client/#状態確認と修復) los paquetes dañados. Configura las integraciones de IA con `n624-latex setup`. |
| Instalador descargable | [Actualiza desde la configuración](/es/docs/client/#配布インストーラー版の更新). Repara las integraciones y lanzadores administrados con `n624-latex setup repair`. |

Para desinstalar, sigue las [instrucciones de tu método](/es/docs/client/#アンインストール). La interfaz de configuración es local y se cierra al salir de la CLI.

## Renderizado {#レンダリング}

### Convertir directamente un archivo TeX {#tex-ファイルを直接変換する}

Indica el archivo `.tex` dentro de la carpeta del proyecto para generar el PDF. Puedes hacer referencia a imágenes, bibliografía y archivos `.sty` locales mediante rutas relativas.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Si omites `-o`, se guarda en la carpeta donde ejecutaste el comando un PDF con el mismo nombre base, por ejemplo `main.pdf`.
- Si falla LaTeX, se muestran el archivo, la línea y el ID del trabajo que se hayan podido identificar. Se conserva el último PDF guardado correctamente si falla la compilación o la descarga.

#### Elegir el motor LaTeX {#latex-のエンジンを選ぶ}

Para usar XeLaTeX, escribe el nombre del motor antes del archivo.

```sh
n624-latex xelatex main.tex
```

Si no especificas el motor, la CLI busca al principio del documento `% !TeX program = xelatex` o
`% !TEX TS-program = xelatex`. Si no hay ninguna directiva, consulta
`.n624-latex.json` en la raíz del proyecto. Puedes compartir este archivo
en Git para usar el mismo motor desde otros equipos.

```json
{"engine":"xelatex"}
```

Si no se especifica ninguno, se usa LuaLaTeX. pLaTeX y upLaTeX requieren
que el entorno de ejecución del servidor incluya la colección de japonés.

| Motor | Qué comprobar al migrar un documento |
| --- | --- |
| LuaLaTeX | Revisa la configuración de los documentos que usen `fontspec` o LuaTeX-ja. |
| pdfLaTeX | No admite `fontspec`. Usa la configuración de fuentes para pdfLaTeX. |
| XeLaTeX | Admite `fontspec`. Comprueba si hay paquetes exclusivos de LuaTeX. |
| pLaTeX / upLaTeX | Usa una clase de documento japonesa compatible con el motor. Para `jsarticle` en upLaTeX, especifica la opción de clase `uplatex`. |

El procesamiento bibliográfico depende de los paquetes y la configuración del documento. Incluye los `.bib` y los `.bst` propios. Los documentos BibTeX en pLaTeX y upLaTeX usan pBibTeX y upBibTeX, respectivamente. Consulta en el [entorno de renderizado](/app/environment/) la verificación de PDF y SVG.

### Convertir un ZIP o solicitar varias salidas {#zip-複数の出力を指定する}

Usa el subcomando `render` para convertir un ZIP o descargar el conjunto de salidas, incluidos registros, vistas previas y SVG.

Usa `--engine xelatex` con `render` o `projects save`. El motor predeterminado es LuaLaTeX. `projects render` usa el motor guardado en el entorno actual. `jobs get` muestra `runtimeDigest` y, si cambió, `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Ejemplos**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- La ruta predeterminada es la carpeta actual y el valor predeterminado de `--entrypoint` es `main.tex`. La CLI prepara una entrada de hasta 500 archivos y espera al final. El punto de entrada puede ser una ruta relativa a un `.tex`. El servidor comprueba que sea segura y que el archivo exista.
- Con `--svg` también se extraen las expresiones matemáticas más externas y los diagramas TikZ de nivel superior como SVG independientes. Si no hay fórmulas ni diagramas que extraer, la conversión se completa y la salida SVG solo contiene `manifest.json`.

### Reutilizar la entrada para varios documentos {#同じ入力から複数の文書を作る-source-の再利用}

Si hay varios documentos principales en una carpeta o ZIP, sube la entrada una sola vez con `source upload` y reutiliza su ID. Usa una carpeta de salida (`--output`) distinta para cada trabajo.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

También puedes consultar cuándo caduca una entrada subida, ver sus archivos y guardar el ZIP original o un solo archivo. Si ya existe un archivo con ese nombre, el comando se detiene sin sustituirlo. Para una revisión de un proyecto guardado, usa `projects source`.

Busca por parte de la ruta, nombre o ID del proyecto o fecha de creación (UTC). Puedes combinar filtros. Mantén los filtros y usa `nextCursor` aunque la página esté vacía.

En lugar de `--date`, indica dos horas en UTC. Se incluye el inicio `--created-from` y se excluye el final `--created-before`.

`skippedFileNameCount` — Cada página indica cuántas fuentes se omitieron en la búsqueda por nombre por falta de una lista de archivos.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Limpieza del destino, exclusiones y cargas duplicadas
>
> - Usa una carpeta exclusiva para los resultados. El cliente comprueba el destino antes de subir los archivos o enviar el trabajo y de nuevo al guardar. Copia el contenido de los demás archivos y sustituye toda la carpeta. Los inodos cambian, así que reinicia la vigilancia de archivos. Se rechazan los archivos con varios enlaces físicos. En POSIX, las nuevas carpetas tienen permisos 0700. El cliente restaura las marcas de tiempo de los archivos si el sistema lo permite, aunque pueden perder precisión.
> - **Limpieza de salidas anteriores.** Si vuelves a descargar el mismo trabajo, la CLI conserva los archivos locales que el servidor ya no muestra. Si todos los resultados de un trabajo completado correctamente han caducado, el comando termina con el código `1` sin modificar los archivos. Para otro trabajo, solo se eliminan los archivos generados que figuran en el `job.json` anterior y faltan en el nuevo resultado.
> - **Comprobación del destino.** Se rechazan rutas que contengan enlaces simbólicos. En POSIX se comprueban también la propiedad y los permisos de escritura del grupo y otros usuarios. Windows omite la comprobación de bits de modo POSIX.
> - **Exclusión del directorio de salida.** Si `--output` apunta a una subcarpeta del proyecto, se excluye exactamente esa carpeta del siguiente ZIP. Las carpetas con nombres parecidos permanecen incluidas. La raíz del proyecto no puede ser el destino.
> - **Cargas duplicadas.** Si el servidor conserva un ZIP válido del mismo propietario con el mismo SHA-256, devuelve `uploadRequired: false` y omite la transferencia. Solo ese propietario puede usar el ID de entrada en trabajos posteriores.

## Proyectos y revisiones guardados {#保存projectと改訂}

Usa la CLI para administrar y volver a compilar proyectos y revisiones del servidor. La web, la API, MCP y otras claves del mismo usuario comparten los proyectos. Las operaciones temporales `render` y `source upload` no requieren guardar un proyecto.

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

- **`create`** Si se pierde la respuesta, repite `projects create` en 24 horas con el mismo nombre y la misma clave `--idempotency-key`. Si la omites, la CLI la genera y la muestra si falla la conexión.
- **`save`** prepara la carpeta o ZIP como entrada y guarda una revisión inmutable en el proyecto. Con `--svg` la salida inicial de la revisión es PDF y SVG.
- **`render`** crea un trabajo a partir de una revisión guardada. Solo `--svg` sobrescribe la configuración de salida. Si se pierde la respuesta del envío, repite el comando antes de 24 horas con las mismas opciones y el valor de `--idempotency-key` que aparece en el error. Usa una clave nueva para solicitar otro trabajo.
- **`list`, `get` y `jobs`** aceptan `--cursor` para recuperar la página siguiente.
- **`delete`** oculta el proyecto en la lista. Los trabajos existentes no se eliminan de inmediato. Tras borrar el proyecto, no podrás descargar los ZIP de origen de las versiones. Guarda antes los que necesites.

### Borrador compartido {#cli-draft}

Usa la versión de `show`. Descarga el texto UTF-8 en un archivo nuevo, edítalo y envía pares de rutas del borrador y archivos locales. Usa la versión devuelta para previsualizar o guardar. Si hay conflicto, descarga otra copia y combina las dos primero.

`draft show` — Para ver los archivos del borrador por páginas, indica `--page-size` (1–50). Pasa `nextCursor` como `--cursor` hasta que `nextCursor` sea `null`. Si recibes `DRAFT_VERSION_CONFLICT`, descarta las páginas anteriores y vuelve a empezar sin `--cursor`.

`draft put` — Hasta 100 archivos por edición, 1 MiB por archivo y 4 MiB en total.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Requisitos del documento {#cli-requirements}

Para `edit`, pasa todo el array `conditions.entries` y su versión (0 si no se ha definido). Para `check`, pasa una solicitud de comprobación del entorno.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Funciones, paquetes y fuentes del renderizador {#cli-renderer}

Los resultados marcados como `not_checked` no están verificados. La búsqueda de paquetes también puede incluir nombres de distribuciones y archivos auxiliares.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Cambiar la conservación de resultados {#project-output-retention}

`cleanup` — Eliminar resultados sin protección. Confirma cada página en 15 minutos. Los resultados protegidos se conservan. Los demás dejan de estar disponibles de inmediato. La limpieza libera espacio después.

`hours` fija la duración para trabajos nuevos. `inherit` restaura el valor predeterminado actual. Con `target`, revisa `plan.job` antes de cambiar un trabajo. Si acortas el plazo, puede caducar de inmediato.

[Ver la conservación de resultados del proyecto](/es/docs/projects/#project-output-retention). Revisa y explica el efecto. Repite con `--plan-hash` solo tras la confirmación. Al dejar de conservar un resultado, puede caducar de inmediato. `release-all` quita todas las protecciones adicionales. La versión final sigue protegida. Activa `individual` antes de usar `pin`. Puedes usar `release` en cualquier modo.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Versión final de un proyecto {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Versión final de un proyecto](/es/docs/projects/#project-final-version)

### Consultar el almacenamiento y limpiar revisiones {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

En el terminal puedes omitir `--plan-hash` en `cleanup` y `set-retention`. Revisa el nuevo plan y escribe y para aplicarlo. Con `--plan-hash`, indica el ID del proyecto y de cada destino. En el menú, elige una limpieza solicitada en esta sesión. En otro caso, indica el `planHash` original.

- **`storage`** muestra los bytes de fuentes, resultados y reservas, las revisiones, borradores y trabajos que usan cada fuente y el límite de tu cuenta. No mide el uso real del disco.
- **`plan-cleanup`** solo comprueba las revisiones seleccionadas y no elimina nada. Se puede eliminar una revisión con `reasons` vacío. `estimatedSourceBytes` es el espacio que se podrá liberar más tarde. `sharedSourceBytes` se conserva porque otras revisiones, borradores o trabajos usan las mismas fuentes.
- **Revisiones que se conservan.** No se pueden eliminar la última revisión ni la adoptada, las protegidas con `protect`, las que tienen una revisión de PDF registrada, la revisión inicial de un borrador ni las vinculadas al historial de trabajos.
- **`cleanup`** necesita las mismas revisiones que el plan y su `planHash`. Si las referencias o la protección cambiaron desde entonces, no elimina nada y muestra los motivos. El espacio se libera cuando terminan el plazo de conservación y la protección de las copias de seguridad. `cleanup-status` muestra el resultado durante 24 horas.
- **Permisos.** Consultar y planificar requieren `render:project:read`, `cleanup` requiere `render:project:delete` y cambiar la protección requiere `render:create`.

## Operaciones con trabajos {#ジョブ操作}

En el menú Jobs puede ver los detalles de producción. Al comparar PDF, deje vacío un campo SHA-256 para leer su valor del manifiesto. El comando requiere ambos valores.

`jobs list` requiere `render:read:own`. Usa `--cursor <nextCursor>` para la página siguiente. Elige un valor de `--page-size` entre 1 y 100 (50 por defecto).

Tras la limpieza automática, los trabajos siguen en el historial hasta que caduca el registro. Si `status` y `detailAccess` valen `expired`, los detalles ya no están disponibles.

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
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Consulta las entradas, las condiciones y las mediciones por etapa. Usa `--limit` y pasa `page.nextOffset` como `--offset` para la página siguiente. Con `render:pdf:inspect` también puedes leer los mensajes guardados de qpdf. El PDF puede abrirse aunque falle la comprobación de la estructura. Tras `projects render` o `jobs retry`, usa `jobs manifest <jobId>` en la misma conexión con el ID de trabajo recibido. `fontEvidence.pinned` muestra las versiones y los ID fijados. Si el servidor devuelve estos datos al aceptar el trabajo, aparecen automáticamente en la salida de error del terminal o en el resultado del menú, sin otra consulta. La selección no demuestra el uso en el PDF.
  - **Comprobación de la estructura del PDF**
    - `passed` — Superada
    - `failed` — Fallida
    - `requires_review` — Requiere revisión
    - `not_checked` — No se pudo comprobar la estructura del PDF. Antes de la versión 8, un error de lectura podía figurar como un fallo de la comprobación. Solicita otro informe.
- `jobs compare` (`render:pdf:inspect`) — Solicita primero una inspección por PDF y espera ambos informes. Compara ambos informes por ID de trabajo y SHA-256 del PDF. Revisa por separado los metadatos, el texto y las imágenes de las páginas. El hash por sí solo no garantiza la reproducción. El PDF y el SVG pueden diferir.
  Los nombres, la incrustación y los subconjuntos de fuentes del PDF se comparan por separado de las versiones registradas fijadas para cada tarea. No se inicia otra inspección. Se omiten los registros ausentes o incompletos.

- **Descargar y esperar.** Estos comandos usan la clave de API para renovar un token de corta duración. `jobs download` espera a que termine el trabajo antes de reemplazar el conjunto guardado. Si la espera falla o se interrumpe, se conserva el conjunto previo. `delete` solo se aplica a trabajos finalizados.
- **Guardar también la entrada.** `jobs download --include-source` guarda el ZIP original de la entrada como `<sourceId>.zip` junto a los resultados. Si la entrada no está disponible, el comando indica el motivo y no guarda nada.
- **`--bundle`** — Guardar el original y los resultados en un solo ZIP. `manifest.json` indica la tarea, el motor, las horas, los datos de producción, los tamaños, los códigos SHA-256 y por qué faltan archivos. `source.zip` se conserva intacto.
  Para proyectos guardados, el ZIP contiene el `source.zip` de la revisión usada en el trabajo. Descargar esa revisión también requiere `render:project:read`. Para borradores, `omitted` indica `unsaved_draft` y cómo obtener los archivos. Si la versión sigue vigente, guárdela como revisión y descárguela.
- **Repetir el trabajo completo.** `jobs retry` pone en cola un trabajo nuevo con la entrada, el archivo principal, el motor y las salidas del trabajo terminado. Requiere que se conserve la entrada y la clave de renderizado activa del trabajo (también su sucesora tras una rotación) con el permiso `render:create`. Si repites el mismo ID de trabajo y `--idempotency-key` antes de 24 horas, recuperas el mismo trabajo nuevo. Las claves tienen entre 16 y 200 letras ASCII, dígitos, `.`, `_`, `:` o `-` y empiezan por una letra o un dígito. Si la omites, la CLI genera una y la incluye en el error cuando no puede confirmar el envío. Con `--json`, el resultado contiene `jobId`, `retryOfJobId` y el `status` actual. El código de salida `0` indica aceptación o repetición correcta, `1` un error de la CLI o la API y `130` Ctrl+C durante el envío. Comprueba si ha terminado con `jobs get` y el nuevo ID.
- **Límite de tiempo.** La subida, el renderizado y la descarga comparten un límite de 30 minutos. El servidor puede seguir procesando después un trabajo aceptado. Continúa con el mismo ID mediante `jobs get` o `jobs download`.
- **Obtener más vistas previas PNG.** Al principio se genera solo la primera página. La descarga normal obtiene los PNG ya generados. Usa, por ejemplo, `--preview-page 2 5` para generar esas páginas, verificar su tamaño y SHA-256 y guardarlas. Esto no recompila el PDF ni amplía la conservación.
- **Descargar el PDF antes y reintentar SVG.** En trabajos PDF y SVG, usa `--pdf-only` para obtener el PDF sin esperar a los SVG. Si falla solo SVG, el PDF se conserva y el resultado es parcial. `retry-svg` reintenta únicamente la extracción. Se admiten 8 intentos incluido el primero, sin ampliar el plazo de conservación. Si ha cambiado el entorno de ejecución, crea un trabajo nuevo. Consulta [Disponibilidad anticipada del PDF y reintentos de SVG](/es/docs/api/#pdfの先行公開とsvgの再試行).
- **Reintentos por problemas de red.** Los fallos transitorios durante la consulta de estado se reintentan. Los errores de autenticación y permisos se devuelven enseguida. Si la CLI deja de esperar, el servidor puede seguir trabajando. Consulta el mismo `<jobId>` antes de crear otro. Véase [Espera y reintentos de la CLI](/es/docs/reference/#cliの待機と再試行).

## Archivos de salida {#成果物}

Para descargar el PDF antes, elegir páginas PNG o reintentar SVG, consulta [Obtener PDF, PNG y SVG](/es/docs/outputs/).

| Ruta | Contenido |
| --- | --- |
| `.render/result.pdf` | PDF generado correctamente |
| `.render/compile.log` | Registro de compilación de LaTeX |
| `.render/errors.json` | Errores y avisos de todas las pasadas. Los avisos anteriores se cuentan aparte. |
| `.render/job.json` | Estado final del trabajo |
| `.render/previews/page-N.png` | Vistas previas de hasta 100 páginas |
| `.render/svg/manifest.json` | Correspondencia entre SVG, posiciones en la fuente y coordenadas del PDF |
| `.render/svg/objects/*.svg` | SVG independiente por expresión matemática o diagrama TikZ |

## Salida JSON {#json出力}

Añade `--json` a cualquier comando para escribir un único objeto JSON en la salida estándar sin mensajes de progreso. Usa el mismo resultado de `client-core` que la presentación normal y excluye claves de API y tokens de corta duración.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Consulta el [formato JSON de la CLI](/es/docs/reference/#cliのjson形式) para los esquemas de éxito y error y los códigos de salida.

## Fuentes adicionales {#追加フォント}

Las fuentes son privadas al subirlas. Solo los administradores pueden compartir las suyas. Otros usuarios pueden leer el original con TeX. Comparte solo si se permite redistribuirlo.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Selecciona por ID. Repite para añadir más. Las fuentes adicionales requieren LuaLaTeX o XeLaTeX. Selecciona hasta 16 fuentes (64 MiB).

Puedes usar archivos Regular y Bold de la misma familia. Usa nombres de archivo y de estilo distintos. Debe variar el grosor, la inclinación o el ancho. Usa una fuente variable sin otras de su familia.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Listar y consultar fuentes
- `render:fonts:write` — Subir, desactivar y eliminar fuentes
- `render:fonts:share` — Compartir con todos (solo administradores)

- Comprobar fuentes necesarias (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnóstico de solo lectura de un archivo fuente o revisión — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Con `--diagnosis`, indica una sola muestra de 1 a 32 unidades de código UTF-16. Solo se comprueban caracteres aislados si se identifica una única variante en Runtime. Los caracteres sin comprobar podrían estar disponibles.
  - `tex_environment` — Pide al administrador que revise los paquetes de TeX y el soporte de idiomas y vuelve a intentarlo.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Solo administradores (`render:fonts:write` + `render:fonts:share`)
  - Exportar un paquete de fuentes — `fonts export pack.bin <id> [ids...]`
  - Importar un paquete de fuentes — `fonts import pack.bin`
  - Revisar el almacén de fuentes — `fonts diagnose` → `plan`
  - Limpiar cargas caducadas — `fonts diagnose --repair <plan>`

Comprueba que la licencia permite el uso en el servidor, la incrustación y el uso compartido. Sube un archivo sin comprimir cada vez.

Usa LuaLaTeX para fuentes variables. No se admiten fuentes de color. `fonts show <id>` → `engines`.

## Registro de auditoría {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` muestra los fallos, incluidos los rechazos y tiempos agotados. JSON conserva cada evento y añade `outcome`.

Con una clave de propietario que permita leer el registro de auditoría y el estado del sistema, la salida de texto puede indicar que el volumen de datos aumentó durante una copia fallida.
