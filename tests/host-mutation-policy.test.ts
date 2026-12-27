import { spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acquireDirectMutationLocks } from "../deploy/scripts/direct-mutation-lock.mjs";
import * as legacy from "../deploy/scripts/legacy-mutation-holder.mjs";
import { stageHostMutationBoot } from "../deploy/scripts/host-mutation-policy.mjs";
import { selectedBootRelease } from "../deploy/scripts/host-mutation-boot.mjs";
import { queueSetupRecoveryActivation } from "../deploy/scripts/setup-recovery-activation.mjs";

it("requires the validated release argument for authentication recovery", async () => {
  const release = "/opt/latex-renderer/releases/A";
  const queued = "/opt/latex-renderer/releases/B";
  await expect(selectedBootRelease("auth", release, queued)).resolves.toBe(
    release,
  );
  await expect(selectedBootRelease("auth", undefined, queued)).rejects.toThrow(
    /missing selected release/,
  );
  await expect(
    selectedBootRelease("auth", "/opt/latex-renderer/current", queued),
  ).rejects.toThrow(/selected release/);
});

it.each(["ingress", "authentication"] as const)(
  "keeps the queued %s generation through the installed finish override",
  async (kind) => {
    const release = "/opt/latex-renderer/releases/A";
    const units = new Map<string, string>();
    await stageHostMutationBoot((name: string, contents: string) => {
      units.set(name, contents);
    });
    let args: string[] = [];
    const run = (_command: string, argv: string[]) => {
      args = argv;
    };
    queueSetupRecoveryActivation(kind, run, release);
    const unit = args.find((arg) => arg.startsWith("--unit="))?.slice(7);
    const override = units.get(`${unit}.service.d/30-host-mutation.conf`);
    expect(override).toMatch(
      /ExecStart=\nExecStart=.+privileged-runtime\.py host-boot finish\n/,
    );
    const key = "--setenv=LATEX_RENDERER_RECOVERY_RELEASE=";
    const queued = args.find((arg) => arg.startsWith(key))?.slice(key.length);
    await expect(
      selectedBootRelease("finish", undefined, queued),
    ).resolves.toBe(release);
    for (const invalid of [
      undefined,
      "/opt/latex-renderer/current",
      release + "/../B",
    ])
      await expect(
        selectedBootRelease("finish", undefined, invalid),
      ).rejects.toThrow(/selected release/);
    await expect(
      selectedBootRelease("finish", release + "B", queued),
    ).rejects.toThrow(/selected release/);
    expect(() =>
      queueSetupRecoveryActivation(kind, run, "/opt/latex-renderer/current"),
    ).toThrow();
  },
);

it.skipIf(process.platform !== "linux")(
  "restores socket permissions when reopening the legacy lock fails",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hm-"));
    const socketDirectory = join(root, "socket");
    const openLegacyLock = legacy.openLegacyLock;
    const reopen = vi.spyOn(legacy, "openLegacyLock");
    try {
      await mkdir(socketDirectory);
      await chmod(socketDirectory, 0o770);
      await writeFile(join(socketDirectory, "mutation.lock"), "");
      const { uid, gid, mode } = await lstat(socketDirectory);
      reopen
        .mockImplementationOnce(openLegacyLock)
        .mockRejectedValueOnce(new Error("reopen"));
      await expect(
        acquireDirectMutationLocks({
          directory: join(root, "protected"),
          socketDirectory,
          rootUid: uid,
          gid,
        }),
      ).rejects.toThrow("reopen");
      expect(await lstat(socketDirectory)).toMatchObject({ uid, gid, mode });
    } finally {
      reopen.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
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
        ...(args[0] === "legacy-with-protected"
          ? ["--pid", "--fork", "--mount-proc"]
          : []),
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

it.skipIf(!mounts)(
  "prepares the standalone host bundle independently of the existing lock marker",
  () => runFixture("standalone"),
  55_000,
);

it
  .skipIf(!mounts)
  .each([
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

it("verifies the selected tools before starting each boot and refresh service", async () => {
  const generated = new Map<string, string>();
  await stageHostMutationBoot((name: string, contents: string) => {
    generated.set(name, contents);
  });
  const guard =
    "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py";
  const scripts =
    "/usr/bin/python3 -I -B -S /opt/latex-renderer/current/deploy/scripts/";
  const required = [
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "NODE_OPTIONS",
    "NODE_PATH",
    "PYTHONHOME",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "BASH_ENV",
    "ENV",
    "GCONV_PATH",
    "MALLOC_CHECK_",
    "MALLOC_PERTURB_",
    "MALLOC_TRACE",
  ];
  const check = (contents: string, expected: string) => {
    const starts: string[] = [];
    const unset = new Set<string>();
    for (const line of contents.split("\n")) {
      if (line === "ExecStart=") starts.length = 0;
      else if (line.startsWith("ExecStart=")) starts.push(line.slice(10));
      if (line.startsWith("ExecStartPre="))
        expect(line).toMatch(/^ExecStartPre=\/usr\/bin\/(?:true|false)$/);
      if (line === "UnsetEnvironment=") unset.clear();
      else if (line.startsWith("UnsetEnvironment="))
        for (const key of line.slice(17).split(" ")) unset.add(key);
    }
    expect(starts).toEqual([expected]);
    expect([...unset]).toEqual(expect.arrayContaining(required));
  };
  for (const [name, command] of Object.entries({
    "host-mutation": guard + " host-boot provision",
    "authentication-recovery": guard + " host-boot auth",
    "authentication-recovery-finish": guard + " host-boot finish",
    "host-runtime-recovery": guard + " runtime-refresh --recover",
    "host-runtime-refresh": guard + " runtime-refresh",
    "output-quota@": scripts + "renderer-project-quota.py serve",
    "status@": scripts + "passive-health.py",
  })) {
    const unit = `latex-renderer-${name}.service`;
    const override = generated.get(unit + ".d/30-host-mutation.conf");
    const base = name.endsWith("-finish")
      ? "[Service]\nExecStart=/usr/bin/false\n"
      : (generated.get(unit) ??
        (await readFile("deploy/systemd/" + unit, "utf8")));
    if (!name.endsWith("-finish")) check(base, command);
    if (name !== "host-mutation" && !name.endsWith("@")) {
      expect(override).toBeDefined();
      check(base + (override ?? ""), command);
      check("ExecStart=previous\n" + (override ?? ""), command);
    }
  }
});

it("checks all Updater and backup service commands including privileged prefixes", async () => {
  const guard =
    "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py";
  for (const [name, commands] of Object.entries({
    "update-manager": [
      `ExecStartPre=+${guard} updater-prepare`,
      `ExecStart=!${guard} updater-controller`,
    ],
    "update-recovery-gc": [`ExecStart=${guard} recovery-point gc`],
    "updater-recovery": [`ExecStart=${guard} updater-recover`],
    "updater-activate": [
      `ExecStart=${guard} updater-activation`,
      `ExecStopPost=${guard} updater-recover`,
      `ExecStopPost=${guard} updater-resume`,
    ],
    "backup-control@": [`ExecStart=${guard} backup request`],
    "backup-verify": [
      "ExecStartPre=-!/usr/bin/touch /var/lib/latex-renderer-backup-verification/audit-verify-${INVOCATION_ID}-start",
      "ExecStopPost=-!/usr/bin/touch /var/lib/latex-renderer-backup-verification/audit-verify-${INVOCATION_ID}-${SERVICE_RESULT}",
      `ExecStart=${guard} backup verify-latest`,
    ],
    backup: [
      "ExecStartPre=-!/usr/bin/touch /var/lib/latex-renderer-backup-verification/audit-create-${INVOCATION_ID}-start",
      "ExecStopPost=-!/usr/bin/touch /var/lib/latex-renderer-backup-verification/audit-create-${INVOCATION_ID}-${SERVICE_RESULT}",
      "ExecStart=/usr/local/bin/node deploy/scripts/backup.mjs --create-only",
      `ExecStartPost=!${guard} backup --retention-only`,
    ],
  })) {
    const text = await readFile(
      `deploy/systemd/latex-renderer-${name}.service`,
      "utf8",
    );
    expect(text.match(/^Exec.*$/gm)).toEqual(commands);
    expect(text).toMatch(
      /^UnsetEnvironment=.*LD_PRELOAD.*PYTHONPATH.*NODE_OPTIONS/m,
    );
  }
});

it("installs the host tools before publishing units in both setup paths", async () => {
  const before = (source: string, first: string, second: string) => {
    expect(source.indexOf(first)).toBeGreaterThanOrEqual(0);
    expect(source.indexOf(second)).toBeGreaterThan(source.indexOf(first));
  };
  const policy = await readFile(
    "deploy/scripts/host-mutation-policy.mjs",
    "utf8",
  );
  before(
    policy,
    "await installHostTools(slots, release)",
    "await prepareHostMutationPolicy(slots,",
  );
  expect(policy).toContain(
    "slots.atomic(join(hostToolDirectory, name), bytes, 0o755)",
  );
  const installer = await readFile(
    "deploy/scripts/install-updater.mjs",
    "utf8",
  );
  before(
    installer,
    '"deploy/scripts/updater-slot-entry.mjs"',
    "const bootstrap = await installHostMutationPolicy",
  );
  before(
    policy,
    "await policyDirectory(hostToolDirectory)",
    'slots.atomic(join(hostToolDirectory, "latex-renderer-updater-slot-entry.mjs")',
  );
  before(
    policy,
    '"latex-renderer-updater-slot-entry.mjs"',
    "slots.atomic(join(hostToolDirectory, name)",
  );
  expect(installer).not.toContain("slots.atomic(");
  expect(policy).toContain("journal.publish(path, bytes, mode, atomic)");
  const initial = await readFile(
    "deploy/scripts/server-setup-prepare.mjs",
    "utf8",
  );
  before(initial, "/deploy/scripts/privileged-runtime.py", "of entries)");
  const prepare = await readFile("deploy/scripts/prepare-host.sh", "utf8");
  before(
    prepare,
    "/deploy/scripts/privileged-runtime.py",
    "/deploy/systemd/*.service",
  );
});

it("requires matching protected and compatibility identities on transition retry", async () => {
  const { chmod, mkdir, symlink } = await import("node:fs/promises");
  const { acquireRootControllerMutationLock } =
    await import("../deploy/scripts/host-mutation-policy.mjs");
  const { prepareRuntimeMutationLockForPath } =
    await import("../deploy/scripts/mutation-lock.mjs");
  const root = await mkdtemp(join(tmpdir(), "root-retry-"));
  const directory = join(root, "protected"),
    socketDirectory = join(root, "socket");
  const paths = {
    directory,
    socketDirectory,
    rootUid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
  };
  try {
    await prepareRuntimeMutationLockForPath(directory, paths);
    await mkdir(socketDirectory);
    await chmod(socketDirectory, 0o1770);
    await symlink(
      join(directory, "mutation.lock"),
      join(socketDirectory, "mutation.lock"),
    );
    await expect(acquireRootControllerMutationLock(paths)).rejects.toThrow(
      /layout/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("pins the same checked tool view across legacy unit commands", async () => {
  const { stageLegacyUnitPolicy } =
    await import("../deploy/scripts/host-mutation-policy.mjs");
  const units = new Map<string, string>();
  await stageLegacyUnitPolicy((path: string, body: string) =>
    units.set(path, body),
  );
  const policy = (unit: string) =>
    units.get("latex-renderer-" + unit + ".service.d/zz-host-policy.conf");
  for (const name of [
    "image-refresh",
    "image-manager",
    "backup",
    "backup-verify",
    "backup-control@",
    "update-refresh",
    "authentication-recovery",
    "output",
  ]) {
    expect(policy(name)).toContain("BindReadOnlyPaths=@TOOLS@:/usr/local/bin");
    expect(policy(name)).toContain(
      "Environment=LATEX_RENDERER_TOOL_GENERATION=@TOOLS@",
    );
  }
  expect(policy("backup")).toMatch(
    /ExecStart=\nExecStart=!.* -I -B -S .+ backup --create-only\n/,
  );
  expect(policy("backup")).toMatch(
    /ExecStartPost=\nExecStartPost=!.* backup --retention-only\n/,
  );
  expect(policy("update-refresh")).toMatch(
    /ExecStart=\nExecStart=!.* legacy-unit run-update-refresh\n/,
  );
  expect(policy("output")).toMatch(
    /ExecStart=\nExecStart=.* -I -B -S .+ legacy-unit prepare-renderer-output\n/,
  );
  expect(policy("updater-recovery")).toMatch(
    /ExecCondition=.+ -I -B -S .+ recovery-allowed/,
  );
  expect(policy("update-manager")).toContain("FileDescriptorStoreMax=4");
  expect(policy("updater-activate")).toMatch(
    /ExecStopPost=.+ updater-recover\nExecStopPost=.+ updater-resume/,
  );
  expect(policy("image-manager")).toMatch(
    /ExecStartPre=.+ legacy-unit restore-managed-runtime/,
  );
  expect(policy("image-manager")).toMatch(
    /ExecStartPost=.+ legacy-unit wait-image-manager-http/,
  );
});

it("lets only the periodic checks store the digests of unchanged files", async () => {
  const { readdir } = await import("node:fs/promises");
  const { stageLegacyUnitPolicy } =
    await import("../deploy/scripts/host-mutation-policy.mjs");
  const guard = await readFile("deploy/scripts/privileged-runtime.py", "utf8");
  expect(guard).toContain('CHECKED_FILES = "/run/latex-renderer-checked"');
  const writers: string[] = [];
  for (const name of await readdir("deploy/systemd")) {
    if (!name.endsWith(".service")) continue;
    const unit = await readFile("deploy/systemd/" + name, "utf8");
    if (!unit.includes("latex-renderer-checked")) continue;
    writers.push(name);
    expect(unit.match(/^(?:User|Runtime)\w*=.*$/gm)).toEqual([
      "User=root",
      "RuntimeDirectory=latex-renderer-checked",
      "RuntimeDirectoryMode=0700",
      "RuntimeDirectoryPreserve=yes",
    ]);
  }
  expect(writers.sort()).toEqual([
    "latex-renderer-engine-idle.service",
    "latex-renderer-image-operation-watchdog.service",
  ]);
  // The generated overrides must keep the directory of these units.
  await stageLegacyUnitPolicy((name: string, contents: string) => {
    if (writers.some((unit) => name.startsWith(unit + ".d/")))
      expect(contents).not.toContain("RuntimeDirectory");
    expect(contents).not.toContain("latex-renderer-checked");
  });
});
