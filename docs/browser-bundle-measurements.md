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
- **Load** measures browser `fetch` through receipt of the complete uncompressed response over loopback, with caching disabled. First paint, controller initialization, API latency, steady-state memory, and production network conditions are outside this measurement. The report gives median and p95 for both timings.

## Results with view-specific bundles

One run with 51 pairs per asset in the follow-up worktree based on `1f91055b`, on Debian 13 x64 (Intel Core i5-6500T), Node 24.20.0, Chromium 159.0.8154.6, and WebKit 27.2. Values are pre-migration → current. Times are in milliseconds as median / p95.

| Asset | Raw bytes | Gzip bytes | V8 compile | Chromium load | WebKit load |
| --- | ---: | ---: | ---: | ---: | ---: |
| Admin dashboard | 144,029 → 22,944 | 37,848 → 9,754 | 2.969 / 3.528 → 0.757 / 0.841 | 4.2 / 6.6 → 3.4 / 5.6 | 6 / 14 → 3 / 6 |
| Admin render | 70,165 → 50,946 | 14,526 → 16,581 | 1.561 / 1.787 → 1.722 / 2.020 | 3.7 / 6.0 → 3.4 / 6.7 | 4 / 9 → 3 / 8 |
| App render | 79,452 → 48,734 | 19,944 → 18,198 | 1.736 / 2.485 → 1.768 / 3.511 | 3.6 / 7.1 → 3.4 / 5.4 | 4 / 7 → 3 / 5 |
| Login | 7,320 → 5,161 | 2,390 → 2,140 | 0.306 / 0.371 → 0.195 / 0.232 | 3.4 / 5.3 → 3.3 / 8.7 | 3 / 6 → 3 / 8 |
| Site | 9,952 → 6,550 | 3,423 → 2,764 | 0.360 / 0.382 → 0.247 / 0.289 | 2.9 / 4.5 → 2.9 / 5.1 | 3 / 5 → 3 / 5 |
| Client Setup | 6,802 → 4,100 | 2,018 → 1,867 | 0.256 / 0.280 → 0.165 / 0.184 | 2.8 / 5.1 → 2.7 / 4.9 | 3 / 4 → 3 / 5 |
| Server Setup | 29,100 → 15,780 | 7,368 → 5,785 | 1.038 / 1.684 → 0.503 / 0.782 | 3.9 / 10.7 → 4.7 / 18.3 | 4 / 9 → 3 / 5 |

Compared with the first migrated measurements, Admin dashboard fell from 42,479 to 9,754 gzip bytes, App render fell from 24,595 to 18,198, and Admin render fell from 28,790 to 16,581. Admin render now receives 15 messages and is still 2,055 gzip bytes (14%) above its pre-migration baseline. Its raw size is 27% below that baseline. Admin dashboard and App render are both below their pre-migration gzip sizes.

The Japanese Admin view bundles range from 9,754 to 15,975 gzip bytes, and the App view bundles range from 3,238 to 18,198. The compatibility URLs without `page` still serve controllers capable of running every view in their area. Their Japanese responses are 40,218 gzip bytes for Admin and 21,437 for App. Pages request their specific view, and the server resolves English fallback before sending that view's messages with its external script.

## Browser coverage

The `webkit-touch` job on `main` at `3933d44e` passed 235 tests with 19 skipped. All 32 Server Setup and all four Client Setup tests passed. The same run passed the public App Job and Admin render recovery suites that had failed at the time of the closure audit. Chromium passed all 254 browser tests, including the localization and editor composition tests skipped in WebKit. [WebKit job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288247) · [Chromium job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288315)

For this slice, the Client Setup test uses the real loopback HTTP adapter and supplies fixture actions. It exercises the built script under the setup CSP, completes the one-time fragment exchange, sends an authenticated CSRF-protected request, and renders the sample diagnostic as text. At 390 px the touch-enabled job taps the sample control. The Server Setup test already uses its real loopback adapter with fixture host operations.

All 36 setup browser tests passed locally in both WebKit 27.2 and Chromium 159 with touch enabled. The release browser validation workflow uses the same suite for the selected release tag.

The view-specific asset tests exercise all 18 locales, English fallback, and the same-origin script policy. The follow-up passed all 254 Chromium tests and all 235 enabled WebKit touch tests, with the existing 19 WebKit skips. Run the full browser suites after building the workspace packages.

```sh
TEST_BROWSER=chromium pnpm test:browser:built --maxWorkers=2
TEST_BROWSER=webkit TEST_BROWSER_TOUCH=1 pnpm test:browser:built --maxWorkers=2
```
