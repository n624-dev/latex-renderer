---
slug: updates
category: Alojamiento propio
title: Actualizar el servidor o volver a una versión anterior
description: Aplica una versión estable, comprueba el resultado y elige una vía de recuperación si falla.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Antes de actualizar {#更新する前に}

| Qué quieres cambiar | Dónde hacerlo |
| --- | --- |
| Aplicación del servidor | **Administración → Actualizaciones** |
| Versión o idiomas de TeX Live | **Administración → Entorno TeX**. Consulta [Cambiar el entorno TeX](/es/docs/self-hosting/#tex環境の初期設定). |
| Paquete APT local `n624-latex` | [Actualizar el paquete APT](/es/docs/client/#apt-版の更新) |

[≤ v1.6.9](/es/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Crea y verifica una copia de seguridad cifrada](/es/docs/backups/#手動で作成する).
2. Elige un momento con pocos trabajos de conversión activos.
3. Mantén el modo de mantenimiento en `normal`. El actualizador detiene e inicia los servicios necesarios y realiza una conversión de prueba.

## Antes de actualizar (v1.7.4–v1.7.8) {#update-preflight}

1. Instala [`n624-latex`](/es/docs/client/#debian-ubuntu-の-apt-パッケージ) desde el repositorio APT firmado. La instalación del paquete por sí sola no modifica el servidor. [Preparar el servidor](/es/docs/self-hosting/#準備するもの)
2. Ejecuta `sudo /usr/bin/n624-latex server update-preflight` y después `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Sustituye `VERSION` por la versión publicada que quieres instalar.
3. Cuando se active el Updater, aplica la misma [`VERSION`](#正式版を適用する) a la aplicación. Se mantiene **Solo comprobar y notificar** hasta que vuelvas a activar la aplicación automática.

La comprobación previa registra automáticamente las herramientas instaladas por separado si el ejecutable de Node.js y todo el paquete de Corepack coinciden con los archivos oficiales indicados. Si usas otras versiones compatibles o el servidor no tiene conexión, [registra manualmente las herramientas verificadas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) y repite la comprobación. Si la comprobación previa no puede reutilizar la versión requerida de GitHub CLI, el servidor necesita acceso a GitHub Releases para descargarla.

## Versiones anteriores

Compruebe la versión activa de Updater tras cada paso.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Guardar una copia · v1.7.2](/es/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [pasos anteriores](#update-preflight)

## Si se detiene la actualización {#更新が失敗した場合}

Revisa el ID de operación y la fase del fallo en el registro detallado.

- Si la página antigua muestra `Release vX has no latex-renderer-server-X.tar.gz asset`, necesitas la comprobación previa. Si intentaste aplicar la versión, comprueba que la búsqueda de actualizaciones finalice correctamente.
- `Update preflight paused.` Si la comprobación se interrumpe, termina las tareas pendientes o la recuperación indicada y repítela. Repara o reinstala la herramienta indicada desde un paquete de confianza antes de volver a intentarlo.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Comprueba si hay mantenimiento en curso y vuelve al modo `normal` antes de iniciar la actualización.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Sigue las instrucciones para [revisar el punto de recuperación tras un fallo](/es/docs/backups/#更新失敗後の復旧点を確認する).

## Aplicar una versión estable {#正式版を適用する}

1. Inicia sesión como propietario y abre **Administración → Actualizaciones** (`/admin/updates/`).
2. En cada actualización, escribe la versión de destino exacta y selecciona **Buscar actualizaciones**. Vuelve a escribirla justo antes de aplicarla y compruébala en el cuadro de diálogo.
3. Selecciona **Descargar, verificar y actualizar**, indica el motivo del cambio y selecciona **Iniciar actualización**.
4. Anota el **ID de operación** y comprueba que el estado indique que finalizó correctamente.
   - Si la aplicación ya está actualizada pero falta cambiar el actualizador, consulta el resultado de la misma operación y los detalles del actualizador.
   - La operación continúa aunque cierres el navegador. Si aparece un `502` durante un reinicio, espera a que la interfaz se vuelva a conectar.
5. Inicia sesión con otro navegador o una ventana privada. Convierte un documento representativo, comprueba la descarga del PDF y verifica las versiones de la aplicación y del actualizador.

## Notificaciones y actualizaciones automáticas {#通知と自動更新}

En la política de actualización puedes escoger entre comprobar y notificar (opción predeterminada) o aplicar automáticamente después de verificar.

- La aplicación automática solo abarca versiones estables.
- Para probar una versión candidata en un entorno de pruebas dedicado, especifica su etiqueta publicada con el formato `vX.Y.Z-rc.N`.

## Volver a la versión anterior {#前の版へ戻す}

Esta versión no permite revertir solo la aplicación. Restaura la base de datos y todo el almacenamiento desde el punto de recuperación verificado previo a la actualización junto con la versión con certificación de procedencia indicada en el manifiesto del punto de recuperación. [restauración de datos](/es/docs/backups/#データを復旧する場合)

El valor máximo de `schema_migrations.version` debe coincidir con el número del último archivo de `deploy/migrations` de esa versión (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Estas versiones admiten avisos de seguridad firmados de TeX. Elimina las anulaciones del Runtime para v1.7.2 que queden y deja que Image Manager levante cualquier pausa tras volver a comprobar el Runtime. La pausa puede continuar mientras no se haya publicado un catálogo de avisos. En ese caso, termina tras la publicación o al actualizar a v1.8 o posterior.

Solo al volver a **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** debes conservar el Runtime mediante anulaciones de configuración y guardar la salida de `--record-recovery-pause` en el registro de recuperación.

Consulta [Migración y recuperación de versiones anteriores](/es/docs/reference/#旧版からの移行と特殊復旧) y la [especificación y política de conservación del actualizador](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
