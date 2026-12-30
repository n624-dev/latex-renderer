---
slug: projects
category: Proyectos
title: Preparar archivos TeX y ZIP
description: Elige los archivos que vas a enviar, comprueba los límites y configura plantillas y bibliografías para cada motor.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "8e0635ea872c"
translatedFrom: "e33ba17897df"
---

## Estructura del proyecto {#構成}

- **Documento de un solo archivo.** Sube el `.tex` directamente en la aplicación web o ejecuta `n624-latex main.tex` en la CLI.
- **Documento con imágenes, bibliografía o varios archivos fuente.** Conserva las rutas relativas. En la aplicación web, selecciona los archivos juntos o una carpeta completa. También puedes reunir todo en **un ZIP**. En la CLI puedes indicar directamente una carpeta.
- **Crear el ZIP.** Selecciona el contenido de la carpeta, como `main.tex` e `images/`, para comprimirlo. Si incluyes la carpeta superior, tendrás que indicar una ruta de entrada como `project/main.tex` al convertir.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Punto de entrada y rutas relativas**
El documento principal predeterminado es `main.tex` en la raíz del proyecto. Aunque elijas un `.tex` de una subcarpeta, por ejemplo `docs/main.tex`, **el directorio de trabajo de la compilación es siempre la raíz del proyecto**. Para incluir desde `docs/main.tex` el archivo `body.tex` de su misma carpeta, escribe `\input{docs/body.tex}`. Si escribes `\input{body.tex}`, el compilador buscará `body.tex` en la raíz.

## Ejemplo mínimo en japonés {#日本語の最小例}

El motor predeterminado es **LuaLaTeX**. Para probar un documento en japonés, guarda lo siguiente en `main.tex` con codificación UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Busca los paquetes y fuentes disponibles en el [entorno de renderizado](/app/environment/). La lista se genera a partir del contenedor del servidor durante el despliegue y también se usa para las búsquedas de Remote MCP. Si falta un paquete, envía al administrador el mensaje correspondiente de `compile.log`.

- **Paquetes y clases** — `\documentclass{article}`, `\usepackage{tikz}`
- **Fuentes** — `Harano Aji`

## Plantillas y bibliografías por motor {#エンジン別のテンプレートと書誌}

Empieza con `main.tex` en UTF-8. Para un documento vacío, el editor ofrece las plantillas `article` y `report`. Si eliges pLaTeX o upLaTeX, también ofrece la plantilla japonesa `jsarticle`. La clase `ltjsarticle` de LuaLaTeX mostrada arriba necesita un entorno con la colección japonesa.

| Motor | Ejemplo de clase de documento | Ejemplo de configuración de fuentes | Bibliografía BibTeX tradicional | Bibliografía Biber con `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` o `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Mapas de fuentes del entorno de ejecución japonés | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Mapas de fuentes del entorno de ejecución japonés | pBibTeX, `jplain` | Biber |

pLaTeX y upLaTeX necesitan la colección japonesa. `fontspec` funciona con LuaLaTeX y XeLaTeX. Los ejemplos de la tabla se comprueban en UTF-8. Para editar archivos en Shift_JIS o EUC-JP en el editor, consulta [cómo preparar una copia en UTF-8](/es/docs/web/#ブラウザーで文書を編集する).

El documento determina cómo se procesa la bibliografía. Una bibliografía tradicional usa `\bibliographystyle{plain}` (`jplain` en los ejemplos japoneses) y `\bibliography{references}`. Para Biber, añade `\usepackage[backend=biber]{biblatex}` y `\addbibresource{references.bib}` al preámbulo y `\printbibliography` al cuerpo. En ambos casos necesitas `\cite{sample}` y un archivo `.bib` con la entrada correspondiente. Las combinaciones de la tabla son los ejemplos representativos en los que la CI de la imagen del renderizador comprueba que se resuelven las citas y la bibliografía.

## Proyectos y revisiones guardados {#保存projectと改訂}

Antes de volver a convertir, comprueba en el menú de la revisión los nombres de archivo, las versiones y los ID de las fuentes guardadas. Despliega las fuentes adicionales en el historial de conversiones o en la comprobación de fuentes. Si puedes consultar el mismo registro, verás también la familia y el estilo. Las versiones sin verificar no se sustituyen por las actuales.

Los documentos convertidos en la aplicación web (`/app/`) se guardan en proyectos.

- **Registro automático de revisiones.** Cada combinación nueva de contenido, documento principal, motor y formatos de salida se guarda como una revisión del proyecto. Las anteriores siguen en el historial. Cambiar las fuentes seleccionadas o el perfil de autoría también crea una revisión.
- **Convertir una revisión anterior.** Pulsa **Convertir de nuevo** para usar el documento y el motor guardados. Si cambias aquí el formato de salida, el resultado se añade al historial de conversiones de la misma revisión.
- **Uso compartido y eliminación.** La aplicación web, la CLI, la API HTTP y MCP comparten los proyectos y revisiones del usuario. Eliminar un proyecto oculta su registro. Las entradas y salidas existentes se limpian según su plazo de conservación. Contacta con el administrador si necesitas borrarlas por completo de inmediato. Las entradas referenciadas por revisiones activas cuentan para la cuota del usuario. Consulta [Uso compartido y conservación](/es/docs/reference/#保存プロジェクトの共有-保持). Tras borrar el proyecto, no podrás descargar los ZIP de origen de las versiones. Guarda antes los que necesites.

El menú de la revisión (…) muestra las conversiones y permite elegir la versión final. Eliminar el proyecto borra el borrador. El ZIP de la última revisión excluye los cambios sin guardar.

**[Espacio y limpieza de revisiones](/app/storage/)**

Si falta espacio, elija un proyecto y quite revisiones antiguas. Las revisiones desaparecen de inmediato y para siempre. El espacio se libera tras la caducidad y la protección de copias.

### Cambiar la conservación de resultados {#project-output-retention}

**Eliminar resultados sin protección** — Confirma en 15 minutos. Solo los resultados marcados para eliminar en esta página dejan de estar disponibles de inmediato. La limpieza puede liberar espacio más tarde. Cada página indica hasta cuándo puedes aplicar los cambios. El plazo de conservación de cada resultado se muestra por separado.

**Página siguiente sin eliminar** deja esta página sin cambios. El botón de eliminación indica cuántos resultados se eliminarán solo de esta página. Tras confirmar, comprueba la cantidad eliminada. Si hay otra página, elige **Revisar los candidatos restantes**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` fija la duración para trabajos nuevos. `inherit` restaura el valor predeterminado actual. Con `target`, revisa `plan.job` antes de cambiar un trabajo. Si acortas el plazo, puede caducar de inmediato.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

El modo se aplica a trabajos nuevos. Lo ya guardado se conserva hasta que lo liberes. La versión final se conserva siempre. Un fallo o éxito parcial no sustituye al último éxito. Solo se respaldan los resultados conservados. Los registros y vistas previas caducan por separado.

- `timed` — Por plazo
- `final` — Solo versión final (predeterminado)
- `latest` — Entre los trabajos completados con éxito bajo la misma política, se conserva el último admitido. Si uno anterior termina después, mantiene su plazo original. `immediate=true` — Cuando un trabajo posterior termina con éxito, se programa el borrado del resultado anterior, salvo si es la versión final o tiene una revisión de PDF.
- `all` — Todos los éxitos
- `individual` — Activa `individual` antes de usar `pin`. Puedes usar `release` en cualquier modo.

Si el administrador bloquea las nuevas retenciones de larga duración, el modo actual sigue visible. Puedes cambiar a `timed` o `final` y quitar las retenciones existentes.

Si el servidor o la cuenta prohíben guardar sin caducidad, los resultados de los proyectos nuevos caducan sea cual sea el valor predeterminado. Los ya guardados sin caducidad se conservan.

Revisa y explica el efecto. Repite con `planHash` solo tras la confirmación. Al dejar de conservar un resultado, puede caducar de inmediato. `release-all` quita todas las protecciones adicionales. La versión final sigue protegida.

`{"change":"release-all"}` — Antes de borrar el proyecto, revisa en `plan.releaseAll` los totales de todas las páginas. Verás los trabajos (`count`), los bytes (`bytes`) y los trabajos que caducan al instante (`expireNow`). El modo se mantiene. Si cambia la selección, repite la vista previa.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Versión final de un proyecto {#project-final-version}

El propietario puede marcar como versión final un trabajo terminado de una revisión guardada concreta cuyo PDF publicado siga vigente. Mientras esté seleccionado, se conservan sin caducidad el PDF y las salidas SVG publicadas. Las protecciones independientes se mantienen al cambiar la versión final. Quita ambas antes de eliminar un trabajo o proyecto o de reintentar el SVG.

En la página del proyecto de la web, elige **Marcar como versión final** en el historial de conversiones o **Quitar versión final** para quitar la selección. Sin otra protección, vuelve a aplicarse el plazo original. Los archivos caducados pueden eliminarse de inmediato. En MCP, consulta la selección con `get_project_final_version` y cámbiala con `update_project_final_version`. Los cambios mediante Remote MCP directo y MCP público requieren `mcp:delete`. Un cliente de IA debe explicar el efecto y obtener tu confirmación antes de sustituir o quitar la selección.

Usa [`projects final`](/es/docs/cli/#project-final-version) para consultar `selectionRevision`. Pasa ese valor a `projects mark-final` para cambiar la selección o a [`projects unmark-final`](/es/docs/cli/#project-final-version) para quitarla. Solo puedes omitirlo al marcar si la selección nunca ha cambiado.

El propietario también puede usar `GET` y `PATCH` en `/api/v1/projects/{projectId}/final-version` con una clave API, o en `/app/api/v1/projects/{id}/final-version` con una sesión de navegador. La clave API requiere el permiso `render:project:state:read` para leer y `render:project:state:write` para hacer cambios. Al enviar un PATCH con la sesión del navegador, la aplicación exige que la cabecera `Origin` coincida con el origen de la aplicación y que se envíe el token CSRF en `X-CSRF-Token`. En PATCH envía el valor leído como `expectedSelectionRevision` (`null` si la selección nunca ha cambiado) y un `target` con `revisionId` y `jobId`. Para quitar la selección, usa `target: null`. Si recibes `409 FINAL_VERSION_CHANGED`, vuelve a consultar la selección.

### Acceso a trabajos en proyectos compartidos {#共有-project-の-job-アクセス}

La tabla se aplica a los trabajos normales asociados a una revisión guardada. El propietario del proyecto ve en el historial los trabajos creados por cualquiera de las cuatro vías. En el historial de MCP y HTTP, `detailAccess: "different_connection"` identifica un trabajo cuyos detalles no pueden abrirse desde la conexión actual. Los trabajos y proyectos de otros usuarios no están disponibles. Aunque una entrada indique `available`, sigue siendo necesario contar con el permiso de la operación y que el trabajo esté en un estado que la permita.

| Vía de acceso | Historial de la revisión                     | Estado del trabajo                                                                                        | Archivos de salida                   | Operaciones sobre trabajos existentes                                                                                                                                                            |
| ------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web           | Propietario del proyecto con sesión iniciada | Cualquier trabajo del usuario                                                                             | Cualquier trabajo del usuario        | El usuario puede cancelar o eliminar sus trabajos. Para reintentar, se necesita la credencial de renderizado activa del trabajo, incluida la identidad interna de Remote MCP cuando corresponda. |
| Remote MCP    | `mcp:read`                                   | `mcp:read` y la cuenta de servicio de Remote MCP dedicada al usuario                                      | Mismos requisitos que para el estado | La misma cuenta de servicio con `mcp:cancel` para cancelar, `mcp:delete` para eliminar o `mcp:render` para reintentar.                                                                           |
| Local MCP     | `render:read:own`                            | Token del trabajo renovado con una clave de la misma cadena de rotación que la clave original del trabajo | Mismos requisitos que para el estado | La misma cadena de rotación. Cancelar o eliminar requiere un token renovado del trabajo. Reintentar requiere `render:create`.                                                                    |
| API HTTP      | `render:read:own`                            | Token válido para ese trabajo                                                                             | Mismos requisitos que para el estado | Cancelar o eliminar requiere un token válido del trabajo. Reintentar requiere `render:create` y una clave de la misma cadena de rotación que la clave original del trabajo.                      |

Para cancelar o eliminar con un ticket renovado, la clave también necesita `render:create`.

Para renovar un token por HTTP se requiere `render:read:own` y una clave de la misma cadena de rotación que la clave original del trabajo. Al crear un trabajo se puede emitir un token con `render:create`. Cuando una clave de API se rota de forma normal tras la introducción del registro de rotaciones, la clave sucesora activa hereda el acceso dentro de los límites de sus permisos. La clave anterior y sus tokens dejan de funcionar. Las claves emitidas de forma independiente para la misma cuenta de servicio pueden consultar el historial compartido con el permiso de lectura y crear trabajos nuevos desde revisiones compartidas con el permiso de creación. Las operaciones sobre trabajos existentes quedan reservadas a la cadena de rotación original. La revocación por sí sola no transfiere el acceso. Las rotaciones anteriores a la introducción del registro tampoco transfieren permisos.

Siguen aplicándose el estado del trabajo y el plazo de conservación de los archivos de salida. Las vistas previas de borradores tienen sus propias reglas de lectura.

### Editar en el navegador {#ブラウザーで編集する}

Abre un proyecto guardado y elige **Editar TeX**. Los cambios se guardan en el borrador. Cuando dejas de escribir se inicia la compilación y, si termina correctamente, se actualiza el PDF. Si falla la vista previa, puedes consultar el último PDF disponible y la versión del borrador a la que corresponde.

Los proyectos nuevos se abren con un `main.tex` vacío. Mientras el documento principal esté vacío puedes empezar con una plantilla. Para retomar una versión guardada, elige **Editar desde esta revisión**. Si ya tienes un borrador, confirma antes de reemplazarlo.

Para compilar solo cuando lo necesites, desactiva **Compilación automática** y pulsa **Compilar**. Elige **⋯** → **Guardar una versión** → **Salidas de la versión guardada** y pulsa **Guardar una versión** para conservar el borrador y sus ajustes. Si necesitas SVG, abre la revisión guardada y pulsa **Convertir de nuevo**.
El editor muestra el estado de compilación y la vista previa mientras trabajas.

## Archivos excluidos del envío {#送信から除外されるもの}

- **Exclusiones automáticas.** La CLI omite `.git`, `node_modules`, `.n624-latex.json`, `.render` y archivos auxiliares de LaTeX como `.aux`. Rechaza los enlaces simbólicos.
- **Archivos no admitidos.** Si envías una carpeta con extensiones no admitidas, la CLI muestra la ruta y se detiene. Para conservar un archivo como `README.md` en el proyecto pero excluirlo del envío, añade a `.latexrenderignore` en la raíz una línea con `README.md`. El servidor verifica las mismas reglas de extensión en el ZIP.
- **Extensiones admitidas** (sin distinguir mayúsculas y minúsculas)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  Los archivos `.bst` son estilos de bibliografía de BibTeX y pueden estar en subcarpetas. Si un estilo propio usa una extensión que no aparece en la lista, consulta al administrador antes de cambiarla.

## Límites {#制限}

- **Número de archivos.** Hasta 500.
- Usa hasta 10 componentes por ruta, incluido el archivo. Cada nombre admite hasta 200 caracteres y 255 bytes UTF-8. Renombra las rutas que solo difieran en mayúsculas o normalización Unicode.
- **Tamaños predeterminados.** 20 MiB para el ZIP, 100 MiB en total tras la extracción y 20 MiB por archivo.
- **Punto de entrada.** Ruta relativa a un archivo `.tex` dentro de la entrada. Por defecto se usa `main.tex` en la raíz.
- **Seguridad.** Se desactivan el acceso al intérprete de comandos desde TeX (incluido `\write18`), la ejecución de órdenes externas y las conexiones de red externas. No se pueden usar las funciones que ejecutan programas externos.
- **Recursos.** El administrador fija los límites de tiempo, espacio de almacenamiento por usuario y conservación de los resultados.
