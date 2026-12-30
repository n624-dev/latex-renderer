import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { applyPreparationExitCode } from "../deploy/scripts/privileged-process-output.mjs";

const read = (path: string) => readFileSync(path, "utf8");

describe("application updater privilege boundary", () => {
  it.each([
    ["short", 15_000, 16],
    ["long", 60_000, 61],
    ["restore", 0, 1],
    ["other", 0, 1],
  ] as const)(
    "bounds start lock contention (%s)",
    async (scenario, wait, attempts) => {
      const controller = read("deploy/scripts/update-manager.mjs");
      const source = controller.slice(
        controller.indexOf("async function acquireStartLock("),
        controller.indexOf("function failedStepStatus("),
      );
      const busy =
        "Another application or TeX environment mutation is already running";
      expect(read("deploy/scripts/mutation-lock.mjs")).toContain(busy);
      const error = Object.assign(
        new Error(scenario === "restore" ? "Finish backup restore" : busy),
        { code: scenario === "other" ? "EACCES" : "MUTATION_LOCK_BUSY" },
      );
      let elapsed = 0;
      let calls = 0;
      const lock = {};
      const pending = runInNewContext(source + "\nacquireStartLock(60_000)", {
        performance: { now: () => elapsed },
        delay: (ms: number) => {
          elapsed += ms;
        },
        acquireMutationLock: () => {
          calls++;
          if (scenario === "short" && elapsed >= 15_000) return lock;
          throw error;
        },
      }) as Promise<unknown>;
      if (scenario === "short") await expect(pending).resolves.toBe(lock);
      else await expect(pending).rejects.toBe(error);
      expect(elapsed).toBe(wait);
      expect(calls).toBe(attempts);
    },
  );

  it.each([
    "legacy",
    "unknown-status",
    "old-protocol",
    "stale",
    "activating",
    "stale-rollback",
    "pending-apply",
    "pending-rollback",
    "valid",
  ] as const)(
    "executes the real helper dispatch without an unlocked mutation: %s",
    async (scenario) => {
      const script = read("deploy/scripts/update-manager-helper.mjs");
      const dispatch = script
        .slice(script.lastIndexOf("if (isMainModule(import.meta.url)) {"))
        .replace("if (isMainModule(import.meta.url)) {", "{");
      const preparationError = script.slice(
        script.indexOf("class ApplyPreparationError"),
        script.indexOf("async function prepareApplicationUpdate"),
      );
      const events: string[] = [];
      const helperProcess = { exitCode: 0, stderr: { write: () => true } };
      const current = "v1.0.0-aaaaaaaaaaaa";
      const stale = scenario === "stale" || scenario === "stale-rollback";
      const pending = scenario.startsWith("pending-");
      const request = {
        verb:
          scenario === "legacy"
            ? "apply"
            : scenario === "stale-rollback" || scenario === "pending-rollback"
              ? "rollback-locked"
              : "apply-locked",
        lockProtocol: scenario === "old-protocol" ? 1 : 2,
        expectedReleaseId: stale ? "v1.0.0-bbbbbbbbbbbb" : current,
        version: "1.1.0",
        stage: "fixture",
      };
      const run = runInNewContext(
        `(async()=>{${preparationError}\n${dispatch}})()`,
        {
          applyPreparationExitCode,
          process: helperProcess,
          redact: (text: string) => text,
          readRequest: () =>
            Promise.resolve(
              scenario === "unknown-status"
                ? { verb: "ingress-status", nonce: "a".repeat(32) }
                : request,
            ),
          helperMutationLock: null,
          recordStep: () => {},
          createHelperProgress: () => () => {},
          helperProgressPath: "/steps",
          appendFileSync: () => {},
          rmSync: () => {},
          writeFileSync: () => {},
          hasPendingUpdaterActivation: () => scenario === "activating",
          assertInstallationSettled: () => {
            expect(events).toEqual(["locked"]);
            if (pending)
              throw new Error("Recover installation before changing releases");
          },
          acquireInheritedMutationLock: () => {
            events.push("locked");
            return Promise.resolve({
              fd: 3,
              release: () => {
                events.push("released");
                return Promise.resolve();
              },
            });
          },
          installedRelease: () => Promise.resolve({ releaseId: current }),
          validReleaseId: (v: string) => v,
          validReleaseVersion: (v: string) => v,
          apply: () => {
            events.push("apply");
            return Promise.resolve();
          },
          rollback: () => {
            events.push("rollback");
            return Promise.resolve();
          },
        },
      ) as Promise<void>;
      if (scenario === "valid") {
        await run;
        expect(events).toEqual(["locked", "apply", "released"]);
        expect(helperProcess.exitCode).toBe(0);
      } else if (scenario === "unknown-status") {
        await expect(run).rejects.toThrow("Update helper verb is not allowed");
        expect(events).toEqual([]);
      } else if (scenario === "legacy") {
        await expect(run).rejects.toThrow(
          "Legacy unlocked helper request refused",
        );
        expect(helperProcess.exitCode).toBe(0);
        expect(events).toEqual([]);
      } else {
        // A locked request refused before any host change ends as a preparation
        // failure rather than a failed deployment.
        await run;
        expect(helperProcess.exitCode).toBe(applyPreparationExitCode);
        expect(events).toEqual(
          stale || pending || scenario === "activating"
            ? ["locked", "released"]
            : [],
        );
      }
    },
  );
  it("hands off mutation ownership using legacy-rejected verbs and inherited root descriptors", () => {
    const controller = read("deploy/scripts/update-manager.mjs"),
      helper = read("deploy/scripts/update-manager-helper.mjs"),
      launcher = read("deploy/scripts/update-manager-helper-launcher.sh");
    expect(controller).toContain("verb: `${request.verb}-locked`");
    expect(
      controller.indexOf("await operation.mutationLock.release()"),
    ).toBeLessThan(controller.indexOf('const child = spawn("/usr/bin/sudo"'));
    expect(controller).toContain("waitPrivilegedProcess");
    expect(controller).toContain("recoveringOperation = operation");
    const acquire = helper.indexOf(
      "helperMutationLock = await acquireInheritedMutationLock()",
    );
    expect(acquire).toBeGreaterThanOrEqual(0);
    expect(acquire).toBeLessThan(helper.indexOf('case "apply-locked":'));
    expect(helper).toContain("validReleaseId(request.expectedReleaseId)");
    expect(
      helper.match(/mutationLockFd = helperMutationLock\?\.fd/g),
    ).toHaveLength(2);
    expect(
      helper.match(
        /mutationLockFd === undefined \? \[\] : \[mutationLockFd\]/g,
      ),
    ).toHaveLength(2);
    expect(launcher).toContain("--property=KillMode=control-group");
    expect(launcher).toContain("--property=RuntimeMaxSec=2h");
    const files = JSON.parse(read("deploy/updater-files.json")) as string[];
    for (const name of [
      "inherited-mutation-lock.mjs",
      "privileged-process-output.mjs",
      "release-publication.mjs",
      "release-retention.mjs",
      "prepare-host.sh",
      "prune-production-artifacts.sh",
    ])
      expect(files).toContain(`deploy/scripts/${name}`);
    const driver = read("deploy/scripts/deploy-production-release.sh");
    expect(driver).toContain('sh "$tools_root/deploy/scripts/prepare-host.sh"');
    const prepare = read("deploy/scripts/prepare-host.sh");
    const capture = prepare.indexOf('release-retention.mjs" capture');
    expect(prepare.indexOf('direct-mutation-lock.mjs"')).toBeGreaterThan(0);
    expect(capture).toBeGreaterThan(
      prepare.indexOf('direct-mutation-lock.mjs"'),
    );
    expect(capture).toBeLessThan(
      prepare.indexOf('install-updater "$source_root"'),
    );
    expect(capture).toBeLessThan(prepare.indexOf('ln -sfn "$release_root"'));
    expect(driver).toContain(
      'sh "$tools_root/deploy/scripts/prune-production-artifacts.sh"',
    );
  });
  it("seals a fresh root bundle copy before rehashing and independently verifying it", () => {
    const helper = read("deploy/scripts/update-manager-helper.mjs");
    const section = helper.slice(
      helper.indexOf("async function prepareTrustedSource("),
      helper.indexOf("async function assertDeploymentIdentity("),
    );
    const copy = section.indexOf(
      "await copyRootReleaseBundle(bundle, trustedBundle)",
    );
    expect(copy).toBeGreaterThan(
      section.indexOf("const trustedBundle = join(rootStage, release.name)"),
    );
    expect(
      section.indexOf("await hashFile(trustedBundle, release.size)"),
    ).toBeGreaterThan(copy);
    expect(
      section.indexOf("return verifyAndExtractTrustedBundle("),
    ).toBeGreaterThan(copy);
    const probe = read("deploy/ci/restricted-release-extraction.mjs");
    expect(probe).toContain("await copyRootReleaseBundle(bundle, trusted)");
    expect(probe).toContain("assert.equal(copied.uid, 0)");
    expect(probe).toContain("assert.equal((await lstat(bundle)).uid, uid)");
  });
  it("keeps the sandbox and frozen bootstrap while extracting only after provenance/archive validation", () => {
    expect(
      read("deploy/systemd/latex-renderer-update-manager.service"),
    ).toContain("RestrictSUIDSGID=true");
    for (const file of [
      "deploy/scripts/update-manager.mjs",
      "deploy/scripts/update-manager-helper.mjs",
    ]) {
      const script = read(file);
      const start = script.indexOf(
        file.endsWith("helper.mjs")
          ? "async function verifyAndExtractTrustedBundle("
          : "async function prepareRelease(",
      );
      const section = script.slice(start);
      const extraction = section.indexOf("await prepareReleaseExtraction(");
      expect(extraction).toBeGreaterThan(
        section.indexOf(
          file.endsWith("helper.mjs")
            ? "await validateReleaseArchive("
            : "await validateArchive(",
        ),
      );
      expect(extraction).toBeGreaterThan(
        section.indexOf(
          file.endsWith("helper.mjs")
            ? "releaseAttestationArgs({"
            : "await downloadBundle(",
        ),
      );
      expect(section.slice(0, extraction)).not.toContain(
        'runLogged(operation, "tar",',
      );
    }
    expect(JSON.parse(read("deploy/updater-files.json")) as string[]).toContain(
      "deploy/scripts/release-extraction.mjs",
    );
    expect(read("deploy/ci/update-e2e.mjs")).toContain(
      "deploy/ci/restricted-release-extraction.mjs",
    );
    expect(read("deploy/scripts/prepare-host.sh")).toContain(
      "libarchive-tools is required",
    );
    expect(read("deploy/scripts/install-host.sh")).toContain(
      "libarchive-tools",
    );
  });
  it("keeps update builds on the isolated service's frozen store", () => {
    const worker = read("deploy/scripts/release-build-worker.mjs");
    expect(worker).toContain('CI: "true"');
    expect(worker).toContain("PNPM_CONFIG_STORE_DIR:");
    expect(worker).toContain('PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "error"');
    expect(worker).toContain('PNPM_CONFIG_FROZEN_LOCKFILE: "true"');
    expect(read("deploy/scripts/update-manager.mjs")).not.toContain("corepack");
  });
  it("keeps the controller non-root and limits its privileged IPC to one helper", () => {
    const manager = read("deploy/scripts/update-manager.mjs");
    const unit = read("deploy/systemd/latex-renderer-update-manager.service");
    expect(manager).toContain("Update Manager controller must not run as root");
    expect(manager).toContain(
      'const privilegedHelper = "/usr/local/libexec/latex-renderer-update-helper"',
    );
    expect(manager).toMatch(/spawn\(\s*"\/usr\/bin\/sudo"/);
    expect(manager).not.toContain('spawn("systemctl"');
    expect(manager).not.toContain('spawn("systemd-run"');
    expect(unit).toContain("User=latex-renderer-update");
    expect(unit).toContain("Group=latex-renderer");
    expect(unit).toContain("ProtectHome=true");
    expect(unit).toContain("ProtectSystem=strict");
    expect(unit).toContain(
      "GH_CONFIG_DIR=/var/lib/latex-renderer/update-manager/gh-config",
    );
    expect(unit).toContain("GH_PROMPT_DISABLED=1");
    expect(unit).toContain("PrivateDevices=true");
    expect(unit).toContain(
      "ReadWritePaths=/var/lib/latex-renderer/update-manager /run/latex-renderer",
    );
    expect(unit).not.toContain("ReadWritePaths=/opt/latex-renderer");
    expect(unit).not.toContain("ReadWritePaths=/etc/systemd/system");
    expect(unit).not.toContain("ReadWritePaths=/etc/apparmor.d");
  });

  it("validates helper verbs and derives all filesystem paths from fixed roots", () => {
    const helper = read("deploy/scripts/update-manager-helper.mjs");
    const launcher = read("deploy/scripts/update-manager-helper-launcher.sh");
    const sudoers = read("deploy/sudoers.d/latex-renderer-update");
    expect(helper).toContain("if (process.getuid?.() !== 0)");
    expect(helper).toContain('const repository = "n624-dev/latex-renderer"');
    expect(helper).toContain(
      'const stateRoot = "/var/lib/latex-renderer/update-manager"',
    );
    expect(helper).toContain(
      'const privilegedStagingRoot = "/opt/latex-renderer/update-staging"',
    );
    expect(helper).toContain(
      'const releaseRoot = "/opt/latex-renderer/releases"',
    );
    expect(helper).toContain("function directChild(root, name)");
    expect(helper).toContain('case "apply-locked":');
    expect(helper).toContain('case "rollback-locked":');
    expect(helper).toContain('case "bootstrap":');
    expect(helper).toContain('case "schedule-manager-restart":');
    expect(helper).toContain("Update helper verb is not allowed");
    expect(helper).toContain("Update staging identifier is invalid");
    expect(helper).toContain(
      "Staged release bundle digest does not match GitHub",
    );
    expect(helper).toContain(
      "Root-owned release bundle digest does not match GitHub",
    );
    expect(helper).toContain("githubCliEnvironment(rootStage)");
    expect(read("deploy/scripts/github-cli.mjs")).toContain("GH_CONFIG_DIR");
    expect(read("deploy/scripts/github-cli.mjs")).toContain(
      'GH_PROMPT_DISABLED: "1"',
    );
    expect(helper).toContain("await resolveGitHubCli(githubEnvironment)");
    expect(helper).toContain("executableFd: githubCli.fd");
    expect(helper).toContain("await githubCli.close()");
    expect(helper).toContain("releaseAttestationArgs({");
    expect(helper).toContain("commit: release.commit");
    const trust = read("deploy/scripts/release-attestation.mjs");
    expect(trust).toContain('"--source-ref"');
    expect(trust).toContain('"--source-digest"');
    expect(helper).not.toContain("request.command");
    expect(helper).not.toContain("request.path");
    expect(helper).not.toContain("request.url");
    expect(launcher).toContain("does not accept command-line arguments");
    expect(launcher).toContain(
      "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py updater-helper",
    );
    expect(launcher).toContain("/usr/bin/systemd-run --pipe --wait --collect");
    expect(launcher).not.toContain("flock");
    expect(read("deploy/scripts/privileged-runtime.py")).toMatch(
      /exclude\(mutation, MUTATION_PATH\)[^]*lock_helper\(stack,/,
    );
    expect(sudoers).toContain(
      "latex-renderer-update ALL=(root) NOPASSWD: NOSETENV: /usr/local/libexec/latex-renderer-update-helper",
    );
  });

  it("preserves the root release tree and only overlays declared build outputs", () => {
    const helper = read("deploy/scripts/update-manager-helper.mjs");
    const assembly = read("deploy/scripts/release-assembly.mjs");
    expect(helper).toContain("assembleBuildArtifacts");
    expect(helper).toContain("verifiedSource: source");
    expect(helper).toContain("buildSource: output");
    expect(helper).toContain("await sealControlTree(assembly, 0, runBuild)");
    expect(assembly).toContain("--include=/apps/*/dist/***");
    expect(assembly).toContain("--include=/packages/*/dist/***");
    expect(assembly).toContain("Build output symlink escapes the release");
    expect(assembly).toContain(
      "Build output contains a special filesystem entry",
    );
    expect(helper).toContain('["-R", "u=rwX,g=rX,o=", root]');
    expect(helper).toContain("assertSealedControlTree(target)");
  });
});
