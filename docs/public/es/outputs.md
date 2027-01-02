---
slug: outputs
category: Web y CLI
title: Obtener PDF, PNG y SVG
description: Guarda el PDF, descarga imágenes de páginas y exporta o vuelve a extraer las ecuaciones y los diagramas TikZ en SVG.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "59280c20b74a"
translatedFrom: "f1ff3601a6e2"
---

## Abrir y guardar un PDF {#pdf-を開く-保存する}

- **Aplicación web.** Selecciona el documento en [Historial](/app/history/) y abre `result.pdf` en la lista de archivos de la página de resultados. Si solicitaste PDF y SVG, puedes descargar el PDF en cuanto esté listo.
- **CLI.** Descarga el resultado con el `<jobId>` que se muestra. Añade `--pdf-only` para descargar el PDF sin esperar a los SVG. Si necesitas conservar los archivos de otro documento, elige una carpeta `--output` distinta.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Obtener imágenes de páginas {#ページ画像を取得する}

Si el editor no puede mostrar el PDF, solicita solo el PNG de la página actual.

Usa las vistas previas PNG cuando necesites imágenes de páginas completas. Inicialmente solo se genera la página 1. Las demás se generan al solicitarlas. Si están en preparación, espera un momento o vuelve a abrir la página. Puedes descargar el PDF terminado mientras esperas.

- **Aplicación web.** En los resultados, selecciona la vista previa de la página que quieras ver.
- **CLI.** El siguiente comando descarga los PNG de las páginas 2 y 5. Los archivos se guardan con nombres como `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

Los PNG tienen 150 DPI de forma predeterminada. Para otro tamaño, indica un solo valor: resolución (DPI), lado largo, ancho o alto.

- **Aplicación web.** En la página de resultados, abre **Guardar como PNG con otro tamaño**, introduce el valor y pulsa **Guardar PNG**.
- **CLI.** Añade a `--preview-page` la opción `--dpi` o una de `--long-edge-px`, `--width-px`, `--height-px`. El ejemplo guarda archivos como `.render/previews/dpi-300/page-2.png`.
- **API HTTP y MCP.** Indica uno de los parámetros `dpi`, `longEdgePx`, `widthPx`, `heightPx` al solicitar la vista previa de una página.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

La web y el panel de administración muestran el ancho y el alto estimados del PNG. Si el tamaño supera un límite conocido, se desactiva el botón de guardar. Reduce el valor al máximo indicado o a uno menor. Si faltan las dimensiones de la página, puedes intentar guardar el PNG sin estimación.

El administrador puede reducir los límites de resolución, longitud de cada lado, número de píxeles y cantidad de tamaños por página y por trabajo. El límite de 10 MiB por archivo PNG es fijo. Consulta los límites actuales en `previewLimits` en los detalles del trabajo de la API o la CLI, o en `capabilities.connection.previewLimits` en MCP.

Los límites predeterminados son 1200 DPI, 8192 px por lado y 16 millones de píxeles por imagen. El límite de píxeles equivale a unos 400 DPI en A4. Una solicitud mayor devuelve un error, nunca una imagen más pequeña. El PDF no se vuelve a compilar. Cada página admite 8 tamaños personalizados, hasta 200 por trabajo. Los intentos fallidos cuentan durante una hora. Si aparece `PREVIEW_VARIANT_LIMIT`, elige un tamaño existente.

## Guardar ecuaciones y TikZ como SVG {#数式と-tikz-を-svg-で保存する}

Puedes extraer las expresiones matemáticas más externas y los diagramas TikZ de nivel superior como imágenes vectoriales independientes. Si no hay fórmulas ni diagramas que extraer, la conversión se completa y la salida SVG solo contiene `manifest.json`.

- **Aplicación web.** Antes de convertir, abre **Destino y opciones de salida** y selecciona **Exportar también ecuaciones y TikZ como SVG**. Una vez terminada la extracción, descarga los archivos SVG desde la página de resultados.
- **CLI.** Convierte el documento con `--svg`. Los SVG se guardan en `.render/svg/objects/`. Consulta las líneas del `.tex` original y las coordenadas correspondientes en el PDF en `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Si el PDF está listo pero falla la extracción de SVG {#pdf-はあるが-svg-が失敗した場合}

**Éxito parcial** indica que el PDF está listo y solo falló la extracción de SVG. Guarda el PDF y vuelve a intentar la extracción sin recompilarlo.

- **Aplicación web.** Pulsa **Reintentar solo SVG** en los resultados.
- **CLI.** Ejecuta este comando.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Condiciones y límite de intentos**
- Se permiten **hasta 8 intentos**, incluido el inicial, mientras sigan disponibles la entrada original y el PDF definitivo y no haya cambiado el entorno TeX del servidor. Los reintentos no amplían la conservación de los archivos.
- Si el problema persiste, consulta el diagnóstico en la página de resultados o en `.render/svg/errors.json`.
- Si cambia el entorno TeX (`SVG_RUNTIME_CHANGED`), genera el PDF y el SVG en un trabajo nuevo desde la web. El PDF anterior sigue disponible. Si no aparece la opción, [crea una nueva conversión desde el documento original o una revisión guardada](/es/docs/web/#以前の文書や結果を開く).

Consulta también [Descargar y reintentar mediante la API HTTP](/es/docs/api/#pdfの先行公開とsvgの再試行) y la [especificación del procesamiento de salidas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
