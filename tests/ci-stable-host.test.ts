import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import {
  transfer,
  webFailure,
} from "../deploy/ci/test-hosts/stable-web-fonts.mjs";
import { publicFontHosts } from "../deploy/ci/test-hosts/stable-google.mjs";
import { canDiagnose } from "../deploy/ci/test-hosts/stable-font-diagnostic.mjs";
import {
  FontCheckError,
  waitForWorker,
} from "../deploy/ci/test-hosts/stable-host.mjs";
import { verifiedPasswordSession } from "../deploy/ci/predecessor-recovery.mjs";
import {
  predecessorSeedTag,
  transitionBaselineTag,
  updateBaselineTag,
  usesInstalledBaselineUpdater,
} from "../deploy/ci/update-baseline.mjs";

const cells = ["debian-amd64-classic", "ubuntu-arm64-compact"];
const stable = "v" + [1, 12, 2].join(".");
const candidate = "v" + [1, 13, 0].join(".") + "-rc.901";
const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);

afterEach(() => {
  vi.unstubAllEnvs();
});

it("requires a live heartbeat from the same Worker after systemd starts it", async () => {
  let time = 0;
  const starting = { state: "unavailable", operational: false };
  const running = { state: "running", operational: true };
  const options = {
    mainPid: () => "120",
    now: () => time,
    pause: (ms: number) => {
      time += ms;
      return Promise.resolve();
    },
    health: () => (time === 0 ? starting : running),
  };
  await expect(waitForWorker("120", options)).resolves.toBe(2);
  await expect(waitForWorker("110", options)).rejects.toThrow(/changed/);
  for (const state of ["idle", "paused", "draining"]) {
    await expect(
      waitForWorker("120", {
        ...options,
        health: () => ({ state, operational: state === "idle" }),
      }),
    ).rejects.toThrow(/not running/);
  }
  time = 0;
  await expect(
    waitForWorker("120", { ...options, health: () => starting }),
  ).rejects.toThrow(/heartbeat timeout/);
  expect(time).toBe(30000);
});

it("keeps the original failures private when Node prints both checks and their cause", () => {
  const command = Object.assign(new Error("private-command"), {
    spawnargs: ["--eval", "private-argument"],
  });
  const session = new Error("private-session");
  const worker = new FontCheckError("Font inspection failed", command);
  const web = new FontCheckError("Web font validation failed", session);
  const failure = FontCheckError.combined(worker, web);
  expect(failure.errors).toEqual([worker, web]);
  expect(failure.cause).toBe(web);
  expect(worker.original()).toBe(command);
  expect(web.original()).toBe(session);
  const log = inspect(failure, { depth: null, showHidden: true });
  expect(log).toContain(worker.message);
  expect(log).toContain(web.message);
  expect(log).not.toContain("private-");
});

it("reports only recognized failure codes and locations", () => {
  const failure = {
    code: "EACCES",
    stack:
      "Error: private-value\n    at read (file:///home/private-user/stable-web-fonts.mjs:57:3)",
    spawnargs: ["private-argument"],
  };
  expect(webFailure(failure)).toEqual({
    code: "EACCES",
    source: "stable-web-fonts",
    line: 57,
  });
  expect(
    webFailure({ ...failure, code: "private-secret", stack: "private" }),
  ).toEqual({ code: "check-failed" });
});

it("removes only a single dedicated GitHub relay alias for the Google Fonts read", () => {
  const local = "127.0.0.1 latex-renderer-ci.test\n";
  const alias = "172.17.0.1\tapi.github.com\n";
  expect(publicFontHosts(local + alias)).toBe(local);
  for (const hosts of [
    local,
    local + alias + alias,
    local + alias.trim() + " extra\n",
    local + alias + "::1 api.github.com\n",
    local + "8.8.8.8 api.github.com\n",
  ])
    expect(() => {
      publicFontHosts(hosts);
    }).toThrow();
});

it("limits the temporary ACL to a matched Debian Worker denial and exact input", () => {
  const original = "1".repeat(64);
  const first = {
    status: 503,
    error: "FONT_UNAVAILABLE",
    worker: 105,
    request: "2".repeat(64),
    original,
  };
  const reader = { mode: "0640", uid: 0, gid: 103, readable: false, errno: 13 };
  const access = {
    daemonMapping: "matched",
    rootless: true,
    seccomp: true,
    apparmor: false,
    worker: 105,
    group: 103,
    mounts: {
      node: { readable: true, executable: true },
      "font-inspector": reader,
      "font-structure": reader,
    },
  };
  const eligible = (change = {}, reply = {}) => {
    const decision: unknown = canDiagnose(
      "true",
      cells[0],
      { ...access, ...change },
      original,
      {
        ...first,
        ...reply,
      },
    );
    if (typeof decision !== "boolean") throw new Error("Missing ACL decision");
    return decision;
  };
  expect(eligible()).toBe(true);
  expect(canDiagnose("false", cells[0], access, original, first)).toBe(false);
  expect(canDiagnose("true", cells[1], access, original, first)).toBe(false);
  for (const change of [
    { status: 200 },
    { error: "INVALID_FONT" },
    { worker: 100 },
    { original: "0".repeat(64) },
    { request: undefined },
  ])
    expect(eligible({}, change)).toBe(false);
  for (const change of [
    { daemonMapping: "unobserved" },
    { rootless: false },
    { seccomp: false },
    { apparmor: true },
  ])
    expect(eligible(change)).toBe(false);
  for (const name of ["font-structure", "font-inspector"])
    for (const change of [
      { uid: 105 },
      { mode: "0600" },
      { readable: true },
      { errno: 2 },
    ])
      expect(
        eligible({
          mounts: { ...access.mounts, [name]: { ...reader, ...change } },
        }),
      ).toBe(false);
});

it("rejects another role on replay even with the right ID and a valid cookie", async () => {
  const session = {
    authenticated: true,
    authMode: "password",
    user: { id: "account", role: "user" },
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(session, {
        headers: {
          "Set-Cookie":
            "__Host-latex_renderer_session=test; Secure; HttpOnly; Path=/; SameSite=Lax",
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...session, user: { id: "account", role: "admin" } }),
    );
  await expect(
    verifiedPasswordSession(
      { ...session.user, loginName: "ci-font-user", password: "fixture" },
      request,
    ),
  ).rejects.toThrow("Session replay did not authenticate");
});

it("selects the exact family and subset and requires consent before accepting a shared registration", async () => {
  const transferId = "a".repeat(36);
  const fontId = "font_" + "a".repeat(32);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({
      transferId,
      state: "choose",
      candidates: [{ name: "Other" }, { name: "Abel", subsets: ["latin"] }],
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({
      transferId,
      state: "confirm",
      sharing: { names: ["Abel"], shareTerms: [{}] },
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ transferId, state: "added", fontId });
  await expect(
    transfer({ api, scope: "shared" }, "fontsource"),
  ).resolves.toEqual({
    selected: true,
    confirmed: true,
    result: "added",
    fontId,
  });
  const path = "/app/api/v1/fonts/transfers/" + transferId + "/selection";
  expect(api).toHaveBeenNthCalledWith(
    3,
    path,
    "POST",
    { index: 1, subset: "latin" },
    202,
  );
  expect(api).toHaveBeenNthCalledWith(5, path, "POST", { confirm: true }, 202);
  api
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({ transferId, state: "added", fontId });
  await expect(
    transfer({ api, scope: "shared" }, "fontsource"),
  ).rejects.toThrow();
});

it("keeps a failed user search separate from a private registration", async () => {
  const transferId = "b".repeat(36);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({
      transferId,
      state: "failed",
      error: "FONT_FETCH_UNSAFE",
    });
  await expect(
    transfer({ api, scope: "private" }, "google-fonts"),
  ).resolves.toEqual({
    selected: false,
    confirmed: false,
    result: "FONT_FETCH_UNSAFE",
  });
  expect(api).toHaveBeenCalledWith(
    "/app/api/v1/fonts/transfers",
    "POST",
    { scope: "private", request: { source: "google-fonts", query: "Abel" } },
    202,
  );
});

it("pins both native hosts to the published pointer independently of the historical transition", () => {
  vi.stubEnv("TRANSITION_BASELINE", "latest");
  vi.stubEnv("CI_PROMOTION_STABLE", undefined);
  expect(usesInstalledBaselineUpdater("stable-host")).toBe(true);
  expect(predecessorSeedTag("stable-host")).toBe(
    transitionBaselineTag("earliest"),
  );
  for (const arch of ["x64", "arm64"]) {
    expect(updateBaselineTag("stable-host", arch)).toBe(stable);
    expect(updateBaselineTag("transition", arch)).toBe(
      transitionBaselineTag("latest"),
    );
  }
  expect(() => updateBaselineTag("stable-host", "arm")).toThrow(/architecture/);
  expect(() => updateBaselineTag("current-stable", "arm64")).toThrow(
    /architecture/,
  );
  vi.stubEnv("CI_PROMOTION_STABLE", stable.slice(1));
  expect(() => updateBaselineTag("stable-host", "arm64")).toThrow(
    /published Stable/,
  );
});

it("adds the guest only to the two individual validation cells and keeps the historical guest", () => {
  const workflow = (name: string) =>
    readFileSync(".github/workflows/" + name + ".yml", "utf8");
  expect(workflow("server-release")).not.toContain("stable_host");
  expect(workflow("server-update-validation")).toContain(
    "stable_host: ${{ inputs.baseline == 'transition' && !inputs.ingress_rehearsal }}",
  );
  const transition = workflow("installed-transition");
  expect(workflow("server-release")).not.toContain("diagnose_font_503");
  expect(workflow("server-update-validation")).toMatch(
    /diagnose_font_503:\s+description: [^\n]+\s+type: boolean\s+default: false\b/,
  );
  expect(workflow("server-update-validation")).toContain(
    "inputs.diagnose_font_503 && inputs.baseline == 'transition' && !inputs.ingress_rehearsal && inputs.transition_cell == 'debian-amd64-classic'",
  );
  expect(transition).toContain(
    "inputs.diagnose_font_503 && matrix.baseline == 'stable-host' && matrix.image == 'debian'",
  );
  expect(transition).toContain("baseline: [earliest]");
  const gate = transition
    .split("include: >-")[1]
    ?.split("inputs.https-predecessor-id")[0];
  expect(gate).toContain("inputs.stable_host && !inputs.ingress_rehearsal");
  expect(gate).toContain(
    "server-update-validation.yml@refs/heads/test/v1.13-hosts",
  );
  expect(gate).not.toContain("inputs.cell == 'all'");
  for (const cell of cells) {
    const [image, architecture, mode] = cell.split("-");
    expect(gate).toContain("inputs.cell == '" + cell + "'");
    expect(gate).toContain(
      JSON.stringify([{ architecture, mode, image, baseline: "stable-host" }]),
    );
  }
});

function evidence(cell: string) {
  const slot = "d".repeat(64);
  const hash = "9".repeat(64);
  const reader = { uid: 0, gid: 103, mode: "0644", readable: true };
  const proof = {
    archive: "latex-renderer-2026-10-10T00-00-00.000Z.tar.age",
    verifiedAt: "2026-10-10T00:01:00.000Z",
    sha256: "e".repeat(64),
    digest: "f".repeat(64),
  };
  return [
    {
      phase: "stable-source",
      workerPid: "100",
      workerUid: 105,
      heartbeatPolls: 1,
      tag: stable,
      commit: "84f1bcb17285e93b6c914054f87de7f823bcaeb5",
      digest: "sha256:" + "0".repeat(64),
      slot: "c".repeat(64),
      timeoutSeconds: 180,
    },
    {
      phase: "stable-target",
      workerPid: "110",
      workerUid: 105,
      heartbeatPolls: 1,
      tag: candidate,
      commit: sha,
      digest,
      slot,
      timeoutSeconds: 180,
      recoveryPoint: "rp-1700000000000-0123456789ab",
      ciphertext: "d".repeat(64),
    },
    ...(cell.startsWith("ubuntu")
      ? [
          {
            phase: "stable-cloudflare",
            result: "offline-profile-admin-url-absent",
          },
        ]
      : []),
    {
      phase: "stable-dpkg",
      changes: 10,
      initial: 0,
      burst: 10,
      followUp: 20,
      restored: 30,
    },
    {
      phase: "stable-font-access",
      diagnosticRequested: false,
      pid: 120,
      worker: 105,
      group: 103,
      uid: 10000,
      gid: 10000,
      mappedUid: 109999,
      mappedGid: 109999,
      daemonMapping: "matched",
      rootless: true,
      seccomp: true,
      apparmor: false,
      timeout: 180,
      mounts: {
        node: { mode: "0755", readable: true, executable: true },
        "font-inspector": reader,
        "font-structure": reader,
        "font-load-probe": reader,
        "font-archive": reader,
        "font-zip": reader,
        "font-debian": reader,
        "source-path": reader,
        "server-icon": reader,
      },
    },
    {
      phase: "stable-font-handoff",
      daemonMapping: "matched",
      status: 200,
      operations: {
        loaded: 3,
        archive: hash,
        extracted: proof.sha256,
        icon: "4".repeat(64),
        touch: "5".repeat(64),
      },
      worker: 105,
      request: "1".repeat(64),
      original: proof.sha256,
      output: proof.sha256,
      registered: true,
    },
    {
      phase: "stable-backup",
      refresh: {
        id: "2".repeat(32),
        at: "2026-10-09T23:59:00.000Z",
        result: "success",
      },
      slot,
      ...proof,
      readersExited: true,
      directories: ["storage", "backups", "coordination", "verification"],
    },
    {
      phase: "stable-retirement",
      ...proof,
      retired_at: "2026-10-10T00:02:00.000Z",
      removed: true,
      preserved: 2,
      archiveRecovered: true,
    },
    {
      phase: "stable-font-policy",
      transport: "https-web-api",
      browser: false,
      bundlesVerified: true,
      adminPid: "123",
      githubRelay: true,
      initialEnabled: false,
      initialDenied: true,
      adminOnlyDeniedUser: true,
      admin: ["fontsource", "google-fonts"],
      user: ["google-fonts"],
      userSharedDenied: true,
      userUpdatesDenied: true,
      debian: "inputs-absent-and-denied",
      rejections: ["INVALID_REQUEST", "INVALID_REQUEST"],
    },
    {
      phase: "stable-font-admin",
      scope: "shared",
      visibleToOther: true,
      source: "fontsource",
      search: "added",
      receipt: {
        request: "3".repeat(64),
        original: proof.sha256,
        output: hash,
        worker: 105,
      },
      selected: true,
      registered: "fontsource",
      confirmed: true,
      fontId: "font_" + "a".repeat(32),
      sha256: hash,
      automaticReason: "disabled",
      duplicate: "FONT_CONFLICT",
      preserved: hash,
      original: proof.sha256,
      targetId: 3,
    },
    {
      phase: "stable-font-user",
      scope: "private",
      visibleToOther: false,
      source: "google-fonts",
      search: "added",
      selected: true,
      registered: "google-fonts",
      original: "6".repeat(64),
      targetId: 4,
      googleCommit: "b".repeat(40),
      receipt: {
        original: "6".repeat(64),
        request: "7".repeat(64),
        output: proof.digest,
        worker: 105,
      },
      confirmed: false,
      fontId: "font_" + "b".repeat(32),
      sha256: proof.digest,
      automaticReason: "disabled",
      duplicate: "FONT_CONFLICT",
      preserved: proof.digest,
    },
    {
      phase: "stable-font-google",
      relayUnchanged: true,
      restored: true,
      adminPid: "456",
      restoredPid: "789",
      freshIndex: true,
      indexDigest: "8".repeat(64),
    },
    {
      phase: "stable-font-weekly",
      personal: {
        fontId: "font_" + "b".repeat(32),
        preserved: proof.digest,
        automaticOperations: 0,
        writeDenied: true,
        reason: "disabled",
      },
      slot,
      event: { id: "a".repeat(32), at: proof.verifiedAt, result: "success" },
      weekElapsed: false,
      saved: true,
      id: 3,
      revision: 4,
      normal: true,
      security: false,
      automaticActive: true,
      previous: hash,
      active: hash,
      execution: "reinspected-unchanged",
      previousVersion: "1.0.0",
      activeVersion: "1.0.0",
      offline: {
        request: hash,
        original: proof.sha256,
        waitedMs: 30000,
        event: {
          id: "1".repeat(32),
          at: "2026-10-10T00:00:00.000Z",
          result: "success",
        },
        preserved: hash,
        stage: "before-admission",
      },
      probe: {
        request: proof.digest,
        original: proof.sha256,
        output: hash,
        worker: 105,
      },
    },
    {
      phase: "stable-debian-policy",
      fixture: true,
      hidden: true,
      rejected: "INVALID_REQUEST",
      preserved: true,
      revision: 3,
    },
    {
      phase: "stable-restart",
      tag: candidate,
      commit: sha,
      digest,
      slot,
      timeoutSeconds: 180,
      workerPid: "120",
      workerUid: 105,
      heartbeatPolls: 2,
      previousPid: "110",
      publicationVerified: true,
    },
    {
      phase: "stable-restored",
      tag: stable,
      commit: "84f1bcb17285e93b6c914054f87de7f823bcaeb5",
      digest: "sha256:" + "0".repeat(64),
      slot,
      timeoutSeconds: 180,
      workerPid: "999",
      workerUid: 105,
      heartbeatPolls: 1,
      updaterCommit: sha,
      recoveryPoint: "rp-1700000000000-0123456789ab",
      ciphertext: "d".repeat(64),
      route: "full-recovery",
      schemaRefused: true,
      ownerLogin: true,
      render: true,
    },
  ].map((row) => ({ ...row, cell }));
}

it.each(cells)(
  "requires a complete, ordered, matching real-host proof for %s",
  (cell) => {
    const rows = evidence(cell);
    const accepts = (records: unknown[]) => {
      const result = spawnSync(
        "jq",
        [
          "-se",
          "--arg",
          "cell",
          cell,
          "--arg",
          "sha",
          sha,
          "--arg",
          "tag",
          candidate,
          "--arg",
          "digest",
          digest,
          "-f",
          "deploy/ci/test-hosts/stable-host.jq",
        ],
        {
          input: records.map((row) => JSON.stringify(row)).join("\n"),
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(result.error).toBeUndefined();
      return result.status === 0;
    };
    expect(accepts(rows)).toBe(true);
    expect(
      accepts([
        ...rows,
        {
          phase: "stable-font-diagnostic",
          cell,
          resolved503: true,
          restored: true,
        },
      ]),
    ).toBe(false);
    const replace = (phase: string, change: object) =>
      rows.map((r) => (r.phase === phase ? { ...r, ...change } : r));
    const access = rows.find((row) => row.phase === "stable-font-access");
    if (!access || !("mounts" in access))
      throw new Error("Missing reader mounts");
    const { mounts } = access;
    for (const name of Object.keys(mounts))
      expect(
        accepts(
          replace("stable-font-access", {
            mounts: {
              ...mounts,
              [name]: { mode: "0640", readable: false, errno: 13 },
            },
          }),
        ),
      ).toBe(false);
    const handoff = rows.find((row) => row.phase === "stable-font-handoff");
    if (!handoff || !("operations" in handoff))
      throw new Error("Missing reader operations");
    const { operations } = handoff;
    for (const name of Object.keys(operations))
      expect(
        accepts(
          replace("stable-font-handoff", {
            operations: { ...operations, [name]: undefined },
          }),
        ),
      ).toBe(false);
    expect(
      accepts(
        replace("stable-font-google", {
          freshIndex: false,
          indexDigest: undefined,
        }),
      ),
    ).toBe(false);
    const failed = {
      execution: "failed-preserved",
      operation: "updop_font_" + "a".repeat(32) + "_" + "x".repeat(42),
      error: "interrupted",
    };
    expect(accepts(replace("stable-font-weekly", failed))).toBe(true);
    const applied = { execution: "applied", operation: failed.operation };
    expect(accepts(replace("stable-font-weekly", applied))).toBe(false);
    expect(
      accepts(
        replace("stable-font-weekly", { ...applied, activeVersion: "1.0.1" }),
      ),
    ).toBe(true);
    expect(
      accepts(
        replace("stable-font-weekly", { ...failed, active: "0".repeat(64) }),
      ),
    ).toBe(false);
    expect(
      accepts(
        replace("stable-font-weekly", {
          ...failed,
          operation: failed.operation.replace("aaa", "bbb"),
        }),
      ),
    ).toBe(false);
    const local = replace("stable-font-admin", {
      registered: "manual",
      receipt: null,
      search: "FONT_FETCH_CONNECTION",
      selected: false,
      automaticReason: "manual",
      targetId: undefined,
      original: undefined,
    });
    expect(accepts(local)).toBe(false);
    expect(
      accepts(
        local.map((r) =>
          r.phase === "stable-font-weekly"
            ? {
                phase: r.phase,
                cell,
                slot: "d".repeat(64),
                event: {
                  id: "1".repeat(32),
                  at: "2026-10-10T00:00:00.000Z",
                  result: "success",
                },
                execution: "no-eligible-family",
                saved: false,
                weekElapsed: false,
              }
            : r,
        ),
      ),
    ).toBe(false);
    for (const row of rows)
      expect(accepts(rows.filter((r) => r !== row))).toBe(false);
    for (const [phase, change] of [
      ["stable-source", { tag: transitionBaselineTag("earliest") }],
      ["stable-source", { timeoutSeconds: 420 }],
      ["stable-target", { commit: "0".repeat(40) }],
      ["stable-target", { timeoutSeconds: 420 }],
      ["stable-dpkg", { followUp: 10 }],
      ["stable-font-access", { mappedGid: 103 }],
      ["stable-font-access", { daemonMapping: "mismatch" }],
      ["stable-font-access", { diagnosticRequested: true }],
      ["stable-font-handoff", { daemonMapping: "unobserved" }],
      ["stable-font-access", { seccomp: false }],
      ["stable-font-handoff", { error: "FONT_UNAVAILABLE", registered: false }],
      ["stable-font-handoff", { worker: 106 }],
      ["stable-font-handoff", { status: 503 }],
      ["stable-font-handoff", { output: "2".repeat(64) }],
      ["stable-backup", { readersExited: false }],
      ["stable-backup", { refresh: undefined }],
      [
        "stable-retirement",
        { archive: "latex-renderer-2026-10-11T00-00-00.000Z.tar.age" },
      ],
      ["stable-retirement", { digest: "a".repeat(64) }],
      ["stable-retirement", { removed: false }],
      ["stable-retirement", { archiveRecovered: false }],
      ["stable-font-policy", { browser: true }],
      ["stable-font-policy", { initialEnabled: true }],
      ["stable-font-policy", { debian: "available" }],
      ["stable-font-policy", { rejections: ["INVALID_REQUEST", "allowed"] }],
      ["stable-font-google", { relayUnchanged: false }],
      ["stable-font-google", { restored: false }],
      ["stable-font-google", { restoredPid: "456" }],
      ["stable-font-policy", { adminOnlyDeniedUser: false }],
      ["stable-font-admin", { confirmed: false }],
      ["stable-font-admin", { receipt: { error: "FONT_UNAVAILABLE" } }],
      ["stable-font-user", { visibleToOther: true }],
      ["stable-font-admin", { preserved: "0".repeat(64) }],
      ["stable-font-user", { scope: "shared" }],
      [
        "stable-font-user",
        {
          search: "FONT_FETCH_CONNECTION",
          registered: "manual",
          automaticReason: "manual",
          receipt: null,
          selected: false,
          googleCommit: undefined,
          targetId: undefined,
          original: undefined,
        },
      ],
      ["stable-font-user", { receipt: null }],
      ["stable-font-weekly", { personal: undefined }],
      ["stable-debian-policy", { preserved: false }],
      ["stable-debian-policy", { hidden: false }],
      ["stable-restart", { workerPid: "110" }],
      ["stable-restart", { workerUid: 106 }],
      ["stable-restart", { heartbeatPolls: 0 }],
      ["stable-restored", { heartbeatPolls: undefined }],
      ["stable-restart", { publicationVerified: false }],
      ["stable-restored", { commit: sha }],
      ["stable-restored", { schemaRefused: false }],
      ["stable-restored", { ciphertext: "a".repeat(64) }],
      ["stable-restored", { updaterCommit: "0".repeat(40) }],
      ["stable-restored", { recoveryPoint: "rp-1700000000001-0123456789ab" }],
      ["stable-restored", { render: false }],
      ["stable-font-user", { search: "FONT_FETCH_DENIED" }],
      ["stable-font-weekly", { probe: undefined }],
      ["stable-font-weekly", { offline: undefined }],
      ["stable-font-weekly", { automaticActive: false }],
      ["stable-font-weekly", { normal: false }],
      ["stable-font-weekly", { execution: "saved" }],
      ["stable-font-weekly", { execution: "unverified" }],
      ["stable-font-weekly", { id: 4 }],
      ["stable-font-weekly", { slot: "c".repeat(64) }],
      ["stable-font-weekly", { event: { result: "failure" } }],
    ] as const)
      expect(
        accepts(rows.map((r) => (r.phase === phase ? { ...r, ...change } : r))),
      ).toBe(false);
  },
);
