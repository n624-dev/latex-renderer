---
slug: ai-connections
category: IA y MCP
title: Conexiones con IA (Tu propio servidor)
description: Conecta ChatGPT o Claude a tu propio Renderer y gestiona el acceso.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "7f57ba9cc7db"
translatedFrom: "dfd0754ec736"
---

Usa esta guía para conectarte a tu propio servidor a través de la pasarela pública. [Conexiones con IA (Este sitio)](/es/docs/mcp/)

La pasarela alojada reenvía las solicitudes. Para procesar documentos necesitas una cuenta en una instalación propia de LaTeX Renderer con las conexiones de IA habilitadas. Tu Renderer guarda los documentos, los trabajos y los resultados.

## Añadir la aplicación {#アプリを追加する}

El administrador debe activar una sola vez el relé HTTPS o el agente.

### Añadir desde el directorio de Claude {#claude-のディレクトリから追加する}

1. Abre [LaTeX Renderer en el directorio de Claude](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) y añádelo. Incluye una skill que enseña a Claude a usarlo.
2. Conecta el conector incluido. Cuando se abra la página de la pasarela, continúa con [Elegir cómo conectar con Renderer](#renderer-への接続方式を選ぶ).

### Registrar manualmente {#手動で登録する}

Para ChatGPT, o si no puedes usar el directorio de Claude, registra la URL de la pasarela pública. Para HTTPS, indica después la dirección de tu servidor en la página de la pasarela.

| Campo | ChatGPT | Claude |
| --- | --- | --- |
| Primer paso | En los ajustes de aplicaciones de la web, activa el modo de desarrollador y crea una aplicación. | Abre la sección de complementos y elige un conector personalizado en el menú para añadir complementos. |
| Nombre | Cualquier nombre que aún no hayas usado | Cualquier nombre |
| URL del servidor MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Autenticación | OAuth | OAuth (detección automática) |
| ID y secreto del cliente | Deja ambos en blanco | — |
| Cliente OAuth | — | `Claude's OAuth client (CIMD)` |
| Cabeceras adicionales | — | Ninguna |

La integración aún no aparece en el directorio de ChatGPT. Si no puedes añadirla, revisa el plan y los ajustes del espacio de trabajo.

## Elegir cómo conectar con Renderer {#renderer-への接続方式を選ぶ}

Comprueba quién solicita acceso y adónde volverá el navegador. Si los dominios coinciden, el dominio aparece una sola vez. No te fíes solo de **Nombre indicado por la aplicación (sin verificar)**. Elige **Cancelar** si no esperabas la solicitud o el retorno a una aplicación local.

### HTTPS {#https}

Si el administrador configuró el acceso público por HTTPS en el puerto 443, introduce un nombre como `latex.example.com` en **Tu dirección de LaTeX Renderer** o pega la dirección de la página del navegador. Elige **Continuar**, inicia sesión en Renderer. Antes de autorizar, comprueba la cuenta de la esquina superior derecha.

### Agente {#エージェント}

Comprueba que puedes abrir Renderer, por ejemplo desde tu red local o una VPN.

1. Para un servidor privado, el administrador debe registrar e iniciar un agente que se conecta a la pasarela. Elige **Obtener un código de conexión**.
2. Inicia sesión en Renderer y abre **Conexiones con IA** en el menú de tu cuenta. Si no aparece, añade `/oauth/relay` al final de la dirección del servidor y ábrela. Introduce las ocho cifras en **Código de conexión** y elige **Continuar**. Por defecto, tienes cinco minutos para autorizar el acceso desde que abres la página de consentimiento. Al terminar ese plazo, el código caduca.
3. Revisa la aplicación y los permisos. Elige **Permitir el acceso** y vuelve al navegador original para seleccionar **Comprobar la aprobación**.

### Permisos {#権限}

Los permisos predeterminados son `mcp:read` y `mcp:render`.

- **Ver documentos y resultados** (`mcp:read`) — La aplicación también puede consultar registros y ajustes y descargar archivos.
- **Crear, editar y convertir documentos** (`mcp:render`) — También puede añadir y quitar archivos del documento.
- **Permitir detener conversiones** (`mcp:cancel`) — Puede detener las conversiones en cola y en curso.
- **Permitir eliminar proyectos y resultados de conversiones** (`mcp:delete`) — También puede eliminar revisiones, cambiar el plazo de conservación de los resultados y elegir la versión final.
- **Permitir descargar y registrar fuentes personales** (`mcp:fonts:prepare`) — Solo se pueden descargar y registrar tus propias fuentes personales. Si no marcas esta casilla, las herramientas correspondientes no aparecerán en la lista. Desactivado de forma predeterminada. Esta versión solo guarda tu elección. No descarga ni registra fuentes. [Cambios de permisos desde v1.12.2 Stable](/es/docs/updates/#permission-changes)

En Renderer, elige por separado si la aplicación puede cancelar trabajos o eliminar proyectos guardados y resultados. Ambas opciones están desactivadas de inicio. Para eliminar se necesita permiso de lectura o renderizado, que puedes conceder a la vez. Vuelve a conectarte para añadir permisos. Solo se muestran las herramientas permitidas. Si la lista está desactualizada, actualízala en la aplicación.

Con versiones anteriores de Renderer por HTTPS, la pasarela muestra la casilla de cancelación sin marcar solo si la aplicación la solicita. Para borrar se necesita una solicitud expresa y permiso previo de lectura o renderizado.

Si se le pide que elija un permiso, vuelva atrás y seleccione uno. Al conectar por código con un agente antiguo, Renderer solo muestra la casilla de cancelación si la aplicación lo solicita. Está desmarcada de forma predeterminada. No puede conceder permiso para borrar por esta vía.

En la pasarela, revisa **Servidor**, **Cuenta** y **Permisos**. Si falta la dirección o el nombre de la cuenta, despliega la entrada para ver su identificador. Si todo coincide, elige **Permitir la conexión**.

**Primer mensaje para comprobar la conexión**

> ¿Puedo usar LuaLaTeX y TikZ en este servidor? Compruébalo antes de compilar nada.

## Adjuntos y descargas {#添付とダウンロード}

**ChatGPT** requiere la importación mediante URL de archivos. Con HTTPS, Renderer obtiene los adjuntos. Con el agente, lo hace la pasarela.

Adjunta un ZIP de TeX, de 2 a 100 archivos sueltos o un PDF para inspección (máximo 20 MiB). El PDF y el informe están disponibles durante una hora desde la aceptación.

[Recuperar el resultado de una importación de adjuntos](/es/docs/mcp/#添付の取り込み結果を確認する) / [Inspeccionar un PDF adjunto en ChatGPT](/es/docs/mcp/#chatgptに添付したpdfを検査する)

La transferencia nativa de **Claude** requiere publicación en el directorio, aprobación del host y una cuenta compatible. Un conector personalizado por sí solo no basta. Activa la transferencia de archivos en Claude. Las subidas nativas están desactivadas por defecto y requieren un perfil autorizado por la pasarela con `mcp:render`.

Si se habilita, Claude admite un ZIP, de 1 a 10 archivos no vacíos o un PDF para inspección por envío, y hasta diez descargas por respuesta.

Si no puedes adjuntar archivos, sube un ZIP en [la web de Renderer](/es/docs/web/) o [envíalo por partes](/es/docs/mcp/#chunked-upload).

Por defecto Renderer admite 20 MiB por ZIP y 100 MiB en total tras extraer hasta 500 archivos.

La configuración de ejemplo permite 20 MiB en total por importación mediante el agente y 200 MiB por descarga. También se aplican los límites del cliente y del servidor. Abre los enlaces protegidos al PDF o ZIP en el navegador de la autorización y no los compartas. Si caducan (por defecto en diez minutos), pide otro enlace. Para archivos grandes usa la web de Renderer.

## Gestionar conexiones {#接続を管理する}

Abre [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) en el navegador donde autorizaste el acceso. Cuando caduque (máximo 30 días), vuelve a conectar desde la aplicación.

- **Desconectar** — Corta este acceso y conserva los documentos. Después puedes eliminar el registro con **Olvidar la conexión**.
- **Cambiar el método de conexión** — Confirma el otro método con la misma cuenta en la misma instalación. No puedes ampliar permisos ni prolongar el acceso.
- **Volver a iniciar sesión** — Si se solicita para HTTPS, autoriza los mismos permisos con la cuenta original y elige **Confirmar el inicio de sesión**.

La pasarela guarda datos de conexión, identificadores de cuenta, nombres visibles si los proporciona Renderer, autorizaciones y credenciales HTTPS cifradas. La clave privada del agente permanece en tu servidor. La pasarela transmite originales, adjuntos y resultados sin guardarlos de forma permanente. Consulta también la política del servicio de IA.

## Resolver problemas {#接続できないとき}

- Si al iniciar sesión por HTTPS se abren dos páginas de confirmación idénticas a la vez, confirma la conexión en una sola de ellas.
- **No se pudo verificar la conexión con Renderer** — Comprueba la URL HTTPS pública, la versión de Renderer y la configuración de retransmisión y vuelve a intentarlo.
- `agent_upgrade_required` / `renderer_upgrade_required` — Pide al administrador que actualice el agente y Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — La importación está desactivada. Pide al administrador que la active. [Adjuntos de ChatGPT](/es/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Comprueba si se permite el origen del archivo. [Adjuntos de ChatGPT](/es/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Si caduca un enlace, comprueba si se importaron los archivos antes de volver a adjuntarlos. [Recuperar el resultado de una importación de adjuntos](/es/docs/mcp/#添付の取り込み結果を確認する)
- Si recibes `gateway_busy`, espera `retryAfterSeconds` segundos. Si pierdes la respuesta, comprueba el resultado antes de repetir una escritura.
- `SVG_NOT_RETRYABLE` — Reintenta la generación del SVG solo si se creó el PDF y falló el SVG.
- `RETENTION_CONFLICT` — Comprueba el modo de almacenamiento y las protecciones actuales. Solo puedes fijar resultados sin protección en modo individual y retirar protecciones existentes. Cambia el vencimiento solo si el resultado está disponible, sin protección y fuera de uso.
- Con `invalid_client`, revisa la dirección y vuelve a registrar la aplicación.
- Si el código no es válido, empieza de nuevo. Si aparece **Sin conexión**, pide que revisen el agente.
- Con **En mantenimiento** o `429`, espera. Si se interrumpe la respuesta, comprueba el trabajo antes de repetirlo.

## Administración del servidor {#管理者向けの操作}

- [Conectar Renderer a la pasarela pública](/es/docs/self-hosting/#ai-relay)
- [Adjuntos de ChatGPT](/es/docs/self-hosting/#chatgpt-attachments)
- [Gestión de tu propia pasarela pública](/es/docs/self-hosting/#public-mcp-gateway)
