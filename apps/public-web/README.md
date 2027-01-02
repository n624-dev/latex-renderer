# Public Web Static Assets

This package builds the public LaTeX Renderer landing page for Cloudflare
Workers Static Assets. A separate reconciler owns the explicit public routes.
When those routes are attached, `wrangler deploy` immediately serves the
uploaded version to production traffic.

## Included

- `/`
- `/docs/*`
- `/assets/styles.css`
- `/assets/site.js`
- `/downloads/*`
- public Gateway and Renderer OpenAPI files
- the public 404 page
- cache and security headers from `_headers`
- legacy `/client/*` redirects from `_redirects`

The generated files are written to `dist/`. Public templates and assets remain
owned by `@latex-renderer/web`, so the VPS and Static Assets builds do not fork
the page implementation.

Set `PUBLIC_ORIGIN` while building a public site to add canonical links and the
links between its languages. The production deployment scripts already do so.
Release builds leave it unset.

The server publishes the privacy policy and terms in `policies/` at
`/privacy/` and `/terms/`, also below `/ja/` and `/en/`, only when its origin is
the project origin in `packages/shared/src/version.ts`. The pages without a
prefix are Japanese. Update the server before publishing a website that
links to them.

## Intentionally left on the VPS

- `/robots.txt` and `/sitemap.xml`, which use the origin configured on the host
- pages below a language prefix such as `/en/`
- `/privacy/` and `/terms/` on the project's own site
- `/status/*`, because it performs live health probes
- `/admin/*` and `/admin/api/*`
- Renderer API, upload, job, and artifact routes

## Browser cache and updates

| Pages | Reused after the first request | Remaining requests |
| --- | --- | --- |
| All Web pages | Inter CSS, regional CSS for Japanese, Chinese and Korean, WOFF2 subsets, SVG icon and brand image | A new locale or Unicode range can need another file. Installed fonts may prevent a download. |
| Public pages, guides and sign-in | Shared styles and site script, including the menu and field chevron embedded in CSS | Sign-in loads its own script. Recovery uses CSS without scripts. |
| Guides | The search index for that language, loaded on demand | A different language or a changed index has its own URL. |
| App and administration | Styles and site script within each protected namespace | Entering another namespace, page or language can load a different bundle. The render page has a separate entry point. |
| Editor | Versioned editor styles, script, dictionaries and PDF resources | Additional PDF resources and languages load on demand. Older unversioned entry points still revalidate. |

The guide keeps the last immutable public search index in tab storage,
keyed by the full versioned path. It stores no queries or results. If storage
is unavailable the browser uses its HTTP cache. Standalone nginx omits
long-term caching on Range requests because a range error can occur after
response headers have been selected.

HTML, account data and API calls retain their existing storage restrictions.
Downloads, licences, OpenAPI files and legacy URLs stay outside the immutable
rules. Search engines and connectors can continue to fetch the original
`/favicon.svg`. Web returns an ETag, accepts conditional GET and HEAD, and
allows five minutes of reuse. The Worker preview uses the static host validator.

The first 16 hexadecimal SHA-256 digits identify each font and font stylesheet.
Other public assets use a 24-digit directory because static header rules
match only the path. The Worker lists the exact published names under
`/assets/` and removes the default cache header before setting one year of
immutable caching. Locale-prefixed search indexes are served by Web or
standalone nginx in production. They retain the default policy on the
Worker preview. App and administration keep their protected URLs and Web
checks the version query against the response bytes.

Publish HTML, assets and headers together. Coordinate the origin and Worker
versions when both serve the same site. Standalone nginx serves matching files
from the current public build, including two generations if both files are
present. It returns 404 for a missing version. Web serves registered fonts
only. The build replaces the output directory and does not archive older
versions. An open page may need a reload if it first requests an old asset
after removal. Never replace the bytes at a hashed URL.

## Commands

```bash
pnpm --filter @latex-renderer/web... build
pnpm --filter @latex-renderer/public-web build
pnpm --filter @latex-renderer/public-web dev
pnpm --filter @latex-renderer/public-web check:preview
pnpm --filter @latex-renderer/public-web check:deploy
pnpm --filter @latex-renderer/public-web routes:check
pnpm --filter @latex-renderer/public-web routes:apply
pnpm --filter @latex-renderer/public-web routes:disable
```

Build the Web workspace after changing public templates or CSS. The Static
Assets build uses that compiled workspace to render the pages. It creates the
client distribution, then
rejects any generated file over the Workers Static Assets 25 MiB per-file
limit. `build` and `check:deploy` perform a Wrangler dry run and start a local
Workers runtime that verifies pages, headers, 404s, and redirects without
Cloudflare credentials.

For a public site update from a clean `main` checkout, set `PUBLIC_ORIGIN`
and run `sh deploy/scripts/deploy-public-web-production.sh`. The script
reuses a successful CI run for the exact main commit or runs the checks
locally. It verifies the latest immutable Stable client downloads, builds the guides,
checks the uploaded Worker preview, and verifies the public routes and asset
hashes after activation. Cloudflare credentials, Worker version previews, and
the public routes configured by `routes:apply` must be available.

`routes:apply` adds only `/`, `/docs`, `/downloads`,
`/assets`, `/openapi`, and legacy `/client` patterns. `routes:disable` removes
only routes assigned to this public Worker, returning those requests to the
existing Tunnel/VPS origin without deleting the Worker.
