---
slug: self-hosting
category: Alojamiento propio
title: Administrar LaTeX Renderer en tu servidor
description: Elige una configuración compatible, prepara el host e instala el servicio con actualizaciones y copias de seguridad.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "dc001c017d07"
translatedFrom: "c6bf33bd1db8"
---

## Opciones de instalación {#現在の提供状況}

Puedes montar un servidor instalando el [paquete APT](/es/docs/client/#debian-ubuntu-の-apt-パッケージ) y ejecutando el asistente. Este configura HTTPS, el método de acceso y el primer propietario.

### Orden de instalación inicial {#初回導入の順序}

1. **Prepara el servidor.** Comprueba los [sistemas y vías de acceso compatibles](#対応する構成) e [instala Docker Engine y Nginx](#準備するもの).
2. **Instala el paquete APT.** Sigue las [instrucciones para Debian y Ubuntu](/es/docs/client/#debian-ubuntu-の-apt-パッケージ) para instalar `n624-latex`.
3. **Configura el servidor.** Desde una cuenta de despliegue sin privilegios de root, ejecuta `sudo /usr/bin/n624-latex server setup --plan`. Resuelve los requisitos pendientes y continúa con la [configuración en el navegador](/es/docs/server-setup/#ブラウザで開く).
4. **Crea tu primer PDF.** Abre la URL HTTPS establecida, [inicia sesión y convierte un documento de prueba](#導入完了の確認). El asistente prepara el primer entorno TeX.

Para un servidor existente, consulta [Actualizar desde administración](/es/docs/updates/). Para instalar desde un tarball, sigue las [instrucciones manuales](#v1-6-9をダウンロードして検証).

## HTTPS automático en la LAN {#lan-内の自動-https}

**Akebi** permite configurar una URL HTTPS derivada de la IP privada del servidor. Puedes empezar con el servicio compartido de certificados. Consulta [Usar HTTPS en la LAN con Akebi](/es/docs/lan-https/).

## Configuraciones compatibles {#対応する構成}

APT permite instalaciones nuevas en un único host con `systemd` que ejecute Debian 12 o 13, o Ubuntu 24.04 o 26.04, en amd64 o arm64. La compilación LaTeX usa Docker sin root con un usuario dedicado.

| Modo de despliegue (`DEPLOYMENT_MODE`) | Vía de entrada | Métodos de acceso |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache o HTTPS en la LAN (Akebi) | Contraseñas locales, OIDC o ambos |
| `cloudflare` | Cloudflare Tunnel y un Worker | Cloudflare Access o autenticación nativa (contraseñas, OIDC o ambos) |

- **OIDC.** Permite usar el proveedor de identidad (IdP) de tu organización.
- **Cloudflare Access.** Prepara una aplicación Access para los usuarios en Cloudflare.
- **Contraseñas locales.** Registra los usuarios desde la administración del servidor sin un IdP externo.
- **Contraseñas y OIDC.** Activa ambos mediante la autenticación nativa con `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` y `AUTH_OIDC_ENABLED=true`. Para configuraciones anteriores de un único método, usa `AUTH_MODE`.

## Preparar el servidor {#準備するもの}

Instala las herramientas con privilegios desde paquetes de confianza en directorios donde solo root pueda escribir. Si instalaste [Node.js 24/26 y Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) por separado, regístralos antes de la configuración inicial. Para actualizar el servidor, sigue las [instrucciones de la comprobación previa](/es/docs/updates/#update-preflight).

Reserva 4 GiB para el Updater. Si subes copias de seguridad, configura `BACKUP_UPLOAD_EXECUTABLE` con la ruta de un programa de confianza fuera de `/usr/local/bin`.

- **Cuenta de trabajo.** Conéctate con una cuenta sin privilegios de root y ejecuta los comandos de configuración con `sudo`.
- **Disco.** La comprobación inicial exige **al menos 5 GiB libres** en cada sistema de archivos que contenga `/opt` o `/var/lib`. Reserva espacio adicional para imágenes TeX, versiones, resultados y copias cifradas.
- **Docker Engine.** Instala Docker Engine y `docker-ce-rootless-extras` desde el repositorio oficial. El asistente configura Docker sin root para la compilación. Consulta las instrucciones oficiales para [Debian](https://docs.docker.com/engine/install/debian/) o [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Instálalo con `sudo apt install nginx`. Las instalaciones APT nuevas comprueban que Nginx esté instalado incluso si expones el servicio mediante Caddy, Apache o Cloudflare.
- **Acceso y TLS.** Para HTTPS propio prepara nombre de host, certificado y clave privada, y deja libres la dirección y el puerto para el HTTPS integrado. Para Cloudflare prepara el Tunnel, el DNS y el Worker. Consulta los [requisitos de HTTPS en la LAN](#lan-内の自動-https).
- **Credenciales**
  - OIDC necesita la URL del emisor, ID y secreto de cliente y el `subject` estable del primer propietario.
  - Cloudflare Access necesita los datos de la aplicación Access y el `subject` del propietario.
  - Para contraseñas, prepara el nombre de acceso y la contraseña inicial del propietario.
- **Conectividad de salida.** El servidor debe poder acceder mediante HTTPS a GitHub Releases y Attestations, GHCR (`ghcr.io`), los archivos de TeX Live y los repositorios de paquetes de Debian o Ubuntu.
- **Paquete APT.** Incluye Node.js. Consulta las [instrucciones de APT](/es/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Verificar la instalación {#導入完了の確認}

1. Abre `/admin/` en la URL HTTPS configurada e inicia sesión como el propietario registrado durante la instalación.
2. Abre `/app/` en la misma URL, selecciona el [`main.tex` de ejemplo](/es/docs/#最短でpdfを作る) y pulsa **Convertir a PDF**.
3. Abre el PDF de la página de resultados y comprueba que muestre el texto del ejemplo.

> [!DETAILS] Verificaciones adicionales de servicios y salidas
>
> Los administradores pueden hacer una prueba de conversión a través de la URL pública. La clave de API emitida por la prueba se revoca inmediatamente después.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> También puedes verificar el acceso de un usuario normal, las guías públicas, los idiomas e imagen que figuran en el entorno TeX y salidas de uso habitual como documentos en japonés o SVG.

### Registrar usuarios y emitir claves {#利用者と-api-キーの発行}

Cuando puedas iniciar sesión como propietario en `/admin/`, registra los usuarios. Si hay varios métodos de acceso, elija uno primero.

- Para iniciar sesión con contraseña, escribe al menos 12 caracteres o elige **Generar contraseña**. Usa **Copiar** y guarda la contraseña generada en un lugar seguro antes de crear el usuario. Después no podrás verla.
- **Cloudflare Access / OIDC** — Envía primero la URL de la aplicación. Tras iniciar sesión, elige **Solicitar acceso**. En **Administración → Usuarios**, verifica la identidad, elige un rol y aprueba o rechaza. Solo el propietario puede elegir un usuario existente por nombre o correo. La vinculación otorga todos los permisos de esa cuenta. Vuelve a iniciar sesión tras la aprobación. La solicitud caduca a los 14 días. Tras un rechazo, espera 7 días. Si las solicitudes están desactivadas, al crear el usuario elige **Añadir con un identificador**.
- **Web y Remote MCP.** Crea el usuario en **Usuarios**, registra su identidad para el método de acceso elegido y facilítale la URL de la aplicación web.
- **CLI, Local MCP y API HTTP.** Crea una cuenta de servicio vinculada al usuario. En **Claves de API → Emitir clave de API**, emite una clave de renderizado con `render:create` y `render:read:own` (prefijo `lrk_...`) y entrégala por un canal seguro. Las claves API no funcionan mientras la cuenta está desactivada. Al reactivarla, las claves no caducadas ni revocadas funcionan si el propietario está activo.

### Sustituir una clave de API cuyo secreto no se recibió {#発行済み-api-キーのシークレットを受け取れなかった場合}

Si la clave se emitió pero el secreto, que solo se muestra una vez, no llegó a su destinatario, revócala y crea otra para la misma cuenta de servicio con los permisos previstos.

En la CLI de administración, busca el ID de la clave emitida, su cuenta de servicio y sus permisos. El ejemplo vuelve a emitir una clave de renderizado. Sustituye los ID, el nombre y los permisos por los tuyos.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

En `/admin/`, abre **Claves de API** y busca la clave por nombre y prefijo. En **Detalles**, comprueba el ID de la clave, la cuenta de servicio y los permisos. Pulsa **Revocar** en esa fila y confirma. Después elige **Emitir clave de API**, selecciona la cuenta de servicio, el tipo de clave y los permisos previstos, escribe un nombre y pulsa **Emitir**. Pulsa **Copiar**, guarda la clave en un lugar seguro y pulsa **Cerrar**. La clave solo se muestra una vez. Envíala por un canal seguro.

## Conectar Renderer a la pasarela pública {#ai-relay}

El administrador debe activar una sola vez el relé HTTPS o el agente.

**HTTPS**

Abre **Relé HTTPS** en la configuración del servidor para comprobar la dirección pública. `/mcp` y `/.well-known/oauth-protected-resource/mcp` deben estar disponibles por HTTPS en el puerto 443.

También puedes consultar el estado con `sudo n624-latex server ai https status --json`. Revisa el cambio con `sudo n624-latex server ai https enable` o `sudo n624-latex server ai https disable` y repite el comando con `--approval ID` para aprobarlo. Normalmente, Remote MCP se reinicia. Si está detenido o ha fallado, se guarda la desactivación sin iniciarlo. El relé seguirá desactivado en el próximo inicio. Al desactivar el relé se conserva la clave compartida con el agente.

**Agente**

`server ai` conserva el nombre anterior `server chatgpt` como alias. Usa `--skip` para posponer la configuración. Registra el agente con `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Configura e inicia el servicio por separado y compruébalo con `sudo n624-latex server ai --status`.

`--stop` detiene y deshabilita el servicio. `--retire-key` revoca primero la clave y después detiene y deshabilita el servicio. Para rotar la clave, añade `--rotate-agent-key` al comando de registro. Cuando se haya rotado la clave, reinicia el servicio del agente. Si vuelves a registrarlo después de `--retire-key`, ejecuta en su lugar `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Añadir la aplicación](/es/docs/ai-connections/#アプリを追加する)

### Adjuntos de ChatGPT {#chatgpt-attachments}

Con Remote MCP directo o el relé HTTPS, Renderer obtiene los archivos. Si `REMOTE_MCP_FILE_ORIGINS` falta o está vacío, la importación está desactivada. Para el agente, consulta los [ajustes de la pasarela](#public-mcp-gateway).

OpenAI no especifica los hosts de entrega. Si cambian, una lista fija puede impedir la importación (`ATTACHMENT_ORIGIN_INVALID`). Para ChatGPT conviene usar `REMOTE_MCP_FILE_ORIGINS=*` en `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Usa `*` solo. Mezclarlo con orígenes impide el arranque. Los usuarios que hayan iniciado sesión y tengan `mcp:render` podrán pedir al servicio que acceda a URL HTTPS públicas por el puerto 443 dentro de los límites de tiempo, tamaño y concurrencia.
>
> Ambos modos rechazan credenciales, fragmentos, redirecciones, IP literales, direcciones no públicas y nombres conocidos de Renderer y de la pasarela. Los alias desconocidos pueden pasar inadvertidos. No registres URL firmadas ni nombres de host.

Ejecuta `sudo systemctl restart latex-renderer-remote-mcp.service`. Actualiza las herramientas de ChatGPT, comprueba `attachmentImport` en `get_renderer_capabilities` y prueba la importación de un ZIP y la inspección de un PDF. Para desactivar la importación, vacía `REMOTE_MCP_FILE_ORIGINS`, reinicia y actualiza las herramientas.

Solo para una lista exacta, llama a `get_profile` con una cuenta de prueba conectada directamente a Remote MCP. Asigna su ID a `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, reinicia y actualiza las herramientas. Adjunta una muestra en ChatGPT y llama a `verify_attachment_delivery_origin`. Devuelve solo el origen HTTPS sin descargar el archivo. La pasarela pública no ofrece esta herramienta.

Escribe los orígenes HTTPS verificados (nombres DNS, puerto 443) en `REMOTE_MCP_FILE_ORIGINS` separados por comas. Elimina `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, reinicia y actualiza las herramientas.

### Gestión de tu propia pasarela pública {#public-mcp-gateway}

Edita `/etc/latex-renderer-mcp-gateway/gateway.env`. Pausa las nuevas subidas y deja que las llamadas, las subidas y los reintentos de finalización terminen en el mismo proceso antes de reiniciar la pasarela.

Con un agente saliente, la pasarela obtiene los archivos. Si falta `GATEWAY_FILE_ORIGINS`, solo se permite `https://files.oaiusercontent.com`. Un valor vacío desactiva la importación. Usa orígenes verificados separados por comas o `GATEWAY_FILE_ORIGINS=*` para ChatGPT. Se aplican las mismas [reglas de acceso y exclusiones](#chatgpt-attachments). Tras reiniciar, actualiza las herramientas y prueba un ZIP y un PDF.

- [Límites de adjuntos](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Transferencia por agente (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Las llamadas habituales comparten `GATEWAY_MAX_OPERATIONS` (256 por proceso) y `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (normalmente 32 por perfil). `0` quita el límite correspondiente. Aumenta o elimina el antiguo `GATEWAY_MAX_OPERATIONS=2` para superar las dos llamadas.
- `GATEWAY_QUEUE_WAIT_MS` suele permitir 10000 ms de espera. `0` rechaza de inmediato. `GATEWAY_MAX_QUEUED` (16 en total) y `GATEWAY_MAX_QUEUED_PER_PROFILE` (normalmente 4 por perfil) limitan la cola. Si la cola está llena o se agota el tiempo de espera, la pasarela devuelve `gateway_busy`. Este límite también se aplica a la espera antes de iniciar una descarga.
- Las respuestas que superan `GATEWAY_ORDINARY_RESPONSE_BYTES` (160 KiB por defecto) cuentan por completo para `GATEWAY_LARGE_BUDGET_BYTES` (48 MiB por defecto). `GATEWAY_MAX_RESPONSE_BYTES` limita cada respuesta (24 MiB en el ejemplo). Al alcanzar el límite global o por perfil (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`), esperan las nuevas llamadas y las lecturas por HTTPS y por el canal de archivos del agente. Se puede seguir cancelando. Si la respuesta ocupa una plaza o memoria, el plazo de entrega predeterminado es de 60 segundos desde que está lista, sin importar su tamaño (`GATEWAY_REPLY_DELIVERY_MS`). Consulta los [límites de memoria de los servicios](#service-memory-limits) y la [tabla completa de ajustes](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` oculta las subidas nativas por defecto. `test` las ofrece a los perfiles indicados y `on` a todos. Ambos requieren `mcp:render`. Con todos los permisos hay 74 herramientas por defecto y 77 con subidas. Las descargas y la importación por URL son independientes.

Para `test`, llama a `get_profile` desde la pasarela con cada cuenta. Copia cada `structuredContent.id` en `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (uno o más ID distintos, separados por comas sin espacios). Deja la lista vacía con `off` y `on`.

## Actualizaciones y reversión {#更新とロールバック}

### Actualizar la aplicación {#アプリケーションを更新する}

[Antes de actualizar](/es/docs/updates/#update-preflight)

- Como propietario, abre **Administración → Actualizaciones**. Consulta [Actualizar el servidor o volver a una versión anterior](/es/docs/updates/).
- Para cambiar la versión o idiomas de TeX Live, abre **Administración → Entorno TeX**. Consulta [Configurar el entorno TeX](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migración y recuperación especial
>
> ### Migrar el actualizador root v1.2.x a la separación de privilegios {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Consulta las [instrucciones de migración del actualizador](/es/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar detiene la extracción con Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Consulta el [procedimiento para errores de extracción](/es/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### El bloqueo de cambios está en uso {#mutation-lockが使用中と表示される場合}
>
> Consulta cómo [identificar el proceso que conserva el bloqueo](/es/docs/reference/#mutation-lockが使用中と表示される場合).

## Copias de seguridad {#バックアップ}

Para las copias periódicas, los puntos previos a una actualización, las pruebas de restauración y la recuperación, consulta [Crear, verificar y restaurar copias](/es/docs/backups/). Si tras restaurar no coincide la posición de exportación de auditoría, consulta [Recuperar registros de auditoría](/es/docs/reference/#監査ログの復旧).

## Solución de problemas {#問題が起きた場合}

| Síntoma | Qué comprobar primero |
| --- | --- |
| No se puede acceder a `/app/` | DNS, certificado TLS, configuración del Tunnel o proxy y orden de inicio de servicios locales |
| Solo los administradores no pueden entrar | Identidad o credencial explícita del propietario, `AUTH_MODE`, emisor, audiencia y roles |
| No se puede obtener la imagen TeX | Acceso HTTPS a `ghcr.io`, visibilidad del paquete y arquitectura de la etiqueta |
| Un cambio de TeX tarda mucho | ID de operación y registros de Image Manager con datos sensibles ocultos |
| Se rechaza una actualización | Inmutabilidad de la versión, digest del archivo, ruta de actualización y espacio disponible |
| La preparación del host se detiene por una ruta insegura | Comprueba que `/var/lib/latex-renderer` pertenezca a `root:latex-renderer` y tenga modo `2770` |
| Solo falla la pantalla de actualizaciones | Presencia de `client-dist/manifest.json` en la distribución y estado de Admin Web |
| No empieza la conversión | Estado de la cola, 5 GiB de espacio libre como mínimo, servicio del trabajador y socket de Docker sin root |
| Aparecen problemas justo después de actualizar | Detén la admisión de trabajos nuevos y comprueba las versiones anterior y nueva de aplicación y entorno antes de decidir si revertir |

Anota el ID de la operación, la fase del fallo y un código de error que puedas compartir. Consulta [Solución de problemas](/es/docs/troubleshooting/), [Seguridad de cuentas y documentos](/es/docs/security/) y [Configuración del despliegue y archivos de configuración (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Límites de memoria de los servicios {#service-memory-limits}

Los servicios de larga duración tienen límites provisionales de memoria y tareas. Los valores se revisarán tras medirlos en hosts de producción.

| Servicios | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Cada servicio establece además `TasksMax=256`, `MemorySwapMax=0` y `OOMPolicy=stop`. Si el kernel termina un proceso de la unidad para liberar memoria, systemd detiene el servicio y lo reinicia.

Los límites contienen un solo servicio descontrolado. Se aplican por unidad, no reservan RAM ni evitan la falta de memoria en todo el host. Las tres API, el MCP remoto y la web suman un `MemoryMax` de unos 7 GiB, u 8 GiB con el gateway independiente. Eso ya supera la RAM de los hosts pequeños. El gateway MCP público y el agente añaden 2 GiB y 1 GiB si están en el mismo host. En hosts pequeños, reduce los límites para dejar RAM suficiente al worker de renderizado, a sus trabajos y al sistema operativo.

Node.js dimensiona su heap de JavaScript a partir de estos límites. En la práctica, `MemoryHigh` limita el heap a algo más de la mitad de su valor: unos 432 MiB con 768 MiB, 560 MiB con 1 GiB y 864 MiB con 1,5 GiB. Las versiones anteriores usaban la RAM del host.

Para cambiarlos, ejecuta `sudo systemctl edit UNIT` con el nombre de la unidad que se está ejecutando, añade los nuevos valores y reinicia el servicio:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

En hosts instalados antes del servicio web unificado, este se llama `latex-renderer-admin-web.service`. Crea el drop-in con ese nombre. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` muestra cuál está cargado. Los drop-ins de `/etc/systemd/system/UNIT.d/` se conservan al actualizar la aplicación.

Los límites del gateway MCP público y del agente deben cubrir sus límites de solicitudes configurados. Si aumentas `GATEWAY_MAX_*` en `gateway.env` o `RENDERER_RELAY_MAX_*` en `agent-limits.env`, aumenta también `MemoryHigh` y `MemoryMax` del mismo servicio. Para distinguir los tipos de fallo, consulta [Límites de memoria de los servicios](/es/docs/troubleshooting/#service-memory-limits) en la solución de problemas.

## Almacenamiento de la salida de renderizado {#output-storage}

El almacenamiento de salida guarda archivos temporales mientras se ejecuta una fase del renderizado. Antes de aceptar los resultados, el worker comprueba además los bytes lógicos y el número de archivos y directorios. Los documentos y salidas guardados tienen límites propios.

| Modo | Requisitos del host y protección de la salida |
| --- | --- |
| `auto` — Automático (recomendado) | Prueba primero **Volumen ext4** y después **Cuota de proyecto**. Los dos límites del sistema de archivos deben estar verificados. Si ninguno funciona, usa **Supervisión** para que el renderizado pueda continuar en hosts sin dispositivos loop ni cuotas de proyecto utilizables, como algunos invitados LXC. |
| `ext4-volume` — Volumen ext4 | **Completa** tras la verificación del worker. Necesita dispositivos loop utilizables, espacio en disco y las herramientas `e2fsprogs` y `quota`. El servicio del host prepara un volumen ext4 dedicado con límites de bytes e inodos. |
| `project-quota` — Cuota de proyecto | **Completa** cuando el worker verifica límites estrictos de bytes e inodos aplicados en el sistema de archivos ext4 o XFS existente. La configuración los asigna a un directorio dedicado. Con una cuota flexible o que el worker no puede leer, el límite correspondiente queda sin verificar. XFS puede usar `prjquota`. ext4 necesita las características `project` y `quota` y las cuotas de proyecto activadas. |
| `zfs-quota` — Cuota de ZFS | Como máximo, **Parcial**. Necesita las herramientas de OpenZFS y compatibilidad con ACL POSIX. Un valor verificado de `quota` o `refquota` del dataset puede aportar un límite compartido de bytes. Los límites de bytes y objetos de los proyectos ZFS se indican por separado porque se aplican de forma asíncrona. |
| `btrfs-quota` — Cuota de Btrfs | Como máximo, **Parcial**. Necesita `btrfs-progs`, un subvolumen dedicado y datos de cuota que el worker pueda leer. Un qgroup o una cuota simple verificados pueden aportar un límite compartido de bytes. Btrfs no aporta aquí un límite de número de archivos. El cálculo de cuotas puede añadir carga, sobre todo con extents compartidos e instantáneas. |
| `external-storage` — Almacenamiento externo | **Parcial** o **Solo supervisión**, según lo que pueda verificar el worker. Usa un punto de montaje o directorio preparado, como un punto de montaje de Proxmox LXC, una partición dedicada, un volumen LVM, un dataset, un subvolumen o un directorio con cuota. Los límites se aplican al espacio compartido. |
| `tmpfs` — tmpfs (no recomendado) | **Completa** cuando el worker verifica el montaje. TeX y su salida comparten la RAM del host, por lo que los documentos grandes pueden agotarla. La configuración suma la asignación de salida al límite de memoria de TeX y al umbral de memoria libre, y avisa si el límite de memoria del host no cubre ambos. |
| `monitoring` — Supervisión | **Solo supervisión**. El worker comprueba la salida durante el renderizado y detiene las fases que superan un límite. El uso puede superarlo entre comprobaciones. |

**Completa** significa que el sistema de archivos aplica un límite de bytes y otro de inodos para los archivos y directorios del área de trabajo. **Parcial** significa que hay al menos un límite aplicable verificado en el almacenamiento compartido. **Solo supervisión** significa que ninguno de los dos límites está verificado para la salida configurada. El modo automático prefiere un volumen propio porque puede establecer ambos límites sin cambiar el sistema de archivos existente. Con cuotas de proyecto puede reutilizar un sistema de archivos donde ya estén activadas. Los modos ZFS, Btrfs y externo usan espacio compartido y hay que elegirlos expresamente. Elige también `tmpfs` expresamente para usarlo en renderizados completos. En un worker con almacenamiento en disco, una fase con una asignación menor puede usar un tmpfs privado con su propio límite de bytes y memoria contabilizada.

Si un modo elegido expresamente deja de estar disponible, el estado muestra la causa y el worker espera a que se recupere antes de iniciar nuevos renderizados. Para cambiar de modo, usa la configuración del servidor.

Para ZFS, Btrfs y almacenamiento externo, prepara en `/var/lib/latex-renderer/output-storage` una ruta separada, propiedad de root y sin escritura para el grupo ni otros. El worker y el UID asignado del contenedor de Docker rootless deben poder atravesar los directorios superiores. La configuración administra allí su propia área de trabajo y los permisos. No cambia particiones, sistemas de archivos, montajes ni cuotas del host. Docker sigue en modo rootless, también cuando el host es un invitado LXC.

En la administración web, abre **Sistema → Estado** y comprueba **Modo de salida configurado**, **Modo de salida efectivo**, **Sistema de archivos de salida**, los dos límites, **Protección de salida** y **Última comprobación de salida**, además de **Motivo del modo alternativo o fallo** si aparece. Los mismos datos están en `rendering.output` de `n624-latex admin system status --json`. En el host, `sudo n624-latex server config status` los muestra como `output` y `sudo /usr/bin/n624-latex server setup --plan` incluye el estado de la salida y las advertencias.

Para cambiar de modo, abre `sudo /usr/bin/n624-latex server setup --web` o `--cui` y elige **Capacidad y plazos → Modo de almacenamiento de salida**. Revisa y aplica el cambio, y comprueba después el modo efectivo y los límites en la administración. Para automatizarlo, obtén una vista previa de `--set runtime.outputMode=MODE` con `server config preview` y pasa después el mismo cambio y el ID devuelto en `--approval` a `server config apply`.

## Cambiar el entorno TeX {#tex環境の初期設定}

La configuración inicial prepara el entorno de compilación. Para añadir idiomas o cambiar la versión de TeX Live, abre **Administración → Entorno TeX** (`/admin/tex-environment/`). El siguiente ejemplo admite inglés y japonés.

| Ajuste | Valor recomendado |
| --- | --- |
| Método de selección | `latest` (para etiquetas con fecha fija, elige una compatible con tu arquitectura) |
| Idioma | `collection-langenglish`, `collection-langjapanese` |
| Actualizaciones automáticas normales | `weekly` |

Elige **Método de selección → Fecha** e introduce `2026-12-03-r2` (`-r2`–`-r99`) en **Versión**. Al aplicar, las actualizaciones normales pasan a manuales. Solo una fecha sin sufijo permite crear localmente la imagen si falta. La opción está activada de forma predeterminada. Con `operator.managerBuilder=true` se necesita una imagen base publicada.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Comprueba `current.debianSnapshot` en la salida de `n624-latex admin tex status`.
- Busca el ID con `n624-latex admin tex history` y consulta los detalles con `n624-latex admin tex operation <id>`.

Elige `daily`, `weekly`, `monthly` o `manual` para las actualizaciones normales. Las etiquetas semanales y mensuales son fijas. Activar por separado las actualizaciones de seguridad permite aplicar correcciones firmadas incluso en modo manual o con una imagen fija. Consulta la gravedad y las correcciones propuestas con `n624-latex admin tex status` y el historial con `n624-latex admin tex history`.

- Del paquete público de GHCR solo se descarga la **imagen base** sin idiomas, que se fija por digest. El servidor crea una **imagen de ejecución** con los idiomas seleccionados y el código actual del renderizador. Si hay una imagen local con la misma configuración, se reutiliza. Las imágenes de ejecución no se publican externamente.
- La compilación continúa aunque cierres el navegador. Después comprueba el entorno activo y los idiomas en administración. Si falla la descarga, verifica el acceso HTTPS a `ghcr.io` y la compatibilidad de arquitectura.

### Limpieza automática del disco {#自動容量整理}

> [!DETAILS] Limpieza de imágenes no utilizadas y caché de compilación
>
> Por defecto, Image Manager limpia las imágenes administradas sin usar cada 24 horas. Protege la base y el entorno actuales y los anteriores para reversión, además de las imágenes referenciadas en configuración. El resto puede eliminarse 24 horas después de crearse. La limpieza toma 2 GiB como referencia para la caché de compilación sin usar, sin imponer un límite a todo Docker.
>
> Ajusta los valores en `/etc/latex-renderer/renderer.env` y aplícalos con `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` cuando no se esté actualizando TeX.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Conservar imágenes de renderizado anteriores para las vistas previas. Desactiva esta opción para ahorrar espacio. Si falta la imagen original, las nuevas vistas previas usan la actual y pueden verse distintas.
> - `INTERVAL_HOURS` acepta `0` para desactivar la limpieza o un intervalo de `1` a `720` horas. Desde 5 minutos después de iniciar, se comprueba cada 5 minutos si toca limpiar. Un bloqueo común aplaza la limpieza durante actualizaciones y despliegues. La limpieza manual desde web o CLI retira elementos no protegidos sin esperar al plazo de conservación.
> - `RETENTION_HOURS` admite de `0` a `8760` horas y `BUILD_CACHE_MAX_GIB`, de `0` a `1024` GiB.
> - Desde `1.3.4-rc.2`, los metadatos Buildx de Docker sin root se aíslan en `.docker/buildx-worker` dentro del directorio personal del trabajador para evitar problemas de permisos con compilaciones root. La limpieza automática omite imágenes de configuraciones antiguas y directorios de recuperación manual. Borra elementos individuales solo después de comprobar que sobran. Nunca elimines directamente el directorio de datos de Docker.

## Privilegios de instalación y operación {#sudoと通常運用の境界}

La instalación inicial prepara usuarios de sistema, directorios, unidades `systemd`, Docker sin root y archivos de claves con `sudo`. **Durante la operación normal, la web y la API de administración no reciben privilegios `sudo`.**

- **Cambios en TeX.** Se solicitan al Image Manager propiedad de root a través de un socket Unix de permisos restringidos.
- **Actualizaciones.** Un socket Unix comunica con el controlador de Update Manager sin root, que delega operaciones fijas a un auxiliar root de corta duración.
- **Exclusión mutua.** Un bloqueo compartido serializa cambios TeX y actualizaciones. Desde la web y la API no se pueden pasar comandos, rutas ni URL arbitrarios a root.

## Configuración y secretos {#設定と秘密情報}

Los ajustes propios del host y sus secretos se almacenan fuera de la aplicación y del árbol de trabajo de Git, por ejemplo en `/etc/latex-renderer/`.

| Ruta | Contenido | Modo recomendado |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Perfil de acceso, URL, límites y configuración no secreta del IdP | `0640` |
| `/etc/latex-renderer/deployment.env` | Identificadores y tokens exclusivos del perfil Cloudflare | `0600` |
| `/etc/latex-renderer/update-manager.env` | Cuenta de despliegue sin root | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Vinculaciones y rutas del Worker de producción | `0600` |
| `/etc/cloudflared/config.yml` | Ingreso de Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper y credenciales de gestores | Según el archivo |
| `/etc/latex-renderer/ticket-keys/` | Claves de firma de tickets (`TICKET_SIGNING_KEY_DIR`) | Carpeta `0750`, archivos de clave `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Secreto de cliente del perfil OIDC | `0440` |

> [!WARNING]
> No subas a Git ni pegues en incidencias o peticiones de ayuda archivos `.env`, tokens Cloudflare, credenciales de Tunnel, claves de API, bases SQLite, documentos, PDF o registros reales sin editar. Los `*.example` del repositorio son plantillas para consultar los campos.

## Instalación manual desde tarball y versiones anteriores {#手動配置-旧版向けの構築手順-tarball-導入}

Con APT y `sudo /usr/bin/n624-latex server setup`, el asistente lleva a cabo o guía la extracción, la preparación del host y el registro del propietario. Abre lo siguiente si despliegas manualmente `v1.12.2` o necesitas revisar los límites de acceso o el cambio de autenticación.

> [!DETAILS] Descargar, verificar, desplegar y registrar al propietario con v1.12.2
>
> Para una instalación manual nueva usa la versión estable [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), archivo `latex-renderer-server-1.12.2-managed.tar.gz`. Su etiqueta y archivos son inmutables tras publicarse. El despliegue directo desde la rama de desarrollo `main` y el `docker build` local de TeX quedan fuera de la operación admitida.
>
> ### Descargar y verificar v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Ajusta `asset=` según `version=`. A partir de v1.8 usa `latex-renderer-server-$version-managed.tar.gz`. En versiones anteriores, omite `-managed`.
>
> Prepara `curl`, `jq`, `tar`, `sha256sum` y una CLI de GitHub compatible con `gh attestation verify`. Node.js y Corepack se instalan al preparar el host más adelante.
>
> Como usuario normal, ejecuta lo siguiente en la misma sesión Bash. Se verifican tanto el SHA-256 de GitHub Releases como la firma de procedencia de GitHub Actions. Los datos de procedencia se pasan desde la API pública a `gh`, sin cuenta ni token de GitHub. Si falla un paso, `bundle_root` queda sin definir. Corrige la causa y vuelve a intentarlo.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Preparar el host {#ホストを準備}
>
> Instala `setfacl` para permisos de almacenamiento, `bsdtar` para extraer dentro del actualizador restringido y `unzip` para comprobar ZIP. Sigue las instrucciones oficiales para instalar Node.js 26 o 24 (`/usr/local/bin/node` y `/usr/local/bin/corepack`) y las herramientas de Docker sin root. Para `cloudflare` instala también `cloudflared`. Update Manager instala y verifica con Corepack el pnpm indicado para el usuario de despliegue.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Desde la cuenta habitual de despliegue, inicializa el host y configura Docker sin root para `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Crear la configuración propia del host {#ホスト固有設定を作成}
>
> En una instalación manual nueva, define `RENDERER_OUTPUT_MODE` en `renderer.env`. El valor predeterminado es `auto`. Los requisitos de cada modo y cómo cambiar una instalación administrada se explican en [Almacenamiento de la salida de renderizado](/es/docs/self-hosting/#output-storage).
>
> Crea `renderer.env` en todos los perfiles y configura `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` y `AUTH_MODE`. No existe un alias como `ADMIN_ALLOWED_ORIGINS`. El origen permitido para las operaciones del navegador debe coincidir exactamente con `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Perfil `cloudflare`.** Sustituye `example.com`, `REPLACE_*`, todos los UUID y la audiencia de Access por valores de tu instalación. Para un Tunnel administrado remotamente, omite el `config.yml` local y confirma antes que el conector esté activo.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **Perfil `standalone`.** Instala Nginx, Caddy o Apache, copia un ejemplo de `deploy/reverse-proxy/` e indica el FQDN y las rutas de certificados. El proxy elimina cabeceras `CF-Access-*` entrantes y sobrescribe la IP del cliente. No vincules directamente al exterior los servicios locales de los puertos 3100 a 3105.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **Con `AUTH_MODE=oidc`.** Registra `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` en el IdP. En `renderer.env` configura `OIDC_ISSUER` y `OIDC_CLIENT_ID` y guarda el secreto en un archivo separado sin salto de línea final. La sesión dura hasta que caduca el token de ID del IdP, con un máximo de 8 horas. Si es demasiado poco, amplía la vigencia del token de ID en el IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Desplegar los servicios {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - El arranque inicial vuelve a descargar y verificar el archivo inmutable publicado, separa el árbol de control de root del árbol de compilación sin privilegios, construye `client-dist` y lo despliega en `/opt/latex-renderer/releases/$release_id`. Rechaza equipos con una base de datos o un `current` existente. Después de instalar, usa la actualización normal.
> - Antes del despliegue comprueba `renderer.env` (propiedad de root, modo `0640`, sin claves duplicadas), `PUBLIC_ORIGIN`, los ajustes de autenticación y la propiedad, permisos y longitud del pepper y los secretos, sin mostrar sus valores.
> - El actualizador se conserva por separado en `/opt/latex-renderer/updater`, como describe `docs/independent-updater.md` en el repositorio. Solo el grupo principal del usuario de despliegue puede atravesar `/opt/latex-renderer/update-staging`. Cada etapa está aislada con `0700` y se limpia al terminar o, si se interrumpe, en un arranque posterior transcurridas 24 horas.
>
> ### Límites del acceso público {#公開境界}
>
> - **`cloudflare-access`.** Protege `/auth/*`, `/app/`, `/admin/` y `/oauth/authorize` con la misma aplicación Access para usuarios humanos y verifica la audiencia también en el origen. Con Cloudflare y OIDC o contraseña, evita que Access bloquee `/auth/*`. La documentación y las descargas son públicas. Las Worker Routes atienden solo la parte pública de la API de renderizado. Ordena el ingreso del Tunnel con rutas concretas de API y administración, después la web por defecto y finalmente `http_status:404`.
> - **`standalone`.** Un proxy inverso TLS distribuye por ruta a los servicios locales. Solo las operaciones pequeñas de tickets JSON pasan al Standalone Gateway en el puerto 3105. El ejemplo Nginx limita conexiones y frecuencia de acceso por contraseña y de la API de tickets. Caddy y Apache sin extensiones carecen de un límite equivalente por cliente, por lo que es obligatorio aplicarlo en un balanceador o en el proveedor. Mantén privados `/internal/*`, la base de datos y los sockets de gestión.
>
> ### Primer propietario {#最初のowner}
>
> La identidad externa se determina por `provider + issuer + subject` y la de contraseña por `login name`. El correo solo se muestra. No se vinculan cuentas por coincidencia de correo ni se crean automáticamente al acceder. Ejecuta una sola vez el procedimiento del método elegido.
>
> **Cloudflare Access u OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Contraseña local (ejemplo con nombre `owner`)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### Cambiar AUTH_MODE más adelante {#後からauth-modeを変更する場合}
>
> Usa este procedimiento cuando no esté disponible el [asistente del servidor](/es/docs/server-setup/).
> Crea una copia cifrada y detén la API de administración. Con el ID inmutable obtenido en administración o mediante `users list` (formato `user_...`), añade el nuevo método de autenticación. Se rechaza sobrescribir una credencial existente y se revocan las sesiones actuales. Modifica después `renderer.env` y reinicia la API y la web. Conserva las credenciales anteriores hasta verificar el nuevo inicio de sesión en una ventana privada.
>
> Ejecuta primero la preparación que sigue y después solo los comandos del método de destino.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **Para pasar a OIDC o Cloudflare Access**, introduce `oidc` o `cloudflare-access`.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Para pasar a contraseña**, introdúcela en el campo oculto.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
