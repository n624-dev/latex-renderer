import { afterEach, describe, expect, it, vi } from "vitest";
import { installApp } from "../apps/admin-web/src/browser/app.js";
import { resourceWaitLabel } from "../apps/admin-web/src/browser/render/job-status.js";
import { issueHtml } from "../apps/admin-web/src/browser/app/job-diagnostics.js";
import { jobStatusLabel } from "../apps/admin-web/src/browser/app/job-labels.js";
vi.mock("../apps/admin-web/src/browser/app/job-list.js", () => ({
  loadJobs: async () => {},
}));
import { pageCountHtml } from "../apps/admin-web/src/browser/app/html.js";
import { setAppMessages } from "../apps/admin-web/src/browser/app/messages.js";
import { previewForPage } from "../apps/admin-web/src/browser/app/job-result.js";
import { appBrowserConfig } from "../apps/admin-web/src/assets/localized-app-script.js";

const config = appBrowserConfig("ja");
afterEach(() => vi.unstubAllGlobals());

class Element {
  id = "";
  closest() {
    return null;
  }
  add(option: Element) {
    this.append(option);
  }
  innerHTML = "";
  textContent = "";
  value = "";
  children: Element[] = [];
  dataset: Record<string, string> = {};
  disabled = false;
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  nextElementSibling?: Element;
  after(element: Element) {
    this.nextElementSibling = element;
  }
  selectors = new Map<string, Element>();
  onclick: (() => void) | undefined;
  append(...children: Element[]) {
    this.children.push(...children);
  }
  replaceChildren() {
    this.children = [];
  }
  querySelector(selector: string) {
    return this.selectors.get(selector) ?? null;
  }
  querySelectorAll(selector: string) {
    const name = /^\[data-([a-z-]+)\]$/
      .exec(selector)?.[1]
      ?.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    return name === undefined
      ? this.children
      : this.children.filter((child) => name in child.dataset);
  }
}
const noFinalVersion = { selectionRevision: null, finalVersion: null };
type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
function fixture(elements: Map<string, Element>, pathname = "/app/render/") {
  vi.stubGlobal(
    "Option",
    class extends Element {
      constructor(label: string, value: string) {
        super();
        this.textContent = label;
        this.value = value;
      }
    },
  );
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { lang: "ja" },
    body: { dataset: {} },
    querySelector: (selector: string) => elements.get(selector) ?? null,
    querySelectorAll: () => [],
    createElement: () => new Element(),
  });
  vi.stubGlobal("location", {
    pathname,
    href: `http://localhost${pathname}`,
    assign: vi.fn(),
  });
  return (page: string, fetcher: Fetcher) => {
    document.body.dataset.appPage = page;
    return installApp(config, (input, init) => {
      if (input === "/auth/session")
        return Promise.resolve(Response.json({ csrfToken: "test-csrf" }));
      if (input === "/app/api/v1/me")
        return Promise.resolve(Response.json({ isAdmin: false }));
      if (typeof input === "string" && input.endsWith("/final-version"))
        return Promise.resolve(Response.json(noFinalVersion));
      return fetcher(input, init);
    });
  };
}

const resultOnly: Fetcher = () => Promise.resolve(Response.json({}));

describe("audit Web pagination and retained previews", () => {
  it("adds later Project pages to the render selector", async () => {
    const elements = new Map(
      [
        "form",
        "files",
        "svg",
        "start",
        "project-name",
        "project-select",
        "project-more",
        "project-count",
        "project-name-field",
        "entrypoints",
        "results",
        "items",
        "recent",
      ].map((key) => [key, new Element()]),
    );
    const selectors = new Map<string, Element>();
    for (const [name, key] of Object.entries({
      "app-render-form": "form",
      "app-files": "files",
      "app-render-svg": "svg",
      "app-render-start": "start",
      "app-project-name": "project-name",
      "app-project-more": "project-more",
      "app-project-count": "project-count",
      "app-project-select": "project-select",
      "app-project-name-field": "project-name-field",
      "app-entrypoints": "entrypoints",
      "app-render-results": "results",
      "app-render-items": "items",
      "app-recent-jobs": "recent",
    })) {
      const element = elements.get(key);
      if (!element) throw new Error("Missing fixture element");
      element.id = name;
      selectors.set(`#${name}`, element);
    }
    let requests = 0;
    await fixture(selectors)("render", (input) => {
      const path = input instanceof Request ? input.url : input.toString();
      if (!path.includes("/projects?"))
        return Promise.resolve(Response.json({ items: [], hasMore: false }));
      requests++;
      return Promise.resolve(
        Response.json(
          path.includes("cursor=next")
            ? {
                items: [{ id: "second", displayName: "Second" }],
                hasMore: false,
                nextCursor: null,
              }
            : {
                items: [{ id: "first", displayName: "First" }],
                hasMore: true,
                nextCursor: "next",
              },
        ),
      );
    });
    await vi.waitFor(() =>
      expect(
        elements.get("project-select")?.children.map((item) => item.value),
      ).toEqual(["first"]),
    );
    const start = elements.get("start");
    expect(start?.nextElementSibling?.id).toBe("app-start-hint");
    expect(start?.attributes.get("aria-describedby")).toBe("app-start-hint");
    expect(requests).toBe(1);
    elements.get("project-more")?.onclick?.();
    await vi.waitFor(() =>
      expect(
        elements.get("project-select")?.children.map((item) => item.value),
      ).toEqual(["first", "second"]),
    );
    expect(requests).toBe(2);
  });

  it("formats result and comparison page counts with their units", () => {
    try {
      setAppMessages(appBrowserConfig("en").messages);
      expect([0, 1, 3].map(pageCountHtml)).toEqual([
        "0 pages",
        "1 page",
        "3 pages",
      ]);
    } finally {
      setAppMessages(config.messages);
    }
    expect([1, 3].map(pageCountHtml)).toEqual(["1ページ", "3ページ"]);
  });

  it("uses the actual padded preview path in the result button", () => {
    expect(
      previewForPage(
        {
          previews: [
            {
              relativePath: "previews/page-01.png",
              type: "preview",
              size: 0,
              sha256: "0".repeat(64),
              createdAt: "2026-01-01",
              downloadUrl:
                "/api/v1/jobs/job_test/artifacts/previews/page-01.png",
            },
          ],
        },
        1,
      )?.relativePath,
    ).toBe("previews/page-01.png");
  });

  it("shows detailed queued resource waiting in the result", async () => {
    await fixture(new Map())("", resultOnly);
    expect(
      resourceWaitLabel(
        {
          status: "queued",
          errorCode: "HOST_RESOURCE_WAIT",
          errorMessage: "利用可能: 700MiB、開始条件: 704MiB",
        },
        (k) => config.messages[k],
        "ja",
      ),
    ).toContain("704MiB");
    expect(
      jobStatusLabel("expired", {
        pdf: { status: "succeeded" },
        svg: { status: "failed" },
      }),
    ).toBe(config.messages.expired);
  });

  it.each([
    "Undefined control sequence.",
    "Undefined control sequence. \\typo",
    "Undefined control sequence. \\my_command:N",
    "Undefined control sequence. \\?",
    "Missing $ inserted.",
    "Missing } inserted.",
    "Extra }, or forgotten $.",
    "LaTeX Error: Missing \\begin{document}.",
  ])("explains only exact matches for %s", async (message) => {
    await fixture(new Map())("", resultOnly);
    const row = {
      id: "a",
      documentName: "a",
      entrypoint: "main.tex",
      status: "failed",
      createdAt: "",
      updatedAt: "",
      projectId: "p",
      revisionId: "r",
    };
    const diagnostic = { file: "図/a&b.tex", line: 14, message };
    const html = issueHtml(row, diagnostic, "", true);
    expect(html).toContain('class="orig"');
    expect(html).toContain(message);
    expect(html).toContain(
      "revision=r&amp;file=%E5%9B%B3%2Fa%26b.tex&amp;line=14",
    );
    const unknown = issueHtml(
      { ...row, revisionId: null },
      { ...diagnostic, message: message + "<img>" },
      "",
      true,
    );
    expect(unknown).toContain("&lt;img&gt;");
    expect(unknown).not.toContain('class="orig"');
    expect(unknown).not.toContain("href=");
  });
});
