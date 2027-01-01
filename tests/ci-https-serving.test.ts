import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  sha256,
  sourceRef,
  workflowRef,
} from "../deploy/ci/https-builds-policy.mjs";
import { servingBinding } from "../deploy/ci/test-hosts/https-builds-guest.mjs";
import { baseline } from "../deploy/ci/test-hosts/transition.mjs";
import { servePredecessor } from "../deploy/ci/test-hosts/https-serving-guest.mjs";

const { prepare, install } = vi.hoisted(() => ({
  prepare:
    vi.fn<
      (
        context: { startingIngress(): void },
        callback: (a: unknown) => Promise<unknown>,
      ) => Promise<unknown>
    >(),
  install: vi.fn(),
}));
vi.mock("../deploy/ci/test-hosts/https-predecessor-guest.mjs", () => ({
  prepareServingPredecessor: prepare,
}));
vi.mock("../deploy/ci/test-hosts/https-bootstrap-guest.mjs", () => ({
  installA: install,
}));

const flags = { prerequisitesOnly: true, published: false, qualified: false };
const series = [1, 13, 0].join(".");
const previous = Object.freeze({
  tag: "v" + series + "-rc.9",
  commit: "a".repeat(40),
  digest: sha256("A"),
});
const current = Object.freeze({
  tag: "v" + series + "-rc.10",
  commit: "b".repeat(40),
  digest: sha256("B"),
});
const receipt =
  JSON.stringify({
    ...flags,
    previous: { ...previous, runId: 41, attempt: 1 },
    current: { ...current, runId: 42, attempt: 2 },
  }) + "\n";
const pair = Object.freeze({ ...flags, previous, current });
const env = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  GITHUB_REF: sourceRef,
  GITHUB_WORKFLOW_REF: workflowRef,
  GITHUB_SHA: current.commit,
  SOURCE_COMMIT: current.commit,
  RELEASE_TAG: current.tag,
  GITHUB_RUN_ID: "42",
  GITHUB_RUN_ATTEMPT: "2",
  HTTPS_PREDECESSOR_GUEST: "true",
  HTTPS_PREDECESSOR_ID: "73",
  HTTPS_BUILDS_DIGEST: sha256(receipt),
  TRANSITION_BASELINE: "earliest",
  INGRESS_REHEARSAL: "true",
  HOSTNAME_ACCEPTANCE: "false",
};

it("adds an independent runner only for the two selected branch cells", () => {
  const workflow = readFileSync(
    ".github/workflows/installed-transition.yml",
    "utf8",
  );
  expect(workflow).toContain("        predecessor: [false]");
  expect(workflow).toContain(
    "HTTPS_PREDECESSOR_GUEST: ${{ matrix.predecessor || false }}",
  );
  const gate = workflow
    .split("        include: >-")[1]
    ?.split("inputs.ingress_rehearsal && inputs.cell == 'all'")[0];
  for (const check of [
    "inputs.ingress_rehearsal",
    "inputs.https-predecessor-id != ''",
    "inputs.https-builds-digest != ''",
    workflowRef,
    "startsWith(inputs.tag, 'v1.13.0-rc.')",
    "!endsWith(inputs.tag, '-rc.1')",
  ])
    expect(gate).toContain(check);
  for (const architecture of ["amd64", "arm64"]) {
    expect(gate).toContain(
      "inputs.cell == 'debian-" + architecture + "-classic'",
    );
    expect(gate).toContain(
      JSON.stringify([
        {
          architecture,
          mode: "classic",
          image: "debian",
          baseline: "earliest",
          hostname: false,
          predecessor: true,
        },
      ]),
    );
  }
  expect(workflow).toContain("matrix.predecessor && '-serving-a'");
  expect(workflow).not.toMatch(/: write|continue-on-error/);
});

it("branches after the restored slot, verifier and fixture checks and returns before B bootstrap", () => {
  const source =
    readFileSync("deploy/ci/test-hosts/transition.mjs", "utf8").split(
      "export async function resumeTransition",
    )[1] ?? "";
  let index = -1;
  for (const item of [
    "servingBinding(httpsBuilds, process.env)",
    'stage("fenced-boot")',
    'stage("preflight-retry")',
    "assert.deepEqual(units(), before.units)",
    "assert.deepEqual(await slots.state(), before.slot)",
    "config.verifier",
    "hash(JSON.stringify(fixture)), fixtureHash",
    "await servePredecessor(",
    'return evidence(target, "serving-a"',
    "applyWithInstalledController(",
    "rehearsePair(",
    "rehearseIngress(",
  ]) {
    expect(source.indexOf(item), item).toBeGreaterThan(index);
    index = source.indexOf(item);
  }
});

it("passes the same private context and staged A through both callbacks and stops only its own listener", async () => {
  const run = vi.fn(() => "inactive\n");
  const stage = vi.fn();
  const paused = vi.fn(() => true);
  const input = {
    root: "private",
    run,
    stage,
    target: current,
    httpsBuilds: pair,
    maintenance: { paused },
    historical: "original",
    fixture: {},
    data: "data",
    completeDeferredRuntimeRebuild: vi.fn(),
  };
  const a = Object.freeze({ ...previous, source: "private/A" });
  const point = { id: "point", sha256: "ciphertext" };
  const verified = { slot: "checked" };
  install.mockResolvedValueOnce(point);
  prepare.mockImplementationOnce(async (context, callback) => {
    expect(context).toMatchObject(input);
    expect(await callback(a)).toBe(point);
    expect(install.mock.calls[0]?.[0]).toBe(context);
    expect(install.mock.calls[0]?.[1]).toBe(a);
    context.startingIngress();
    expect(run).not.toHaveBeenCalled();
    return verified;
  });
  await expect(servePredecessor(input)).resolves.toBe(verified);
  expect(install).toHaveBeenCalledTimes(1);
  expect(stage.mock.calls).toEqual([["https-stage"], ["https-cleanup"]]);
  expect(run).toHaveBeenCalledWith(
    "/usr/bin/systemctl",
    ["stop", "latex-renderer-ingress.service"],
    { timeout: 60000 },
  );
  expect(run).toHaveBeenCalledTimes(2);
  run.mockClear();
  prepare.mockRejectedValueOnce(new Error("before start"));
  await expect(servePredecessor(input)).rejects.toThrow("before start");
  expect(run).not.toHaveBeenCalled();
  prepare.mockImplementationOnce((context) => {
    context.startingIngress();
    throw new Error("probe failed");
  });
  await expect(servePredecessor(input)).rejects.toThrow("probe failed");
  expect(run).toHaveBeenCalledTimes(2);
  prepare.mockImplementation((context) => {
    context.startingIngress();
    return Promise.resolve(verified);
  });
  paused.mockReturnValueOnce(false);
  await expect(servePredecessor(input)).rejects.toThrow();
  run.mockReturnValue("active");
  await expect(servePredecessor(input)).rejects.toThrow();
});

it("requires a fresh frozen handoff and binds both phases without staging paths", () => {
  expect(servingBinding(pair, {})).toBeUndefined();
  expect(() => servingBinding(undefined, env)).toThrow();
  expect(() => servingBinding({ ...pair }, env)).toThrow();
  expect(() =>
    servingBinding(pair, { ...env, GITHUB_SHA: previous.commit }),
  ).toThrow();
  const saved = servingBinding(pair, env);
  expect(
    servingBinding(
      Object.freeze({
        ...pair,
        previous: Object.freeze({ ...previous, artifact: "/private/second" }),
      }),
      env,
    ),
  ).toEqual(saved);
  for (const change of [
    { GITHUB_RUN_ATTEMPT: "3" },
    { HTTPS_PREDECESSOR_ID: "74" },
    { HTTPS_BUILDS_DIGEST: sha256("other") },
    { HTTPS_PREDECESSOR_GUEST: "false" },
  ])
    expect(servingBinding(pair, { ...env, ...change })).not.toEqual(saved);
});

function records(architecture: string) {
  const units = [
    "update-manager.service",
    "update-manager.socket",
    "update-refresh.timer",
  ].map((suffix, i) => ({
    unit: "latex-renderer-" + suffix,
    enabled: "enabled",
    active: i === 0,
  }));
  const common = {
    architecture,
    baseline,
    mode: "classic",
    units,
    serving: servingBinding(pair, env),
    commit: current.commit,
    digest: current.digest,
  };
  const pause = {
    ...common,
    phase: "paused",
    slot: "1".repeat(64),
    boot: "1".repeat(32),
    policy: "fenced",
    passiveInstall: true,
    lockBusy: true,
    installedLatest: "up-to-date",
    managedLatest: "unavailable",
    before: units.map((unit, i) => ({ ...unit, active: i !== 1 })),
    version: "1.13.0~rc.10",
    verifier: "regular",
  };
  const result = {
    ...flags,
    architecture,
    commit: previous.commit,
    digest: previous.digest,
    slot: "2".repeat(64),
    nativePackage: sha256("deb").slice(7),
    worker: "3".repeat(64),
    oldConfig: "4".repeat(64),
    oldRecord: "5".repeat(64),
    runtime: {
      generation: "node-26.13.0-corepack-0.34.6",
      node: "6".repeat(64),
      corepack: "7".repeat(64),
    },
    recovery: "rp-1700000000000-123456789abc",
    ciphertext: "8".repeat(64),
    schema: 50,
  };
  const served = {
    ...common,
    phase: "serving-a",
    boot: "2".repeat(32),
    slot: result.slot,
    policy: "complete",
    result,
    notify: true,
    render: true,
    routesVerified: true,
    recoveryVerified: true,
    listenerStopped: true,
  };
  return [pause, served] as const;
}

// Run the shell routing, capture, real jq filter and EXIT trap. The timeout
// function consumes every simulated container command without executing it.
const shell = `
timeout() {
  [[ $3 == docker ]] || return 98
  if [[ $4 == volume && $5 == rm ]]; then
    [[ $2 =~ ^[1-9][0-9]?s$ && \${2%s} -le 90 ]] || return 97
    echo "volume-limit $2" >> "$RUNNER_TEMP/calls"
  fi
  shift 3
  echo "$stage $*" >> "$RUNNER_TEMP/calls"
  case "$*" in
    *State.ExitCode*) echo 130 ;;
    *State.StartedAt*) echo "$stage" ;;
    *"show --property=InvocationID"*) echo id ;;
    *"uname -m") uname -m ;;
    *findmnt*) echo tmpfs ;;
    *"dpkg --print-architecture") echo "$CI_ARCHITECTURE" ;;
    *"sha256sum /ci-native/"*)
      if [[ $FAULT == digest ]]; then echo wrong; else sha256sum "$RUNNER_TEMP"/transition-repo/*.deb; fi ;;
    *"sha256sum /assets/"*) echo "$B_DIGEST" ;;
    *"head -c 16385 /var/lib/transition.jsonl")
      if [[ $stage == pause ]]; then head -n 1 "$RUNNER_TEMP/mock"; else cat "$RUNNER_TEMP/mock"; fi ;;
    *"/run/transition-stage") echo "$DETAIL" ;;
    *TRANSITION_PHASE=apply*)
      echo 'https-encrypted-restore {"private":"data"}'
      echo 'private exception' >&2
      if [[ -n $PUBLIC ]]; then echo "$PUBLIC"; fi
      if [[ $FAULT == apply ]]; then return 75; fi ;;
    "volume rm "*) if [[ $FAULT == destroy ]]; then return 1; fi
      if [[ $FAULT == timeout ]]; then return 124; fi ;;
    "volume ls "*) if [[ $FAULT == remaining ]]; then echo private; fi ;;
  esac
}
source "$0"
`;

function driver(
  arch: string,
  lines: readonly unknown[],
  change: Record<string, string> = {},
) {
  const root = mkdtempSync(join(tmpdir(), "serving-case-"));
  try {
    const directory = join(root, "transition-assets/https-predecessor");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "builds.json"), receipt);
    mkdirSync(join(root, "transition-repo"));
    const filename =
      change.FAULT === "name"
        ? "package.deb"
        : "n624-latex_1.13.0~rc.10_" + arch + ".deb";
    writeFileSync(join(root, "transition-repo", filename), "deb", {
      mode: 0o644,
    });
    writeFileSync(
      join(root, "mock"),
      lines.map((line) => JSON.stringify(line) + "\n").join(""),
    );
    const result = spawnSync(
      "bash",
      [
        "-euc",
        shell,
        "deploy/ci/test-hosts/container-restart.sh",
        "debian",
        "image@" + sha256("image"),
        "classic",
      ],
      {
        env: {
          PATH: "/usr/bin:/bin",
          ...env,
          CI_ARCHITECTURE: arch,
          RUNNER_TEMP: root,
          B_DIGEST: current.digest.slice(7),
          FAULT: "",
          PUBLIC: "",
          DETAIL: "https-recovery",
          ...change,
        },
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const read = (name: string) => readFileSync(join(root, name), "utf8");
    expect(existsSync(join(root, "serving-a.jsonl"))).toBe(false);
    expect(existsSync(join(root, "serving-a.jsonl.next"))).toBe(false);
    return {
      ...result,
      calls: read("calls"),
      evidence: read("transition.jsonl")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { phase: string }),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const linux = it.skipIf(process.platform !== "linux");
linux.each(["name", "digest"])(
  "rejects a wrong native package %s before provision",
  (fault) => {
    const result = driver("amd64", records("amd64"), { FAULT: fault });
    expect(result.status).not.toBe(0);
    expect(result.evidence[0]).toEqual({
      phase: "failed",
      stage: "https-package-" + fault,
      status: 1,
    });
    expect(result.calls).not.toContain("provision-update-host");
  },
);

linux("keeps a removal timeout distinct from a residual volume", () => {
  const result = driver("amd64", records("amd64"), { FAULT: "timeout" });
  expect(result.status).toBe(1);
  expect(result.evidence.slice(-2)).toEqual([
    { phase: "failed", stage: "destroy/volumes-timeout", status: 1 },
    { phase: "failed", stage: "destroy", status: 1 },
  ]);
  expect(result.calls).not.toContain("volume ls");
});

linux.each([
  ["https-deb-owner", "apply/https-deb-owner"],
  ["https-deb-mode", "apply/https-deb-mode"],
  ["https-deb-match", "apply/https-deb-match"],
  ["https-preflight", "apply/https-preflight"],
  ["https-payload", "apply/https-payload"],
  ["https-updater", "apply/https-updater"],
  ["https-image-node", "apply/https-image-node"],
  ["https-trial-smoke", "apply/https-trial-smoke"],
  ["https-trial-smoke-render", "apply/https-trial-smoke-render"],
  ["https-trial-smoke-render-private", "apply"],
  ["config-smoke-login", "apply"],
  ["ingress-helper", "apply"],
  ["https-confirm", "apply/https-confirm"],
  ["https-point-check", "apply/https-point-check"],
  ["https-gateway-pid", "apply/https-gateway-pid"],
  ["https-gateway-cwd", "apply/https-gateway-cwd"],
  ["https-gateway-exe", "apply/https-gateway-exe"],
  ["https-gateway-tcp", "apply/https-gateway-tcp"],
  ["https-gateway-owner", "apply/https-gateway-owner"],
  ["https-gateway-unit", "apply/https-gateway-unit"],
  ["https-gateway-proc", "apply/https-gateway-proc"],
  ["https-gateway-activation-tcp", "apply/https-gateway-activation-tcp"],
  ["https-gateway-systemd-fd", "apply/https-gateway-systemd-fd"],
  ["https-gateway-systemd-fd-private", "apply"],
  ["https-gateway-fd", "apply/https-gateway-fd"],
  ["https-gateway-inode", "apply/https-gateway-inode"],
  ["https-ingress-files", "apply/https-ingress-files"],
  ["https-ingress-confirm", "apply/https-ingress-confirm"],
  ["https-gateway-fd-private", "apply"],
  ["ingress-timer-live-stale", "apply"],
  ["https-routes", "apply/https-routes"],
  ["https-policy-private", "apply"],
  ["config-tls", "apply"],
])("exports only the serving stage for %s", (detail, stage) => {
  const result = driver("amd64", records("amd64"), {
    FAULT: "apply",
    DETAIL: detail,
  });
  expect(result.status).toBe(75);
  expect(result.evidence[0]).toEqual({ phase: "failed", stage, status: 75 });
  expect(result.stdout + result.stderr).toBe("");
});

linux(
  "refuses leftover volumes even after a successful removal command",
  () => {
    const result = driver("amd64", records("amd64"), { FAULT: "remaining" });
    expect(result.status).toBe(1);
    expect(result.evidence.slice(-2)).toEqual([
      { phase: "failed", stage: "destroy/volume-check", status: 1 },
      { phase: "failed", stage: "destroy", status: 1 },
    ]);
    expect(JSON.stringify(result.evidence)).not.toMatch(/private|destroyed/);
  },
);
linux.each(["amd64", "arm64"])(
  "ends the %s guest after verified A and destruction",
  (arch) => {
    const lines = records(arch);
    const { recovery, ciphertext, schema } = lines[1].result;
    const logs = [
      "https-builds-guest " +
        JSON.stringify({
          ...flags,
          phase: "apply",
          predecessorGuest: true,
          architecture: arch,
          receipt: env.HTTPS_BUILDS_DIGEST,
          previous: previous.digest,
          current: current.digest,
        }),
      "https-encrypted-restore " +
        JSON.stringify({
          architecture: arch,
          version: previous.tag.slice(1),
          commit: previous.commit,
          digest: previous.digest,
          recovery,
          ciphertext,
          sqliteUserVersion: 0,
          schema,
          storageFiles: 1,
          database: true,
          ownerLogin: true,
          logout: true,
          freshRender: true,
          ...flags,
        }),
    ].join("\n");
    const result = driver(arch, lines, { PUBLIC: logs });
    expect(result.status, result.stderr).toBe(0);
    const deb = "n624-latex_1.13.0~rc.10_" + arch + ".deb";
    expect(result.calls).toContain(
      "CI_NATIVE_PACKAGE_SHA256=" + sha256("deb").slice(7),
    );
    expect(result.calls).toContain(
      "install -o root -g root -m 0644 /repo/" + deb + " /ci-native/" + deb,
    );
    expect(result.calls).toContain("volume-limit 90s");
    expect(result.stdout).toBe(logs + "\n");
    expect(result.stderr).toBe("");
    expect(result.calls).toContain(
      "volume ls --quiet --filter name=stage0-host-",
    );
    expect(result.calls.match(/TRANSITION_PHASE=\w+/g)).toEqual([
      "TRANSITION_PHASE=pause",
      "TRANSITION_PHASE=apply",
    ]);
    expect(result.calls.match(/-e HTTPS_PREDECESSOR_GUEST/g)).toHaveLength(2);
    expect(result.calls.match(/ stop stage0-host-/g)).toHaveLength(1);
    expect(result.calls).not.toMatch(
      /hostname_acceptance|ingress_evidence|font-guest|afterOnlineBoot/,
    );
    expect(result.evidence).toEqual([
      lines[0],
      { ...lines[1], previousRun: "41/1" },
      { phase: "destroyed", guest: true, volumes: true, image: true },
    ]);
  },
);

linux(
  "rejects missing pins, wrong callers, and failed preparation or destruction",
  () => {
    const lines = records("amd64");
    for (const change of [
      { HTTPS_PREDECESSOR_ID: "" },
      { HTTPS_BUILDS_DIGEST: sha256("wrong") },
      { GITHUB_WORKFLOW_REF: "release" },
      { HOSTNAME_ACCEPTANCE: "true" },
      { TRANSITION_BASELINE: "latest" },
      { INGRESS_REHEARSAL: "false" },
    ]) {
      const result = driver("amd64", lines, change);
      expect(result.status).not.toBe(0);
      expect(result.calls).not.toContain("provision-update-host");
    }
    const failed = driver("amd64", lines, { FAULT: "apply" });
    expect(failed.status).toBe(75);
    expect(failed.evidence[0]).toEqual({
      phase: "failed",
      stage: "apply/https-recovery",
      status: 75,
    });
    expect(failed.calls).not.toMatch(
      /journalctl|transition_failure|logs --tail/,
    );
    expect(failed.evidence.at(-1)?.phase).toBe("destroyed");
    const leaked = driver("amd64", lines, { FAULT: "destroy" });
    expect(leaked.status).toBe(1);
    expect(leaked.evidence.at(-1)).toEqual({
      phase: "failed",
      stage: "destroy",
      status: 1,
    });
  },
);

linux(
  "rejects mixed phases and unverified or excess evidence before retaining it",
  () => {
    const [pause, served] = records("amd64");
    for (const lines of [
      [pause],
      [pause, served, served],
      [served, pause],
      [{ ...pause, verifier: "symlink" }, served],
      [pause, { ...served, boot: pause.boot }],
      [pause, { ...served, listenerStopped: false }],
      [pause, { ...served, serving: { ...served.serving, transfer: "74" } }],
      ...[
        { commit: current.commit },
        { digest: current.digest },
        { nativePackage: "b".repeat(64) },
        { architecture: "arm64" },
        { qualified: true },
        { recovery: "" },
        { ciphertext: null },
        { worker: "0".repeat(64) },
        { unexpected: "private" },
      ].map((change) => [
        pause,
        { ...served, result: { ...served.result, ...change } },
      ]),
    ]) {
      const result = driver("amd64", lines);
      expect(result.status).not.toBe(0);
      expect(result.evidence.map((line) => line.phase)).toEqual([
        "failed",
        "destroyed",
      ]);
    }
  },
);
