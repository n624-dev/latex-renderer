---
slug: backups
category: Alojamiento propio
title: Crear, verificar y restaurar copias de seguridad
description: Compara copias periódicas y puntos de recuperación de actualizaciones, verifica un archivo y restaura datos.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "7f9d84175610"
translatedFrom: "264d62cac203"
---

## Qué se guarda {#何が保存されるか}

Las copias programadas incluyen los PDF y SVG originales conservados a largo plazo. Si eliminas los archivos activos, las copias existentes los mantienen hasta que caduquen.

| Tipo | Contenido | Uso |
| --- | --- | --- |
| **Copia periódica** | Base de datos SQLite y ZIP de entrada referenciados por revisiones activas, borradores y vistas previas en curso, PDF y SVG conservados a largo plazo en los proyectos | Proteger la base de datos, los proyectos y los documentos en edición |
| **Punto de recuperación de actualización** | SQLite inmediatamente antes de actualizar, todo el almacenamiento de la aplicación e información de versión previa | Investigar fallos y restaurar el estado anterior |
| **Copia separada de configuración del host** | Archivos como `/etc/latex-renderer/`, claves privadas, certificados TLS y estado de Akebi | Reconstruir el host tras una avería |

- En la vista previa de la restauración, `finalFiles` cuenta cada archivo una sola vez.
- Tras restaurar una copia periódica, abre el proyecto en el editor para regenerar su vista previa. Los resultados de trabajos temporales y las cachés de trabajo no se incluyen.
- Protege por separado la configuración, los certificados y la clave de descifrado (identidad age). **Guarda las copias cifradas y la clave en ubicaciones seguras diferentes para evitar perder ambas en un único incidente.**

## Crear una copia manualmente {#手動で作成する}

1. Inicia sesión como propietario y abre **[Administración → Copias de seguridad](/admin/backups/)**.
2. Selecciona **Crear copia de seguridad** y confirma. En **Última copia**, comprueba la hora y el tamaño.
3. Por defecto, el servidor verifica automáticamente cada copia nueva si tiene la clave de descifrado. Para volver a verificar, selecciona **Verificar última copia**. Consulta la hora en **Última verificación correcta**. En **Copias guardadas**, comprueba la fecha de creación de la copia marcada como **Verificada**.
4. En **Próxima limpieza**, revisa las fechas de las copias que se eliminarán. Antes de guardar los límites, revisa las fechas en **Copias que se eliminarán** y **Copias que se conservarán**.

### Crear y verificar desde la línea de comandos {#コマンドで作成-検証する}

Configura en tu cliente la clave de Admin API de un propietario y solicita la copia.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

La página de administración y el terminal muestran cuándo ha programado systemd la próxima copia, verificación y limpieza del sistema. [Cambios de permisos desde v1.12.2 Stable](/es/docs/updates/#permission-changes)

Los propietarios ven el motivo en la página de copias y en los avisos abiertos. El fallo sigue visible mientras la siguiente copia espera o se ejecuta y desaparece cuando se completa con éxito. La hora del próximo inicio automático solo aparece si se conoce.

| Campo | Significado |
| --- | --- |
| `insufficient_space` | No había suficiente espacio libre. |
| `timeout` | Se agotó el tiempo para crear la copia de seguridad. |
| `mismatch` | La comparación detectó una diferencia. |
| `key` | Hubo un problema con la clave de la copia de seguridad. |
| `conflict` | Otra operación entró en conflicto con la copia de seguridad. |
| `data_growth` | El volumen de datos aumentó durante la copia de seguridad. |
| `other` | La copia de seguridad falló por otro motivo. |

Para volver a verificar, ejecuta `n624-latex admin backup verify`. Con `n624-latex admin backup status` puedes comprobar el nombre del archivo y la hora en `latestVerification`. El servidor guarda la copia en `BACKUP_DIRECTORY`, que por defecto es `/var/lib/latex-renderer/backups`. En clientes antiguos sin el comando `backup`, usa la página de administración anterior.

En la sección **Capacidad y plazos** de la configuración del servidor puedes elegir cada día a las 02:15 (predeterminado), cada 12 horas a las 02:15 y 14:15 o cada domingo a las 02:15. Todas las horas usan la zona horaria del servidor.

En la primera instalación, el asistente puede crear la primera copia y proponer límites de conservación según su tamaño y el espacio libre. Revisa y confirma los límites y la lista de eliminación para activar la limpieza. También puedes terminar la configuración y volver a este paso más adelante. En una instalación no interactiva, usa [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` muestra la programación configurada, los límites propuestos y el plan actual de conservación local. Indica juntos `--max-age-days`, `--max-generations` y `--max-total-bytes` para obtener una vista previa de la lista de eliminación y las advertencias. Tras revisarla, usa `backup retention set` con los mismos límites, el `previewToken` recibido en `--preview-token`, `--reason` y `--yes`. Después de una actualización, las políticas existentes también esperan esta confirmación. Al confirmar se limpia de inmediato y, a partir de entonces, después de cada copia correcta. El archivo más reciente y el último con restauración verificada están protegidos. Las copias enviadas a otro lugar siguen su propia política de conservación.

Para dejar espacio libre a otras tareas, abre **Capacidad y plazos** → **Configuraciones avanzadas** en la configuración del servidor e indica en bytes las reservas del área temporal y del destino de las copias. Ambas son `0` por defecto y se suman al espacio estimado. Si las dos ubicaciones comparten un sistema de archivos, la comprobación suma ambas estimaciones y usa la reserva mayor. Los ajustes se aplican desde la próxima copia. Consulta las opciones equivalentes de `sudo n624-latex server config` en la [referencia de configuración del servidor](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verificar en otro host {#別のホストで検証する}

1. Copia el archivo `.tar.age` en un host Linux de verificación. Prepara GNU `tar`, `age`, una versión compatible de Node.js (24 o 26) con `node:sqlite` y la clave de descifrado. Para conservarlo a largo plazo, almacena el archivo y la clave por separado.
2. [Descarga, verifica y extrae la distribución del servidor](/es/docs/self-hosting/#v1-6-9をダウンロードして検証) correspondiente a la versión que creó la copia. Ajusta `asset=` según `version=`. Indica esa versión en el primer `version=`, asigna a `release_dir` la carpeta extraída y ejecuta el script de la distribución.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

La aparición de `restore_test.completed` indica que se ha completado la verificación. La prueba comprueba la coherencia de SQLite y los ZIP de entrada extraídos en espacio temporal. En las copias recientes, `application.version` y `application.commit` identifican la versión que creó la copia. En las antiguas con `application: null`, consulta en tus registros qué versión se usaba entonces. También puedes verificar una copia externa recuperándola desde su ubicación de almacenamiento.

- `projectFinalArtifactCount` — PDF y SVG conservados a largo plazo en los proyectos

## v1.7.2 Guardar una copia {#save-172}

Tras la primera actualización a v1.7.3, copie el punto verificado de v1.7.2 fuera del directorio de limpieza automática antes de continuar. Por defecto se conservan dos puntos. Sustituya `POINT_ID` por el ID de `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Revisar un punto de recuperación tras un fallo {#更新失敗後の復旧点を確認する}

Si aparece `RECOVERY_REVIEW_REQUIRED` después de fallar una actualización, comprueba el estado del punto de recuperación con privilegios administrativos.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Consultar el estado en versiones anteriores
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Antes de la comprobación previa)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Contrasta el ID del punto (`POINT_ID`), las versiones de la aplicación y del actualizador, el esquema de la base de datos y los servicios en ejecución. Si necesitas restaurar datos, conserva primero el archivo y la configuración actual en otro lugar.
2. Ejecuta `acknowledge` solo después de investigar y confirmar que no necesitas restaurar los datos y que puedes retirar la protección del punto.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Antes de la comprobación previa)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` termina la revisión y reanuda los servicios si se cumplen las condiciones. Si vas a restaurar datos, conserva el punto protegido y continúa con el siguiente procedimiento.

## Restaurar datos {#データを復旧する場合}

**Restaurar una copia**

`sudo n624-latex server setup --cui`

Usa solo un archivo local de una ubicación de confianza. El descifrado con `age` y la comprobación de integridad no demuestran quién lo creó.

Se reemplazan la base de datos, las cuentas, los trabajos y las entradas. Se perderán los cambios posteriores y los archivos no incluidos. En el servidor, usa el nombre de una copia local de la misma versión. Revisa `lostOrChanged` y sustituye `ID` por el valor de `approval`. Tras una interrupción ejecuta `recover`. Revisa los accesos antes de quitar el bloqueo.

`server restore` sustituye `storage/fonts/` por las fuentes registradas y verificadas de la misma copia que la base de datos. Si una copia anterior no contiene fuentes, la vista previa indica `restoreFonts: false` y se conservan las actuales.

Si el resultado muestra `fontsourcePaused: true`, pueden faltar registros de la primera revisión. Solo se pausan las descargas y actualizaciones de Fontsource. Las fuentes y los documentos restaurados siguen disponibles.

Pueden faltar registros posteriores a la copia de seguridad. Si no queda ningún registro de una versión de un archivo, la próxima descarga que supere la inspección contará como la primera. Todos los hashes conservados deben seguir coincidiendo.

En Administración, abre [Fuentes](/admin/fonts/) y verifica los archivos guardados o ejecuta `n624-latex admin system preview-fontsource`. Tras una verificación correcta, confirma una sola vez en la misma interfaz. En la CLI, usa `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` con el token recibido. Si hay discrepancias, no podrás confirmar.

`BACKUP_INPUT_UNAVAILABLE` — Se canceló el trabajo porque la copia de seguridad no incluía los datos de entrada.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Se perderán los cambios posteriores a la copia. Esta versión no permite revertir solo la aplicación. Ensaya la restauración de datos en un host de prueba antes de realizarla en producción.

1. **Identifica el destino y conserva el estado actual.** Localiza la copia y la versión de la aplicación compatible con su esquema. Guarda por separado la base de datos, el almacenamiento y la configuración actuales antes de intervenir en producción.
2. **Detén los servicios.** Con el bloqueo administrativo compartido, detén todos los servicios y temporizadores que escriban en la base de datos o el almacenamiento para evitar conflictos con actualizaciones o limpieza.
3. **Extrae y verifica.** Descifra y extrae el archivo en una carpeta privada vacía y comprueba su integridad. Si usas un punto de actualización, contrasta también `summary.json`, administrado por root, con el manifiesto interno.
4. **Restaura un único punto temporal.** SQLite y el almacenamiento de entradas y resultados deben corresponder al **mismo punto de recuperación**. En una copia periódica, coloca cada ZIP en la ubicación `storage_key` verificada que indica la base de datos restaurada. Usa las versiones, los archivos de configuración, los propietarios y los permisos correspondientes. Restaura cada archivo de `projectFinalArtifacts` en su ruta verificada `storagePath` bajo la raíz del almacenamiento.
5. **Restaura las fuentes registradas.** Restaura cada fuente de `manifest.fonts` en su ruta verificada `storagePath`, relativa a la raíz del almacenamiento. Usa el mismo propietario y los mismos permisos que para los demás archivos almacenados. Si la copia es antigua y no incluye fuentes, deja `storage/fonts/` intacto.
6. **Inicia y verifica.** Comprueba inicio de sesión, conversión de un proyecto guardado, descarga de resultados y creación de otra copia. Si la exportación de auditoría se detiene por una discrepancia de posición, sigue la [recuperación de registros de auditoría](/es/docs/reference/#監査ログの復旧).

Consulta el [formato y las comprobaciones de las copias operativas](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) y el [diseño de los puntos de recuperación de actualización](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Claves de firma de tickets {#ticket-keys}

La restauración conserva las claves del servidor de destino y la fecha de fin de revocación más tardía de ambas bases.
