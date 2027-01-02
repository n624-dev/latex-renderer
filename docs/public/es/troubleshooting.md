---
slug: troubleshooting
category: Solución de problemas y seguridad
title: Solución de problemas
description: Diagnostica fallos de inicio de sesión, instalación, conversión y descarga.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "07cf31af6d51"
translatedFrom: "ff0af188ed88"
---

## Por dónde empezar {#確認する順序}

1. **Consulta el [estado del servicio](/status/)** para comprobar si hay una incidencia general o un mantenimiento.
2. **Comprueba el trabajo existente.** Si ya iniciaste una conversión, abre el mismo trabajo en **Historial** o ejecuta `n624-latex jobs get <jobId>` en la CLI.
3. **Revisa los diagnósticos y el registro.** En la web, abre los diagnósticos de la página de resultados. En la CLI, consulta `.render/errors.json` y el registro detallado `.render/compile.log`. Si el error está en un archivo generado, corrige el archivo de origen indicado en el diagnóstico.

Abra [Notificaciones](/admin/notifications/) en el menú de administración para ver los problemas abiertos y el historial. El número indica cuántas notificaciones abiertas siguen sin leer. Siga el enlace de cada una para investigar. Marcarla como leída para todos no cierra el problema.

Solo los propietarios ven los avisos de fuentes. Los fallos temporales de las últimas 24 horas se distinguen de los daños confirmados. Las alertas de licencia y seguridad requieren revisión. Los daños y cambios de compatibilidad requieren superar otra comprobación. Los fallos automáticos requieren un reintento exitoso o una intervención explícita.

Los administradores pueden ejecutar `n624-latex admin notifications list` o elegir `notifications` en el menú `n624-latex admin`. Añade `--all` para ver el historial. `n624-latex admin notifications get ID` muestra los detalles. `n624-latex admin notifications seen ID --yes` marca la notificación como leída para todos. Se cierra al resolverse el problema. Solo los propietarios ven los avisos de copias de seguridad.

[Envío de notificaciones](/es/docs/server-setup/#notification-delivery) — El servidor avisa al abrir y resolver un problema, con hasta cinco intentos. Los propietarios pueden revisar los fallos y la cola, corregir los ajustes y enviar una prueba.

## Problemas frecuentes {#代表的な問題}

### Instalación e inicio de sesión {#インストール-ログイン}

- **No se encuentra `n624-latex`.**
  Abre una terminal o ventana de PowerShell nueva. Si persiste, revisa [PATH en Linux o macOS](/es/docs/client/#linux-macos) o las [instrucciones de instalación en Windows](/es/docs/windows/#インストール).
- **No puedes iniciar sesión en la aplicación web.**
  Usa la cuenta registrada y el método indicado por el administrador (contraseña, OIDC o Cloudflare Access). Para una conexión bloqueada desde ChatGPT o Claude, consulta [Comprobar la conexión de Remote MCP](/es/docs/mcp/#chatgptなどの接続を確認する).
- **La CLI devuelve `401` o `403`.**
  Ejecuta `n624-latex auth status` para comprobar la clave registrada. Pide al administrador que confirme que está activa y tiene los permisos `render:create` y `render:read:own`. Si hace falta, [vuelve a registrar la clave](/es/docs/cli/#認証). Para un servidor propio, comprueba también la [URL del servidor (`LATEX_RENDER_BASE_URL`)](/es/docs/cli/#接続先サーバー).

### Carga y conversión {#アップロード-変換}

- **No se encuentra el documento principal en el ZIP.**
  La entrada predeterminada es `main.tex` en la raíz. Comprueba si incluiste la carpeta superior o especifica la ruta relativa del documento. Consulta [Cómo preparar el ZIP](/es/docs/projects/#構成).
- **Se rechaza el tamaño o la extensión de un archivo.**
  Retira archivos generados innecesarios o no admitidos, o configura `.latexrenderignore`. Revisa los [archivos admitidos y límites](/es/docs/projects/#制限).
- **La conversión sigue en cola o se pierde la conexión.**
  Es posible que el servidor siga procesándola. Vuelve a abrir la misma página de resultados o consulta el mismo ID de trabajo antes de crear otro.
- **Faltan paquetes o fuentes, o se agota el tiempo.**
  Busca los nombres disponibles en el [entorno de renderizado](/app/environment/). Si se agota el tiempo, revisa macros complejas, imágenes grandes y diagramas TikZ cerca del punto en que se detuvo el registro.

### Descargar archivos {#成果物の取得}

- **Hay un PDF pero no SVG.**
  Si aparece **Éxito parcial**, guarda primero el PDF y selecciona **Reintentar solo SVG**. Consulta [Reintentar la extracción de SVG](/es/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **La vista previa PNG sigue en preparación.**
  Espera un poco o vuelve a abrir la misma página. El PDF definitivo se puede descargar sin esperar.
- **El destino está en uso o aparece `OUTPUT_BUSY`.**
  Cierra el visor que tenga abierto el PDF de salida o espera a que termine el proceso que escribe en esa carpeta y vuelve a descargar.
- **Resultado caducado o almacenamiento insuficiente.**
  Para un resultado caducado, vuelve a convertir la revisión guardada o los archivos locales. Si alcanzaste tu cuota, elimina trabajos terminados que ya no necesites. Si el disco del servidor está lleno, avisa al administrador. También puedes [planificar y eliminar revisiones guardadas](/es/docs/cli/#revision-cleanup) que ya no necesites.

## Almacenamiento de la salida de renderizado en un servidor propio {#output-storage}

Abre **Sistema → Estado** en la administración web o ejecuta `n624-latex admin system status --json`. Compara **Modo de salida configurado** con **Modo de salida efectivo** y comprueba **Protección de salida**, los dos límites y **Última comprobación de salida**. Si se conoce la causa, aparece en **Motivo del modo alternativo o fallo**. Los mismos datos se muestran en el resumen de la configuración, en `sudo n624-latex server config status` y en `sudo /usr/bin/n624-latex server setup --plan`.

- **El modo automático muestra Supervisión.** El renderizado puede continuar. El worker detiene un trabajo cuando detecta que supera el límite, aunque el uso puede sobrepasarlo antes. Comprueba si el host tiene dispositivos loop utilizables o un sistema de archivos ext4 o XFS con cuotas de proyecto aplicadas. Algunos invitados LXC no ofrecen ninguna de las dos opciones. Mantén Docker en modo rootless y usa el modo que el host pueda verificar.
- **Un modo elegido expresamente muestra No disponible o falló la última comprobación.** Lee la causa y los registros de los servicios de salida y del worker. Si preparaste el almacenamiento, comprueba que esté montado y admita escritura, y que el worker y el UID asignado del contenedor lleguen al área de trabajo. Repara el modo o elige otro en la configuración del servidor. El worker no cambia por su cuenta un modo elegido expresamente.
- **ZFS, Btrfs o el almacenamiento externo muestran Parcial o Solo supervisión.** Revisa los límites compartidos indicados y si se aplican a la salida configurada. Una asignación demasiado grande, la contabilidad asíncrona de proyectos de ZFS o los datos de cuota ocultos por el host del contenedor pueden dejar la supervisión como único control durante la escritura.
- **tmpfs advierte sobre la memoria o falla un documento grande.** La comprobación previa suma la asignación de salida de tmpfs al límite de memoria de TeX y al umbral de inicio, y compara ambos con el límite de memoria del host. Con **Automático (recomendado)**, la salida no se guarda en tmpfs.

Cuando el host cumpla los requisitos, ejecuta estos comandos como root. El script auxiliar detiene el socket de activación antes que el worker y después inicia el worker o su socket según el modo configurado.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Vuelve a comprobar el modo efectivo y el resultado. Los cambios de modo y sus requisitos se explican en [Almacenamiento de la salida de renderizado](/es/docs/self-hosting/#output-storage).

## Un servicio se reinicia al alcanzar su límite de memoria {#service-memory-limits}

Ejecuta `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` y lee el diario del servicio con `journalctl -u UNIT`. El gateway MCP público usa su propio espacio de nombres del diario. Añade `--namespace=latex-renderer-mcp-gateway` para consultarlo.

- **`Result=oom-kill`.** El kernel terminó un proceso de la unidad. La falta de memoria en todo el host puede provocarlo aunque la unidad esté por debajo de `MemoryMax`.
- **El diario muestra `Reached heap limit` o `JavaScript heap out of memory`.** Node.js agotó el heap de JavaScript, limitado por `MemoryHigh`. El proceso se detiene solo, por lo que `Result` muestra `core-dump` o `signal` en lugar de `oom-kill`.
- **El servicio se ralentiza sin reiniciarse.** Su uso de memoria permanece por encima de `MemoryHigh` y el kernel está recuperando memoria.

Ante un cierre por falta de memoria, compara los cambios de `/sys/fs/cgroup/system.slice/<unit>/memory.events` con el registro del kernel (`journalctl -k`) en el momento del reinicio. El contador `oom_kill` incluye las víctimas de ambos tipos de falta de memoria. Un aumento de `max` indica presión sobre el límite estricto de la unidad. Los contadores pueden reiniciarse cuando se vuelve a crear el cgroup.

- Si el registro muestra `Memory cgroup out of memory`, comprueba que el cgroup limitado sea la propia unidad. Aumenta `MemoryHigh` y `MemoryMax` con un drop-in solo si superó su propio límite y el host tiene RAM disponible.
- Si muestra un `Out of memory` global, reduce la carga o añade RAM. Subir el límite de la unidad no ayudará.

En el gateway MCP público y el agente, comprueba también si se aumentó `GATEWAY_MAX_*` o `RENDERER_RELAY_MAX_*`. Consulta [Límites de memoria de los servicios](/es/docs/self-hosting/#service-memory-limits).

## Los trabajos esperan recursos del servidor {#resource-wait}

Un trabajo que espera recursos del servidor permanece en cola y empieza automáticamente cuando se cumplen las condiciones. La espera por sí sola no hace que falle. Puedes cancelarlo si ya no lo necesitas.

Si el Worker está en reposo y no hay trabajos en espera, es normal que la última medición sea antigua. Los recursos se volverán a medir antes de la próxima conversión.

Los administradores pueden ver las condiciones no cumplidas, los valores medidos y necesarios y la hora de la medición en **Condición de inicio**, en la [página Sistema](/admin/system/), o en `rendering.admission` de `n624-latex admin system status --json`. Para examinar el servidor, ejecuta estos comandos.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Hay poca RAM libre.** Detén los servicios que no necesites o añade RAM. Si la RAM libre necesaria supera la RAM del servidor, no puede empezar ningún trabajo. En ese caso aparece un aviso y conviene revisar el ajuste.
- **La presión es alta.** Busca copias de seguridad, copias grandes y uso de swap con `vmstat 5`. Averigua la causa antes de subir un límite.
- **Falla una medición.** Si no se puede leer PSI, los trabajos esperan hasta 30 segundos y después empiezan sin esa comprobación. La página muestra **Sin medición**.

## Solicitar ayuda {#問い合わせ}

- **Administrador del servidor.** Facilita la hora del problema, la operación que se detuvo, el código de error y, si lo tienes, el ID del trabajo (`job_...`).
- **Informa de un error o propone una mejora** en el [gestor público de incidencias](https://github.com/n624-dev/latex-renderer/issues). Describe qué estabas haciendo, los pasos y condiciones para reproducir el problema y el código de error si apareció. Elimina la información sensible.
- **Para recibir ayuda privada con el plugin oficial de ChatGPT**, escribe a [contact@n624.jp](mailto:contact@n624.jp). Usa la misma dirección para preguntas de privacidad o para solicitar la eliminación de datos de conexión. En el primer mensaje, describe la operación e incluye el código de error si lo tienes.

No incluyas claves de API, cookies, documentos originales, PDF ni registros completos sin editar en los informes públicos ni en el primer correo.
