import { readFileSync } from "node:fs";
import { japaneseAdminMessage } from "./helpers/admin-message.js";
import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { texViewSource as part6 } from "./helpers/admin-ui-source.js";
import { jobViewSource as part5 } from "./helpers/admin-ui-source.js";
import { escapeHtml } from "../apps/admin-web/src/templates-shared.js";
import {
  homePage,
  downloadsPage,
  statusPage,
} from "../apps/admin-web/src/templates-pages.js";
import {
  formatStatusTime,
  localizeStatusTimes,
} from "../apps/admin-web/src/status-time.js";
import { setupStyle } from "../deploy/scripts/server-setup-assets.mjs";

describe("concise public UI", () => {
  it("keeps TeX controls and one construction warning while folding maintenance details", async () => {
    const out = { innerHTML: "" };
    const savePolicy = { disabled: true };
    const policyForm = {
      querySelector: (selector: string) =>
        selector === "button" ? savePolicy : null,
    };
    await new Promise<void>((resolve, reject) => {
      runInNewContext(`${part6}\ntexEnvironment().then(done, fail)`, {
        adminAction: (handler: unknown) => handler,
        beginManagerWatch: () => new AbortController().signal,
        me: { role: "owner" },
        adminMessage: japaneseAdminMessage,
        bytes: String,
        err: {},
        request: (path: string) =>
          Promise.resolve(
            path.endsWith("/state")
              ? { desired: {}, current: null, previous: null }
              : path.endsWith("/images")
                ? {
                    repository: "registry.example/texlive",
                    daily: ["2026-10-17"],
                    weekly: [],
                  }
                : {
                    items: [
                      {
                        id: "collection-langjapanese",
                        description: "日本語",
                        recommended: true,
                      },
                    ],
                    effectiveCountry: "JP",
                  },
          ),
        out,
        esc: escapeHtml,
        section: (title: string, body: string) =>
          `<section><h2>${title}</h2>${body}</section>`,
        document: {
          documentElement: { lang: "ja" },
          querySelector: (selector: string) =>
            selector === "#tex-update-policy-form"
              ? policyForm
              : { value: "latest", disabled: false, checked: false },
        },
        done: resolve,
        fail: reject,
      });
    });
    expect(out.innerHTML).not.toContain('class="eyebrow"');
    expect(out.innerHTML).not.toContain("Image Manager");
    expect(out.innerHTML).toMatch(/<option value="weekly"\s*>週次版<\/option>/);
    const maintenance = out.innerHTML.match(
      /<details>\s*<summary>保守操作<\/summary>[\s\S]*?<\/details>/,
    )?.[0];
    expect(maintenance).toBeDefined();
    for (const id of [
      "tex-refresh",
      "tex-rollback",
      "tex-revalidate",
      "tex-cleanup",
    ]) {
      expect(maintenance).toContain(`id="${id}"`);
    }
    expect(out.innerHTML).toContain(
      "<details><summary>言語の表示設定</summary>",
    );
    expect(out.innerHTML).toContain("<summary>言語の識別子</summary>");
    expect(out.innerHTML).toContain(
      'name="tex-language" value="collection-langjapanese"',
    );
    expect(out.innerHTML).toContain(
      'id="tex-rebuild-missing" type="checkbox" checked',
    );
    expect(out.innerHTML.match(/CPU・ディスク容量/g)).toHaveLength(1);
  });

  it("does not enable non-functional selection controls in the current job list", async () => {
    const selectionFlags: boolean[] = [];
    await new Promise<void>((resolve, reject) => {
      runInNewContext(`${part5}\njobs().then(done, fail)`, {
        adminMessage: japaneseAdminMessage,
        location: { search: "" },
        URLSearchParams,
        request: () => Promise.resolve({ items: [] }),
        out: { innerHTML: "" },
        section: (_title: string, body: string) => body,
        table: (
          _items: unknown,
          _columns: unknown,
          _actions: unknown,
          select = false,
        ) => {
          selectionFlags.push(select);
          return "";
        },
        nextPage: () => "",
        esc: escapeHtml,
        document: {
          documentElement: { lang: "ja" },
          querySelector: () => ({ onsubmit: null }),
        },
        bindAction: () => {},
        done: resolve,
        fail: reject,
      });
    });
    expect(selectionFlags).toEqual([false]);
  });

  it("retains Runtime fingerprints and dependent languages inside optional details", () => {
    const html: unknown = runInNewContext(
      `${part6}\ntexRuntimeCard(runtime, '現在の環境')`,
      {
        adminMessage: japaneseAdminMessage,
        bytes: String,
        err: {},
        runtime: {
          languages: ["collection-langjapanese"],
          effectiveLanguageCollections: [
            "collection-langjapanese",
            "collection-langcjk",
          ],
          snapshotDate: "2026-10-17",
          baseDigest: "sha256:example",
        },
        esc: escapeHtml,
      },
    );
    expect(typeof html).toBe("string");
    if (typeof html !== "string") throw new Error("Expected Runtime card");
    expect(html).toContain("2026-10-17");
    expect(html).toContain("collection-langjapanese");
    expect(html.indexOf("sha256:example")).toBeGreaterThan(
      html.indexOf("<details>"),
    );
    expect(html.indexOf("collection-langcjk")).toBeGreaterThan(
      html.indexOf("<details>"),
    );
  });

  it("keeps the account requirement and entry points without decorative headings", () => {
    const html = homePage();
    expect(html).not.toContain('class="eyebrow"');
    expect(html).toContain("管理者が用意したアカウント");
    for (const path of [
      "/app/",
      "/ja/downloads/",
      "/ja/docs/",
      "/ja/docs/web/",
      "/ja/docs/mcp/",
      "/ja/docs/api/",
    ]) {
      expect(html).toContain(`href="${path}"`);
    }
    expect(html).toContain('href="/ja/">LaTeX Renderer');
  });

  it("retains latest and exact-version downloads while moving detailed instructions to docs", () => {
    const html = downloadsPage(
      "1.2.3",
      "client-1.2.3.zip",
      "extension-1.2.3.mcpb",
    );
    for (const path of [
      "client/install.mjs",
      "client/latest.zip",
      "client/client-1.2.3.zip",
      "mcpb/latest.mcpb",
      "mcpb/extension-1.2.3.mcpb",
    ]) {
      expect(html).toContain(`href="/downloads/${path}"`);
    }
    expect(html).toContain("クライアント 1.2.3");
    expect(html).toContain(
      'href="/ja/docs/client/#debian-ubuntu-の-apt-パッケージ">Debian・Ubuntu に APT でインストール</a> （Node.js 同梱）',
    );
    expect(html).toContain('href="/ja/docs/client/#linux-macos"');
    expect(html).toContain('href="/ja/docs/windows/"');
    expect(html).not.toContain('class="eyebrow"');
    expect(html).not.toContain("DPAPI");
    expect(downloadsPage("1.2.3", "client.zip")).not.toContain(
      "/downloads/mcpb/",
    );
  });

  it("keeps availability and check time without prescribing API keys to Web users", () => {
    const html = statusPage({
      api: true,
      rendering: false,
      downloads: true,
      checkedAt: "2026-10-19T00:00:00.000Z",
    });
    expect(html).toContain("レンダリング処理：停止または確認不可");
    expect(html).toContain('datetime="2026-10-19T00:00:00.000Z"');
    expect(html).toContain('href="/ja/docs/troubleshooting/"');
    expect(html).not.toContain("APIキーを確認");
    expect(html).not.toContain('class="eyebrow"');
  });

  // ICU may separate AM/PM with a narrow no-break space.
  const plain = (text: string | undefined) => text?.replace(/\s/g, " ");

  it.each([
    ["ja", "2026/10/19 0:00:00 UTC"],
    ["en", "10/19/2026, 12:00:00 AM UTC"],
    ["de", "19.10.2026, 0:00:00 UTC"],
  ] as const)(
    "labels the %s status check time as UTC instead of an unlabelled Japan time",
    (locale, expected) => {
      const html = statusPage(
        {
          api: true,
          rendering: true,
          downloads: true,
          checkedAt: "2026-10-19T00:00:00.000Z",
        },
        locale,
      );
      const time =
        /<time datetime="2026-10-19T00:00:00.000Z" data-local-time>([^<]*)<\/time>/.exec(
          html,
        )?.[1];
      expect(plain(time)).toBe(expected);
    },
  );

  it.each([
    ["ja", "Asia/Tokyo", "2026/10/19 9:00:00 JST"],
    ["en", "America/New_York", "10/18/2026, 8:00:00 PM EDT"],
    ["de", "Europe/Berlin", "19.10.2026, 2:00:00 MESZ"],
  ] as const)(
    "formats a %s status time in the reader's zone %s with its label",
    (locale, zone, expected) => {
      expect(
        plain(formatStatusTime("2026-10-19T00:00:00.000Z", locale, zone)),
      ).toBe(expected);
    },
  );

  it("leaves unreadable values and unsupported zones unformatted", () => {
    expect(formatStatusTime("not a time", "en")).toBeUndefined();
    expect(
      formatStatusTime("2026-10-19T00:00:00.000Z", "en", "Not/AZone"),
    ).toBeUndefined();
    const html = statusPage(
      { api: true, rendering: true, downloads: true, checkedAt: "unknown" },
      "en",
    );
    expect(html).toContain(
      '<time datetime="unknown" data-local-time>unknown</time>',
    );
  });

  it("shows server-rendered status times in the reader's zone and keeps the server text when formatting fails", () => {
    const times = [
      {
        dateTime: "2026-10-19T00:00:00.000Z",
        textContent: "10/19/2026, 12:00:00 AM UTC",
      },
      { dateTime: "not a time", textContent: "server text" },
    ];
    const selectors: string[] = [];
    const root = {
      querySelectorAll: (selector: string) => {
        selectors.push(selector);
        return times;
      },
    };
    localizeStatusTimes(root, "en", "America/New_York");
    expect(selectors).toEqual(["time[data-local-time][datetime]"]);
    expect(plain(times[0]?.textContent ?? undefined)).toBe(
      "10/18/2026, 8:00:00 PM EDT",
    );
    expect(times[1]?.textContent).toBe("server text");
    // An unsupported zone keeps the server's UTC text as well.
    localizeStatusTimes(
      { querySelectorAll: () => times.slice(0, 1) },
      "en",
      "Not/AZone",
    );
    expect(plain(times[0]?.textContent ?? undefined)).toBe(
      "10/18/2026, 8:00:00 PM EDT",
    );
    // The public page script applies it to the document on load.
    expect(readFileSync("apps/admin-web/src/browser/site.ts", "utf8")).toMatch(
      /DOMContentLoaded[\s\S]*localizeStatusTimes\(/,
    );
  });

  it("gives hidden setup controls precedence over grid and checkbox label layouts", () => {
    expect(setupStyle).toContain("[hidden] { display:none !important; }");
    expect(setupStyle).toContain("label { display:grid;");
  });
});
