---
slug: server-setup
category: Alojamiento propio
title: Asistente de configuración del servidor
description: Configura la autenticación, HTTPS y los límites de ejecución en un servidor preparado desde un navegador o una terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "d8c91a4eca3c"
translatedFrom: "8d2377fb6e50"
---

## Elegir un procedimiento {#どの手順を使うか}

Para una instalación nueva, [prepara el servidor](/es/docs/self-hosting/#準備するもの) y abre el asistente en un **navegador**. En una instalación existente, el mismo asistente permite cambiar el inicio de sesión y los límites de ejecución.

- Ejecuta `sudo /usr/bin/n624-latex server setup --plan` en el servidor para comprobar los paquetes necesarios y el espacio libre. Resuelve las carencias indicadas y repite la comprobación.
- La configuración inicial tiene cinco pasos. Después, consulte el estado en el resumen y aplique un grupo de ajustes cada vez. Use `--ingress` para abrir directamente Red y HTTPS. Las comprobaciones automáticas no prolongan la sesión. Se cierra tras 10 minutos de inactividad o 30 minutos en total.
- Si Docker indica que faltan módulos del kernel en un host mínimo, sigue las instrucciones y vuelve a intentarlo. Por ejemplo, si requiere `nf_tables`, un administrador debe ejecutar `sudo modprobe nf_tables`.

## Abrir en un navegador {#ブラウザで開く}

Conéctate por SSH con la cuenta de despliegue sin privilegios de root y ejecuta lo siguiente. **Mantén la terminal abierta hasta finalizar la configuración.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. En la instalación inicial, revisa las tareas de preparación y escribe `PREPARE` para continuar. Espera a que termine la descarga de la versión firmada, la preparación de los servicios y la creación y verificación del primer entorno TeX.
2. Localiza en la terminal la URL de un solo uso. Es válida durante **5 minutos**.
3. Ábrela en el servidor o usa el **reenvío de puertos SSH** para acceder al mismo puerto desde tu equipo. Si el puerto mostrado es `41234`, ejecuta lo siguiente en otra terminal local y abre en el navegador la URL indicada por el asistente.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> No compartas la URL de configuración ni publiques su puerto en Internet o en un proxy inverso.

## Revisar y aplicar la configuración {#プレビューから適用まで}

1. **Elige el método de acceso y de inicio de sesión.** En una instalación nueva, configura HTTPS y el primer propietario. Introduce las contraseñas y los secretos de cliente OIDC en sus campos ocultos.
2. **Revisa la vista previa.** Comprueba la URL pública y el método de acceso. Si cambias de método, prepara la identidad de propietario para el nuevo mientras todavía puedas iniciar sesión.
3. **Aplica los cambios.** Espera a que se inicien o reinicien los servicios.
4. **Inicia sesión y crea un PDF.** Usa otra ventana del navegador para [verificar la instalación](/es/docs/self-hosting/#導入完了の確認).

Si habilitas contraseñas y OIDC en una instalación nueva, registra primero al propietario con contraseña y añade a esa cuenta los valores `issuer` y `subject` de OIDC. En los límites de ejecución, el umbral de inicio indica la RAM libre antes de iniciar el trabajo y el límite en ejecución indica la RAM que puede usar el contenedor.

Activado por defecto en Access y desactivado en OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Solo se vincula la identidad verificada al aprobar. La solicitud exige el mismo origen y no crea una sesión.

Si el asistente indica que no se pudo escribir en el registro de auditoría, compruebe el resultado de la operación. El fallo del registro no revierte los cambios ya aplicados.

En un servidor independiente ya instalado, abre **Actualizar la configuración HTTPS que gestiona el asistente** en la vista general del navegador o en el menú del terminal. Puedes desactivar o reactivar las actualizaciones de la configuración de Nginx dedicado si se verifica su gestión. Un archivo antiguo sin registro requiere una coincidencia exacta y una única confirmación del administrador. Si lo gestionas tú, no confirmes. Se guarda la política para futuras actualizaciones. La configuración activa de Nginx no cambia.

[Admin Web](/admin/system/) — **Gestión de la configuración HTTPS**

`n624-latex admin system status --json` muestra el estado de la gestión de HTTPS. Si el servicio de actualización no puede verificar el estado actual, aparece `unavailable`. `managed` por sí solo no permite las actualizaciones automáticas. Siga gestionando su propio proxy por separado.

- Consultar la política en el servidor — `sudo n624-latex server config ingress-policy status --format text`
- Comprobar tras una configuración interrumpida — `sudo n624-latex server config status`
- Solo si hay que recuperar la configuración — `sudo n624-latex server config recover`

Si hay una recarga pendiente o registros en conflicto, deténgase y conserve los registros para revisarlos localmente.

## Revisar un cambio interrumpido {#中断した変更を確認する}

- Si se pierde la conexión después de empezar a aplicar cambios, comprueba primero el resultado de la misma operación.
- Si terminó el proceso del asistente, vuelve a iniciarlo para el mismo destino y elige **Recover** en la web o **`RECOVER`** en la terminal. Si ya se registró un propietario, el asistente reutiliza el registro y continúa hasta la confirmación. Esta recuperación de configuración no restaura una copia anterior de la base de datos.
- Los archivos de recuperación pueden contener secretos TLS u OIDC. Evita editarlos manualmente. Al solicitar ayuda, facilita solo el código de error mostrado y la fase.

## Abrir en una terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Abre una categoría y selecciona los ajustes que quieras cambiar. Pulsa Enter para conservar un valor. Vuelve al menú para revisar los cambios. Puedes activar el HTTPS automático en la LAN desde la categoría de red y HTTPS.

La configuración inicial muestra los requisitos y el espacio libre. Puedes registrar el agente u omitirlo. En un servidor instalado, consulta el estado y la recuperación tras actualizar, gestiona el agente o elige la recuperación local. Revisa el destino antes de escribir `APPLY`. Revocar todas las claves externas también desactiva las de renderizado. En `n624-latex admin`, elige `tex` → `history` para ver motivos y resultados.

En la terminal puedes omitir `--approval` con `config apply`, al cambiar el relé HTTPS o al rotar o eliminar claves de tickets. Revisa el plan y escribe `y` para aplicarlo. Para `restore apply`, escribe el nombre exacto de la copia.

Si se interrumpe la restauración, elige `RECOVER` en el menú de restauración y escribe `RECOVER` para confirmar, aunque no se cargue la lista.

### Configuración no interactiva {#non-interactive-server-settings}

Usa estos comandos para configurar HTTPS propio o Cloudflare en la primera instalación y para cambiar la autenticación, la publicación, los límites o la inactividad. Consulta el esquema y revisa los cambios y su impacto. Guarda el ID devuelto en `approval` y repite el mismo cambio.

En la [configuración inicial](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`), omite `--reason`. Este ejemplo cambia el límite de la cola en un servidor existente.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

La salida predeterminada es JSON. Usa `--format text` para ver tablas. Los códigos de salida son 0 para éxito, 2 para entrada o aprobación no válida, 3 para autenticación o permisos, 4 para error y 5 si se requiere recuperación. Tras una interrupción, consulta `server config status` y usa `server config recover` si es necesario. Prepara al propietario con `server auth prepare-owner` antes de cambiar de método. Proporciona los secretos por la entrada estándar o en archivos privados. [Primera instalación, entradas privadas y referencia JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Recuperación interactiva del acceso {#interactive-auth-recovery}

Consulta OIDC con `server auth oidc status`. En la terminal, usa `server auth oidc confirm --owner-id ID` para aprobar un nuevo inicio de sesión del propietario o `server auth oidc discard` para borrar la copia local anterior. Si se filtra un secreto, revócalo de inmediato en el proveedor. Elimina la copia local guardada.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Usa una terminal privada de root sin grabación. Para OIDC, desactiva antes el registro de cuerpos, consultas, cabeceras y respuestas en el perímetro. Escribe `POLICY` para recuperar la política de acceso anterior o `RETAINED` para recuperar el secreto OIDC anterior confirmado. La entrada está oculta. `Ctrl+C` cancela antes de aprobar.

**OIDC**  En una ventana privada, abre `/login/recovery/` en el sitio público de confianza. Verifica el host y el puerto HTTPS antes de introducir el código de un solo uso. Comprueba la dirección del proveedor antes de iniciar sesión.

### Cambiar el límite de la cola en un servidor en marcha {#稼働中のキュー上限を変更する}

`system config` muestra el valor efectivo de cada ajuste, su origen, el valor predeterminado del host, la unidad y el intervalo admitido. Por ejemplo, para limitar a 50 todos los trabajos sin terminar, en cola y en ejecución, usa estos comandos.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Este comando quita el cambio y restaura el valor predeterminado del host.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Configuración](/admin/settings/) → **Longitud máxima de la cola** → **Editar**. Para quitar el cambio, elige **Restablecer el valor predeterminado del servidor**, indica un motivo y confirma. Establecer o quitar un cambio requiere acceso de escritura a la Admin API. Solo un propietario puede aumentar un límite.

En Administración → Usuarios, abre **Uso y límites** para ver el almacenamiento y los trabajos pendientes, sus límites y su origen. Solo los propietarios pueden aumentar los límites, incluso al restablecerlos. Al reducirlos se conservan los archivos y los trabajos aceptados. Cada usuario puede ver sus límites en Almacenamiento o con `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Condiciones para iniciar un renderizado {#start-conditions}

Antes de empezar, el Worker comprueba la RAM libre, la presión de memoria, la presión de E/S de disco y el espacio de almacenamiento libre. Mientras no se cumpla alguna condición, los trabajos nuevos permanecen en cola. Empiezan automáticamente cuando se cumplen todas. Los trabajos en curso continúan. Estas comprobaciones no reservan memoria ni cambian el límite de memoria de un renderizado en curso.

La presión (PSI de Linux) es la proporción de los últimos 10 segundos en la que todas las tareas activas estuvieron detenidas a la espera de memoria o E/S de disco. Los límites predeterminados son 10 % para la memoria y 50 % para la E/S de disco. Indica un porcentaje mayor que 0 y de hasta 100, u `off` para omitir esa comprobación. La comprobación de la RAM libre se mantiene.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

La clave de la presión de memoria es `renderer_memory_psi_limit_percent`. Con un límite alto u `off`, el trabajo puede empezar aunque al servidor le falte memoria o su almacenamiento esté sobrecargado. El renderizado puede ralentizar otros servicios o quedarse sin memoria. Solo un Owner puede subir un límite o desactivar una comprobación. En servidores sin PSI, estas comprobaciones se omiten.

Las copias de seguridad programadas, las actualizaciones programadas de TeX, la limpieza automática de imágenes y la limpieza adicional de archivos caducados también comprueban esta carga antes de comenzar. Además, se evita que una copia de seguridad y el trabajo con imágenes comiencen a la vez. Una copia de seguridad programada espera hasta 30 minutos. Las actualizaciones de TeX y la limpieza de imágenes esperan hasta 24 horas. Después comienzan aunque haya carga, pero una actualización de TeX muestra un error si aún falta espacio libre. La limpieza adicional de archivos queda para la limpieza de cada hora, que siempre se ejecuta. Las actualizaciones de seguridad, la recuperación, las actualizaciones de la aplicación y las tareas iniciadas manualmente no esperan. La [página Sistema](/admin/system/) muestra las tareas en espera y los motivos.

### Estados de funcionamiento y métricas {#operating-states}

El panel **Estados de funcionamiento** de la página Sistema de la administración y `health` en `n624-latex admin system status --json` muestran por separado los servicios, el Worker, Docker, la admisión de trabajos nuevos y el inicio de los renderizados.

- La espera es una parada normal. La siguiente solicitud o el siguiente trabajo inicia el servicio.
- Mientras faltan recursos en el host, los renderizados esperan y empiezan por sí solos cuando se recuperan. No es un fallo y no hace falta reiniciar ningún servicio.
- **Sin comprobar** significa que no hay información actual. Docker solo se comprueba cuando el Worker lo utiliza.

El servidor también puede ofrecer métricas de Prometheus para un sistema de supervisión. Están desactivadas de forma predeterminada. Una vez activadas, solo los administradores de este host pueden leerlas mediante un socket local. No están disponibles en el sitio web ni en la API. El servidor no guarda historial ni envía nada al exterior. Al aplicar el ajuste se reinicia el Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Consulte [estados de funcionamiento y métricas (en inglés)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) para conocer el significado de cada valor, un ejemplo con el node exporter de Prometheus y los límites.

### Crear con Image Manager {#runtime-builder}

Desactivado de forma predeterminada. Prepare el constructor antes de activarlo. Se conserva el Runtime activo. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Conservar imágenes de renderizado anteriores para las vistas previas {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Desactiva esta opción para ahorrar espacio. Si falta la imagen original, las nuevas vistas previas usan la actual y pueden verse distintas. Los PDF guardados y las vistas previas existentes no cambian.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Limitar los trabajos nuevos durante una falta prolongada de recursos {#shortage-limit}

De forma predeterminada, el servidor sigue aceptando trabajos cuando faltan recursos y los deja en espera. También puede dejar de aceptar trabajos nuevos cuando ninguno haya podido empezar durante un número determinado de minutos seguidos. Indica de 5 a 1440 minutos. El valor predeterminado `0` lo desactiva.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Mientras el límite está activo, los trabajos nuevos, las nuevas vistas previas de borradores y los reintentos devuelven `503 RESOURCE_SHORTAGE`. Los trabajos aceptados siguen en espera, y todavía puedes consultar y cancelar trabajos y descargar resultados. El límite termina cuando una medición indica que se puede empezar a trabajar, cuando no se pueden leer los recursos o cuando pasan dos minutos sin mediciones. Solo vuelve a activarse después de transcurrir otra vez todo el tiempo. Los modos de mantenimiento son independientes y el límite nunca los cambia.

La [página Sistema](/admin/system/) muestra si el límite está activo. Solo un propietario puede fijar un tiempo mayor o desactivarlo. Los 30 minutos de arriba son un ejemplo, no una recomendación basada en mediciones. Observa el **Tiempo de espera** en esa página y elige un tiempo mayor que las faltas de recursos habituales de tu host.

### Retención de resultados y fuentes {#render-retention-controls}

**Aplicar la retención a datos existentes** — `POST /system/retention`, `admin:jobs:write`

- **Datos que se cambiarán** — Resultados (`outputs`) / Archivos de entrada (`sources`)
- **Se aplica a** — Un usuario (`--user <user-id>`) / Todos los usuarios

En la administración puede saltar una página sin modificarla. Solo se acortan los plazos incluidos en el recuento de esta página. Si cambian los datos, revise la misma página y confirme el nuevo plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Ajuste las horas y el almacenamiento prolongado en los límites de usuario. Solo el propietario puede ampliar la retención del historial, incluso al restablecerla.

- Próxima limpieza — Conservación del historial de entradas (`source_history_retention_days`), Conservación del registro de auditoría (`audit_log_retention_days`).
- Proyectos nuevos (`project_output_mode`) — Temporal `timed`, Solo la versión final `final`, Conversiones elegidas `individual`, Última conversión correcta `latest`, Todas las conversiones correctas `all`
- Permitir guardar resultados de conversión sin caducidad (`allow_project_artifact_pinning`) — Sí `allow`, No `deny`

Si el servidor o la cuenta prohíben guardar sin caducidad, los resultados de los proyectos nuevos caducan sea cual sea el valor predeterminado.

Usa `--user` para fijar un límite de usuario dentro del límite del servidor. Con `allow_project_artifact_pinning` en `deny` se impiden nuevas conservaciones a largo plazo. Las actuales se mantienen. Solo un propietario puede retirar la restricción.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

En [Configuración, en la administración](/admin/settings/), puedes revisar los ajustes activos y previsualizar los cambios. También puedes usar `n624-latex admin system config preview <key> [value]`. Configura por separado la retención de resultados puntuales, de resultados de proyectos y de fuentes puntuales. Cada trabajo nuevo guarda estos valores al admitirse. Las vistas previas de borradores también guardan estos ajustes al admitirse. Se aplica a los trabajos recién aceptados. La limpieza aplica el valor predeterminado del servidor a los registros antiguos sin un valor guardado. Consulta la [retención de resultados y la protección de descargas](/es/docs/api/#render-retention).

### Versiones anteriores e instalaciones manuales {#旧版-手動配置の場合}

> [!DETAILS] Ejecutar server-setup.mjs directamente
>
> Si preparaste tu servidor sin APT, con un usuario dedicado, Node.js y Docker sin root, y colocaste una versión verificada en `/opt/latex-renderer/current`, llama directamente a `server-setup.mjs`. Para preparar un host nuevo consulta las [instrucciones manuales](/es/docs/self-hosting/#現在の提供状況).
>
> | Tarea                                        | Argumento de inicio | Condiciones                                                                            |
> | -------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
> | Cambiar autenticación o límites existentes   | `--existing`        | Propietario registrado y servicios operativos                                          |
> | Configurar y registrar al primer propietario | `--initial`         | Distribución y entorno preparados, sin configuración operativa ni base de datos previa |
> | Cambiar HTTPS dedicado administrado          | `--ingress`         | HTTPS standalone dedicado. Migrar desde Nginx compartido es una operación aparte.      |
>
> - **Interfaz de terminal**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Interfaz de navegador**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Consulta la [especificación de entrada y recuperación del asistente](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Claves de firma de tickets {#ticket-keys}

Rote la clave en la configuración del servidor. `server setup --web` / `server setup --cui`. Reserve unos minutos para reiniciar las API. Los renderizados en curso continúan. Normalmente, elimine la clave anterior después de 35 minutos. Si se filtró, el propietario debe revocarla ya en Administración → Sistema. Sus tickets abiertos dejarán de funcionar.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Recuperación pendiente — `sudo n624-latex server config recover`

## Configuración y requisitos de las fuentes {#font-status}

En un servidor ya instalado, la opción **Configuración y requisitos de las fuentes** del menú del terminal indica cómo consultar las actualizaciones.

**Inicia sesión como administrador → [Fuentes](/admin/fonts/) → Descarga de fuentes externas**

Las descargas y el acceso de usuarios normales están desactivados por defecto, también en servidores existentes. Solo Google Fonts está preseleccionado. Guardar no inicia descargas ni actualizaciones automáticas. Puede añadir archivos aunque las descargas estén desactivadas.

Seleccione las fuentes de descarga, permita las descargas y guarde los cambios. El acceso de los usuarios normales se autoriza por separado.

Un administrador permite descargar desde la fuente. El propietario activa el destino y las actualizaciones normales semanales. La seguridad se comprueba automáticamente. Se mantienen las versiones fijas y las pausas tras la restauración.

Las versiones antiguas quedan protegidas hasta que pasen 30 días sin referencias. El servidor comprueba que se haya terminado de crear, inspeccionar y publicar el archivo y que el proceso de copia haya terminado de leer las fuentes. El mismo archivo debe superar la verificación en la generación actual.

La eliminación no espera a que termine el envío. Los fallos de envío se siguen notificando.

Para consultar sus propios destinos de actualización y su historial, ejecute este comando con su propia clave de administrador. Necesita permiso para leer información del sistema `admin:system:read`. El valor fijo de la retirada de versiones no indica si está en marcha.

`n624-latex admin system font-updates --format text`

## Envío de notificaciones {#notification-delivery}

El envío está desactivado de forma predeterminada. Tras la instalación, el propietario del servidor puede elegir eventos por destino en el navegador o terminal, guardar y enviar una prueba. Usa HTTPS con una clave HMAC de al menos 32 caracteres o SMTP. Para SMTP, elige TLS desde el inicio (normalmente en el puerto 465) o STARTTLS (normalmente en el 587).

Elige cada evento de fuentes por separado. Se omiten los nombres de fuentes personales, archivos, documentos y proyectos.

Elige eventos. Deja todos los campos del destino en blanco para conservarlo. Cambiarlo o desactivarlo borra los mensajes pendientes. Si conservas el destino, solo se eliminan los mensajes pendientes de los eventos que desmarques.

Las pruebas se envían al destino guardado. Aplica primero los cambios del canal. Revisa el ID antes de confirmar. Cambia al reemplazar el destino y no revela la dirección.

Si la prueba está en cola, el servidor la ha aceptado. Comprueba la recepción en el destino. Si no sabes si se aceptó, revisa el estado de entrega en las notificaciones de Admin Web antes de volver a intentarlo.

Si el destino guardado o los eventos del canal cambian durante la revisión, el asistente cancela el guardado, la desactivación o la prueba. Vuelve a abrir el envío de notificaciones y revisa la configuración actual.

El servidor avisa al abrir y resolver un problema, con hasta cinco intentos. Los propietarios pueden revisar los fallos y la cola, corregir los ajustes y enviar una prueba.

**Webhook (JSON)**

| Campo | Significado |
| --- | --- |
| `id` | ID del evento |
| `kind` | Tipo de aviso |
| `state` | Estado |
| `severity` | Gravedad |
| `time` | Fecha y hora |
| `text` | Mensaje |
| `link` | Enlace a los avisos |
| `backupFailure` | [Motivo del fallo (opcional)](/es/docs/backups/). Ejemplo — `data_growth` (El volumen de datos aumentó durante la copia de seguridad) |
| `nextBackupAt` | Próxima copia automática (UTC, opcional) |

Solo los eventos `backup_failed` en estado `opened` pueden incluir los dos últimos campos.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
