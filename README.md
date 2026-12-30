# LaTeX Renderer

[![CI](https://github.com/n624-dev/latex-renderer/actions/workflows/ci.yml/badge.svg)](https://github.com/n624-dev/latex-renderer/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Compile TeX documents in a browser, from a terminal, or through HTTP or MCP.
LuaLaTeX is the default. The server can also offer pdfLaTeX, XeLaTeX,
pLaTeX and upLaTeX. Download the PDF, save pages as PNGs or request SVGs
for equations and TikZ figures.

## Get started

[日本語の利用ガイド](https://latex-render.n624.jp/docs/)

| I want to…                                 | Start here                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Convert a document in my browser           | [Open the Web app](https://latex-render.n624.jp/app/), [Web guide](https://latex-render.n624.jp/docs/web/) |
| Render from a terminal                     | [Install the CLI on Windows, macOS, or Linux](https://latex-render.n624.jp/docs/client/)                    |
| Use my own server from Claude              | [Add the Claude plugin](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory), [connection guide](https://latex-render.n624.jp/docs/ai-connections/) |
| Connect an MCP client                      | [MCP setup and workflows](https://latex-render.n624.jp/docs/mcp/)                                           |
| Integrate rendering into my application    | [HTTP API guide](https://latex-render.n624.jp/docs/api/)                                                    |
| Run my own server                          | [Self-hosting guide](https://latex-render.n624.jp/docs/self-hosting/)                                       |

For the hosted service, ask your administrator to set up your account for Web and
Remote MCP access, or to issue a rendering API key for CLI, Local MCP, and HTTP
API access. The same guides apply to a self-hosted server using its own URL.

The Homebrew package supports Apple Silicon Macs only. On an Intel Mac, use the
[downloadable client installer](https://latex-render.n624.jp/docs/client/#linux-macos).

### Try a small document

Save the following as `main.tex`. Select it in the Web app and choose **PDFに変換**
(Convert to PDF). Open or download the PDF on the result page.

```latex
\documentclass{article}
\begin{document}
Hello, LaTeX!
\end{document}
```

For images or references, select the files together, drop the project folder
or upload a ZIP. Keep relative paths intact. In the browser, check the main
document and any missing files before converting. In a terminal, run
`n624-latex` for the menu or `n624-latex render ./project` to compile the folder. See the [project guide](https://latex-render.n624.jp/docs/projects/)
for a Japanese example, file types, and project layout.

## Run your own server

Use the versioned [v1.12.2 server release](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2).
The [self-hosting guide](https://latex-render.n624.jp/docs/self-hosting/) covers
Linux prerequisites, supported HTTPS and sign-in options, release verification,
first-time setup, updates, and backups.

Rendering runs on the server in a resource-limited, non-root Docker container
with a read-only filesystem and no network access. New renders wait while the
host is short of memory or storage, or its disks are overloaded. See the
[security guide](https://latex-render.n624.jp/docs/security/) for deployment
and credential guidance.

## Help and contributions

- [Troubleshoot installation, sign-in, or rendering](https://latex-render.n624.jp/docs/troubleshooting/)
- [Report a bug or request a feature](https://github.com/n624-dev/latex-renderer/issues/new/choose)
- [Report a vulnerability privately](SECURITY.md)
- [Build, test, and contribute](CONTRIBUTING.md)

Licensed under the [Apache License 2.0](LICENSE).
