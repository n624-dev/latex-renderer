import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  evidenceFrom,
  legacyAdmission,
  promote,
} from "../deploy/apt/promote-stable.mjs";
import { publish } from "../deploy/apt/publish-stable.mjs";
import { observe, preceding } from "../deploy/apt/consumer.mjs";
import { managedStable as version } from "./fixtures/managed-version.js";

const tag = "v" + version;
const commit = "a".repeat(40);
const archiveSha256 = "b".repeat(64);
const fingerprint = "C".repeat(40);
const id = "41";
const attempt = "2";

function fixture() {
  const target = {
    tag_name: tag,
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
  const state = { latest: previous, loseReply: false };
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
  const request = vi.fn((path: string, ...args: string[]) => {
    if (path === "releases/latest") return state.latest;
    if (path === "releases/tags/" + tag) return target;
    if (path === "git/ref/tags/" + tag)
      return { object: { type: "commit", sha: commit } };
    if (path === "releases")
      return { ...target, draft: true, immutable: false };
    if (args.includes("PATCH")) {
      writes.push([path, ...args].join(" "));
      if (args.includes("make_latest=true")) {
        state.latest = path === "releases/21" ? target : previous;
        if (state.loseReply) {
          state.loseReply = false;
          throw new Error("Interrupted");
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
    promote: () =>
      promote(
        { tag, fingerprint, id, attempt, evidence },
        { request, check, admit },
      ),
  };
}

it("publishes only a verified draft with Latest disabled", async () => {
  const f = fixture();
  await expect(
    publish(tag, f.request, () => Promise.resolve(false)),
  ).rejects.toThrow("draft");
  expect(f.writes).toEqual([]);
  await publish(tag, f.request, () => Promise.resolve(true));
  expect(f.writes).toEqual([
    "releases/21 -X PATCH -F draft=false -F prerelease=false -f make_latest=false",
  ]);
  expect(f.state.latest).toBe(f.previous);
  expect(
    f.request.mock.calls.filter(([p]) => p === "releases/latest"),
  ).toHaveLength(4);
});

it("restores the previous Latest if draft publication changes it", async () => {
  const f = fixture();
  const request = (path: string, ...args: string[]) => {
    if (args.includes("make_latest=false")) f.state.latest = f.target;
    return f.request(path, ...args);
  };
  await expect(
    publish(tag, request, () => Promise.resolve(true)),
  ).rejects.toThrow("Latest");
  expect(f.state.latest).toBe(f.previous);
  expect(f.writes.at(-1)).toContain("releases/20 -X PATCH -f make_latest=true");
});

it("verifies both sides of promotion and rechecks an already promoted tag without writing", async () => {
  const f = fixture();
  await expect(f.promote()).resolves.toBe("Promoted");
  expect(f.admit).toHaveBeenCalledTimes(2);
  await expect(f.promote()).resolves.toBe("Already Latest");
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

it("requires the exact hosted APT signer and main source", async () => {
  const f = fixture();
  const verify = vi.fn((args: string[]) => {
    expect(args.slice(3)).toEqual([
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
    ]);
    throw new Error("Foreign signer");
  });
  f.evidence.mockImplementation(
    () => evidenceFrom("/fixture", commit, verify) as typeof f.document,
  );
  await expect(f.promote()).rejects.toThrow("Foreign signer");
  expect(verify).toHaveBeenCalledOnce();
  expect(f.writes).toEqual([]);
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
    throw new Error("Unavailable");
  });
  await expect(observe({}, check, wait)).rejects.toThrow("Unavailable");
  expect(check).toHaveBeenCalledTimes(4);
  expect(wait).toHaveBeenCalledTimes(3);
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

it("runs promotion only from main with a successful, explicit APT attempt", () => {
  const workflow = readFileSync(".github/workflows/promote-stable.yml", "utf8");
  for (const required of [
    "workflow_dispatch:",
    "github.ref == 'refs/heads/main'",
    "group: stable-latest",
    "cancel-in-progress: false",
    "fetch-depth: 0",
    "persist-credentials: false",
    '.conclusion == "success"',
    "apt-evidence-$APT_RUN-$APT_ATTEMPT",
    "node deploy/apt/promote-stable.mjs",
    "vars.APT_SIGNING_FINGERPRINT",
  ])
    expect(workflow).toContain(required);
  expect(workflow).not.toMatch(/uses: [^@]+@(?![a-f0-9]{40}\b)/);
  expect(
    readFileSync("deploy/scripts/prepare-public-release-client.sh", "utf8"),
  ).toContain('jq -er .version "$root/docs/self-hosting-release.json"');
});
