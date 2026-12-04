# Contributing

Thank you for helping improve LaTeX Renderer.

## Before opening a change

- Use a public issue for bugs and feature proposals that contain no sensitive information.
- Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Keep production credentials, customer documents, databases, render artifacts, and host-specific configuration out of commits and test fixtures.
- For substantial behavior or deployment changes, discuss the design in an issue first.

## Development workflow

Use Node.js 26 LTS and pnpm 11 (Node.js 24 LTS remains supported).

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

Add or update tests for behavior changes. Keep Cloudflare and host configuration generic by using `example.com`, placeholder IDs, and environment variables. External GitHub Actions must be pinned to a full commit SHA.

For changes to the Web render form, also run the real Chromium regression suite:

```bash
pnpm exec playwright install --only-shell chromium
pnpm test:browser
```

For a cache-free local run of the optimized normal CI path, build once with
`pnpm check`, then run `pnpm test:browser:built` and `pnpm verify:mcpb`.
`test:browser:built` requires fresh workspace output from the same checkout;
use `test:browser` when no fresh build has run. Recursive workspace build already
generates the signed MCPB, Windows/client distribution, Gateway Worker dry-run
bundle, and public Worker assets/preview, so CI does not build them again.
Normal CI measures the five `check` phases separately and keeps the `validate`
required-check name. It does not exchange build artifacts between jobs or use
Actions caches. See [Actions efficiency](docs/actions-efficiency.md).

The `mcpb-gate` required check runs on every pull request and merge queue group.
It requires the macOS and Windows clean-install matrix when the diff touches
MCPB paths. Every push to `main` runs the full matrix.

On a fresh Linux test machine, use `playwright install --with-deps --only-shell chromium`
to install OS dependencies (requires administrator privileges). Do not run this
privileged setup on a production host without approval. CI installs the pinned
browser without an Actions cache. The suite serves the shipped App HTML/CSS/script
and simulates the API boundary; it does not replace server API, TeX rendering,
production authentication, or update/recovery tests. It covers delayed file reads,
bounded admission, shared ZIP uploads, capacity retries and mobile viewport widths.
It writes no screenshots, videos or traces by default. `PLAYWRIGHT_BROWSERS_PATH`
can point to a disposable directory so local browser downloads can be removed
after testing without touching another tool's browser cache.

Open a pull request against `main` and describe the user-visible behavior, security impact, and verification performed. Do not include generated archives or local `.env` files.

## Secret scanning

CI scans the commits introduced by a pull request and the combined diff that a
squash merge would apply. Entries in `.gitleaksignore` are specific to the commit
SHA in each finding's fingerprint. Since the squash commit SHA is unknown before
merge, resolve PR false positives in a way that survives the squash. For example,
replace a matching synthetic test value in the commit that introduced it, then
rerun the scans before merging. Never add path or rule exclusions.

Changes to `.github/workflows/**`, `deploy/ci/scan-pr-leaks.sh`, and `.gitleaks*`
are security-control changes and require explicit review before merging. The PR
scan takes its scanner and Gitleaks policy from the PR base revision. The
introducing PR (#551) uses a checksum-pinned scanner because its base predates
the script. Its Gitleaks configuration and ignore file still come from the base.

## License

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project is licensed under the Apache License 2.0, without additional terms or conditions.

## LAN HTTPS development

The ordinary unit suite uses temporary state and a test CA. Native integration
also requires the pinned stable Go 1.27.3 compiler. Enable it explicitly:

```sh
CI_LAN_HTTPS_NATIVE=1 pnpm exec vitest run tests/lan-https-process.test.ts
go -C deploy/lan-https/bridge test -race ./...
go -C deploy/lan-https/bridge vet ./...
```

Release packaging builds both native architectures from the exact archived
source and includes their SHA256/ELF identity in the attested bundle. No compiler
is downloaded on an installed host. Tests must never use real EAB credentials,
modify public DNS, register public CA accounts or issue real certificates.

CI targets Node 26 LTS. Update/recovery jobs additionally install Node 24.15.0
solely to reproduce historical controllers, migrate the controller first, then
switch the disposable host to Node 26 and repeat the candidate health/render
smoke. This compatibility phase does not downgrade the release runtime policy.
