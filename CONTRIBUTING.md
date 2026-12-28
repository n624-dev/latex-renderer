# Contributing to LaTeX Renderer

Thank you for helping improve LaTeX Renderer. Contributions of every size are
welcome. Typo and documentation fixes, bug reports, new tests and small code
fixes are as useful as larger features, and you can send them without asking
first.

## Before contributing

- **Bugs and feature proposals.** Use a public issue when it contains no
  sensitive information. The
  [issue chooser](https://github.com/n624-dev/latex-renderer/issues/new/choose)
  offers a bug report form and a feature proposal form.
- **Security vulnerabilities.** Report them privately as described in
  [SECURITY.md](SECURITY.md). Do not open a public issue, discussion or pull
  request for a suspected vulnerability.
- **Larger changes.** For substantial behavior or deployment changes, discuss
  the design in an issue before writing code. Small fixes can go straight to a
  pull request.

## Development setup

### Fork, clone and branch

Fork the repository on GitHub, then clone your fork and create a branch for
your change:

```bash
git clone https://github.com/YOUR_ACCOUNT/latex-renderer.git
cd latex-renderer
git remote add upstream https://github.com/n624-dev/latex-renderer.git
git switch -c fix/short-description
```

### Prerequisites

Pull request CI runs the full checks on Ubuntu 24.04 and repeats the native
tests on ARM64, which makes Linux the reference development platform. Its
macOS and Windows jobs cover only the client and MCPB packaging.

For basic development you need:

- **Git.**
- **Node.js.** Node.js 26 LTS is the development and CI target, and
  [.node-version](.node-version) records the exact release CI installs.
  Node.js 24 LTS remains supported. pnpm only warns about a version outside
  `engines.node` in [package.json](package.json), so check `node --version`
  before installing.
- **pnpm.** Corepack installs the version pinned by `packageManager` in
  [package.json](package.json) (pnpm 11).
- **OpenSSL.** The `openssl` command must be on `PATH`. The workspace build
  signs the MCPB bundle with a short-lived local certificate, and several
  tests create test certificates.

Node.js 25 and later no longer bundle Corepack, so install it before enabling
it. `0.34.6` is the Corepack version that CI pins:

```bash
npm install --global corepack@0.34.6
corepack enable
```

On Node.js 24, Corepack is bundled and `corepack enable` alone is enough. If
Node.js is installed system-wide, these commands may need administrator
rights.

Some tests need more tools. Install them only when you work on those areas or
want a complete local test run:

| Tools                                                    | Needed for                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Go, at the version in `deploy/lan-https/bridge/go.mod`   | [LAN HTTPS native tests](#lan-https-go)                                                    |
| `age`, `acl`, `libarchive-tools`, `nginx-light`, `unzip` | Backup, recovery, storage permission, release extraction, ingress and host packaging tests |
| Playwright browsers                                      | [Browser tests](#web-ui-and-browser-tests)                                                 |

The second row lists Debian and Ubuntu package names. CI installs them with
`sudo apt-get install --no-install-recommends --yes age acl libarchive-tools nginx-light unzip`
before it runs the test suite. Tests that call a missing tool fail or are
skipped. For example, the nginx configuration tests are skipped when `nginx`
is absent, while the backup and recovery tests fail without `age`.

## Repository layout

- `apps/`: services and entry points. These are the Renderer API and worker,
  Web and Admin, the Internal API, the gateways, the MCP servers, the
  `n624-latex` and admin CLIs, and the public Web site.
- `packages/`: libraries shared by the apps, such as contracts, database,
  authentication, tickets, ZIP validation and the client cores.
- `client/`: the build, installers and launchers for the client distribution
  and the MCPB bundle.
- `renderer/`: the TeX Live container image that compiles documents.
- `deploy/`: host deployment. It holds systemd units, reverse-proxy examples,
  setup, update and recovery scripts, OS packaging, the LAN HTTPS bridge
  (`deploy/lan-https/`) and CI helpers (`deploy/ci/`).
- `tests/`: Vitest regression and integration tests (`*.test.ts`), the browser
  suite (`tests/browser/`), fixtures and helpers.
- `docs/`: design and maintainer documentation. `docs/public/` holds the
  published user guides.
- `openapi/`: OpenAPI definitions for the Gateway, Renderer, App and Admin
  APIs.
- `integrations/`: the LaTeX Renderer plugin and authoring skill for AI
  assistants.
- `experiments/`: opt-in experiments that are not part of the product.
- `patches/`: dependency patches that pnpm applies.
- `.github/`: workflows, composite actions (`.github/actions/`), issue forms
  and the pull request template.

Unit tests for a single package can also live next to its sources as
`apps/*/src/**/*.test.ts` or `packages/*/src/**/*.test.ts`. The Markdown files
in the repository root are the operator and architecture guides. Start with
[ARCHITECTURE.md](ARCHITECTURE.md).

## Development workflow

### Basic check

Run `pnpm format` to format TypeScript, JavaScript and CSS before submitting a
change. Use `pnpm format:check` to run the CI formatting check without writing files.

```bash
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs, in order, the type check, the build of every workspace, the
generated routing check, the documentation check, the test suite and lint. Run
it before you open a pull request.

You do not need `pnpm build` after `pnpm check`. The workspace build inside
`pnpm check` already produces the distribution artifacts: the client archive,
installers and signed MCPB in `client-dist/`, and the public site in
`apps/public-web/dist/`. `pnpm build` runs that workspace build and then
`pnpm build:client`, which generates the same distribution artifacts again.
Run `pnpm build:client` on its own when you only need to regenerate them, for
example after you change files under `client/`.

While you work, the individual steps are faster:

```bash
pnpm typecheck
pnpm lint
pnpm check:docs
pnpm build:workspaces
pnpm exec vitest run tests/NAME.test.ts
```

Tests import workspace packages through their build output. After you change
a package, run `pnpm build:workspaces` before you run a single test file.

### Run from source

- **CLIs.** `pnpm --filter @latex-renderer/cli dev --help` runs the
  `n624-latex` CLI from its TypeScript sources.
  `pnpm --filter @latex-renderer/admin-cli dev --help` does the same for the
  admin CLI. Replace `--help` with the command you want to try.
- **Public site.** After `pnpm --filter @latex-renderer/web... build`,
  `pnpm --filter @latex-renderer/public-web dev` serves the landing page,
  guides and downloads in a local Workers runtime. It needs no Cloudflare
  credentials.
- **Server.** The repository has no single command that starts the whole
  server. The service packages under `apps/` have `dev` or `start` scripts,
  but they expect the paths, keys and settings of a configured host (see
  [.env.example](.env.example)), and rendering needs the renderer container
  image. Most server changes are developed against the test suite. To see a
  complete server running, install a release on a disposable machine by
  following [SETUP.md](SETUP.md). Do not use a production host for
  development.

## Testing

Add or update tests for every behavior change. Then choose the extra tests
that match your change:

| Change                                | Run in addition to `pnpm check`                                                                                                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web render form or other Web UI       | Chromium suite. WebKit with touch is recommended. See [below](#web-ui-and-browser-tests).                                                                                                                                                                              |
| Client packaging or the MCPB bundle   | `pnpm verify:mcpb`                                                                                                                                                                                                                                                     |
| LAN HTTPS (`deploy/lan-https/`)       | Go tests and the native process test. See [below](#lan-https-go).                                                                                                                                                                                                      |
| Published guides under `docs/public/` | Nothing extra: `pnpm check` builds the public site and checks a local preview. For a faster loop, run `pnpm check:docs`, then `pnpm --filter @latex-renderer/web... build` and `pnpm --filter @latex-renderer/public-web build`. See [docs/README.md](docs/README.md). |

### Web UI and browser tests

For changes to the Web render form or other Web UI, also run the real
Chromium regression suite:

```bash
pnpm exec playwright install --only-shell chromium
pnpm test:browser
```

`pnpm test:browser` rebuilds the Web package and the setup page bundle, then
runs the suite. On a fresh clone it needs the workspace packages built once
first, for example by `pnpm check`. `pnpm test:browser:built` skips the
rebuild, so it needs fresh workspace output from the same checkout, for
example straight after `pnpm check`. Use `pnpm test:browser` when the Web
output is not fresh, such as after you edit Web sources.

CI runs the suite in Chromium, Firefox and WebKit with touch input, split into
four parts per browser.
Running it locally is recommended for UI changes, but not required. After
`pnpm check`:

```bash
pnpm exec playwright install webkit
TEST_BROWSER=webkit TEST_BROWSER_TOUCH=1 pnpm test:browser:built
```

Playwright needs browser system libraries. On a fresh Linux test machine, use
`pnpm exec playwright install --with-deps --only-shell chromium` to install
them, which requires administrator privileges. The same `--with-deps` option
works for `webkit`. Do not run this privileged setup on a production host
without approval. `PLAYWRIGHT_BROWSERS_PATH` can point to a disposable
directory, so that you can remove the downloaded browsers after testing
without touching another tool's browser cache.

`tests/browser/accessibility.browser.ts` checks the main screens with axe and
fails on serious or critical violations. For a new screen, add an entry to
`screens` in `tests/helpers/browser-screens.ts` and its API answers to
`tests/fixtures/accessibility-answers.ts`. Fix a violation instead of excluding
it. If this is not possible, for example inside a third-party component, add an
entry to `exceptions` of that screen with the rule, the selector of the element
itself and the reason.

The suite serves the shipped App HTML, CSS and scripts and simulates the API
boundary. It covers delayed file reads, bounded admission, shared ZIP uploads,
capacity retries and mobile viewport widths. It does not replace server API,
TeX rendering, production authentication or update and recovery tests. It
writes no screenshots, videos or traces by default.

### LAN HTTPS (Go)

The ordinary LAN HTTPS unit tests (`tests/lan-https-*.test.ts`) run inside
`pnpm test`. They use temporary state and a test CA, and they need no Go
compiler. The native tests need Go at the version pinned in
`deploy/lan-https/bridge/go.mod`, and the native process test runs only on
Linux when you enable it explicitly:

```bash
go -C deploy/lan-https/bridge test -race ./...
go -C deploy/lan-https/bridge vet ./...
CI_LAN_HTTPS_NATIVE=1 pnpm exec vitest run tests/lan-https-process.test.ts
```

Tests must never use real EAB credentials, modify public DNS, register public
CA accounts or issue real certificates. See
[LAN HTTPS developer checks](docs/lan-https-design.md#developer-checks) for
the release build and low-memory options.

### What CI runs

After `pnpm install --frozen-lockfile`, these four commands reproduce the main
checks of the `validate` job on your machine:

```bash
pnpm format:check
pnpm check
pnpm test:browser:built
pnpm verify:mcpb
```

These four commands do not reproduce all of CI. CI also runs:

- the secret scans;
- the Go native tests and the native LAN HTTPS process test. The Go step in CI
  sets `CI_LAN_HTTPS_NATIVE=1`, so the test suite in CI runs
  `tests/lan-https-process.test.ts`. A local `pnpm check` skips that test
  unless you set the variable;
- validation of the shipped Caddy configuration, an isolated registry
  metadata check, the client deployment check and the Debian package check;
- the WebKit and native ARM64 jobs, the MCPB gate and the security workflow;
- path-filtered workflows, which run only when a pull request touches their
  paths. They cover the renderer image (`renderer-image`), Homebrew
  (`homebrew`), WinGet (`winget`), HTTP idle (`http-idle`), the TeX Live
  mirror and prefetch (`texlive-ci-mirror`, `texlive-prefetch`) and Debian
  snapshot diagnostics (`debian-snapshot-diagnostics`).

You do not need to run these locally. Push your branch and read the results
on the pull request. See [Further documentation](#further-documentation) for
how those jobs work.

## Submitting a pull request

1. Push your branch to your fork and open a pull request against `main`.
2. Fill in the [pull request template](.github/pull_request_template.md):
   - **Summary.** The user-visible behavior that changes, and why.
   - **Security impact.** Changes to trust boundaries, authentication,
     authorization, sandboxing, parsing, dependencies or deployment
     configuration. Write `None` when there are none.
   - **Verification.** What you ran: `pnpm check`, plus the build or smoke
     tests relevant to your change.
3. If your change affects management or MCP operations, update the
   [management](docs/admin-operation-compatibility.md) or
   [MCP](docs/mcp-operation-compatibility.md) compatibility table, or confirm
   in the template that coverage and usage are unchanged.
4. Confirm the remaining template items: no credentials, private documents,
   production IDs or host-specific configuration, and external Actions still
   pinned to full commit SHAs.

Do not include generated archives or local `.env` files. Keep each pull
request focused on one change, so that it stays easy to review.

## Security requirements

These rules apply to every commit, test fixture and pull request.

- **No secrets or real data.** Keep production credentials, customer
  documents, databases, render artifacts and host-specific configuration out
  of commits and test fixtures.
- **Placeholders only.** Keep Cloudflare and host configuration generic by
  using `example.com`, placeholder IDs and environment variables.
- **Pinned actions.** External GitHub Actions must be pinned to a full commit
  SHA.
- **Security-control files.** Changes to `.github/workflows/**`,
  `deploy/ci/scan-pr-leaks.sh` and `.gitleaks*` are security-control changes
  and require explicit review before merging. The scan of a pull request's
  commits and squash diff takes `deploy/ci/scan-pr-leaks.sh`, `.gitleaks.toml`
  and `.gitleaksignore` from the base revision, so a pull request's changes
  to those three files do not affect that scan. This does not apply to
  `.github/workflows/**`. Workflow changes still require explicit review.

### Secret scanning

CI scans the commits introduced by a pull request and the combined diff that a
squash merge would apply. Entries in `.gitleaksignore` are specific to the
commit SHA in each finding's fingerprint. Since the squash commit SHA is
unknown before merge, resolve false positives in a way that survives the
squash. For example, replace a matching synthetic test value in the commit
that introduced it, then rerun the scans before merging. Never add path or
rule exclusions.

## Further documentation

- [Actions efficiency](docs/actions-efficiency.md): how normal CI is split
  into phases, why it uses no build caches, how it relates to the local
  commands, and the [MCPB gate](docs/actions-efficiency.md#mcpb-gate).
- [LAN HTTPS integration](docs/lan-https-design.md#developer-checks): native
  testing, the release build of the bridge and low-memory test options.
- [Independent Updater and release upgrade E2E](docs/independent-updater.md):
  browser validation boundaries, the update and recovery validation
  workflows, and their
  [Node.js 24 compatibility phase](docs/independent-updater.md#nodejs-24-compatibility-phase).
- [Update recovery points](docs/update-recovery.md): what the update tests
  protect, and how recovery is validated.
- [Public documentation content](docs/README.md): how to edit and check the
  published guides in `docs/public/`.
- [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md) and
  [DEPLOYMENT.md](DEPLOYMENT.md): system design, required security invariants
  and deployment internals.

## License

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project is licensed under the Apache License 2.0, without additional terms or conditions.
