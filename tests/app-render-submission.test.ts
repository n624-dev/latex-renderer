import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearCsrfToken,
  createProject,
  establishSession,
  type Fetcher,
  withRequestKey,
} from "../apps/admin-web/src/browser/app/api.js";
import { jobActions } from "../apps/admin-web/src/browser/app/job-actions.js";
import { errorNodes } from "../apps/admin-web/src/browser/app/errors.js";
import { appMessage } from "../apps/admin-web/src/browser/app/messages.js";
import {
  droppedSourceFiles,
  pickedSourceFiles,
} from "../apps/admin-web/src/browser/render/source-selection.js";
import { DEFAULT_RESOURCE_LIMITS } from "../packages/shared/src/resource-limits.js";

afterEach(() => vi.unstubAllGlobals());

const failure = (code?: string) =>
  Object.assign(new Error("failure"), code === undefined ? {} : { code });

describe("App request keys", () => {
  it("keeps a lost Project reply recoverable until the form succeeds", async ({
    onTestFinished,
  }) => {
    vi.stubGlobal("document", {
      documentElement: { lang: "en" },
      querySelector: () => null,
    });
    onTestFinished(clearCsrfToken);
    await establishSession(() =>
      Promise.resolve(Response.json({ csrfToken: "test" })),
    );
    const form = {},
      keys: (string | null)[] = [];
    const submit = () =>
      createProject(
        (_path, init) => {
          keys.push(new Headers(init?.headers).get("Idempotency-Key"));
          return keys.length === 1
            ? Promise.reject(failure())
            : Promise.resolve(
                Response.json({ id: "project_" + "a".repeat(32) }),
              );
        },
        form,
        "Notes",
      );
    await expect(submit()).rejects.toThrow();
    await submit();
    await submit();
    expect(keys[0]).toMatch(/^app-project-/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it.each(["retry", "svg"] as const)(
    "reuses a %s key only while the outcome is uncertain, even on a restored page",
    async (kind) => {
      const assign = vi.fn();
      const button = { dataset: {} } as HTMLButtonElement;
      const root = {
        closest: () => null,
        querySelectorAll: () => [button],
        classList: { contains: () => false },
        append: vi.fn(),
      } as unknown as HTMLElement;
      vi.stubGlobal("document", {
        documentElement: { lang: "en" },
        querySelector: () => null,
        createElement: () => button,
      });
      vi.stubGlobal("location", { assign });
      const id = "job_" + "a".repeat(32);
      const refused = (status: number, code: string) =>
        Response.json({ error: { code } }, { status });
      const ticket = () =>
        Response.json({
          jobId: "job_" + "b".repeat(32),
          retryOfJobId: id,
          jobTicket: "ticket",
          expiresAt: "2099-01-01T00:00:00Z",
        });
      const fetcher = vi
        .fn<Fetcher>()
        .mockResolvedValueOnce(Response.json({ csrfToken: "csrf" }))
        .mockResolvedValueOnce(Response.json({ isAdmin: false }));
      await establishSession(fetcher);
      const add = jobActions(fetcher, root, vi.fn());
      const action = add(
        {
          id,
          status: "succeeded",
          entrypoint: "main.tex",
          projectId: "project",
          revisionId: "revision",
          createdAt: "",
          updatedAt: "",
        },
        root,
        kind,
      );
      async function attempt(reply: Response | Error) {
        fetcher.mockClear();
        if (reply instanceof Error) fetcher.mockRejectedValueOnce(reply);
        else fetcher.mockResolvedValueOnce(reply);
        action.onclick?.(new Event("click") as PointerEvent);
        await expect.poll(() => action.disabled, { interval: 1 }).toBe(false);
        expect(fetcher).toHaveBeenCalledOnce();
        const key = new Headers(fetcher.mock.calls[0]?.[1]?.headers).get(
          "Idempotency-Key",
        );
        expect(key).toBeTruthy();
        return key;
      }
      const lost = await attempt(new TypeError("lost reply"));
      expect(await attempt(refused(502, "HTTP_ERROR"))).toBe(lost);
      expect(await attempt(refused(408, "TIMEOUT"))).toBe(lost);
      expect(await attempt(refused(409, "IDEMPOTENCY_IN_PROGRESS"))).toBe(lost);
      expect(await attempt(Response.json({}))).toBe(lost);
      expect(await attempt(refused(410, "IDEMPOTENT_RESOURCE_GONE"))).toBe(
        lost,
      );
      const denied = await attempt(refused(403, "FORBIDDEN"));
      const full = await attempt(refused(503, "QUEUE_FULL"));
      const accepted = await attempt(ticket());
      // Keep the same handler across location.assign, as the back/forward cache does.
      const restored = await attempt(ticket());
      expect(assign).toHaveBeenCalledTimes(2);
      expect(new Set([lost, denied, full, accepted, restored]).size).toBe(5);
    },
  );

  it("keeps the key of the same request until it is confirmed", async () => {
    const owner = {},
      keys: string[] = [];
    const lost = (key: string) => {
      keys.push(key);
      return Promise.reject(failure());
    };
    const confirmed = (key: string, forget: () => void) => {
      keys.push(key);
      forget();
      return Promise.resolve();
    };
    await expect(withRequestKey(owner, "app-job", "a", lost)).rejects.toThrow();
    await withRequestKey(owner, "app-job", "a", confirmed);
    await withRequestKey(owner, "app-job", "a", confirmed);
    await withRequestKey(owner, "app-job", "b", confirmed);
    await withRequestKey({}, "app-job", "a", confirmed);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(4);
  });

  it("starts a new request once when the accepted one is gone", async () => {
    const owner = {};
    const send = vi
      .fn<(key: string) => Promise<string>>()
      .mockRejectedValueOnce(failure())
      .mockRejectedValue(failure("IDEMPOTENT_RESOURCE_GONE"));
    await expect(
      withRequestKey(owner, "app-source", "a", send),
    ).rejects.toThrow();
    await expect(
      withRequestKey(owner, "app-source", "a", send),
    ).rejects.toThrow();
    const [first, repeated, renewed] = send.mock.calls.map(([key]) => key);
    expect(send).toHaveBeenCalledTimes(3);
    expect(repeated).toBe(first);
    expect(renewed).not.toBe(first);
  });
});

it.each(["PROJECT_HAS_KEPT_OUTPUTS", "OUTPUTS_PROTECTED"])(
  "shows localized retention guidance for %s",
  (code) => {
    vi.stubGlobal("document", {
      documentElement: { lang: "ja" },
      createTextNode: (text: string) => text,
      createElement: () => ({}),
    });
    const guide = {
      href: "/ja/docs/cli/#project-output-retention",
      textContent: appMessage("projectOutputRetentionGuide"),
    };
    expect(
      errorNodes({ code, message: "保存指定を解除してください。" }),
    ).toEqual(["保存指定を解除してください。 ", guide]);
    expect(errorNodes({ code })).toEqual([guide]);
  },
);

it.each(["ACCOUNT_QUEUE_LIMIT", "USER_QUEUE_LIMIT"])(
  "explains %s as a conversion limit",
  (code) => {
    const element = () => ({ append: vi.fn() });
    vi.stubGlobal("document", {
      createTextNode: (text: string) => text,
      createElement: element,
    });
    expect(errorNodes(failure(code))[0]).toBe(
      appMessage("concurrentConversionLimitReachedWaitFor"),
    );
  },
);

it.each([
  ["PROJECT_HAS_KEPT_OUTPUTS", "project-output-retention"],
  ["OUTPUTS_PROTECTED", "project-output-retention"],
  ["PROJECT_HAS_FINAL_VERSION", "project-final-version"],
  ["FINAL_VERSION_PROTECTED", "project-final-version"],
])(
  "links %s to the matching instructions in the current language",
  (code, section) => {
    vi.stubGlobal("document", {
      documentElement: { lang: "ja" },
      createTextNode: (text: string) => text,
      createElement: () => ({}),
    });
    const nodes = errorNodes(failure(code));
    expect(nodes.at(-1)).toMatchObject({
      href: `/ja/docs/cli/#${section}`,
      textContent: appMessage(
        section === "project-output-retention"
          ? "projectOutputRetentionGuide"
          : "projectFinalVersionGuide",
      ),
    });
  },
);

describe("Folder selection", () => {
  const file = (name: string) => ({
    name,
    isFile: true,
    file: (resolve: (file: File) => void) => resolve(new File([name], name)),
  });
  const folder = (name: string, children: object[]) => ({
    name,
    isFile: false,
    createReader: () => {
      const rest = [...children];
      return {
        readEntries: (resolve: (entries: object[]) => void) =>
          resolve(rest.splice(0, 100)),
      };
    },
  });
  const read = (root: object) =>
    droppedSourceFiles(
      [root as FileSystemEntry],
      DEFAULT_RESOURCE_LIMITS,
      () => true,
    );

  it.each([".git", ".private", "node_modules"])(
    "omits the root %s without reading dropped children",
    async (name) => {
      const createReader = vi.fn();
      const dropped = await read({ name, isFile: false, createReader });
      expect(createReader).not.toHaveBeenCalled();
      const picked = pickedSourceFiles(
        ["main.tex", "images/private.png"].map((path) =>
          Object.assign(new File([], path), {
            webkitRelativePath: name + "/" + path,
          }),
        ),
      );
      for (const result of [dropped, picked]) {
        expect(result?.files).toEqual([]);
        expect(result?.omitted).toEqual(new Set([name + "/"]));
      }
    },
  );

  it("stops reading a folder with too many unsupported files", async () => {
    const aux = Array.from({ length: 10_001 }, (_, index) =>
      file(`${index}.aux`),
    );
    await expect(read(folder("home", aux))).rejects.toMatchObject({
      code: "fileCount",
      values: { limit: 10_000 },
    });
    const modules = folder("node_modules", aux);
    const selected = await read(folder("thesis", [file("main.tex"), modules]));
    expect(selected?.files.map(({ path }) => path)).toEqual([
      "thesis/main.tex",
    ]);
    expect([...(selected?.omitted ?? [])]).toEqual(["thesis/node_modules/"]);
  });

  it("leaves hidden and unsupported files of a picked folder out", () => {
    const picked = [
      "thesis/main.tex",
      "thesis/.env",
      "thesis/.git/config.txt",
      "thesis/figure.eps",
    ].map((path) =>
      Object.assign(new File([], path.split("/").at(-1) ?? ""), {
        webkitRelativePath: path,
      }),
    );
    const { files, omitted } = pickedSourceFiles(picked);
    expect(files.map(({ path }) => path)).toEqual(["thesis/main.tex"]);
    expect([...omitted]).toEqual([
      "thesis/.env",
      "thesis/.git/",
      "thesis/figure.eps",
    ]);
  });
});
