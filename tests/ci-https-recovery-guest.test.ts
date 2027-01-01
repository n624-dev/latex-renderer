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
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { sourceRef, workflowRef } from "../deploy/ci/https-builds-policy.mjs";
import { sha256 } from "../deploy/ci/test-hosts/https-pair.mjs";
import { baseline } from "../deploy/ci/test-hosts/transition.mjs";
import {
  checkedRecovery,
  recoveryBinding,
} from "../deploy/ci/test-hosts/https-recovery-guest.mjs";

const boots = ["a".repeat(32), "b".repeat(32), "c".repeat(32)] as const;
const commit = "d".repeat(40);
const version = [1, 13, 0].join(".") + "-rc.2";
const encode = (...items: unknown[]) =>
  items.map((item) => JSON.stringify(item) + "\n").join("");

function fixture(architecture: string) {
  const env = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "3",
    GITHUB_WORKFLOW_REF: workflowRef,
    GITHUB_REF: sourceRef,
    GITHUB_SHA: commit,
    SOURCE_COMMIT: commit,
    RELEASE_TAG: "v" + version,
    CI_UPDATE_BASELINE: "transition",
    TRANSITION_BASELINE: "earliest",
    TRANSITION_PHASE: "apply",
    TRANSITION_MODE: "classic",
    HOST_LABEL: "debian",
    CI_ARCHITECTURE: architecture,
    RECOVERY_CELL: "debian-" + architecture + "-classic",
    HTTPS_CONFIG_RECOVERY: "true",
    HTTPS_PREDECESSOR_GUEST: "false",
    HOSTNAME_ACCEPTANCE: "false",
    INGRESS_REHEARSAL: "true",
    RECOVERY_PACKAGE: sha256("deb"),
    RECOVERY_ARCHIVE: "sha256:" + sha256("archive"),
  };
  const shared = {
    architecture,
    commit,
    baseline,
    mode: "classic",
    digest: env.RECOVERY_ARCHIVE,
  };
  const applied = {
    ...shared,
    phase: "applied",
    policy: "complete",
    boot: boots[1],
    slot: sha256("slot"),
    data: true,
    render: true,
  };
  const prefix = [
    {
      ...shared,
      phase: "paused",
      policy: "fenced",
      boot: boots[0],
      slot: sha256("prior"),
      verifier: "symlink",
      version: version.replace("-rc.", "~rc."),
      passiveInstall: true,
      lockBusy: true,
    },
    { ...applied, phase: "ready", notify: true, restoredUnits: true },
    applied,
    {
      phase: "ingress-helper",
      boot: boots[1],
      image: "debian",
      controller: "strict",
      runtime: "registered",
      proc: true,
      cgroup: true,
      candidate: true,
      selected: true,
      rollback: false,
      updateRefusal: "rollback-incompatible",
    },
    {
      phase: "ingress-observer",
      boot: boots[1],
      profile: "completion-copy",
      proc: true,
      cgroup: true,
    },
  ] as const;
  const common = {
    runId: "42",
    attempt: "3",
    sourceRef,
    tag: env.RELEASE_TAG,
    architecture,
    commit,
    packageDigest: env.RECOVERY_PACKAGE,
    archive: env.RECOVERY_ARCHIVE,
    slot: applied.slot,
    recoveryOnly: true,
    qualified: false,
    published: false,
    application: sha256("B"),
    peer: sha256("certificate"),
    oldRecord: sha256("old record"),
    oldConfig: sha256("old config"),
  };
  const pending = {
    ...common,
    phase: "recording",
    failure: "unchanged-worker",
    controlGuard: "compatible",
    boot: boots[1],
    lock: sha256("first"),
    master: sha256("master"),
    files: sha256("files"),
    worker: sha256("unchanged"),
    journal: sha256("recording"),
    record: sha256("record"),
    config: sha256("config"),
  };
  const result = {
    ...common,
    phase: "https-config-recovered",
    boot: boots[2],
    lock: sha256("second"),
    retained: sha256("restoring"),
    initialWorker: sha256("start"),
    worker: sha256("end"),
    pendingDigest: sha256(encode(pending)),
    applicationRollbackProven: false,
    routes: true,
    cleared: true,
    scheduled: true,
    beforeTimer: true,
  };
  return { env, prefix, pending, result };
}

it("restricts the extra axis to individual branch cells without adding a dispatch input", () => {
  const workflow = readFileSync(
    ".github/workflows/installed-transition.yml",
    "utf8",
  );
  const gate = workflow
    .split("        recovery: >-")[1]
    ?.split("        exclude:")[0];
  for (const check of [
    "inputs.ingress_rehearsal",
    workflowRef,
    sourceRef,
    "github.sha == inputs.commit",
    "inputs.cell == 'debian-amd64-classic'",
    "inputs.cell == 'debian-arm64-classic'",
    "'[false,true]' || '[false]'",
  ])
    expect(gate).toContain(check);
  expect(workflow).toMatch(/exclude:\s+- recovery: true\s+hostname: true/);
  expect(workflow).toContain("matrix.recovery && '-config-recovery'");
  expect(workflow).toContain(workflowRef + "' && 1 || 7");
  expect(workflow).not.toMatch(/: write|continue-on-error/);
  for (const name of ["server-update-validation", "server-release"])
    expect(
      readFileSync(".github/workflows/" + name + ".yml", "utf8"),
    ).not.toMatch(/HTTPS_CONFIG_RECOVERY|config-recovery/);
  const { env } = fixture("amd64");
  for (const change of [
    { GITHUB_WORKFLOW_REF: "release" },
    { GITHUB_REF: "refs/heads/other" },
    { HOST_LABEL: "ubuntu" },
    { RECOVERY_CELL: "all" },
    { RECOVERY_CELL: "debian-arm64-classic" },
    { TRANSITION_MODE: "compact" },
    { TRANSITION_BASELINE: "latest" },
    { TRANSITION_PHASE: "pause" },
    { HTTPS_PREDECESSOR_GUEST: "true" },
    { HOSTNAME_ACCEPTANCE: "true" },
    { INGRESS_REHEARSAL: "false" },
    { HTTPS_CONFIG_RECOVERY: "false" },
    { GITHUB_RUN_ATTEMPT: "0" },
  ])
    expect(() => recoveryBinding({ ...env, ...change })).toThrow();
});

it("keeps the live negative control outside idle staging and before any historical seed", () => {
  const source =
    readFileSync("deploy/ci/test-hosts/ingress-fixture.mjs", "utf8").split(
      "export async function rehearseIngress",
    )[1] ?? "";
  let last = -1;
  for (const operation of [
    'stage("config-enable")',
    'run("/usr/bin/systemctl", "enable", unit)',
    'stage("config-services")',
    '"restart", ...fixtureRuntimeUnits()',
    '"prepare-observer"',
    '"start", unit',
    'python, "access", rollback',
    "assert(!worker)",
    "await locked(prepareRuntime)",
    "await recovery(journal, seed)",
    '"stop", unit',
    "return;",
    'stage("ingress-stopped")',
    "await seed(",
    "else retain()",
  ]) {
    const next = source.indexOf(operation, last + 1);
    expect(next, operation).toBeGreaterThan(last);
    last = next;
  }
  const guest = readFileSync(
    "deploy/ci/test-hosts/https-recovery-guest.mjs",
    "utf8",
  );
  expect(guest).toContain("control.retained.slot === slot");
  expect(guest).toContain("control.oldConfig");
  expect(guest).toContain("control.oldRecord");
  expect(guest).toContain("control.candidateConfig");
  expect(guest).not.toMatch(/systemctl|retain\(|\.seed\(/);
});

it("requires one canonical matched pair after the historical refusal and observer", () => {
  const { env, prefix, pending, result } = fixture("amd64");
  const input = encode(...prefix, pending);
  const output = encode(result);
  expect(checkedRecovery(input, output, env, boots)).toBe(
    encode(pending, result),
  );
  for (const change of [
    { runId: "41" },
    { attempt: "4" },
    { commit: "e".repeat(40) },
    { archive: "sha256:" + sha256("other") },
    { packageDigest: sha256("other") },
    { architecture: "arm64" },
    { sourceRef: "other" },
    { oldConfig: pending.config },
    { oldRecord: pending.record },
    { slot: sha256("prior") },
    { peer: sha256("other") },
    { lock: "0".repeat(64) },
    { key: "private" },
    { published: true },
    { qualified: true },
  ]) {
    expect(() =>
      checkedRecovery(
        encode(...prefix, { ...pending, ...change }),
        output,
        env,
        boots,
      ),
    ).toThrow();
    expect(() =>
      checkedRecovery(input, encode({ ...result, ...change }), env, boots),
    ).toThrow();
  }
  for (const change of [
    { beforeTimer: false },
    { scheduled: false },
    { cleared: false },
    { routes: false },
    { pendingDigest: sha256("different") },
    { lock: pending.lock },
    { initialWorker: pending.worker },
    { worker: result.initialWorker },
    { retained: pending.journal },
    { applicationRollbackProven: true },
  ])
    expect(() =>
      checkedRecovery(input, encode({ ...result, ...change }), env, boots),
    ).toThrow();
  for (const other of [
    "",
    input + encode(pending),
    input.slice(0, -1),
    encode(...prefix.slice(0, 4), pending),
    input.replace("rollback-incompatible", "host-unproven"),
    input.replace("completion-copy", "other"),
    input.replace("ingress-helper", "ingress-retained"),
    input.replace("ready", "applied"),
  ])
    expect(() => checkedRecovery(other, output, env, boots)).toThrow();
  for (const other of [
    "",
    output + output,
    output + " ".repeat(4096),
    encode(pending),
  ])
    expect(() => checkedRecovery(input, other, env, boots)).toThrow();
  expect(() =>
    checkedRecovery(input, output, env, [boots[0], boots[2], boots[1]]),
  ).toThrow();
});

// Exercise the real shell and runner filter. Intercept every Docker command.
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
    *"show --property=InvocationID"*)
      case $stage in
        boot) echo "$PAUSE" ;;
        restart-after-pause) echo "$APPLY" ;;
        restart-after-apply) echo "$FINAL" ;;
      esac ;;
    *"uname -m") uname -m ;;
    *findmnt*) echo tmpfs ;;
    *"dpkg --print-architecture") echo "$CI_ARCHITECTURE" ;;
    *"sha256sum /assets/"*) echo "$ARCHIVE" ;;
    *"head -c 16385 /var/lib/transition.jsonl")
      if [[ $FAULT == copy && $stage != pause ]]; then return 1; fi
      if [[ $stage == pause ]]; then head -n 1 "$RUNNER_TEMP/input"; else cat "$RUNNER_TEMP/input"; fi ;;
    *https-recovery-watch.py)
      cmp - "$RUNNER_TEMP/input" || return 92
      if [[ $FAULT == late ]]; then echo private >&2; return 75; fi
      cat "$RUNNER_TEMP/result" ;;
    *"/run/transition-stage")
      if [[ $FAULT == apply-unavailable ]]; then return 1; fi
      echo "$DETAIL" ;;
    *TRANSITION_PHASE=apply*) if [[ $FAULT == apply* ]]; then echo private; return 75; fi ;;
    "rm -f "*) if [[ $FAULT == apply-cleanup ]]; then return 1; fi ;;
    "volume rm "*) if [[ $FAULT == destroy ]]; then return 1; fi ;;
    "volume ls "*) if [[ $FAULT == apply-cleanup ]]; then return 124; fi ;;
    "image rm "*) if [[ $FAULT == apply-cleanup ]]; then return 1; fi ;;
  esac
}
source "$0"
`;

function exercise(architecture: string, fault = "", detail = "private") {
  const { env, prefix, pending, result } = fixture(architecture);
  const root = mkdtempSync(join(tmpdir(), "config-case-"));
  try {
    mkdirSync(join(root, "transition-repo"));
    mkdirSync(join(root, "transition-assets"));
    writeFileSync(join(root, "transition-repo/package.deb"), "deb");
    writeFileSync(
      join(
        root,
        "transition-assets/latex-renderer-server-" +
          version +
          "-managed.tar.gz",
      ),
      "archive",
    );
    writeFileSync(join(root, "input"), encode(...prefix, pending));
    writeFileSync(
      join(root, "result"),
      fault === "extra" ? encode(result, result) : encode(result),
    );
    const child = spawnSync(
      "bash",
      [
        "-euc",
        shell,
        "deploy/ci/test-hosts/container-restart.sh",
        "debian",
        "image@sha256:" + sha256("image"),
        "classic",
      ],
      {
        env: {
          ...env,
          PATH: dirname(process.execPath) + ":/usr/bin:/bin",
          RUNNER_TEMP: root,
          FAULT: fault,
          DETAIL: detail,
          ARCHIVE: sha256("archive"),
          PAUSE: boots[0],
          APPLY: boots[1],
          FINAL: boots[2],
        },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 10000,
      },
    );
    expect(child.error).toBeUndefined();
    const evidence = readFileSync(join(root, "transition.jsonl"), "utf8");
    const calls = readFileSync(join(root, "calls"), "utf8");
    expect(child.stdout + child.stderr + evidence).not.toContain("private");
    expect(calls).not.toMatch(
      /journalctl|transition_failure|logs --tail|hostname_acceptance|ingress_evidence.py expired|font-guest|afterOnlineBoot|TRANSITION_PHASE=recovered/,
    );
    for (const suffix of ["", ".next"])
      expect(existsSync(join(root, "config-recovery.jsonl" + suffix))).toBe(
        false,
      );
    return { status: child.status, calls, evidence, pending, result };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const linux = it.skipIf(process.platform !== "linux");
linux("keeps the original status when the stage cannot be read", () => {
  const result = exercise("amd64", "apply-unavailable");
  expect(result.status).toBe(75);
  expect(result.evidence).toBe(
    encode(
      { phase: "failed", stage: "apply/marker-unavailable", status: 75 },
      { phase: "destroyed", guest: true, volumes: true, image: true },
    ),
  );
});
linux.each([
  ["controller-apply", "apply/controller-apply"],
  ["candidate-smoke", "apply/candidate-smoke"],
  ["config-smoke-revocation", "apply/config-smoke-revocation"],
  ["https-trial-smoke-render", "apply"],
  ["https-gateway-fd", "apply"],
  ["https-pair-guard", "apply/https-pair-guard"],
  ["ingress-lock", "apply/ingress-lock"],
  ["ingress-timer-prepare-stale", "apply/ingress-timer-prepare-stale"],
  ["ingress-timer-live-query", "apply/ingress-timer-live-query"],
  ["ingress-service-live-invalid", "apply/ingress-service-live-invalid"],
  ["ingress-timer-live-private", "apply"],
  ["ingress-access-exec-start", "apply/ingress-access-exec-start"],
  ["ingress-observer-result", "apply/ingress-observer-result"],
  ["ingress-helper\nprivate", "apply"],
  ["ingress-private", "apply"],
  ["", "apply/marker-empty"],
])(
  "records %s without exposing guest output or losing successful cleanup",
  (detail, stage) => {
    const result = exercise("amd64", "apply", detail);
    expect(result.status).toBe(75);
    expect(result.evidence).toBe(
      encode(
        { phase: "failed", stage, status: 75 },
        { phase: "destroyed", guest: true, volumes: true, image: true },
      ),
    );
  },
);
linux.each([
  ["config-unit", "apply/config-unit"],
  ["config-service", "apply/config-service"],
  ["config-service-start", "apply/config-service-start"],
  ["config-service-reload", "apply/config-service-reload"],
  ["config-service-private", "apply"],
  ["config-classify", "apply/config-classify"],
  ["config-pair", "apply/config-pair"],
  ["config-selection", "apply/config-selection"],
  ["config-routes", "apply/config-routes"],
  ["config-seed", "apply/config-seed"],
  ["config-rejection", "apply/config-rejection"],
  ["config-append", "apply/config-append"],
  ["https-dispatch", "apply"],
  ["config-seed\nprivate", "apply"],
])(
  "keeps the first failure and reports each cleanup failure for %s",
  (detail, stage) => {
    const result = exercise("amd64", "apply-cleanup", detail);
    expect(result.status).toBe(1);
    expect(result.evidence).toBe(
      encode(
        { phase: "failed", stage, status: 75 },
        ...[
          "destroy/guest",
          "destroy/volume-check-timeout",
          "destroy/image",
          "destroy",
        ].map((stage) => ({ phase: "failed", stage, status: 1 })),
      ),
    );
  },
);
linux.each(["amd64", "arm64"])(
  "binds both restarts and teardown to the %s case",
  (architecture) => {
    const { status, calls, evidence, pending, result } = exercise(architecture);
    expect(status, evidence).toBe(0);
    expect(calls).toContain("volume-limit 90s");
    expect(calls.match(/ stop stage0-host-/g)).toHaveLength(2);
    expect(calls.match(/https-recovery-watch.py/g)).toHaveLength(1);
    expect(evidence).toBe(
      encode(pending, result, {
        phase: "destroyed",
        guest: true,
        volumes: true,
        image: true,
      }),
    );
  },
);
linux.each([
  ["apply", "apply"],
  ["copy", "config-copy"],
  ["late", "config-observe"],
  ["extra", "evidence"],
  ["destroy", "destroy"],
])("fails closed on %s", (fault, stage) => {
  const { status, evidence } = exercise("amd64", fault);
  expect(status).not.toBe(0);
  expect(evidence).toContain('"phase":"failed"');
  expect(evidence).toContain('"stage":"' + stage + '"');
  if (fault === "destroy")
    expect(evidence).not.toContain('"phase":"destroyed"');
  else expect(evidence).not.toContain('"phase":"https-config-recovered"');
});
