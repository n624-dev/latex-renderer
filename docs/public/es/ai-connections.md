---
slug: ai-connections
category: IA y MCP
title: Conexiones con IA (Tu propio servidor)
description: Conecta ChatGPT o Claude a tu propio Renderer y gestiona el acceso.
navOrder: 46
updated: "2026-12-28"
since: "v1.9.0"
revision: "d553476191f6"
translatedFrom: "acc261bc6bd8"
---

Usa esta guía para conectarte a tu propio servidor a través de la pasarela pública. [Conexiones con IA (Este sitio)](/es/docs/mcp/)

La pasarela alojada reenvía las solicitudes. Para procesar documentos necesitas una cuenta en una instalación propia de LaTeX Renderer con las conexiones de IA habilitadas. Tu Renderer guarda los documentos, los trabajos y los resultados.

## Añadir la aplicación {#アプリを追加する}

El administrador debe activar una sola vez el relé HTTPS o el agente. La URL de ambas tablas pertenece a la **pasarela pública**.

**ChatGPT** — En los ajustes de aplicaciones de la web, activa el modo de desarrollador y crea una aplicación.

| Campo | Valor |
| --- | --- |
| Nombre | Cualquier nombre que aún no hayas usado |
| URL del servidor MCP | `https://latex-mcp.n624.jp/mcp` |
| Autenticación | OAuth |
| ID y secreto del cliente | Deja ambos en blanco |

**Claude** — Abre la sección de complementos y elige un conector personalizado en el menú para añadir complementos.

| Campo | Valor |
| --- | --- |
| URL del servidor | `https://latex-mcp.n624.jp/mcp` |
| Nombre | Cualquier nombre |
| Método de inicio de sesión | OAuth (detección automática) |
| Cliente OAuth | `Claude's OAuth client (CIMD)` |
| Cabeceras adicionales | Ninguna |

La integración aún no aparece en ninguno de los dos directorios. Si no puedes añadirla, revisa el plan y los ajustes del espacio de trabajo.

Con ambas aplicaciones, la pasarela te pedirá la **dirección de tu propio LaTeX Renderer**, por ejemplo `latex.example.com`. Inicia sesión con tu cuenta de LaTeX Renderer. Si el servidor es privado, usa un código de conexión.

Comprueba quién solicita acceso y adónde volverá el navegador. Si los dominios coinciden, el dominio aparece una sola vez. No te fíes solo de **Nombre indicado por la aplicación (sin verificar)**. Elige **Cancelar** si no esperabas la solicitud o el retorno a una aplicación local.

## Elegir cómo conectar con Renderer {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Si el administrador configuró el acceso público por HTTPS en el puerto 443, introduce un nombre como `latex.example.com` en **Tu dirección de LaTeX Renderer** o pega la dirección de la página del navegador. Elige **Continuar**, inicia sesión en Renderer. Antes de autorizar, comprueba la cuenta de la esquina superior derecha.

### Agente {#エージェント}

Comprueba que puedes abrir Renderer, por ejemplo desde tu red local o una VPN.

1. Para un servidor privado, el administrador debe registrar e iniciar un agente que se conecta a la pasarela. Elige **Obtener un código de conexión**.
2. Inicia sesión en Renderer y abre **Conexiones con IA** en el menú de tu cuenta. Si no aparece, añade `/oauth/relay` al final de la dirección del servidor y ábrela. Introduce las ocho cifras en **Código de conexión** y elige **Continuar**. Por defecto, tienes cinco minutos para autorizar el acceso desde que abres la página de consentimiento. Al terminar ese plazo, el código caduca.
3. Revisa la aplicación y los permisos. Elige **Permitir el acceso** y vuelve al navegador original para seleccionar **Comprobar la aprobación**.

### Permisos {#権限}

Los permisos predeterminados son `mcp:read` y `mcp:render`. En Renderer, elige por separado si la aplicación puede cancelar trabajos o eliminar proyectos guardados y resultados. Ambas opciones están desactivadas de inicio. Para eliminar se necesita permiso de lectura o renderizado, que puedes conceder a la vez. Vuelve a conectarte para añadir permisos. Solo se muestran las herramientas permitidas. Si la lista está desactualizada, actualízala en la aplicación.

- **Ver documentos y resultados** (`mcp:read`) — La aplicación también puede consultar registros y ajustes y descargar archivos.
- **Crear, editar y convertir documentos** (`mcp:render`) — También puede añadir y quitar archivos del documento.
- **Permitir detener conversiones** (`mcp:cancel`) — Puede detener las conversiones en cola y en curso.
- **Permitir eliminar proyectos y resultados de conversiones** (`mcp:delete`) — También puede eliminar revisiones, cambiar el plazo de conservación de los resultados y elegir la versión final.

Con versiones anteriores de Renderer por HTTPS, la pasarela muestra la casilla de cancelación sin marcar solo si la aplicación la solicita. Para borrar se necesita una solicitud expresa y permiso previo de lectura o renderizado.

Si se le pide que elija un permiso, vuelva atrás y seleccione uno. Al conectar por código con un agente antiguo, Renderer solo muestra la casilla de cancelación si la aplicación lo solicita. Está desmarcada de forma predeterminada. No puede conceder permiso para borrar por esta vía.

En la pasarela, revisa **Servidor**, **Cuenta** y **Permisos**. Elige **Confirmar la conexión**.

**Primer mensaje para comprobar la conexión**

> ¿Puedo usar LuaLaTeX y TikZ en este servidor? Compruébalo antes de compilar nada.

## Adjuntos y descargas {#添付とダウンロード}

Si está habilitada la importación desde ChatGPT, adjunta un ZIP de TeX, de 2 a 100 archivos sueltos o un PDF para inspección (máximo 20 MiB). El PDF y el informe están disponibles durante una hora desde la aceptación.

Por defecto Renderer admite 20 MiB por ZIP y 100 MiB en total tras extraer hasta 500 archivos.

Con HTTPS, Renderer obtiene los adjuntos. Con el agente, lo hace la pasarela.

La transferencia nativa de Claude requiere publicación en el directorio, aprobación del host y una cuenta compatible. Si se habilita, Claude admite un ZIP, de 1 a 10 archivos no vacíos o un PDF para inspección por envío, y hasta diez descargas por respuesta.

La configuración de ejemplo permite 20 MiB en total por importación mediante el agente y 200 MiB por descarga. También se aplican los límites del cliente y del servidor. Abre los enlaces protegidos al PDF o ZIP en el navegador de la autorización y no los compartas. Si caducan (por defecto en diez minutos), pide otro enlace. Para archivos grandes usa la web de Renderer.

## Gestionar conexiones {#接続を管理する}

Abre [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) en el navegador donde autorizaste el acceso. Cuando caduque (máximo 30 días), vuelve a conectar desde la aplicación.

- **Desconectar** — Corta este acceso y conserva los documentos. Después puedes eliminar el registro con **Olvidar la conexión**.
- **Cambiar el método de conexión** — Confirma el otro método con la misma cuenta en la misma instalación. No puedes ampliar permisos ni prolongar el acceso.
- **Volver a iniciar sesión** — Si se solicita para HTTPS, autoriza los mismos permisos con la cuenta original y elige **Confirmar el inicio de sesión**.

La pasarela guarda datos de conexión, identificadores de cuenta, nombres visibles si los proporciona Renderer, autorizaciones y credenciales HTTPS cifradas. La clave privada del agente permanece en tu servidor. La pasarela transmite originales, adjuntos y resultados sin guardarlos de forma permanente. Consulta también la política del servicio de IA.

## Resolver problemas {#接続できないとき}

- **No se pudo verificar la conexión con Renderer** — Comprueba la URL HTTPS pública, la versión de Renderer y la configuración de retransmisión y vuelve a intentarlo.
- `agent_upgrade_required` / `renderer_upgrade_required` — Pide al administrador que actualice el agente y Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Pide al administrador que compruebe la configuración de importación. Si caduca un enlace, comprueba si se importaron los archivos antes de volver a adjuntarlos.
- Con `invalid_client`, revisa la dirección y vuelve a registrar la aplicación.
- Si el código no es válido, empieza de nuevo. Si aparece **Sin conexión**, pide que revisen el agente.
- Con **En mantenimiento** o `429`, espera. Si se interrumpe la respuesta, comprueba el trabajo antes de repetirlo.

## Administración del servidor {#管理者向けの操作}

Abre **Relé HTTPS** en la configuración del servidor para comprobar la dirección pública. `/mcp` y `/.well-known/oauth-protected-resource/mcp` deben estar disponibles por HTTPS en el puerto 443.

También puedes consultar el estado con `sudo n624-latex server ai https status --json`. Revisa el cambio con `sudo n624-latex server ai https enable` o `sudo n624-latex server ai https disable` y repite el comando con `--approval ID` para aprobarlo. Normalmente, Remote MCP se reinicia. Si está detenido o ha fallado, se guarda la desactivación sin iniciarlo. El relé seguirá desactivado en el próximo inicio. Al desactivar el relé se conserva la clave compartida con el agente.

`server ai` conserva el nombre anterior `server chatgpt` como alias. Usa `--skip` para posponer la configuración. Registra el agente con `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Configura e inicia el servicio por separado y compruébalo con `sudo n624-latex server ai --status`.

`--stop` detiene y deshabilita el servicio. `--retire-key` revoca primero la clave y después detiene y deshabilita el servicio. Para rotar la clave, añade `--rotate-agent-key` al comando de registro. Cuando se haya rotado la clave, reinicia el servicio del agente. Si vuelves a registrarlo después de `--retire-key`, ejecuta en su lugar `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
