import { afterEach, describe, expect, it, vi } from "vitest";
import {
  establishSession,
  withRequestKey,
} from "../apps/admin-web/src/browser/app/api.js";
import { errorNodes } from "../apps/admin-web/src/browser/app/errors.js";
import { appMessage } from "../apps/admin-web/src/browser/app/messages.js";
import { installProjects } from "../apps/admin-web/src/browser/app/projects-page.js";
import {
  droppedSourceFiles,
  pickedSourceFiles,
} from "../apps/admin-web/src/browser/render/source-selection.js";
import { DEFAULT_RESOURCE_LIMITS } from "../packages/shared/src/resource-limits.js";

afterEach(() => vi.unstubAllGlobals());

const failure = (code?: string) =>
  Object.assign(new Error("failure"), code === undefined ? {} : { code });

describe("App request keys", () => {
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

it("creates one project when the form is submitted twice", async () => {
  const create = {
    reset: vi.fn(),
    onsubmit: undefined as ((event: object) => void) | undefined,
  };
  vi.stubGlobal("document", {
    documentElement: { lang: "en" },
    querySelector: (selector: string) =>
      selector === "#app-project-create" ? create : null,
  });
  vi.stubGlobal(
    "FormData",
    class {
      get = () => "Thesis";
    },
  );
  const created: (() => void)[] = [];
  const fetcher = vi.fn((input: RequestInfo | URL) =>
    input === "/auth/session"
      ? Promise.resolve(Response.json({ csrfToken: "fixture-csrf" }))
      : input === "/app/api/v1/me"
        ? Promise.resolve(Response.json({ isAdmin: false }))
        : new Promise<Response>((resolve) => {
            created.push(() => resolve(Response.json({ id: "project_new" })));
          }),
  );
  await establishSession(fetcher);
  installProjects(fetcher);
  const submit = () => create.onsubmit?.({ preventDefault: () => {} });
  submit();
  submit();
  expect(created).toHaveLength(1);
  created[0]?.();
  await vi.waitFor(() => expect(create.reset).toHaveBeenCalledOnce());
  submit();
  expect(created).toHaveLength(2);
});
