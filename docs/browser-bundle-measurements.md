# Browser bundle migration measurements

This comparison covers the seven scripts migrated under issue #385. The Admin, Admin render, App, login, and site baseline is `161cc540`. The Client Setup baseline is `9757bb14`, and the Server Setup baseline is `4e8b5a3f`. Each revision immediately precedes its migration. The comparison includes subsequent UI and localization changes, so the deltas describe the shipped payloads at those revisions. [Issue #385](https://github.com/n624-dev/latex-renderer/issues/385)

## Reproduce

Use a checkout with the three baseline commits and the current lockfile dependencies. Point `PLAYWRIGHT_BROWSERS_PATH` at the available Chromium and WebKit executables. From the repository root, rebuild the workspace packages before measuring.

```sh
mkdir -p .tmp
export TMPDIR="$PWD/.tmp"
pnpm --workspace-concurrency=2 --filter '!@latex-renderer/public-web' --filter '!@latex-renderer/gateway-worker' -r build
node --experimental-vm-modules deploy/ci/measure-browser-bundles.mjs
```

The script writes JSON to stdout and removes its temporary files. `--browser=chromium` and `--browser=webkit` select a single engine. `--samples=101` overrides the default of 51 measured pairs per asset. The script discards five warm-up pairs and alternates the order of the two versions.

- **Size** counts UTF-8 bytes in the complete JavaScript response and its gzip equivalent, including the Japanese messages served with Admin, Admin render, and App. The old Web responses are reconstructed by emitting their historical server-side TypeScript generators with the historical compiler options and the installed compiler. The current responses come from the built Hono routes. For Admin and App the script requests the same view-specific URLs as the dashboard and public render pages. The Setup comparison uses the old standalone JS and the new built assets used by the loopback servers.
- **Compile** is elapsed V8 time to construct a fresh script or module using the grammar of the original page. This includes parsing and any eager compilation. Module linking, execution, and compilation deferred until execution are outside this measurement.
- **Load** measures browser `fetch` through receipt of the complete uncompressed response over loopback, with caching disabled. The report gives median and p95 for both timings. Page startup and idle memory are measured separately below.

## Results with view-specific bundles

51 pairs per asset at `458f339e` on Debian 13.8 x64 (Intel Core i5-6500T), Node 24.20.0, Chromium 159.0.8154.6, and WebKit 27.2. Values are pre-migration → current. Times are in milliseconds as median / p95.

| Asset | Raw bytes | Gzip bytes | V8 compile | Chromium load | WebKit load |
| --- | ---: | ---: | ---: | ---: | ---: |
| Admin dashboard | 144,029 → 23,352 | 37,848 → 9,970 | 2.966 / 3.353 → 0.771 / 0.901 | 2.9 / 4.5 → 2.2 / 5.1 | 3 / 5 → 2 / 3 |
| Admin render | 70,165 → 51,361 | 14,526 → 16,762 | 1.553 / 1.835 → 1.729 / 1.995 | 2.2 / 3.0 → 2.1 / 2.7 | 3 / 6 → 3 / 5 |
| App render | 79,452 → 49,882 | 19,944 → 18,511 | 1.717 / 1.936 → 1.761 / 1.984 | 2.4 / 5.3 → 2.3 / 3.6 | 2 / 3 → 2 / 3 |
| Login | 7,320 → 5,161 | 2,390 → 2,140 | 0.314 / 0.367 → 0.187 / 0.257 | 2.0 / 5.5 → 2.0 / 3.8 | 1 / 2 → 1 / 2 |
| Site | 9,952 → 6,550 | 3,423 → 2,764 | 0.362 / 0.465 → 0.247 / 0.337 | 2.2 / 3.3 → 2.2 / 3.7 | 1 / 2 → 1 / 2 |
| Client Setup | 6,802 → 4,100 | 2,018 → 1,867 | 0.257 / 0.306 → 0.165 / 0.211 | 1.8 / 2.2 → 1.8 / 2.3 | 1 / 2 → 1 / 2 |
| Server Setup | 29,100 → 15,780 | 7,368 → 5,785 | 0.940 / 1.438 → 0.483 / 0.630 | 1.8 / 4.0 → 1.9 / 2.9 | 2 / 2 → 1 / 2 |

Compared with the first migrated measurements, Admin dashboard fell from 42,479 to 9,970 gzip bytes, App render fell from 24,595 to 18,511, and Admin render fell from 28,790 to 16,762. Admin render receives 15 messages and is 2,236 gzip bytes (15%) above its pre-migration baseline. Its raw size is 27% below that baseline. The other six scripts are smaller in both encodings.

The Japanese Admin view bundles range from 9,970 to 16,194 gzip bytes, and the App view bundles range from 3,383 to 18,511. The compatibility URLs without `page` still serve controllers capable of running every view in their area. Their Japanese responses are 40,431 gzip bytes for Admin and 21,940 for App. Pages request their specific view, and the server resolves English fallback before sending that view's messages with its external script.

## Page startup and steady-state memory

After the workspace build above, run this on Linux with access to `/proc/<pid>/smaps_rollup` for browser processes and the same installed Playwright engines.

```sh
node deploy/ci/measure-browser-pages.mjs
```

The script emits JSON with revision and browser versions, paired samples, and median/p95 for each measurement. It runs 15 pairs per page and engine by default, discards two warm-up pairs, and alternates order. Each navigation uses a fresh headless browser and context at 1200 × 800 with the Japanese locale. Use `--browser=chromium` or `--browser=webkit` to run one engine, or `--samples=30` for more pairs. Run on an idle host with browser workloads serialized.

The candidate uses the built checkout. The baseline uses the three pinned revisions above, extracting their page servers, templates and assets into temporary directories. The historical TypeScript sources use their compiler options with the current compiler and workspace dependencies. Admin and App use the real Hono frontend and identical local API responses. Both setup pages use their loopback servers, real one-time bootstrap exchanges, and fixture actions. The Admin render fixture exposes the historical template because the pinned Web revision redirected that page to App while still serving its controller. Both versions generate the Admin render HTML during the measured GET.

- **First paint** and **first contentful paint (FCP)** come from the browser's Paint Timing entries. WebKit 27.2 exposes FCP in this run.
- **Controller ready** is navigation to the first DOM update showing the loaded dashboard, render target, diagnostic, or settings form. On App render, both the fixture project option and the fixture recent-job row must be present. This tracks initialization even when the browser paints the shell early.
- **Idle memory** is the median of three process-tree PSS snapshots 100 ms apart, starting one second after load, fonts and controller initialization settle. PSS apportions shared resident pages and includes the browser and its renderer, network and graphics processes. Compare the revisions within each engine. This is an idle snapshot of one page with fixture data. Network latency, production API work, sustained interactions and peak memory are outside this run.
- **Sample validation** rejects page exceptions, HTTP error responses, and failed document, script, stylesheet, font, and API requests. Network errors identify the failed resource by type and path.

In the harness checks, a 900 ms hold on recent jobs moved App readiness by 861–919 ms across the two revisions and engines. The project response had already finished when the jobs response arrived. Aborting the App stylesheet or a requested font rejected the sample and identified the asset in both engines.

### Results at `458f339e`

The corrected harness ran 15 pairs per row on Debian 13.8 x64 (Intel Core i5-6500T), Node 24.20.0, Playwright 1.65.1, Chromium 159.0.8154.6 and WebKit 27.2. Values are pre-migration → current, with median / p95 in each cell. With 15 pairs, the nearest-rank p95 is the maximum observed value.

| Engine | Page | First paint (ms) | FCP (ms) | Controller ready (ms) | Idle PSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| Chromium | Admin dashboard | 124 / 144 → 124 / 144 | 124 / 144 → 124 / 144 | 152.2 / 178.3 → 151.0 / 179.2 | 195.33 / 196.16 → 194.97 / 195.63 |
| Chromium | Admin render | 140 / 168 → 144 / 172 | 140 / 168 → 144 / 172 | 146.8 / 176.1 → 149.4 / 183.9 | 195.01 / 200.70 → 201.28 / 206.36 |
| Chromium | App render | 132 / 160 → 140 / 148 | 132 / 160 → 140 / 148 | 161.7 / 189.1 → 169.0 / 192.2 | 198.60 / 203.36 → 204.74 / 210.73 |
| Chromium | Client Setup | 96 / 124 → 96 / 112 | 96 / 124 → 96 / 112 | 89.6 / 115.3 → 88.4 / 103.7 | 187.08 / 188.34 → 187.30 / 187.65 |
| Chromium | Server Setup | 52 / 60 → 52 / 80 | 52 / 60 → 52 / 80 | 59.7 / 71.8 → 59.6 / 96.0 | 186.88 / 187.47 → 186.54 / 187.61 |
| WebKit | Admin dashboard | — | 562 / 660 → 560 / 640 | 651 / 806 → 649 / 716 | 358.58 / 361.11 → 360.18 / 360.65 |
| WebKit | Admin render | — | 615 / 745 → 624 / 712 | 693 / 743 → 705 / 782 | 359.07 / 361.75 → 362.59 / 363.83 |
| WebKit | App render | — | 606 / 751 → 606 / 715 | 654 / 718 → 649 / 724 | 362.74 / 367.87 → 366.82 / 369.42 |
| WebKit | Client Setup | — | 232 / 254 → 229 / 277 | 276 / 305 → 272 / 311 | 344.68 / 345.45 → 344.68 / 345.12 |
| WebKit | Server Setup | — | 47 / 56 → 47 / 58 | 75 / 88 → 75 / 88 | 296.26 / 296.75 → 295.87 / 296.23 |

Admin render had the largest median increases. In WebKit, FCP rose by 9 ms (1.5%) and controller readiness by 12 ms (1.7%). In Chromium, idle PSS rose by 6.27 MiB (3.2%) and FCP by 4 ms. App render's median readiness with both requests included moved from 161.7 to 169.0 ms in Chromium and from 654 to 649 ms in WebKit. The two revisions had comparable page startup and idle memory in these scenarios.

## Browser coverage

At `458f339e`, CI passed 258 Chromium tests and 239 WebKit touch tests, with the existing 19 WebKit skips. [Chromium job](https://github.com/n624-dev/latex-renderer/actions/runs/46344600263/job/141603858451) · [WebKit job](https://github.com/n624-dev/latex-renderer/actions/runs/46344600263/job/141603858152)

The `webkit-touch` job on `main` at `3933d44e` passed 235 tests with 19 skipped. All 32 Server Setup and all four Client Setup tests passed. The same run passed the public App Job and Admin render recovery suites that had failed at the time of the closure audit. Chromium passed all 254 browser tests, including the localization and editor composition tests skipped in WebKit. [WebKit job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288247) · [Chromium job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288315)

For this slice, the Client Setup test uses the real loopback HTTP adapter and supplies fixture actions. It exercises the built script under the setup CSP, completes the one-time fragment exchange, sends an authenticated CSRF-protected request, and renders the sample diagnostic as text. At 390 px the touch-enabled job taps the sample control. The Server Setup test already uses its real loopback adapter with fixture host operations.

All 36 setup browser tests passed locally in both WebKit 27.2 and Chromium 159 with touch enabled. The release browser validation workflow uses the same suite for the selected release tag.

The view-specific asset tests exercise all 18 locales, English fallback, and the same-origin script policy. The follow-up passed all 254 Chromium tests and all 235 enabled WebKit touch tests, with the existing 19 WebKit skips. Run the full browser suites after building the workspace packages.

```sh
TEST_BROWSER=chromium pnpm test:browser:built --maxWorkers=2
TEST_BROWSER=webkit TEST_BROWSER_TOUCH=1 pnpm test:browser:built --maxWorkers=2
```
