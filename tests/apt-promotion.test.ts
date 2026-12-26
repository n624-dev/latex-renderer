import { expect, it, vi } from "vitest";
import { authorize, checkout, locked } from "../deploy/apt/stable.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import {
  evidenceFrom,
  legacyAdmission,
  promote,
} from "../deploy/apt/promote-stable.mjs";
import { publish } from "../deploy/apt/publish-stable.mjs";
import {
  PendingPublication,
  observe,
  preceding,
} from "../deploy/apt/consumer.mjs";
import { managedStable as version } from "./fixtures/managed-version.js";

const tag = "v" + version;
const commit = "a".repeat(40);
const archiveSha256 = "b".repeat(64);
const fingerprint = "C".repeat(40);
const id = "41";
const attempt = "2";

const pause = async () => {};
const preflight = () =>
  authorize(() => "X-OAuth-Scopes: repo, workflow\r\n\r\ntrue\n");

function fixture() {
  const target = {
    tag_name: tag,
    body: "notes",
    id: 21,
    immutable: true,
    draft: false,
    prerelease: false,
    published_at: "2026-01-01T00:00:00Z",
    assets: [
      {
        id: 1,
        name: `latex-renderer-server-${version}-managed.tar.gz`,
        digest: "sha256:" + archiveSha256,
      },
    ],
  };
  const previous = { ...target, tag_name: "v1.7.8", id: 20 };
  const state = {
    latest: previous,
    loseReply: false,
    stale: false,
    guard: "",
    refused: false,
    loseRestoreReply: false,
    concurrent: 0,
  };
  const live = {
    fingerprint,
    inReleaseSha256: "a".repeat(64),
    packages: {
      amd64: { version, sha256: "b".repeat(64) },
      arm64: { version, sha256: "c".repeat(64) },
    },
  };
  const document = {
    tag,
    releaseId: target.id,
    commit,
    archiveSha256,
    ...structuredClone(live),
    publishedAt: "2026-01-01T01:00:00Z",
    verifiedAt: "2026-01-01T01:01:00Z",
    run: {
      repository: "n624-dev/apt",
      workflow: ".github/workflows/publish-apt.yml",
      id,
      attempt,
    },
  };
  const writes: string[] = [];
  let reads = 0;
  const request = vi.fn((path: string, ...args: string[]) => {
    if (path === "releases/latest") {
      if (writes.length && state.guard === "offline")
        throw new Error("Offline");
      if (writes.length && state.guard === "lost" && reads++)
        throw new Error("Offline");
      if (writes.length && state.guard === "old") return previous;
      if (writes.length && state.stale) {
        state.stale = false;
        return previous;
      }
      if (writes.length && writes.length === state.concurrent)
        return { ...target, id: 22, tag_name: "v99.0.0" };
      return state.latest;
    }
    if (path === "releases/tags/" + tag) return target;
    if (path === "git/ref/tags/" + tag)
      return { object: { type: "tag", sha: "f".repeat(40) } };
    if (path === "git/tags/" + "f".repeat(40))
      return { object: { type: "commit", sha: commit } };
    if (path === "releases")
      return { ...target, draft: true, immutable: false };
    if (args.includes("PATCH")) {
      writes.push([path, ...args].join(" "));
      if (args.includes("make_latest=true")) {
        if (state.refused && path === "releases/20")
          throw new Error("gh: Forbidden (HTTP 403)");
        state.latest = path === "releases/21" ? target : previous;
        if (
          state.loseReply ||
          (state.loseRestoreReply && path === "releases/20")
        ) {
          state.loseReply = false;
          throw new Error("read tcp 192.0.2.1:443: connection reset");
        }
      }
      return target;
    }
    throw new Error("Unexpected request " + path);
  });
  const evidence = vi.fn(() => document);
  const check = vi.fn(() => Promise.resolve(live));
  const admit = vi.fn(legacyAdmission);
  return {
    document,
    check,
    admit,
    target,
    previous,
    state,
    writes,
    evidence,
    request,
    promote: (auth = preflight) =>
      promote(
        { tag, fingerprint, id, attempt, evidence },
        { request, check, admit, preflight: auth, pause },
      ),
  };
}

it("publishes only a verified draft with Latest disabled", async () => {
  const f = fixture();
  await expect(
    publish(tag, f.request, () => Promise.resolve(false)),
  ).rejects.toThrow("draft");
  expect(f.writes).toEqual([]);
  await publish(tag, f.request, () => Promise.resolve(true), preflight, pause);
  expect(f.writes).toEqual([
    "releases/21 -X PATCH -F draft=false -F prerelease=false -f make_latest=false",
  ]);
  expect(f.state.latest).toBe(f.previous);
  expect(
    f.request.mock.calls.filter(([p]) => p === "releases/latest"),
  ).toHaveLength(6);
});

it("confirms the draft after authorization, directly before publishing", async () => {
  const f = fixture();
  await expect(
    publish(
      tag,
      f.request,
      () => Promise.resolve(true),
      () => {
        f.target.body = "Edited during authorization";
      },
      pause,
    ),
  ).rejects.toThrow();
  expect(f.writes).toEqual([]);
});

it("checks the live repository after admission and authorization", async () => {
  const f = fixture();
  const authorize = vi.fn();
  await expect(f.promote(authorize)).resolves.toBe("Promoted");
  const checked = f.check.mock.invocationCallOrder[0] ?? 0;
  expect(checked).toBeGreaterThan(f.admit.mock.invocationCallOrder[0] ?? 0);
  expect(checked).toBeGreaterThan(authorize.mock.invocationCallOrder[0] ?? 0);
});

it("restores the previous Latest if draft publication changes it", async () => {
  const f = fixture();
  const request = (path: string, ...args: string[]) => {
    if (args.includes("make_latest=false")) f.state.latest = f.target;
    return f.request(path, ...args);
  };
  await expect(
    publish(tag, request, () => Promise.resolve(true), preflight, pause),
  ).rejects.toThrow("Latest");
  expect(f.state.latest).toBe(f.previous);
  expect(f.writes.at(-1)).toContain("releases/20 -X PATCH -f make_latest=true");
});

it("verifies both sides of promotion and rechecks an already promoted tag without writing", async () => {
  const f = fixture();
  await expect(f.promote()).resolves.toBe("Promoted");
  expect(f.admit).toHaveBeenCalledTimes(2);
  await expect(f.promote()).resolves.toBe("Already promoted");
  expect(f.writes).toEqual(["releases/21 -X PATCH -f make_latest=true"]);
  expect(f.check).toHaveBeenCalledTimes(2);
  expect(f.evidence).toHaveBeenCalledTimes(2);
  f.document.releaseId++;
  await expect(f.promote()).rejects.toThrow();
  expect(f.writes).toHaveLength(1);
});

it.each([
  { tag: "v1.7.8" },
  { releaseId: 20 },
  { commit: "d".repeat(40) },
  { archiveSha256: "e".repeat(64) },
  { fingerprint: "B".repeat(40) },
  { inReleaseSha256: "f".repeat(64) },
  { run: {} },
  { publishedAt: "2025-12-31T23:59:59Z" },
  { verifiedAt: null },
  { packages: { amd64: { version, sha256: "b".repeat(64) } } },
  {
    packages: {
      amd64: { version, sha256: "b".repeat(64) },
      arm64: { version: "1.7.8", sha256: "c".repeat(64) },
    },
  },
])("requires complete evidence for the current release %j", async (change) => {
  const f = fixture();
  Object.assign(f.document, change);
  await expect(f.promote()).rejects.toThrow();
  expect(f.writes).toEqual([]);
});

function proof(
  change = {},
  invocation = `https://github.com/n624-dev/apt/actions/runs/${id}/attempts/${attempt}`,
  reject = false,
): unknown {
  const { document } = fixture();
  const project = { full_name: "n624-dev/apt" };
  return evidenceFrom(id, attempt, (args: string[]) => {
    if (args[0] === "api") {
      expect(args.at(-1)).toBe("repos/n624-dev/apt/actions/runs/41/attempts/2");
      return JSON.stringify({
        repository: project,
        head_repository: project,
        id: 41,
        run_attempt: 2,
        head_branch: "main",
        head_sha: commit,
        path: document.run.workflow,
        event: "workflow_dispatch",
        conclusion: "success",
        ...change,
      });
    }
    if (args[0] === "run") {
      expect(args.slice(1, -1)).toEqual([
        "download",
        id,
        "--repo",
        "github.com/n624-dev/apt",
        "--name",
        "apt-evidence-41-2",
        "--dir",
      ]);
      const dir = args.at(-1);
      if (!dir) throw new Error("Expected download directory");
      writeFileSync(join(dir, "apt-evidence.json"), JSON.stringify(document));
      return "";
    }
    expect(args.slice(3)).toEqual([
      "--hostname",
      "github.com",
      "--repo",
      "n624-dev/apt",
      "--signer-workflow",
      "n624-dev/apt/.github/workflows/publish-apt.yml",
      "--source-ref",
      "refs/heads/main",
      "--source-digest",
      commit,
      "--predicate-type",
      "https://slsa.dev/provenance/v1",
      "--deny-self-hosted-runners",
      "--format",
      "json",
    ]);
    if (reject) throw new Error("Foreign signer");
    // Verified runDetails from gh attestation verify --format json on the v1.7.8 server archive.
    return readFileSync(
      "tests/fixtures/gh-v1.7.8-provenance.json",
      "utf8",
    ).replace(
      "https://github.com/n624-dev/latex-renderer/actions/runs/49690557653/attempts/1",
      invocation,
    );
  });
}

it("requires a successful matching hosted APT invocation", async () => {
  expect(proof()).toEqual(fixture().document);
  for (const suffix of ["42/attempts/2", "41/attempts/1"])
    expect(() =>
      proof({}, "https://github.com/n624-dev/apt/actions/runs/" + suffix),
    ).toThrow("invocation");
  const f = fixture();
  f.evidence.mockImplementation(
    () => proof({}, undefined, true) as typeof f.document,
  );
  await expect(f.promote()).rejects.toThrow("Foreign signer");
  expect(f.writes).toEqual([]);
});

it.each([
  { repository: {} },
  { head_repository: {} },
  { id: 40 },
  { run_attempt: 3 },
  { path: "other" },
  { event: "push" },
  { head_branch: "dev" },
  { head_sha: "" },
  { conclusion: "failure" },
])("checks APT run metadata %j", (change) => {
  expect(() => proof(change)).toThrow("workflow run");
});

it("requires a current signed repository, both downloads and a newer version", async () => {
  const f = fixture();
  f.check.mockRejectedValueOnce(new Error("Unavailable"));
  await expect(f.promote()).rejects.toThrow("Unavailable");
  f.document.packages.arm64.sha256 = "1".repeat(64);
  await expect(f.promote()).rejects.toThrow("differs");
  f.previous.tag_name = "v99.0.0";
  await expect(f.promote()).rejects.toThrow("advance");
  expect(f.writes).toEqual([]);
});

it.each(["immutable", "prerelease", "draft"] as const)(
  "checks the Stable release flag %s",
  async (flag) => {
    const f = fixture();
    f.target[flag] = !f.target[flag];
    await expect(f.promote()).rejects.toThrow();
    expect(f.writes).toEqual([]);
  },
);

it("rechecks Latest before writing and leaves a concurrent change alone", async () => {
  const f = fixture();
  f.admit.mockImplementationOnce(() => {
    f.state.latest = { ...f.previous, id: 22 };
    return Promise.resolve();
  });
  await expect(f.promote()).rejects.toThrow("Latest changed");
  expect(f.writes).toEqual([]);
});

it.each(["reply", "admission"])(
  "restores Latest after a failed %s and permits a retry",
  async (failure) => {
    const f = fixture();
    if (failure === "reply") f.state.loseReply = true;
    else
      f.admit
        .mockImplementationOnce(legacyAdmission)
        .mockRejectedValueOnce(new Error("Admission"));
    await expect(f.promote()).rejects.toThrow();
    expect(f.state.latest).toBe(f.previous);
    expect(f.writes.at(-1)).toContain(
      "releases/20 -X PATCH -f make_latest=true",
    );
    await expect(f.promote()).resolves.toBe("Promoted");
  },
);

it("retries a pending Pages deployment and stops on persistent unavailability", async () => {
  const wait = vi.fn(async () => {});
  const check = vi.fn(() => {
    throw new PendingPublication("Unavailable");
  });
  await expect(observe({}, check, wait)).rejects.toThrow("Unavailable");
  expect(check).toHaveBeenCalledTimes(23);
  expect(wait).toHaveBeenCalledTimes(22);
  const live = fixture().document;
  const ready = vi.fn(() => live).mockImplementationOnce(check);
  await expect(observe({}, ready, wait)).resolves.toBe(live);
});

it("retains the preceding pair on retry and requires explicit recovery for an older pair", () => {
  expect(preceding(["1.10.0", "1.9.0"], "1.11.0", false)).toBe("1.10.0");
  expect(preceding(["1.10.0", "1.9.0"], "1.10.0", false)).toBe("1.9.0");
  expect(() => preceding(["1.10.0"], "1.9.0", false)).toThrow("recovery");
  expect(preceding(["1.10.0", "1.9.0", "1.8.0"], "1.9.0", true)).toBe("1.8.0");
});

it.each(["draft", "asset", "notes"])(
  "rechecks a changed %s before publication",
  async (change) => {
    const f = fixture();
    await expect(
      publish(
        tag,
        f.request,
        () => {
          if (change === "draft") f.target.id++;
          if (change === "asset")
            f.target.assets = f.target.assets.map((asset) => ({
              ...asset,
              id: 2,
            }));
          if (change === "notes") f.target.body = "edited";
          return Promise.resolve(true);
        },
        preflight,
        pause,
      ),
    ).rejects.toThrow("identity changed");
    expect(f.writes).toEqual([]);
  },
);

it("requires write access and workflow scope before either write", async () => {
  const f = fixture();
  const denied = () => authorize(() => "X-OAuth-Scopes: repo\n\ntrue");
  await expect(f.promote(denied)).rejects.toThrow("workflow");
  await expect(
    publish(tag, f.request, () => Promise.resolve(true), denied, pause),
  ).rejects.toThrow("workflow");
  expect(f.writes).toEqual([]);
});

it("excludes overlapping release operations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stable-"));
  try {
    await locked(async () => {
      await expect(locked(() => {}, dir)).rejects.toThrow();
    }, dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it.each([undefined, tag])(
  "requires clean reviewed source for %s",
  (release) => {
    const git = vi.fn((...args: string[]) => {
      if (args.includes("--show-toplevel")) return process.cwd();
      if (args[0] === "remote")
        return "https://github.com/n624-dev/latex-renderer.git";
      if (args[0] === "rev-parse") return "current";
      return "";
    });
    checkout(release, git);
    expect(git).toHaveBeenCalledWith(
      "fetch",
      "--no-tags",
      "origin",
      release
        ? "refs/tags/" + release
        : "refs/heads/main:refs/remotes/origin/main",
    );
    expect(() =>
      checkout(release, (...args: string[]) =>
        args[0] === "status" ? "dirty" : git(...args),
      ),
    ).toThrow("clean");
    expect(() =>
      checkout(release, (...args: string[]) =>
        args[1] === "HEAD" ? "old" : git(...args),
      ),
    ).toThrow("commit");
  },
);

it.each(["offline", "lost", "old"])(
  "leaves restoration unresolved with %s reads",
  async (guard) => {
    const f = fixture();
    f.state.loseReply = f.state.refused = true;
    f.state.guard = guard;
    const result = f.promote();
    await expect(result).rejects.toMatchObject({ exitCode: 4 });
    await expect(result).rejects.toThrow("releases/20 -X PATCH");
    expect(f.writes).toHaveLength(guard === "old" ? 2 : 1);
  },
);

it("stops immediately on a downgrade and bounds slow observations", async () => {
  const wait = vi.fn(async () => {});
  await expect(
    observe(
      { retain: ".", version: "1.0.0", previousVersion: "2.0.0", fingerprint },
      undefined,
      wait,
    ),
  ).rejects.toThrow("Select recovery");
  expect(wait).not.toHaveBeenCalled();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    const slow = vi.fn(() => {
      clock.mockReturnValue(720001);
      throw new PendingPublication("Offline");
    });
    await expect(observe({}, slow, wait)).rejects.toThrow("timed out");
    expect(slow).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("waits through a stale read after promotion", async () => {
  const f = fixture();
  f.state.stale = true;
  await expect(f.promote()).resolves.toBe("Promoted");
  expect(f.writes).toHaveLength(1);
});

it("writes the previous designation even after a stale read on interruption", async () => {
  const f = fixture();
  f.state.stale = f.state.loseReply = true;
  await expect(f.promote()).rejects.toMatchObject({ exitCode: 3 });
  expect(f.state.latest).toBe(f.previous);
  expect(f.writes).toHaveLength(2);
});

it("checks repeated observations after an interrupted restore", async () => {
  const f = fixture();
  f.state.loseReply = f.state.loseRestoreReply = true;
  await expect(f.promote()).rejects.toMatchObject({ exitCode: 3 });
  expect(f.request.mock.calls.slice(-3)).toEqual(
    Array(3).fill(["releases/latest"]),
  );
});

it.each(["denied", "before", "after"])(
  "reports unresolved restoration when changed or refused (%s)",
  async (when) => {
    const f = fixture();
    f.state.loseReply = true;
    f.state.refused = when === "denied";
    f.state.concurrent = when === "before" ? 1 : when === "after" ? 2 : 0;
    const result = f.promote();
    await expect(result).rejects.toMatchObject({ exitCode: 4 });
    await expect(result).rejects.toThrow(
      "releases/20 -X PATCH -f make_latest=true",
    );
    expect(f.writes).toHaveLength(when === "before" ? 1 : 2);
  },
);

it("admits a correctly named historical archive under the v1.7.4 automatic policy", async () => {
  const { target } = fixture();
  const name = "latex-renderer-server-1.7.8.tar.gz";
  await expect(
    legacyAdmission(
      {
        ...target,
        tag_name: "v1.7.8",
        assets: [
          {
            ...target.assets[0],
            name,
            size: 12345,
            browser_download_url:
              "https://github.com/n624-dev/latex-renderer/releases/download/v1.7.8/" +
              name,
          },
        ],
      },
      commit,
    ),
  ).rejects.toThrow("automatic policy");
});

it("keeps the deployed client tied to the guide version", () => {
  expect(
    readFileSync("deploy/scripts/prepare-public-release-client.sh", "utf8"),
  ).toContain('jq -er .version "$root/docs/self-hosting-release.json"');
});
