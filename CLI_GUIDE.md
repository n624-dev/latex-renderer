# CLI guide

The canonical user-facing CLI documentation is [`docs/public/cli.md`](docs/public/cli.md). Keep command inventory, options, setup behavior, output layout, and examples there so the repository does not maintain two independent CLI specifications.

Install from `https://latex-render.n624.jp/downloads/` and configure the canonical origin when using a non-default environment:

```text
LATEX_RENDER_BASE_URL=https://latex-render.n624.jp
```

Typical flow:

```bash
latex-render auth login --api-key-stdin
latex-render render /path/to/project
latex-render jobs get job_...
latex-render jobs download job_... --output .render
```

`main.tex` is only the default when no entrypoint is specified. Any valid relative `.tex` path can be selected with `--entrypoint`. For multiple documents from the same directory or ZIP, upload the Source once and reuse its ID:

```bash
latex-render source upload ./project.zip --json
latex-render render --source source_... --entrypoint reports/a.tex --output .render/a
latex-render render --source source_... --entrypoint reports/b.tex --output .render/b
```

Symlinks are rejected when packaging local projects. Use `--output` to select the artifact directory; `.render` is the default, not a fixed destination.

For the complete and current command reference, setup/repair flow, JSON contract, and artifact layout, use [`docs/public/cli.md`](docs/public/cli.md).

## Server settings CLI

On a managed Linux server, use the privileged `n624-latex server config`
commands to inspect and change host settings.

```sh
sudo n624-latex server config schema
sudo n624-latex server config get runtime.maxQueueLength
sudo n624-latex server config preview --set idle.httpTimeoutSeconds=600
sudo n624-latex server config apply --approval "$approval" --set idle.httpTimeoutSeconds=600
sudo n624-latex server config status
sudo n624-latex server config recover
```

Set `approval` to the ID from the preview after reviewing its diff and impact.
Apply repeats the same settings and private inputs. See
[server settings and automation](docs/server-settings-wizard.md#non-interactive-server-settings)
for the JSON and exit-code contract, input types, private channels, Ingress,
initial installation and the separate `server auth prepare-owner` operation.

The JSON result has `format` and `ok`. Failures include a stable
`error.code`. Exit classes are success (0), invalid input or approval (2),
authentication or permission (3), operation failure (4), and recovery
required (5).
