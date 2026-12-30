import assert from "node:assert/strict";
import { managedCandidate, managedStable } from "./fixtures/managed-version.js";
import { once } from "node:events";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  createProgress,
  startStep,
} from "../deploy/scripts/update-manager-state.mjs";
import { afterEach, expect, it, vi } from "vitest";
import {
  managedRelease,
  serverArchive,
  serverAsset,
  serverDirectory,
} from "../deploy/scripts/release-build-policy.mjs";
import * as versions from "../deploy/scripts/release-version.mjs";
import { downloadPublishedRelease } from "../deploy/scripts/managed-release.mjs";
import {
  controller,
  runBootstrap,
} from "../deploy/scripts/upgrade-updater.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../deploy/scripts/updater-slots.mjs";
import {
  requireTargetUpdater,
  updaterStatus,
} from "../deploy/scripts/updater-status.mjs";

const version = managedCandidate;
const commit = "a".repeat(40);
const repository = "n624-dev/latex-renderer";
const roots: string[] = [];
async function temporary() {
  const root = await mkdtemp(join(tmpdir(), "managed-release-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});

it.each([
  ["1.7.2", ""],
  ["1.7.4", ""],
  ["1.7.8-rc.2", ""],
  ["1.7.8", ""],
  [version, "-managed"],
  [managedStable, "-managed"],
  [managedStable.replace(/\.2\.3$/, ".0.0"), "-managed"],
])(
  "selects the published archive and original directory for %s",
  (target, suffix) => {
    expect(serverArchive(target)).toBe(
      `latex-renderer-server-${target}${suffix}.tar.gz`,
    );
    expect(serverDirectory(target)).toBe(`latex-renderer-server-${target}`);
  },
);

it.each(["1.7.4", version])(
  "requires an immutable explicit tag and matching archive digest for %s",
  async (target) => {
    const stage = await temporary();
    const name = serverArchive(target);
    const url = `https://github.com/${repository}/releases/download/v${target}/${name}`;
    const asset = {
      name,
      size: 4,
      browser_download_url: url,
      digest: "sha256:" + "0".repeat(64),
    };
    const release = {
      id: 0,
      draft: false,
      immutable: true,
      prerelease: versions.isReleaseCandidate(target),
      tag_name: "v" + target,
      assets: [asset],
    };
    const fetch = vi.fn((address: string) => {
      if (address === url) return new Response("test");
      const api = "https://api.github.com/repos/" + repository;
      if (address === api + "/releases/tags/v" + target)
        return Response.json(release);
      if (address === api + "/git/ref/tags/v" + target)
        return Response.json({ object: { type: "commit", sha: commit } });
      if (address.startsWith(api + "/attestations/"))
        return Response.json({ attestations: [] });
      throw new Error("Unexpected release endpoint");
    });
    vi.stubGlobal("fetch", fetch);
    const download = () => downloadPublishedRelease(target, stage);
    await expect(download()).rejects.toThrow("immutable");
    release.id = 123;
    release.tag_name = "v1.2.3";
    await expect(download()).rejects.toThrow("immutable");
    release.tag_name = "v" + target;
    release.immutable = false;
    await expect(download()).rejects.toThrow("immutable");
    release.immutable = true;
    asset.name =
      target === version
        ? serverDirectory(target) + ".tar.gz"
        : serverDirectory(target) + "-managed.tar.gz";
    await expect(download()).rejects.toThrow("Invalid immutable release asset");
    release.assets.push({ ...asset });
    asset.name = name;
    await expect(download()).rejects.toThrow("Invalid immutable release asset");
    release.assets[1] = { ...asset, name: "SHA256SUMS" };
    await expect(download()).rejects.toThrow("checksum mismatch");
    await rm(join(stage, name));
    asset.digest =
      "sha256:" + createHash("sha256").update("test").digest("hex");
    await expect(download()).rejects.toThrow("attestation missing");
  },
);

function section(source: string, start: string, end: string) {
  const first = source.indexOf("async function " + start + "(");
  const last = source.indexOf("async function " + end + "(", first);
  expect(first).toBeGreaterThan(-1);
  expect(last).toBeGreaterThan(first);
  return source.slice(first, last);
}

it("defers automatic Apply on the published v1.7.4 controller and selects the managed asset in both guarded processes", async () => {
  const tag = "v" + managedStable;
  const name = serverArchive(tag.slice(1));
  const startOperation = vi.fn();
  const extras: { name: string }[] = [];
  const context = {
    ...versions,
    serverArchive,
    serverAsset,
    repository,
    maxBundleBytes: 1024,
    startOperation,
    compareVersions: versions.compareReleaseVersions,
    resolveTagCommit: () => commit,
    installedRelease: () => ({ version: "1.7.4" }),
    managerState: { current: { policy: { mode: "automatic" } } },
    githubJson: () => ({
      tag_name: tag,
      draft: false,
      prerelease: false,
      immutable: true,
      assets: [
        ...extras,
        {
          name,
          size: 50,
          digest: "sha256:" + "b".repeat(64),
          browser_download_url: `https://github.com/${repository}/releases/download/${tag}/${name}`,
        },
      ],
    }),
  };
  const path = "deploy/scripts/update-manager.mjs";
  const legacy = execFileSync("git", ["show", "v1.7.4:" + path], {
    encoding: "utf8",
  });
  const refresh = runInNewContext(
    section(legacy, "fetchRelease", "githubJson") +
      section(legacy, "refreshPolicy", "startOperation") +
      "const checkRelease = fetchRelease; refreshPolicy",
    context,
  ) as () => Promise<unknown>;
  await expect(refresh()).resolves.toMatchObject({
    status: "unavailable",
    reason: `Release ${tag} has no latex-renderer-server-${managedStable}.tar.gz asset`,
  });
  expect(startOperation).not.toHaveBeenCalled();
  for (const [file, end] of [
    [path, "githubJson"],
    ["deploy/scripts/update-manager-helper.mjs", "hashFile"],
  ] as const) {
    const fetch = runInNewContext(
      section(await readFile(file, "utf8"), "fetchRelease", end) +
        "fetchRelease",
      context,
    ) as (target: string, required?: boolean) => Promise<unknown>;
    extras.push({ name: "SHA256SUMS" });
    await expect(fetch(tag.slice(1))).resolves.toMatchObject({ name, commit });
    extras.push({ name: serverDirectory(tag.slice(1)) + ".tar.gz" });
    await expect(fetch(tag.slice(1), true)).rejects.toThrow(/asset/);
    extras.length = 0;
  }
});

it("defers inherited automatic Apply but admits explicit application cutover", async () => {
  const source = await readFile("deploy/scripts/update-manager.mjs", "utf8");
  const policy = { mode: "automatic" };
  const saveOperation = vi.fn();
  const requireTargetUpdater = vi.fn();
  const release = vi.fn(async () => {});
  const api = runInNewContext(
    section(source, "refreshPolicy", "finishOperation") +
      "({ refreshPolicy, apply: () => startOperation('apply', 'v" +
      managedStable +
      "') })",
    {
      performance: globalThis.performance,
      managerState: {
        current: { policy },
        update: (fn: (state: { policy: typeof policy }) => unknown) =>
          fn({ policy }),
      },
      checkRelease: () => ({ version: managedStable, installable: true }),
      installedRelease: () => ({ version: "1.7.4" }),
      compareVersions: versions.compareReleaseVersions,
      managedRelease,
      requireWritableState: vi.fn(),
      activeOperationId: () => null,
      acquireMutationLock: () => ({ release }),
      requireActivationComplete: vi.fn(),
      policyRoot: "/policy",
      optionalStat: () => null,
      httpError: (status: number, code: string) => ({ status, code }),
      requireTargetUpdater,
      operationsRoot: "/operations",
      join,
      saveOperation,
      cleanupOperationLogs: vi.fn(),
      activity: { track: () => vi.fn() },
      operationView: (operation: unknown) => operation,
      createProgress,
      startStep,
      progressSteps: { apply: ["check"] },
      progressView: () => undefined,
    },
  ) as { refreshPolicy(): Promise<unknown>; apply(): Promise<unknown> };
  await expect(api.refreshPolicy()).resolves.toMatchObject({
    status: "available",
  });
  expect(saveOperation).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  await expect(api.apply()).resolves.toMatchObject({ type: "apply" });
  expect(requireTargetUpdater).toHaveBeenCalledWith("1.7.4", managedStable);
  expect(saveOperation).toHaveBeenCalledOnce();
});

async function fixture() {
  const root = await temporary();
  const slots = new UpdaterSlots(join(root, "updater"));
  const source = join(root, "source");
  await mkdir(join(source, "deploy/scripts"), { recursive: true, mode: 0o755 });
  const files = [
    "update-manager",
    "update-manager-helper",
    "updater-slot-entry",
  ].map((name) => "deploy/scripts/" + name + ".mjs");
  for (const file of files)
    await writeFile(join(source, file), "export {};", { mode: 0o644 });
  await writeFile(
    join(source, "deploy/updater-files.json"),
    JSON.stringify(files),
  );
  const envelope = await updaterEnvelope(source, { version, commit });
  const previous = await slots.stage(source, { ...envelope, version: "1.7.4" });
  await slots.nominate(previous);
  const path = join(source, ".latex-renderer-updater.json");
  await writeFile(path, JSON.stringify(envelope));
  const options = {
    download: vi.fn(() => Promise.resolve({ source, version, commit })),
    check: vi.fn(() => Promise.resolve()),
    systemctl: vi.fn<(verb: string) => string>(() => "0"),
    prepare: vi.fn(async () => {}),
    watch: vi.fn(async () => {}),
    run: vi.fn(async (verb: string) => {
      if (verb === "recover") await slots.recover();
      else {
        expect(verb).toBe("activate");
        await slots.begin();
        await slots.finish();
      }
    }),
  };
  const upgrade = () =>
    runBootstrap(slots, ["upgrade", "v" + version], options);
  return { slots, source, previous, path, envelope, options, upgrade };
}

it("requires the signed envelope identity and payload before nomination", async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    JSON.stringify({ ...f.envelope, commit: "c".repeat(40) }),
  );
  await expect(f.upgrade()).rejects.toThrow("signed release");
  await writeFile(f.path, JSON.stringify(f.envelope));
  await writeFile(
    join(f.source, "deploy/scripts/update-manager.mjs"),
    "changed",
  );
  await expect(f.upgrade()).rejects.toThrow("payload checksum");
  expect(f.options.run).not.toHaveBeenCalled();
  expect((await f.slots.state()).candidate).toBeNull();
});

it("reports the exact nominated retry while the download is unavailable", async () => {
  const f = await fixture();
  await f.slots.nominate(await f.slots.stage(f.source, f.envelope));
  const state = await f.slots.state();
  f.options.download.mockRejectedValueOnce(new Error("unavailable"));
  await expect(f.upgrade()).rejects.toThrow("unavailable");
  await expect(runBootstrap(f.slots, ["recover"], f.options)).rejects.toThrow(
    "sudo /usr/bin/n624-latex server updater-bootstrap upgrade " + version,
  );
  expect(await f.slots.state()).toEqual(state);
  expect(f.options.check).toHaveBeenLastCalledWith(
    f.previous,
    state.candidate,
    false,
  );
  await expect(f.upgrade()).resolves.toBe(state.candidate);
});

it("resumes nomination, requires recovery for pending activation and converges on the healthy target", async () => {
  const f = await fixture();
  const target = await f.slots.stage(f.source, f.envelope);
  await f.slots.nominate(target);
  await f.slots.begin();
  await expect(f.upgrade()).rejects.toThrow("recover first");
  expect(f.options.download).not.toHaveBeenCalled();
  await expect(runBootstrap(f.slots, ["recover"], f.options)).resolves.toBe(
    f.previous,
  );
  await expect(f.upgrade()).resolves.toBe(target);
  await expect(f.upgrade()).resolves.toBe(target);
  expect(f.options.check).toHaveBeenLastCalledWith(target, null, false);
  expect(f.options.run).toHaveBeenCalledTimes(2);
  const status = () =>
    updaterStatus({
      slots: f.slots,
      runningRoot: join(f.slots.root, "slots", target),
    });
  const apply = () => requireTargetUpdater("1.7.4", version, f.source, status);
  await expect(apply()).resolves.toBeUndefined();
  await writeFile(
    f.path,
    JSON.stringify({ ...f.envelope, commit: "b".repeat(40) }),
  );
  await expect(apply()).rejects.toThrow("before Apply");
  await f.slots.nominate(f.previous);
  await expect(apply()).rejects.toThrow("before Apply");
  await f.slots.begin();
  await expect(apply()).rejects.toThrow("before Apply");
});

it.each(["1.7.4", version])(
  "pins the verifier arguments and checks the extracted directory for %s",
  async (target) => {
    const stage = await temporary();
    const input = await temporary();
    const top = serverDirectory(target);
    const name = serverArchive(target);
    await mkdir(join(input, top));
    await writeFile(
      join(input, top, "package.json"),
      JSON.stringify({ version: target }),
    );
    const bytes = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", input, top]);
    const url = `https://github.com/${repository}/releases/download/v${target}/${name}`;
    const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const api = "https://api.github.com/repos/" + repository;
    const annotated = "c".repeat(40);
    vi.stubGlobal("fetch", (address: string) => {
      if (address === url) return new Response(new Uint8Array(bytes));
      if (address === api + "/releases/tags/v" + target)
        return Response.json({
          id: 123,
          draft: false,
          immutable: true,
          prerelease: versions.isReleaseCandidate(target),
          tag_name: "v" + target,
          assets: [
            { name, size: bytes.length, digest, browser_download_url: url },
          ],
        });
      if (address === api + "/git/ref/tags/v" + target)
        return Response.json({ object: { type: "tag", sha: annotated } });
      if (address === api + "/git/tags/" + annotated)
        return Response.json({ object: { type: "commit", sha: commit } });
      if (address === api + "/attestations/" + encodeURIComponent(digest))
        return Response.json({
          attestations: [{ bundle: { proof: "fixture" } }],
        });
      throw new Error("Unexpected endpoint");
    });
    const cli = await import("../deploy/scripts/github-cli.mjs");
    const verifier = join(input, "verifier");
    await writeFile(
      verifier,
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/args"\n',
      { mode: 0o755 },
    );
    const { open } = await import("node:fs/promises");
    const handle = await open(verifier, "r");
    const close = vi.fn(() => handle.close());
    vi.spyOn(cli, "resolveGitHubCli").mockResolvedValue({
      path: verifier,
      fd: handle.fd,
      close,
    });
    await expect(downloadPublishedRelease(target, stage)).resolves.toEqual({
      version: target,
      releaseId: 123,
      commit,
      source: join(stage, top),
    });
    expect(close).toHaveBeenCalledOnce();
    expect(
      (await readFile(join(stage, "gh-home/args"), "utf8")).trim().split("\n"),
    ).toEqual([
      "attestation",
      "verify",
      join(stage, name),
      "--bundle",
      join(stage, "attestation.jsonl"),
      "--repo",
      repository,
      "--signer-workflow",
      repository + "/.github/workflows/server-release.yml",
      "--source-ref",
      "refs/tags/v" + target,
      "--source-digest",
      commit,
      "--predicate-type",
      "https://slsa.dev/provenance/v1",
      "--deny-self-hosted-runners",
    ]);
    expect(await readFile(join(stage, top, "package.json"), "utf8")).toBe(
      JSON.stringify({ version: target }),
    );
  },
);

it.each([true, false])(
  "pairs service stops and starts during recovery and activation failures (compact %s)",
  async (compact) => {
    const { manualTransport } =
      await import("../deploy/scripts/updater-slot-entry.mjs");
    const f = await fixture();
    const listener = "latex-renderer-update-manager.socket";
    const service = "latex-renderer-update-manager.service";
    const active = new Set(compact ? [listener, service] : [service]);
    const history: string[] = [];
    const control = manualTransport(
      (verb: string, unit: string, property: string) => {
        if (verb === "show") {
          if (property === "--property=MainPID")
            return active.has(service) ? "42" : "0";
          if (property === "--property=ActiveState")
            return active.has(unit) ? "active" : "inactive";
          return compact ? "enabled" : "disabled";
        }
        if (unit === service && verb === "stop") {
          expect(active.has(listener)).toBe(false);
          expect(history.at(-1)).toBe("stop " + listener);
        }
        if (unit === service && verb === "start")
          expect(active.has(listener)).toBe(compact);
        history.push(verb + " " + unit);
        if (verb === "stop") active.delete(unit);
        else active.add(unit);
        return "";
      },
    );
    f.options.systemctl.mockImplementation((verb: string) => {
      if (verb !== "show") control(verb);
      return "0";
    });
    f.options.run.mockImplementationOnce(() => {
      expect(active.size).toBe(0);
      return Promise.reject(new Error("activation failed"));
    });
    await expect(f.upgrade()).rejects.toThrow("activation failed");
    expect(active.has(listener)).toBe(compact);
    expect(active.has(service)).toBe(true);
    expect((await f.slots.state()).candidate).toBeNull();
    await f.slots.nominate(await f.slots.stage(f.source, f.envelope));
    await f.slots.begin();
    await runBootstrap(f.slots, ["recover"], f.options);
    expect(active.has(listener)).toBe(compact);
    expect(active.has(service)).toBe(true);
    expect(f.options.check).toHaveBeenLastCalledWith(f.previous, null, true);
  },
);

it
  .skipIf(process.platform !== "linux")
  .each([
    "socket",
    "service",
    "partial",
    "published",
    "begin",
    "startup",
    "finish",
    "guard",
    "transient",
    "commit",
    "future",
    "cold",
  ])(
  "preserves the guarded policy and transport at %s",
  async (point) => {
    const root = await temporary();
    const execute = (phase: string) =>
      spawnSync(
        process.execPath,
        ["tests/fixtures/bootstrap-interruption.mjs", root, phase],
        { encoding: "utf8", timeout: 15_000 },
      );
    const result = execute(point);
    if (point === "future" || point === "cold") {
      expect(result.status, result.stderr).toBe(0);
      return;
    }
    expect(result.signal, result.stderr).toBe("SIGKILL");
    const image = join(root, "host-policy-verified.json");
    const inode = (await stat(image)).ino;
    for (const phase of ["bootstrap-boot", "bootstrap-resume"]) {
      const recovered = execute(phase);
      expect(recovered.status, recovered.stderr).toBe(0);
    }
    const slots = new UpdaterSlots(root);
    const state = await slots.state();
    expect(state.pending).toBeNull();
    expect(state.candidate).toBeNull();
    const target = ["finish", "commit", "transient"].includes(point);
    if (!target || point === "commit")
      expect((await stat(image)).ino).toBe(inode);
    expect((await slots.verify(state.current)).envelope.version).toBe(
      target ? managedStable : "1.7.8",
    );
    expect(
      await readFile(join(root, "tools/privileged-runtime.py"), "utf8"),
    ).toBe(target ? "target" : "previous");
    await expect(
      readFile(join(root, "host-policy-bootstrap.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
  50_000,
);

it
  .skipIf(process.platform !== "linux")
  .each(["intent", "begin", "rollback", "older", "policy"])(
  "recovers after a historical controller request (%s)",
  async (point) => {
    const root = await temporary();
    const result = spawnSync(
      process.execPath,
      ["tests/fixtures/historical-bootstrap.mjs", root, point],
      { encoding: "utf8", timeout: 35_000 },
    );
    expect(result.status, result.stderr).toBe(0);
  },
  40_000,
);

it.skipIf(process.platform !== "linux")(
  "checks bootstrap admission and the clean startup path under the real mutation lock",
  () => {
    execFileSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", "tests/updater-bootstrap-interlock.py"],
      { timeout: 15_000 },
    );
  },
  20_000,
);

it.skipIf(process.platform !== "linux")(
  "preserves a partially published guard image until setup and ingress evidence is clear",
  async () => {
    const root = await temporary();
    const execute = (phase: string) =>
      spawnSync(
        process.execPath,
        ["tests/fixtures/bootstrap-interruption.mjs", root, phase],
        { encoding: "utf8", timeout: 15_000 },
      );
    const interrupted = execute("partial");
    expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
    const files = [
      "host-policy-bootstrap.json",
      "host-policy-verified.json",
      "state.json",
      "units.json",
      "tools/privileged-runtime.py",
      "tools/install-github-cli.py",
      "tools/latex-renderer-updater-slot-entry.mjs",
      "tools/latex-renderer-updater-activation.mjs",
      "tools/latex-renderer-updater-transport.mjs",
    ];
    const snapshot = () =>
      Promise.all(
        files.map(async (file) => {
          const path = join(root, file);
          return [
            (await stat(path, { bigint: true })).ctimeNs,
            await readFile(path, "utf8"),
          ];
        }),
      );
    const before = await snapshot();
    const unlocked = execute("bootstrap-unlocked");
    expect(unlocked.status).toBe(1);
    expect(unlocked.stderr).toContain("Missing shared Updater mutation lock");
    expect(await snapshot()).toEqual(before);
    const store = join(root, "settings/installation-transaction");
    await mkdir(store, { recursive: true, mode: 0o700 });
    for (const [phase, name] of [
      ["upgrade", "journal.json"],
      ["recover", "ingress-reload.json"],
      ["bootstrap-boot", "journal.json.server-setup-tmp"],
      ["bootstrap-resume", "ingress-reload.json.server-setup-tmp"],
    ] as const) {
      const path = join(store, name);
      await writeFile(path, "local evidence", { mode: 0o600 });
      const blocked = execute(phase);
      expect(blocked.status, blocked.stderr).toBe(1);
      expect(blocked.stderr).toContain("Recover the pending setup transaction");
      expect(await readFile(path, "utf8")).toBe("local evidence");
      expect(await snapshot()).toEqual(before);
      await rm(path);
    }
    const resumed = execute("bootstrap-resume");
    expect(resumed.status, resumed.stderr).toBe(0);
    expect(
      await readFile(
        join(root, "tools/latex-renderer-updater-slot-entry.mjs"),
        "utf8",
      ),
    ).toBe("previous");
    await expect(
      stat(join(root, "host-policy-bootstrap.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
  45_000,
);

it.skipIf(process.platform !== "linux")(
  "checks the complete policy inventory and pending selection before recovery",
  async () => {
    const root = await temporary();
    const execute = (phase: string) =>
      spawnSync(
        process.execPath,
        ["tests/fixtures/bootstrap-interruption.mjs", root, phase],
        { encoding: "utf8", timeout: 15_000 },
      );
    const result = execute("begin");
    expect(result.signal, result.stderr).toBe("SIGKILL");
    const path = join(root, "host-policy-bootstrap.json");
    const saved = await readFile(path, "utf8");
    const files = [
      "state.json",
      "units.json",
      "host-policy-verified.json",
      "tools/privileged-runtime.py",
      "tools/latex-renderer-updater-slot-entry.mjs",
    ];
    const snapshot = () =>
      Promise.all(files.map((file) => readFile(join(root, file), "utf8")));
    const original = await snapshot();
    const record = JSON.parse(saved) as {
      activation: { previous: string };
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    };
    for (const invalid of [
      { schemaVersion: 2 },
      { owner: "installer" },
      { activation: { ...record.activation, compact: "yes" } },
      { activation: { ...record.activation, target: "b".repeat(64) } },
      { before: {} },
      { after: { ...record.after, extra: null } },
      {
        before: {
          ...record.before,
          [join(root, "tools/privileged-runtime.py")]: null,
        },
      },
    ]) {
      const bytes = JSON.stringify({ ...record, ...invalid });
      await writeFile(path, bytes);
      expect(execute("bootstrap-resume").stderr).toMatch(
        /transaction|recorded Updater selection/,
      );
      expect(await readFile(path, "utf8")).toBe(bytes);
      expect(await snapshot()).toEqual(original);
    }
    await writeFile(path, saved);
    for (const other of ["pending", "installer"]) {
      const conflict = join(root, `host-policy-${other}.json`);
      await writeFile(conflict, "{}");
      expect(execute("bootstrap-boot").stderr).toContain(
        "Conflicting host policy",
      );
      expect(await snapshot()).toEqual(original);
      await rm(conflict);
    }
    expect(execute("bootstrap-resume").status).toBe(0);
  },
  45_000,
);

it.skipIf(process.platform !== "linux").each([true, false])(
  "requires authenticated idle unless MainPID is in the pending managed slot (%s)",
  async (pending) => {
    const f = await fixture();
    const target = await f.slots.stage(f.source, f.envelope);
    await f.slots.nominate(target);
    await f.slots.begin();
    const activation = await import("../deploy/scripts/updater-activation.mjs");
    const read = vi
      .spyOn(activation, "readControllerState")
      .mockRejectedValue(new Error("unavailable"));
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {
        cwd: join(f.slots.root, "slots", pending ? target : f.previous),
        timeout: 10_000,
      },
    );
    const exited = once(child, "exit");
    try {
      await once(child, "spawn");
      const systemctl = vi.fn((verb: string) => {
        if (verb === "show") return String(child.pid);
        return "";
      });
      const recover = runBootstrap(f.slots, ["recover"], {
        ...f.options,
        systemctl,
      });
      if (pending) {
        await expect(recover).resolves.toBe(f.previous);
        expect(read).not.toHaveBeenCalled();
        expect(systemctl).toHaveBeenCalledWith(
          "stop",
          "latex-renderer-update-manager.service",
        );
      } else {
        await expect(recover).rejects.toThrow("unavailable");
        expect(read).toHaveBeenCalledOnce();
        expect(systemctl.mock.calls.every(([verb]) => verb === "show")).toBe(
          true,
        );
        expect((await f.slots.state()).pending).not.toBeNull();
      }
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  },
);

it("rechecks authenticated identity and operation state after idle PID turnover", async () => {
  const slot = "a".repeat(64);
  const state = {
    activeOperationId: null,
    persistenceError: null,
    lastError: null,
    installed: { version: "1.7.4" },
    policy: { mode: "notify" },
    updater: {
      running: { slotId: slot },
      selectedSlotId: slot,
      candidateSlotId: null,
      pending: false,
      status: "ready",
    },
  };
  const read = vi.fn(() => Promise.resolve(state));
  const pid = vi
    .fn(() => "42")
    .mockReturnValueOnce("0")
    .mockReturnValueOnce("41");
  const cwd = vi.fn(() =>
    Promise.resolve("/opt/latex-renderer/updater/slots/" + slot),
  );
  await controller(slot, null, false, read, pid, cwd);
  expect(read).toHaveBeenCalledTimes(3);
  expect(read).toHaveBeenLastCalledWith({ full: true });
  expect(cwd).toHaveBeenCalledWith("/proc/42/cwd");
  for (const change of [
    { activeOperationId: "busy" },
    { persistenceError: "busy" },
    { lastError: "failed" },
    { updater: { ...state.updater, pending: true } },
    { policy: { mode: "automatic" } },
  ])
    await expect(
      controller(
        slot,
        null,
        false,
        () => Promise.resolve({ ...state, ...change }),
        pid,
        cwd,
      ),
    ).rejects.toThrow();
  await expect(
    controller(
      slot,
      null,
      false,
      () => Promise.reject(new Error("authentication")),
      pid,
      cwd,
    ),
  ).rejects.toThrow("authentication");
});

it.each([1, 3])(
  "stops the listener again when another unit reopened it (%i times)",
  async (reopened) => {
    const { manualTransport } =
      await import("../deploy/scripts/updater-slot-entry.mjs");
    const listener = "latex-renderer-update-manager.socket";
    const service = "latex-renderer-update-manager.service";
    const active = new Set([listener, service]);
    let remaining = reopened;
    const transport = manualTransport(
      (verb: string, unit: string, property: string) => {
        if (verb === "show")
          return property === "--property=ActiveState"
            ? active.has(unit)
              ? "active"
              : "inactive"
            : "enabled";
        expect(verb).toBe("stop");
        active.delete(unit);
        // Another unit requires the listener, whose first client wakes the
        // controller again.
        if (unit === service && remaining > 0) {
          remaining -= 1;
          active.add(listener).add(service);
        }
        return "";
      },
    );
    if (reopened < 3) {
      transport("stop");
      expect(active.size).toBe(0);
    } else
      expect(() => {
        transport("stop");
      }).toThrow("Check the Update Manager socket transport");
  },
);

it("keeps a running controller for the initial authenticated idle check", async () => {
  const { manualTransport } =
    await import("../deploy/scripts/updater-slot-entry.mjs");
  const transport = manualTransport(
    (verb: string, _unit: string, property: string) => {
      expect(verb).toBe("show");
      if (property === "--property=MainPID") return "42";
      return property === "--property=UnitFileState" ? "enabled" : "inactive";
    },
  );
  transport("start");
});

it.skipIf(process.platform !== "linux")(
  "syncs a matching controller backup and replaces different state",
  async () => {
    const root = await temporary();
    const state = join(root, "state.json");
    const backup = JSON.stringify({ version: 1 });
    const restore = () =>
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      import cp from "node:child_process";
      import { readFileSync } from "node:fs";
      import { pathToFileURL } from "node:url";
      import { installDispatch } from "./deploy/scripts/updater-slot-entry.mjs";
      const [, root, input] = process.argv;
      const source = readFileSync("deploy/scripts/updater-bootstrap.mjs", "utf8");
      const program = source.split("const stateProgram = \`")[1].split("\`;")[0];
      const sources = new Map([[pathToFileURL(root + "/updater/bootstrap-v1/updater-bootstrap.mjs").href, source]]);
      const run = cp.execFileSync;
      cp.execFileSync = (file, args, options) => {
        if (file !== "/usr/sbin/runuser" || args[3] !== process.execPath) throw Error(file);
        return run(process.execPath, ["-e", args[5].replaceAll("/var/lib/latex-renderer/update-manager", root), "write"], options);
      };
      await installDispatch("recover", root, root, sources);
      cp.execFileSync("/usr/sbin/runuser", ["-u", "latex-renderer-update", "--", "/usr/local/bin/node", "-e", program, "write"], { input });
    `,
          root,
          backup,
        ],
        { timeout: 10_000 },
      );
    for (const [contents, mode] of [
      [backup, 0o640],
      ["{}", 0o640],
      [backup, 0o600],
    ] as const) {
      await rm(state, { force: true });
      await writeFile(state, contents, { mode });
      const before = await stat(state);
      restore();
      const after = await stat(state);
      expect(after.ino === before.ino).toBe(
        contents === backup && mode === 0o640,
      );
      expect(after.mode & 0o7777).toBe(0o640);
      expect(await readFile(state, "utf8")).toBe(backup);
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "reloads systemd when only the retained recovery directory remains",
  async () => {
    const result = spawnSync(
      process.execPath,
      [
        "tests/fixtures/bootstrap-interruption.mjs",
        await temporary(),
        "cleanup",
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(result.status, result.stderr).toBe(0);
  },
);

it.each([0, 150])(
  "waits for a consistent historical failure with %i ms state reads",
  async (cost) => {
    const source = await readFile(
      "tests/fixtures/historical-bootstrap.mjs",
      "utf8",
    );
    const loop = source.slice(
      source.indexOf("const deadline ="),
      source.indexOf("assert.ok(\n  failed.lastError"),
    );
    let now = 0,
      reads = 0,
      released = false,
      readsSinceRelease = 0;
    const result = runInNewContext(
      `(async () => { ${loop} return failed; })()`,
      {
        assert,
        performance: { now: () => now },
        delay: (ms: number) => {
          now += ms;
        },
        reply: {
          resolve: () => {
            released = true;
          },
        },
        state: () => {
          reads++;
          now += cost;
          if (!released)
            return { activeOperationId: "id", lastOperationOutcome: "running" };
          // The operation finished between reading its outcome and the active ID.
          const lastOperationOutcome =
            readsSinceRelease++ === 0 ? "running" : "failed";
          return { activeOperationId: null, lastOperationOutcome };
        },
      },
    ) as Promise<unknown>;
    await expect(result).resolves.toMatchObject({
      activeOperationId: null,
      lastOperationOutcome: "failed",
    });
    expect(readsSinceRelease).toBe(2);
    expect(now).toBeLessThan(15_000);
    if (!cost) expect(reads).toBeGreaterThan(100);
  },
);
