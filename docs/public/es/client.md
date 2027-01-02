---
slug: client
category: Instalación
title: Instalar la CLI
description: Instala la CLI en Windows, macOS o Linux y crea tu primer PDF desde la terminal.
navOrder: 15
updated: "2027-01-01"
since: "v1.0.0"
revision: "49b7b729b4e1"
translatedFrom: "40e5ed11e42d"
---

## Plataformas compatibles {#対応環境}

Alias — `latex-render` → `n624-latex`, `latex-render-admin` → `n624-latex admin`

Instala la CLI con el método correspondiente a tu sistema y registra la clave de API (`lrk_...`) que te entregue el administrador. El servidor compila los documentos LaTeX.

| Plataforma | Método | Node.js |
| --- | --- | --- |
| Debian 12 / 13 o Ubuntu 24.04 / 26.04 (amd64 o arm64) | **[Paquete APT](#debian-ubuntu-の-apt-パッケージ)** | Incluido |
| Windows | **[Instrucciones para Windows](/es/docs/windows/)** | 24 o posterior |
| macOS (Apple Silicon) | **[Homebrew](#homebrew-でインストール)** | Lo instala Homebrew |
| macOS u otras distribuciones de Linux | **[Instalador descargable](#linux-macos)** | 24 o posterior |

## Instalar con APT en Debian o Ubuntu {#debian-ubuntu-の-apt-パッケージ}

1. [Descarga `n624-latex.sources`](https://apt.n624.jp/latex-renderer/n624-latex.sources). El archivo incluye la clave pública de firma del repositorio APT de LaTeX Renderer.
2. En la carpeta donde lo guardaste, ejecuta estos comandos para instalar el paquete.

```sh
sudo install -m 0644 n624-latex.sources /etc/apt/sources.list.d/n624-latex.sources
sudo apt update
sudo apt install n624-latex
```

3. Continúa con [Crear tu primer PDF](#最初の-pdf-を作る). Si quieres instalar un servidor, sigue las [instrucciones de alojamiento propio](/es/docs/self-hosting/).

La instalación del paquete por sí sola no modifica el servidor.

## Instalar con Homebrew {#homebrew-でインストール}

El paquete de Homebrew solo es compatible con los Mac con Apple Silicon. En un Mac con procesador Intel, usa el [instalador descargable](#linux-macos).

Ejecuta estos comandos en un Mac con Homebrew instalado.

```sh
brew install n624-dev/tap/n624-latex
n624-latex setup
```

Tras registrar la clave de API, continúa con [Crear tu primer PDF](#最初の-pdf-を作る).

### Migrar del instalador descargable a Homebrew {#配布インストーラー版から-homebrew-へ移行する}

Puedes conservar la clave de API y la configuración de MCP. Ejecuta `type -a n624-latex` para comprobar qué comando encuentra primero el intérprete. Si aparece primero la instalación anterior, ejecuta la versión de Homebrew directamente.

```sh
"$(brew --prefix)/bin/n624-latex" setup
```

Para que `n624-latex` use la versión de Homebrew, coloca en el `PATH` del intérprete el directorio `bin` de Homebrew antes que la instalación anterior.

Si también quieres cambiar Local MCP, modifica el comando de la entrada `latex-renderer` de tu herramienta de IA para que apunte a la ruta absoluta de `bin/n624-latex` de Homebrew. Usa `brew --prefix` para localizar la instalación. Establece `args` en `["mcp"]`.

Antes de eliminar la versión anterior, reinicia la herramienta de IA y comprueba que se conecta al Local MCP de Homebrew. Especifica la ruta absoluta del lanzador anterior al desinstalarlo y conserva la clave y las habilidades. Para una instalación en la ubicación predeterminada, ejecuta este comando.

```sh
launcher="$HOME/.local/bin/n624-latex"
if [ ! -x "$launcher" ]; then
  launcher="$HOME/.local/bin/latex-render"
fi
"$launcher" setup remove --yes --keep-credential --keep-skills
```

## Preparar el instalador descargable {#配布インストーラーの準備}

Instala **Node.js 24 o posterior** para tu usuario habitual y comprueba la versión con `node --version`. En Windows, sigue las [instrucciones para Windows](/es/docs/windows/).

## Linux y macOS {#linux-macos}

En una terminal, descarga el instalador en una carpeta temporal y ejecútalo con Node.js.

```sh
installer_dir=$(mktemp -d) &&
  curl -fsSL https://latex-render.n624.jp/downloads/client/install.mjs -o "$installer_dir/install.mjs" &&
  node "$installer_dir/install.mjs"
```

Si no se encuentra `n624-latex`, abre una terminal nueva. Si persiste el problema, ejecuta `export PATH="$HOME/.local/bin:$PATH"` y añade la misma línea al archivo de configuración del intérprete, por ejemplo `~/.bashrc` o `~/.zshrc`.

## Crear tu primer PDF {#最初の-pdf-を作る}

1. Abre la configuración con tu usuario habitual y guarda la clave de API. Si usas alojamiento propio, [especifica primero el servidor](/es/docs/cli/#接続先サーバー). Si no puedes abrir un navegador, [registra la clave por la entrada estándar](/es/docs/cli/#認証).

```sh
n624-latex setup
```

2. Ejecuta este comando en la carpeta que contiene `main.tex`. Puedes usar el [documento de ejemplo](/es/docs/#最短でpdfを作る).

```sh
n624-latex main.tex
```

Se crea `main.pdf` en la misma carpeta. Para elegir un destino o trabajar con ZIP, PDF y SVG, consulta [Convertir y descargar desde la CLI](/es/docs/cli/#レンダリング).

## Windows {#windows}

Las [instrucciones para Windows](/es/docs/windows/) usan PowerShell. Windows DPAPI cifra la clave guardada para el usuario actual. Consulta [Cambiar la ubicación y reparar PATH](/es/docs/reference/#windowsの配置と保護).

## Actualizaciones {#更新}

### Actualizar el paquete APT {#apt-版の更新}

```sh
sudo apt update
sudo apt install --only-upgrade n624-latex
```

Se mantienen la conexión y la clave de API guardadas. [Antes de actualizar](/es/docs/updates/#update-preflight)

### Actualizar el paquete Homebrew {#homebrew-版の更新}

En un Mac con Apple Silicon, ejecuta el siguiente comando.

```sh
brew upgrade n624-dev/tap/n624-latex
```

### Migrar desde Homebrew en un Mac con Intel {#migrate-intel-homebrew}

1. Asegúrate de tener Node.js 24 o posterior e instala el cliente con el [instalador descargable](#linux-macos).
2. Ejecuta `type -a n624-latex` para comprobar qué ejecutable encuentra primero el intérprete. Si Homebrew aparece primero, pon el directorio del ejecutable de la instalación independiente (por defecto, `$HOME/.local/bin`) al principio de `PATH`. Comprueba el orden en una terminal nueva y prueba la CLI con `n624-latex --version`.
3. Si usas Local MCP, comprueba el registro existente con `codex mcp get latex-renderer --json` o `claude mcp get latex-renderer`. Establece `args` en `["mcp"]`. En la entrada `latex-renderer`, indica en `command` la ruta completa al ejecutable de la instalación independiente. La ruta predeterminada es `~/Library/Application Support/LaTeXRenderer/bin/n624-latex`. Sustituye `~` por la ruta absoluta de tu directorio de inicio. Conserva el resto de los ajustes, reinicia la herramienta de IA y comprueba la conexión a Local MCP.
4. Desinstala el paquete de Homebrew con `brew uninstall n624-dev/tap/n624-latex`. Se conserva la clave de API guardada.

### Actualizar el cliente del instalador descargable {#配布インストーラー版の更新}

Las actualizaciones conservan las opciones guardadas de Skill y MCP. Para cambiarlas, usa `--skill-target` y `--mcp-target`.

Ejecuta este comando o repite el comando de instalación inicial.

```sh
n624-latex setup
```

`latex-render setup` actualiza el cliente sin abrir la página de configuración.

> [!DETAILS] 履歴資料　Actualizar clientes v1.6.9 o anteriores
>
> Vuelve a ejecutar el instalador para añadir `n624-latex`. [En Windows puedes actualizar sin volver a introducir la clave guardada](/es/docs/windows/#更新).

> [!DETAILS] Cómo funcionan la instalación y las actualizaciones
>
> - Si el SHA-256 del ZIP descargable coincide con la versión instalada, se comprueban los ajustes administrados sin volver a instalar los archivos.
> - Al actualizar, el instalador mueve la versión anterior a una copia de seguridad con fecha y hora. Conserva otros lanzadores, registros de MCP y habilidades modificadas por el usuario.

## Comprobar y reparar la instalación {#状態確認と修復}

Estos comandos comprueban el estado con cualquier método de instalación.

```sh
n624-latex setup status
n624-latex doctor --json
```

- Para APT, reinstala el paquete con `sudo apt install --reinstall n624-latex`.
- Para Homebrew, reinstala el paquete con `brew reinstall n624-dev/tap/n624-latex`.
- Para el instalador descargable, repara los lanzadores y las integraciones administradas con `n624-latex setup repair`.

## Guardar y recuperar archivos de salida {#成果物の保存と復旧}

`n624-latex main.tex` guarda el PDF en la carpeta actual. Para los PDF, registros e imágenes que guardan `render` y `jobs download`, consulta [Archivos de salida de la CLI](/es/docs/cli/#成果物). Si el destino está en uso, consulta [Solución de problemas](/es/docs/troubleshooting/#成果物の取得).

## Desinstalación {#アンインストール}

Desinstala el paquete APT con `sudo apt remove n624-latex`. Para eliminar también la clave del usuario, ejecuta `n624-latex auth logout --remove-legacy` antes de desinstalar. Se eliminan el perfil seleccionado y el archivo anterior. Elimina los demás perfiles por separado.

Desinstala el paquete de Homebrew con `brew uninstall n624-dev/tap/n624-latex`. Se conservan la clave guardada y la configuración MCP de tu herramienta de IA. Si ya no las necesitas, ejecuta `n624-latex auth logout --remove-legacy` antes de desinstalar y elimina la configuración MCP en la herramienta de IA.

Para el instalador descargable, ejecuta este comando.

```sh
n624-latex setup remove --yes
```

Los registros manuales de `n624-latex mcp` se conservan en la herramienta de IA. Si ya no los necesitas, elimínalos desde esa herramienta.

Si vuelves a la versión v1.8.1 o anterior en Linux o macOS, elimina el enlace restante `~/.local/bin/latex-render-admin`.

Si quieres conservar las credenciales o las habilidades, añade `--keep-credential` o `--keep-skills`, respectivamente. Para desinstalar con el script de Windows, consulta las [instrucciones para Windows](/es/docs/windows/#アンインストール).
