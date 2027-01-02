import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJobs } from "../apps/admin-web/src/browser/admin/jobs.js";
import { createTex } from "../apps/admin-web/src/browser/admin/tex.js";
import { adminView, documentWith } from "./helpers/admin-view.js";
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

vi.mock(
  "../apps/admin-web/src/browser/admin/management-refresh.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../apps/admin-web/src/browser/admin/management-refresh.js")
    >()),
    managementRefresh: () => ({ watch: vi.fn() }),
  }),
);

afterEach(() => vi.unstubAllGlobals());

/** Renders the TeX page as an owner and returns its HTML. */
async function texPage(current: object | null): Promise<string> {
  vi.stubGlobal(
    "document",
    documentWith(() => ({ value: "latest", closest: () => ({}) })),
  );
  const view = adminView((path) =>
    Promise.resolve(
      path.endsWith("/state")
        ? { desired: {}, current, previous: null }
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
                ...[
                  "Chinese/Japanese/Korean (base)",
                  "Cyrillic",
                  "Czech/Slovak",
                  "Other European languages",
                  "Other languages",
                ].map((description, i) => ({
                  id:
                    "collection-lang" +
                    String(
                      ["cjk", "cyrillic", "czechslovak", "european", "other"][
                        i
                      ],
                    ),
                  description,
                  recommended: false,
                })),
              ],
              effectiveCountry: "JP",
            },
    ),
  );
  const history = documentWith((selector) => (selector === "div" ? {} : null));
  Object.assign(
    view.out,
    documentWith((selector) => (selector === "#tex-history" ? history : null)),
  );
  await createTex(view).texEnvironment();
  return view.out.innerHTML;
}

describe("concise public UI", () => {
  it("keeps TeX controls and the construction warning visible with maintenance actions", async () => {
    const html = await texPage(null);
    expect(html).not.toContain('class="eyebrow"');
    expect(html).not.toContain("Image Manager");
    expect(html).toMatch(/<option value="weekly"\s*>週次版<\/option>/);
    for (const id of [
      "tex-history",
      "tex-refresh",
      "tex-rollback",
      "tex-revalidate",
      "tex-cleanup",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("<summary>言語の表示設定 (日本)</summary>");
    expect(html).toContain('<button id="tex-country">国を選ぶ</button>');
    expect(html).not.toContain("言語の識別子");
    expect(html).not.toContain("<code>collection-langjapanese</code>");
    expect(html).toContain(
      'name="tex-language" value="collection-langjapanese"',
    );
    expect(html).toContain('id="tex-rebuild-missing" type="checkbox" checked');
    expect(html.match(/CPUとディスク容量/g)).toHaveLength(1);
  });

  it("names TeX language groups in the page language", async () => {
    const html = await texPage(null);
    const others = html.slice(html.indexOf('id="tex-other-languages"'));
    expect(
      [...others.matchAll(/data-language-row[\s\S]*?<span>([^<]+)</g)].map(
        (match) => match[1],
      ),
    ).toEqual([
      "中国語、日本語、韓国語（共通）",
      "キリル文字の言語",
      "チェコ語とスロバキア語",
      "その他のヨーロッパの言語",
      "その他の言語",
    ]);
  });

  it("pairs selection with a guarded bulk action in the job list", async () => {
    vi.stubGlobal("location", { search: "" });
    vi.stubGlobal(
      "document",
      documentWith(() => ({ onsubmit: null })),
    );
    const view = adminView(() =>
      Promise.resolve({
        items: [
          {
            id: "job_test",
            status: "queued",
            created_at: "2026-01-01T00:00:00Z",
            entrypoint: "test.tex",
          },
        ],
      }),
    );
    await createJobs(view).jobs();
    expect(view.out.innerHTML).toContain('data-select="job_test"');
    expect(view.out.innerHTML).toContain('id="delete-selected" hidden');
  });

  it("retains Runtime fingerprints and dependent languages inside optional details", async () => {
    const page = await texPage({
      languages: ["collection-langjapanese"],
      effectiveLanguageCollections: [
        "collection-langjapanese",
        "collection-langcjk",
      ],
      snapshotDate: "2026-10-17",
      baseDigest: "sha256:example",
    });
    const html = page;
    expect(html).toContain("<h2>現在の環境</h2>");
    expect(html).toContain("2026-10-17");
    expect(html).toContain("collection-langjapanese");
    expect(html.indexOf("sha256:example")).toBeGreaterThan(
      html.indexOf("<details"),
    );
    expect(html.indexOf("collection-langcjk")).toBeGreaterThan(
      html.indexOf("<details"),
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
    expect(html).toMatch(
      /class="brand" href="\/ja\/"><img [^>]+>LaTeX Renderer/,
    );
    expect(html).toContain('href="/ja/docs/cli/">コマンドライン</a>');
    expect(html.match(/<dt>/g)).toHaveLength(5);
    expect(html).toContain(">AI連携</a>");
    expect(html).toContain(
      '<dt><a href="https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory">Claude</a></dt>',
    );
  });

  it("retains latest and exact-version downloads while moving detailed instructions to docs", () => {
    const html = downloadsPage(
      "1.2.3",
      "client-1.2.3.zip",
      "extension-1.2.3.mcpb",
    );
    for (const path of [
      "client/install.mjs",
      "client/uninstall.mjs",
      "client/manifest.json",
      "mcpb/mcpb.json",
      "client/latest.zip",
      "client/client-1.2.3.zip",
      "mcpb/latest.mcpb",
      "mcpb/extension-1.2.3.mcpb",
    ]) {
      expect(html).toContain(`href="/downloads/${path}"`);
    }
    expect(html).toContain("クライアント 1.2.3");
    expect(html).toContain(
      'href="/ja/docs/client/#debian-ubuntu-の-apt-パッケージ">DebianまたはUbuntu</a></td><td role="cell" class="sub">APT</td><td role="cell" class="sub">Node.js 同梱',
    );
    expect(html).toContain('href="/ja/docs/client/#linux-macos"');
    expect(html).toContain(
      'Homebrew</td><td role="cell" class="sub">Node.js は自動で入ります</td>',
    );
    expect(html).toContain('href="/ja/docs/windows/"');
    expect(html).not.toContain('class="eyebrow"');
    expect(html).not.toContain("DPAPI");
    expect(downloadsPage("", "client.zip")).not.toContain('class="meta"');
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
    expect(html).toContain("変換を利用できない可能性があります");
    expect(html).toMatch(
      /レンダリング処理<\/td><td [^>]+><span class="state" data-icon="warning"><span>停止または確認不可/,
    );
    expect(html).toContain('datetime="2026-10-19T00:00:00.000Z"');
    expect(html).toContain('href="/ja/docs/troubleshooting/"');
    expect(html).not.toContain("APIキーを確認");
    expect(html).not.toContain('class="eyebrow"');
  });

  // ICU may separate AM/PM with a narrow no-break space.
  const plain = (text: string | undefined) => text?.replace(/\s/g, " ");

  it.each([
    ["ja", "2026/10/19 00:00"],
    ["en", "10/19/2026, 12:00 AM"],
    ["de", "19.10.2026, 00:00"],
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
      expect(html.match(/data-server-zone>[^<]*UTC<\/p>/g)).toHaveLength(1);
    },
  );

  it.each([
    ["ja", "Asia/Tokyo", "2026/10/19 09:00"],
    ["en", "America/New_York", "10/18/2026, 08:00 PM ②"],
    ["de", "Europe/Berlin", "19.10.2026, 02:00 ②"],
  ] as const)(
    "formats a %s status time in the reader's zone %s with the page key",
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
        textContent: "10/19/2026, 12:00 AM",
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
      "10/18/2026, 08:00 PM ②",
    );
    expect(times[1]?.textContent).toBe("server text");
    // An unsupported zone keeps the server's UTC text as well.
    localizeStatusTimes(
      { querySelectorAll: () => times.slice(0, 1) },
      "en",
      "Not/AZone",
    );
    expect(plain(times[0]?.textContent ?? undefined)).toBe(
      "10/18/2026, 08:00 PM ②",
    );
    // The public page script applies it to the document on load.
    expect(readFileSync("apps/admin-web/src/browser/site.ts", "utf8")).toMatch(
      /DOMContentLoaded[\s\S]*localizeStatusTimes\(/,
    );
  });

  it("gives hidden setup controls precedence over grid and checkbox label layouts", () => {
    expect(setupStyle).toMatch(/\[hidden\]\s*\{\s*display:\s*none !important;/);
    expect(setupStyle).toMatch(/label\s*\{\s*display:\s*grid;/);
  });
});
