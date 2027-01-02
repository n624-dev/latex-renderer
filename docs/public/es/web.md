---
slug: web
category: Aplicación web
title: Convertir documentos en el navegador
description: Crea un PDF a partir de un archivo TeX o ZIP y consulta los resultados de conversiones anteriores.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "f4be33bb4f42"
translatedFrom: "7088d0fc72bc"
---

## Crear un PDF en el navegador {#ブラウザでpdfへ変換}

**Parada de emergencia** — Se bloquean las nuevas solicitudes, las consultas y las descargas. Las transferencias se detienen. Los trabajos en curso vuelven a la cola hasta que un administrador reanude el servicio. Incluso con una parada breve, las vistas previas, las revisiones de PDF y las pruebas de documentos vuelven a la cola.

1. Abre la [aplicación web](/app/) e inicia sesión con el método que te indique el administrador.
2. Selecciona los archivos o arrástralos a la página.
   - Para un documento de un solo archivo, selecciona el `.tex` directamente.
   - Si incluye imágenes, bibliografías o varios archivos `.tex` (por ejemplo, mediante `\input`), selecciona todos los archivos juntos o elige la carpeta en **Carpeta del proyecto**. También puedes arrastrarlos a la página o usar un solo `.zip`. Consulta los [archivos admitidos y la estructura del ZIP](/es/docs/projects/).
   - Si seleccionas solo archivos `.tex`, elige si cada uno se convierte como documento independiente o todos juntos como un solo documento. La conversión conjunta aparece preseleccionada cuando uno de ellos es `main.tex`.
   - Los archivos ocultos y los tipos no admitidos de una carpeta no se envían. La página los muestra antes de convertir.
3. Un `main.tex` en el nivel superior es el documento principal (el punto de entrada). Si no existe y hay varios archivos `.tex`, elige el documento principal.
   - Antes de la subida, el navegador comprueba si faltan archivos. Si falta alguno, muestra el archivo y la línea que lo mencionan. Pulsa **Añadir archivo** para colocarlo en la ruta prevista o continúa con la conversión. La comprobación puede pasar por alto nombres generados con macros.
4. Pulsa **Convertir a PDF**. Al finalizar, la página de resultados muestra el PDF y las vistas previas de las páginas.

Elige una carpeta o ZIP y pulsa **Subir sin convertir** para guardar un Source temporal sin crear un proyecto ni un trabajo. Puedes filtrar el historial por estado.

Los trabajos con estado desconocido cuentan para el límite de tres. Si quedan documentos en espera, pulsa **Reenviar** cuando vuelva la conexión. El navegador reanudará la consulta de los trabajos aceptados.

Si conviertes varios documentos por separado en el móvil, abre **Más acciones** en la fila de la conversión fallida y selecciona **Elegir archivos corregidos**.

Para usar otro motor en lugar de LuaLaTeX, selecciónalo en **Destino y opciones de salida → Motor**. El [entorno de renderizado](/app/environment/) indica qué motores están disponibles y si se han verificado las salidas PDF y SVG. pLaTeX y upLaTeX requieren la colección de japonés en el servidor.

**Comprobar fuentes** Abre el original subido o el menú de una revisión guardada. La comprobación usa el motor y las fuentes seleccionados. No descarga ni sustituye fuentes. Guarda los cambios en una nueva revisión. **Texto de muestra (opcional)** Usa hasta 32 caracteres. Algunos, como los emojis, cuentan como dos. El registro por sí solo no confirma la carga, la composición de glifos ni la incrustación en el PDF. Revisa el registro de compilación y el PDF.

**[Fuentes](/app/fonts/)** Consulta el espacio usado. Selecciona un nombre para ver los estilos, la fecha de incorporación y la licencia. Antes de compartir, revisa las restricciones de incrustación de cada estilo.

En [Administración de fuentes](/admin/fonts/), despliega una fila de actualizaciones automáticas para ver el historial de una fuente compartida que añadiste. Tus demás historiales aparecen debajo de la lista. Las fuentes de los usuarios sin privilegios de administración no se actualizan semanalmente.

**Si se aplazó la eliminación** El servidor conservó la versión anterior. Antes de volver a intentar eliminarla, comprobará si es seguro hacerlo.

Elige una fuente permitida. Busca por nombre en Google Fonts y Fontsource. En Fontsource elige un subconjunto. Se usa la última versión en WOFF2. En GitHub Releases escribe `owner/repository` y elige un archivo. La última versión estable está preseleccionada. La carga de archivos tiene un permiso independiente.

Se añaden juntos todos los estilos y las familias vinculadas. Elígela en las opciones de conversión o al guardar una revisión en el editor. Se requiere LuaLaTeX o XeLaTeX. Las fuentes variables requieren LuaLaTeX. Elige hasta 16 grupos. El límite total para todos los estilos es de 64 archivos y 64 MiB. Guarda la revisión para usar estas fuentes en la próxima vista previa. Los trabajos existentes conservan esta versión. Desactivarla impide nuevas conversiones. No se puede borrar si la usa un trabajo o revisión. Al eliminar un proyecto, sus revisiones dejan de impedir que elimines la fuente.

Antes de repetir la conversión, consulta los nombres de archivo y las versiones de las fuentes fijadas en el resultado o en el menú del historial. El PDF original se conserva y las versiones actuales no sustituyen a las que no se pueden verificar. Los detalles de la conversión también muestran la familia y el estilo de la fuente cuando están disponibles. Consulta los detalles de producción para ver las fuentes del PDF.

Las fuentes son privadas al subirlas. Solo los administradores pueden compartir las suyas. Otros usuarios pueden leer el original con TeX. Comparte solo si se permite redistribuirlo.

Revisa las condiciones de cada archivo antes de compartirlo. Una prohibición indicada en pantalla no bloquea la acción. El administrador debe determinar si se permite compartirlo.

## Editar un documento en el navegador {#ブラウザーで文書を編集する}

1. Abre un documento en [Proyectos](/app/projects/) y selecciona **Editar TeX**. Un proyecto nuevo comienza con un `main.tex` vacío. También puedes elegir una plantilla.
2. Los cambios se guardan automáticamente en el borrador. Usa **Adjuntar archivo** para añadir imágenes o bibliografías.
3. Activa **Compilación automática** para actualizar el PDF cuando dejes de escribir. Para actualizarlo de inmediato, pulsa **Compilar**.
4. Pulsa **Guardar una versión** para conservar la entrada en el historial. Con **Editar desde esta revisión** puedes retomar una versión guardada. Si ya hay un borrador, se te pedirá confirmación antes de reemplazarlo.

Usa **⋯** en el panel de código para añadir archivos. El menú **⋯** junto a **Compilar** permite guardar una revisión y abrir los ajustes. Elige el zoom o PNG en el menú de vista del PDF.

Si falla la compilación, se conservan el borrador y el último PDF correcto. Selecciona un error con nombre de archivo y número de línea para ir a esa línea. En el móvil, cambia entre **Código**, **PDF** y **Errores**. Si el PDF tarda en mostrarse, usa **PNG (vista previa ligera)**.

Las vistas previas temporales aparecen únicamente en el editor. Para conservar un PDF, descárgalo con **Guardar PDF**.

El editor utiliza UTF-8. Abre los archivos Shift_JIS o EUC-JP en un editor de texto con su codificación original, comprueba que se vean bien y guarda una copia en UTF-8. Adjunta la copia con el mismo nombre y confirma el reemplazo.

## Obtener ecuaciones y diagramas TikZ en SVG {#数式や-tikz-を-svg-で取得する}

1. Antes de convertir, abre **Destino y opciones de salida** y marca **Exportar también ecuaciones y TikZ como SVG**.
2. Puedes descargar el PDF en cuanto esté listo.
3. Si el resultado indica **Éxito parcial**, el PDF está listo, pero falló la extracción de SVG. Guarda primero el PDF y, si lo necesitas, pulsa **Reintentar solo SVG**.

Al principio solo se genera la vista previa PNG de la primera página. Las demás se generan cuando las abres. El PDF terminado se puede descargar mientras se preparan las vistas previas. Consulta [Obtener PDF, PNG y SVG](/es/docs/outputs/).

## Abrir documentos y resultados anteriores {#以前の文書や結果を開く}

Las horas se muestran en la zona horaria del navegador. Si cambia el desfase horario, consulte bajo el título el valor que corresponde al ① o ② junto a la hora.

- **[Historial](/app/history/)** muestra el progreso y los archivos resultantes. Puedes volver a la misma página de resultados después de cerrar el navegador.
- **[Proyectos](/app/projects/)** muestra los documentos y revisiones guardados. Para convertir una entrada anterior, abre la revisión y pulsa **Convertir de nuevo**.
- Abra [Almacenamiento](/app/storage/) en el menú de la cuenta. Los resultados más grandes aparecen primero. También puede mostrar primero los más recientes o los más antiguos antes de elegir cuáles eliminar. Guarde antes las entradas sin proyecto.
- En **[Entorno de renderizado](/app/environment/)** puedes buscar los paquetes de LaTeX y las fuentes disponibles en el servidor. Si aparece un aviso sobre el inventario, los resultados proceden de una lista sin verificar. La búsqueda de paquetes también puede incluir nombres de distribuciones y archivos auxiliares.

El historial se actualiza automáticamente. El PDF, la vista previa y el registro pueden caducar por separado. Las conversiones caducadas permanecen hasta que caduque la entrada. Las eliminadas desaparecen. Si falla la conversión, consulta el mensaje original. En las revisiones guardadas, el enlace del archivo y la línea abre el editor.

Abre una conversión del historial. Los detalles indican la duración de cada etapa y señalan los archivos y las fuentes declarados por el documento. El JSON incluye todos los registros. Compara dos PDF del mismo proyecto. Los metadatos, el texto extraído y las imágenes de páginas se comprueban por separado. Los datos sin comprobar no cuentan como coincidencias. Abre las páginas distintas en ambas vistas previas.

Los nombres, la incrustación y los subconjuntos de fuentes del PDF se comparan por separado de las versiones registradas fijadas para cada tarea. No se inicia otra inspección. Se omiten los registros ausentes o incompletos.

El propietario puede ver el motivo y el plazo de conservación en la conversión y el proyecto. Elige **Revisar cambios** antes de guardar. Compara el vencimiento actual y el nuevo del resultado afectado. Si algún resultado caduca de inmediato, se muestra la cantidad.

Abre el proyecto para las conversiones nuevas o los detalles de un resultado sin protección para cambiar solo ese resultado. En **Conservación (horas)**, introduce un entero dentro del límite o elige **Heredar duración**. Cada resultado hereda la duración del proyecto. En Almacenamiento no se pueden eliminar las versiones finales ni los resultados conservados por separado.

Cuando caduque el resultado, puede repetir la conversión desde el historial si la entrada original y el trabajo siguen disponibles y conserva el permiso para convertir.

## Descargar una fuente {#source-downloads}

**Almacenamiento → Archivos de entrada** — Busca por parte de la ruta, nombre o ID del proyecto o fecha de creación (zona horaria del dispositivo). Puedes combinar filtros. La búsqueda incluye entradas vinculadas a proyectos que se pueden descargar por separado.

Cada página indica cuántas fuentes se omitieron en la búsqueda por nombre por falta de una lista de archivos.

Inicia sesión como propietario de la fuente. Abre los detalles de la fuente desde el resultado de un trabajo puntual o ve a `/app/sources/<sourceId>/` si conoces el ID. La página indica si está disponible y permite descargar el ZIP original o un archivo suelto mientras la fuente sea apta y se conserve.

Los detalles de la fuente muestran tus conversiones de esa fuente, desde la más reciente. La fuente y los resultados caducan por separado. Elige una conversión por fecha y motor para abrirla o guardar el PDF, los SVG o el ZIP conjunto si están disponibles. Consulta las conversiones anteriores en la página siguiente.

**Descargar la fuente y los resultados en ZIP**, en el resultado de un trabajo puntual, reúne el `source.zip` original y los resultados disponibles en un solo ZIP. El ZIP de la fuente de una revisión guardada se descarga desde la página del proyecto.

Para proyectos guardados, el ZIP contiene el `source.zip` de la revisión usada en el trabajo.

## Información pública y privada {#公開される情報}

- **Páginas con inicio de sesión.** Inicia sesión en la aplicación web (`/app/`) para consultar tus documentos y conversiones en el historial o en los resultados. Solo los administradores y propietarios pueden usar el área de administración (`/admin/`). Consulta [Seguridad de cuentas y documentos](/es/docs/security/).
- **Páginas públicas.** Si no puedes iniciar sesión, consulta el [estado del servicio](/status/) o la [guía de solución de problemas](/es/docs/troubleshooting/). La CLI está en [Descargas](/downloads/) y las especificaciones de integración, en la [API pública](/es/docs/api/).
