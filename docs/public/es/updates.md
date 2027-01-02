---
slug: updates
category: Alojamiento propio
title: Actualizar el servidor o volver a una versión anterior
description: Aplica una versión estable, comprueba el resultado y elige una vía de recuperación si falla.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "fea8c479aa45"
translatedFrom: "e1c0e639383b"
---

## Cambios de permisos desde v1.12.2 Stable {#permission-changes}

Las actualizaciones, la reconexión y la rotación de claves no añaden permisos a las conexiones existentes, las claves de API ni las autorizaciones antiguas de `mcp`.

Solo puedes añadir fuentes para uso personal. Las descargas requieren autorización del administrador y tu selección explícita. Ambos permisos están desactivados de forma predeterminada.

- Para Remote MCP y MCP público, vuelve a conectarte, marca **Permitir descargar y registrar fuentes personales** (`mcp:fonts:prepare`) en la página de consentimiento de Renderer, aprueba y actualiza la lista de herramientas.
- Nueva clave de renderizado para Local MCP — **Buscar y añadir mis fuentes** (`render:fonts:prepare`) + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`

Los administradores pueden ver la hora de la próxima copia automática. Con ajustes antiguos puede que no aparezca.

[Configuración y requisitos de las fuentes](/es/docs/server-setup/#font-status)

## Antes de actualizar {#更新する前に}

| Qué quieres cambiar | Dónde hacerlo |
| --- | --- |
| Aplicación del servidor | **Administración → Actualizaciones de software** |
| Versión o idiomas de TeX Live | **Administración → Entorno TeX**. Consulta [Cambiar el entorno TeX](/es/docs/self-hosting/#tex環境の初期設定). |
| Paquete APT local `n624-latex` | [Actualizar el paquete APT](/es/docs/client/#apt-版の更新) |

[Actualizar desde v1.6.9 o una versión anterior](/es/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)

1. [Crea y verifica una copia de seguridad cifrada](/es/docs/backups/#手動で作成する).
2. Elige un momento con pocos trabajos de conversión activos.
3. Mantén el modo de mantenimiento en `normal`. El actualizador detiene e inicia los servicios necesarios y realiza una conversión de prueba.

## Antes de actualizar (v1.7.4–v1.7.8) {#update-preflight}

1. Instala [`n624-latex`](/es/docs/client/#debian-ubuntu-の-apt-パッケージ) desde el repositorio APT firmado. La instalación del paquete por sí sola no modifica el servidor. [Preparar el servidor](/es/docs/self-hosting/#準備するもの)
2. Ejecuta `sudo /usr/bin/n624-latex server update-preflight` y después `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Sustituye `VERSION` por la versión publicada que quieres instalar.
3. Cuando se active el Updater, aplica la misma [`VERSION`](#正式版を適用する) a la aplicación. Si las actualizaciones automáticas estaban activadas, la comprobación previa las pausa hasta que la aplicación y el Updater se actualicen correctamente. Guardar la política o revertir manualmente cancela la reanudación.

La comprobación previa registra automáticamente las herramientas instaladas por separado si el ejecutable de Node.js y todo el paquete de Corepack coinciden con los archivos oficiales indicados. Si usas otras versiones compatibles o el servidor no tiene conexión, [registra manualmente las herramientas verificadas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) y repite la comprobación. Si la comprobación previa no puede reutilizar la versión requerida de GitHub CLI, el servidor necesita acceso a GitHub Releases para descargarla.

## Versiones anteriores {#旧版からの更新}

Compruebe la versión activa de Updater tras cada paso.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Guardar una copia, v1.7.2](/es/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [pasos anteriores](#update-preflight)

## Si se detiene la actualización {#更新が失敗した場合}

La página muestra **Paso con error** o **Último paso confirmado**, la causa, la versión actual y lo que puedes hacer a continuación. En **Registro detallado** puedes ver y copiar el ID de operación, el error técnico y el registro.

- Si la página antigua muestra `Release vX has no latex-renderer-server-X.tar.gz asset`, necesitas la comprobación previa. Si intentaste aplicar la versión, comprueba que la búsqueda de actualizaciones finalice correctamente.
- `Update preflight paused.` Si la comprobación se interrumpe, termina las tareas pendientes o la recuperación indicada y repítela. Repara o reinstala la herramienta indicada desde un paquete de confianza antes de volver a intentarlo.
- Si se interrumpió el cambio de actualizador, ejecuta este comando de recuperación antes de volver a intentarlo.

  ```sh
  sudo /usr/bin/n624-latex server updater-bootstrap recover
  ```

- **`UPDATE_MAINTENANCE_ACTIVE`.** Comprueba si hay mantenimiento en curso y vuelve al modo `normal` antes de iniciar la actualización.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Sigue las instrucciones para [revisar el punto de recuperación tras un fallo](/es/docs/backups/#更新失敗後の復旧点を確認する).

## Aplicar una versión estable {#正式版を適用する}

1. Inicia sesión como propietario y abre **Administración → Actualizaciones de software** (`/admin/updates/`).
2. Selecciona **Buscar actualizaciones**. La comprobación solo busca una versión nueva. Recargar la lista puede iniciar una actualización automática.
3. Elige la versión ofrecida o usa **Indicar versión** para introducir y comprobar la versión exacta. Revisa el destino, escribe el motivo y elige **Descargar, verificar y actualizar**.
4. Sigue los pasos y el tiempo transcurrido hasta que el estado sea **Completado correctamente**.
   - Si la aplicación ya está actualizada pero falta cambiar el actualizador, consulta el resultado de la misma operación y los detalles del actualizador.
   - La operación continúa aunque cierres el navegador. Si aparece un `502` durante un reinicio, espera a que la interfaz se vuelva a conectar. Hasta entonces, la página conserva el último progreso confirmado.
   - Si el actualizador que ejecuta la operación aún no registra los pasos, solo aparecen el estado y el registro. Las actualizaciones y reversiones del entorno TeX en la administración muestran el progreso de la misma forma.
   - Si se perdió la respuesta, puede que otro propietario o el actualizador automático haya iniciado la operación que aparece. Revisa la versión actual y el registro antes de volver a intentarlo.
5. Inicia sesión con otro navegador o una ventana privada. Convierte un documento representativo, comprueba la descarga del PDF y verifica las versiones de la aplicación y del actualizador.

Si **Node.js, Corepack** indica que se restauraron las versiones anteriores, revisa los registros del servidor de los servicios indicados cerca de esa hora. Comprueba por separado la compatibilidad de la actualización propuesta.

Ejecuta `n624-latex admin update status --json` para ver en `toolchain.node` la versión de Node.js que usa el Updater en ejecución y las versiones principales admitidas. `toolchain.corepack` muestra la versión instalada de Corepack, o `null` si no se puede determinar.

### Proxies inversos independientes al actualizar desde v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

El Updater de la aplicación no modifica las reglas de proxy instaladas. La Renderer API actualizada reenvía al Gateway independiente las solicitudes de entorno, comparación de PDF y descarga puntual de Source que los proxies de v1.7.2 siguen enviando al puerto 3100. Esta ruta admite 120 solicitudes por minuto, con ráfagas de 20, por dirección de cliente y después devuelve HTTP `429`.

Con las reglas de proxy hasta la versión v1.10.x incluida, la API de Renderer también reenvía las solicitudes de fuentes. Conserva `Content-Length` en las cargas.

Si el panel o la pantalla del sistema de la administración web, `n624-latex admin system status` o el estado del sistema de la Admin API indican que **la configuración del proxy inverso está desactualizada**, actualiza las reglas. Si el asistente gestiona el acceso, también con Akebi LAN HTTPS, vuelve a ejecutar `sudo /usr/bin/n624-latex server setup --web --ingress` y aplica los ajustes revisados.

Si gestionas Nginx, Caddy o Apache por tu cuenta, incorpora las reglas correspondientes del ejemplo de `deploy/reverse-proxy/` de la nueva versión, valida la configuración y recarga el proxy. Las nuevas reglas envían `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` y `/api/v1/sources/downloads/*` directamente a `127.0.0.1:3105`. Conserva el nombre de host, la configuración de TLS y los controles de acceso.

## Notificaciones y actualizaciones automáticas {#通知と自動更新}

En la política de actualización puedes escoger entre comprobar y notificar (opción predeterminada) o aplicar automáticamente después de verificar.

- La aplicación automática solo abarca versiones estables.
- Cuando comienza una actualización automática, su servicio systemd espera a que termine. Finaliza correctamente cuando la aplicación y el Updater han cambiado de versión y registra un error si la actualización se detiene o falla.
- Para probar una versión candidata en un entorno de pruebas dedicado, especifica su etiqueta publicada con el formato `vX.Y.Z-rc.N`.

## Configuración y requisitos de las fuentes {#font-updates}

En [Administración](/admin/fonts/), elige los orígenes y revisa las fuentes compartidas y el resultado de la última actualización. Consulta el espacio usado en [Fuentes](/app/fonts/).

Las actualizaciones semanales solo cubren las fuentes de administradores y propietarios del servidor. Un administrador permite descargar desde la fuente. El propietario activa el destino y las actualizaciones normales semanales. La seguridad se comprueba automáticamente. Se mantienen las versiones fijas y las pausas tras la restauración.

Una versión anterior solo se puede borrar tras 30 días seguidos sin referencias y cuando el servidor confirma que la copia de seguridad de la instalación actual se ha completado y verificado.

La eliminación no espera a que termine el envío. Los fallos de envío se siguen notificando.

Consulta tus fuentes programadas para actualizarse y su historial (`admin:system:read`).

```sh
n624-latex admin system font-updates --format text
```

Activa solo las actualizaciones semanales. Sustituye el ID, la revisión y el motivo. Guardar no inicia la actualización (`admin:system:write`).

```sh
n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes
```

## Volver a la versión anterior {#前の版へ戻す}

Esta versión no permite revertir solo la aplicación. Restaura la base de datos y todo el almacenamiento desde el punto de recuperación verificado previo a la actualización junto con la versión con certificación de procedencia indicada en el manifiesto del punto de recuperación. [restauración de datos](/es/docs/backups/#データを復旧する場合)

El valor máximo de `schema_migrations.version` debe coincidir con el número del último archivo de `deploy/migrations` de esa versión (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Estas versiones admiten avisos de seguridad firmados de TeX. Elimina las anulaciones del Runtime para v1.7.2 que queden y deja que Image Manager levante cualquier pausa tras volver a comprobar el Runtime. La pausa puede continuar mientras no se haya publicado un catálogo de avisos. En ese caso, termina tras la publicación o al actualizar a v1.8 o posterior.

Solo al volver a **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** debes conservar el Runtime mediante anulaciones de configuración y guardar la salida de `--record-recovery-pause` en el registro de recuperación.

Mientras v1.7.2 está activa, quedan en pausa la comprobación de los avisos de seguridad firmados de TeX, la protección al activar, las correcciones y reintentos automáticos y la comprobación automática de imágenes. Evita **Buscar la última versión**, **Aplicar cambios** y la reversión del entorno TeX. Estas operaciones manuales pueden sustituir la Runtime sin una comprobación firmada.

Para recuperar la protección, actualiza a v1.8 o posterior. En v1.7.3–v1.7.8, la pausa puede continuar hasta que se publique un catálogo de avisos. Consulta el resultado de la nueva comprobación en **Administración → Entorno TeX**. Image Manager compara la Runtime activa con el punto de control firmado actual. Si no puede sustituir de forma segura una Runtime afectada, la conversión continúa y aparece una advertencia. Las actualizaciones de seguridad automáticas lo reintentan si están activadas.

Para crear y ejecutar las Runtimes de TeX se confía en la cuenta del worker y en su daemon de Docker rootless. La conversión usa ese mismo daemon. Si la cuenta o el daemon se ven comprometidos, tampoco son fiables las pruebas de correcciones firmadas que Image Manager obtuvo de él. En el [issue #553](https://github.com/n624-dev/latex-renderer/issues/553) está previsto un builder propiedad de Image Manager.

Consulta [Migración y recuperación de versiones anteriores](/es/docs/reference/#旧版からの移行と特殊復旧) y la [especificación y política de conservación del actualizador](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
