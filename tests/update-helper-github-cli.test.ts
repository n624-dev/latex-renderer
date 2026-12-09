import { beforeAll, expect, it, vi } from "vitest";

// The helper refuses to load outside root; only its pure path check is used.
let sealedGitHubCliPath: typeof import("../deploy/scripts/update-manager-helper.mjs").sealedGitHubCliPath;
beforeAll(async () => {
  const uid = vi.spyOn(process, "getuid").mockReturnValue(0);
  try {
    ({ sealedGitHubCliPath } = await import("../deploy/scripts/update-manager-helper.mjs"));
  } finally {
    uid.mockRestore();
  }
});

type Entry = { kind: "file" | "dir" | "link"; uid?: number; mode?: number };

function host(entries: Record<string, Entry>, links: Record<string, string> = {}) {
  const sealedDirectories: Record<string, Entry> = {
    "/": { kind: "dir" },
    "/usr": { kind: "dir" },
    "/usr/bin": { kind: "dir" },
    "/usr/local": { kind: "dir" },
    "/usr/local/bin": { kind: "dir" },
  };
  const all = { ...sealedDirectories, ...entries };
  const stat = (path: string) => {
    const entry = all[path];
    if (!entry)
      return Promise.reject(Object.assign(new Error("missing"), { code: "ENOENT" }));
    return Promise.resolve({
      uid: entry.uid ?? 0,
      mode: entry.mode ?? (entry.kind === "dir" ? 0o755 : entry.kind === "link" ? 0o777 : 0o755),
      isFile: () => entry.kind === "file",
      isDirectory: () => entry.kind === "dir",
      isSymbolicLink: () => entry.kind === "link",
    });
  };
  const resolvePath = (path: string) => Promise.resolve(links[path] ?? path);
  return { stat, resolvePath } as never;
}

const gh = "/usr/local/bin/gh";

it("returns a sealed root-owned file unchanged", async () => {
  await expect(sealedGitHubCliPath(gh, host({ [gh]: { kind: "file" } }))).resolves.toBe(gh);
});

it("runs the resolved target of a sealed root-owned symlink", async () => {
  const options = host(
    { [gh]: { kind: "link" }, "/usr/bin/gh": { kind: "file" } },
    { [gh]: "/usr/bin/gh" },
  );
  await expect(sealedGitHubCliPath(gh, options)).resolves.toBe("/usr/bin/gh");
});

it("treats an absent candidate as missing", async () => {
  await expect(sealedGitHubCliPath(gh, host({}))).resolves.toBeNull();
});

it.each([
  ["a link owned by another user", { [gh]: { kind: "link", uid: 1000 }, "/usr/bin/gh": { kind: "file" } }, { [gh]: "/usr/bin/gh" }],
  ["a link to a group-writable file", { [gh]: { kind: "link" }, "/usr/bin/gh": { kind: "file", mode: 0o775 } }, { [gh]: "/usr/bin/gh" }],
  ["a link to a file owned by another user", { [gh]: { kind: "link" }, "/usr/bin/gh": { kind: "file", uid: 1000 } }, { [gh]: "/usr/bin/gh" }],
  ["a link into a writable directory", { [gh]: { kind: "link" }, "/opt": { kind: "dir", mode: 0o777 }, "/opt/gh": { kind: "file" } }, { [gh]: "/opt/gh" }],
  ["a link into a directory owned by another user", { [gh]: { kind: "link" }, "/home": { kind: "dir" }, "/home/user": { kind: "dir", uid: 1000 }, "/home/user/gh": { kind: "file" } }, { [gh]: "/home/user/gh" }],
  ["a link to a directory", { [gh]: { kind: "link" }, "/usr/bin/gh": { kind: "dir" } }, { [gh]: "/usr/bin/gh" }],
  ["a group-writable file", { [gh]: { kind: "file", mode: 0o775 } }, {}],
] as const)("rejects %s", async (_name, entries, links) => {
  await expect(
    sealedGitHubCliPath(gh, host(entries as Record<string, Entry>, links as Record<string, string>)),
  ).rejects.toThrow("GitHub CLI path is not a sealed root-owned file: /usr/local/bin/gh");
});
