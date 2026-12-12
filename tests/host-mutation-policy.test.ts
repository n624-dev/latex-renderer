import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { stageHostMutationBoot } from "../deploy/scripts/host-mutation-policy.mjs";
import { selectedBootRelease } from "../deploy/scripts/host-mutation-boot.mjs";
import { queueSetupRecoveryActivation } from "../deploy/scripts/setup-recovery-activation.mjs";

it.each(["ingress", "authentication"] as const)(
  "keeps the queued %s generation through the installed finish override",
  async (kind) => {
    const release = "/opt/latex-renderer/releases/A";
    const units = new Map<string, string>();
    await stageHostMutationBoot((name: string, contents: string) => {
      units.set(name, contents);
    });
    let args: string[] = [];
    const run = (_command: string, argv: string[]) => { args = argv; };
    queueSetupRecoveryActivation(kind, run, release);
    const unit = args.find((arg) => arg.startsWith("--unit="))?.slice(7);
    const override = units.get(`${unit}.service.d/30-host-mutation.conf`);
    expect(override).toMatch(/ExecStart=\nExecStart=.+host-mutation-boot\.sh finish\n/);
    const key = "--setenv=LATEX_RENDERER_RECOVERY_RELEASE=";
    const queued = args.find((arg) => arg.startsWith(key))?.slice(key.length);
    await expect(selectedBootRelease("finish", undefined, queued)).resolves.toBe(release);
    for (const invalid of [undefined, "/opt/latex-renderer/current", release + "/../B"])
      await expect(selectedBootRelease("finish", undefined, invalid)).rejects.toThrow(/selected release/);
    await expect(selectedBootRelease("finish", release + "B", queued)).rejects.toThrow(/selected release/);
    expect(() => queueSetupRecoveryActivation(kind, run, "/opt/latex-renderer/current")).toThrow();
  },
);

const history =
  spawnSync(
    "git",
    ["cat-file", "-e", "v1.7.2:deploy/scripts/updater-bootstrap.mjs"],
    {
      stdio: "ignore",
    },
  ).status === 0;
const setupHistory =
  spawnSync(
    "git",
    ["cat-file", "-e", "fd740415:deploy/scripts/setup-recovery-activation.mjs"],
    {
      stdio: "ignore",
    },
  ).status === 0;
const isolate =
  process.getuid?.() === 0
    ? ["--mount", "--propagation", "private"]
    : [
        "--map-user",
        "0",
        "--map-group",
        "1000",
        "--mount",
        "--propagation",
        "private",
      ];
const mounts =
  process.platform === "linux" &&
  spawnSync("unshare", [...isolate, "/usr/bin/true"], { stdio: "ignore" })
    .status === 0;

async function runFixture(action: string, ...args: string[]) {
  // Keep the Unix socket within Linux's sockaddr_un path limit.
  const root = await mkdtemp(join(tmpdir(), "hm-"));
  try {
    const result = spawnSync(
      "unshare",
      [
        ...isolate,
        process.execPath,
        "tests/fixtures/host-mutation-upgrade.mjs",
        action,
        root,
        ...args,
      ],
      { encoding: "utf8", timeout: 50_000 },
    );
    expect(result.status, result.stderr || result.error?.message).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it.skipIf(!mounts).each([
  "fresh",
  "migrated",
  "legacy",
  "legacy-managed",
  "legacy-placeholder",
  "legacy-with-protected",
])(
  "holds the direct deployment locks across policy installation on a %s host",
  (layout) => runFixture("direct", layout),
  55_000,
);

it.skipIf(!history || !mounts).each([
  [
    "upgrade",
    "runs the predecessor upgrade command with the application left in place",
  ],
  ["boot", "provisions both boot layouts through each durable service write"],
  ["identity", "requires the identity of the live descriptor for handoff"],
  [
    "account",
    "creates and validates the Updater account from the root-controller account set",
  ],
])("%s %s", (action) => runFixture(action), 55_000);

it.skipIf(!history || !mounts).each(["before", "after"])(
  "checks readiness when installation is interrupted %s the completion record",
  (side) => runFixture("interrupt", side),
  55_000,
);

it.skipIf(!setupHistory || !mounts)(
  "completes queued ingress recovery with the predecessor application selected",
  () => runFixture("ingress"),
  55_000,
);
