# Browser bundle migration measurements

This comparison covers the seven scripts migrated under issue #385. The Admin, Admin render, App, login, and site baseline is `161cc540`. The Client Setup baseline is `9757bb14`, and the Server Setup baseline is `4e8b5a3f`. Each revision immediately precedes its migration. The comparison includes subsequent UI and localization changes on `main`, so the deltas describe the shipped payloads at those revisions. [Issue #385](https://github.com/n624-dev/latex-renderer/issues/385)

## Reproduce

Use a checkout with the three baseline commits and the current lockfile dependencies. Point `PLAYWRIGHT_BROWSERS_PATH` at the available Chromium and WebKit executables. From the repository root, rebuild the workspace packages before measuring.

```sh
mkdir -p .tmp
export TMPDIR="$PWD/.tmp"
pnpm --workspace-concurrency=2 --filter '!@latex-renderer/public-web' --filter '!@latex-renderer/gateway-worker' -r build
node --experimental-vm-modules deploy/ci/measure-browser-bundles.mjs
```

The script writes JSON to stdout and removes its temporary files. `--browser=chromium` and `--browser=webkit` select a single engine. `--samples=101` overrides the default of 51 measured pairs per asset. The script discards five warm-up pairs and alternates the order of the two versions.

- **Size** counts UTF-8 bytes in the complete JavaScript response and its gzip equivalent. For Admin, Admin render, and App this includes the Japanese catalog carried in the response. The old Web responses are reconstructed by emitting their historical server-side TypeScript generators with the historical compiler options and the installed compiler. The current responses come from the built Hono routes. The Setup comparison uses the old standalone JS and the new built assets used by the loopback servers.
- **Compile** is elapsed V8 time to construct a fresh script or module using the grammar of the original page. This includes parsing and any eager compilation. Module linking, execution, and compilation deferred until execution are outside this measurement.
- **Load** measures browser `fetch` through receipt of the complete uncompressed response over loopback, with caching disabled. First paint, controller initialization, API latency, steady-state memory, and production network conditions are outside this measurement. The report gives median and p95 for both timings.

## Results on `3933d44e`

One run with 51 pairs per asset on Debian 13 x64 (Intel Core i5-6500T), Node 24.20.0, Chromium 159.0.8154.6, and WebKit 27.2. Values are pre-migration → current. Times are in milliseconds as median / p95.

| Asset | Raw bytes | Gzip bytes | V8 compile | Chromium load | WebKit load |
| --- | ---: | ---: | ---: | ---: | ---: |
| Admin | 144,029 → 134,303 | 37,848 → 42,479 | 2.947 / 3.264 → 3.035 / 3.252 | 2.2 / 2.6 → 2.2 / 2.6 | 3 / 4 → 3 / 4 |
| Admin render | 70,165 → 87,577 | 14,526 → 28,790 | 1.518 / 1.713 → 2.263 / 2.545 | 1.9 / 2.3 → 2.0 / 3.0 | 2 / 3 → 2 / 3 |
| App | 79,452 → 69,087 | 19,944 → 24,595 | 1.638 / 1.902 → 2.168 / 2.702 | 1.8 / 2.2 → 1.8 / 2.3 | 2 / 3 → 2 / 2 |
| Login | 7,320 → 5,161 | 2,390 → 2,140 | 0.277 / 0.389 → 0.178 / 0.238 | 1.5 / 1.8 → 1.5 / 2.0 | 1 / 2 → 1 / 2 |
| Site | 9,952 → 6,550 | 3,423 → 2,764 | 0.314 / 0.357 → 0.219 / 0.269 | 1.6 / 1.8 → 1.5 / 1.9 | 1 / 2 → 1 / 2 |
| Client Setup | 6,802 → 4,100 | 2,018 → 1,867 | 0.225 / 0.314 → 0.148 / 0.189 | 1.5 / 1.7 → 1.5 / 1.8 | 1 / 2 → 1 / 2 |
| Server Setup | 29,100 → 15,780 | 7,368 → 5,785 | 0.779 / 1.146 → 0.438 / 0.529 | 1.6 / 1.8 → 1.6 / 1.8 | 2 / 2 → 1 / 2 |

Client Setup and Server Setup shrank by 40% and 46% in raw bytes and 7% and 21% in gzip bytes. Admin render grew by 25% raw and 98% gzip. The current Admin render response includes the full 618-message Japanese Admin catalog, 37,148 raw bytes out of 87,577. Admin and App gzip sizes also grew by 12% and 23%. Admin render and App median V8 compile increased by 0.745 ms and 0.530 ms. Median loopback fetch times changed by at most 0.1 ms in Chromium and one 1 ms timer increment in WebKit. The size results leave #385's performance and asset-size acceptance item open.

## WebKit coverage

The `webkit-touch` job on `main` at `3933d44e` passed 235 tests with 19 skipped. All 32 Server Setup and all four Client Setup tests passed. The same run passed the public App Job and Admin render recovery suites that had failed at the time of the closure audit. Chromium passed all 254 browser tests, including the localization and editor composition tests skipped in WebKit. [WebKit job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288247) · [Chromium job](https://github.com/n624-dev/latex-renderer/actions/runs/46315805402/job/141512288315)

For this slice, the Client Setup test uses the real loopback HTTP adapter and supplies fixture actions. It exercises the built script under the setup CSP, completes the one-time fragment exchange, sends an authenticated CSRF-protected request, and renders the sample diagnostic as text. At 390 px the touch-enabled job taps the sample control. The Server Setup test already uses its real loopback adapter with fixture host operations.

All 36 setup browser tests passed locally in both WebKit 27.2 and Chromium 159 with touch enabled. The release browser validation workflow uses the same suite for the selected release tag.

```sh
TEST_BROWSER=webkit TEST_BROWSER_TOUCH=1 pnpm test:browser:built --maxWorkers=2 \
  tests/browser/client-setup-information.browser.ts tests/browser/server-setup.browser.ts
```
