import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFile, type ExecFileSyncOptions } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverSetupChildEnvironment } from "../deploy/scripts/server-setup.mjs";
import { requireServerSetupRecoveryOrdering } from "../deploy/scripts/configure-authentication.mjs";
import { serverSetupUnits } from "../deploy/scripts/authentication-change.mjs";
import {
  controlService,
  verifyIdleActivation,
} from "../deploy/scripts/http-services.mjs";
import { queueSetupRecoveryActivation } from "../deploy/scripts/setup-recovery-activation.mjs";
import {
  recoverSetupRuntime,
  setupRuntimeRecoveryArgs,
} from "../deploy/scripts/setup-runtime-recovery.mjs";
import { withScopedContainerEngine } from "../deploy/scripts/on-demand-engine.mjs";
import { runtimeMode } from "../deploy/scripts/runtime-mode.mjs";
import { signedIngressTlsFixture } from "./fixtures/server-ingress.js";
const directories: string[] = [];

it.each(["lan-renew.timer", "lan-renew.service"])(
  "starts %s only after successful setup recovery",
  async (name) => {
    const unit = await readFile(
      new URL(`../deploy/systemd/latex-renderer-${name}`, import.meta.url),
      "utf8",
    );
    const guard = "latex-renderer-authentication-recovery.service";
    for (const directive of ["After", "Requires"]) {
      const units = unit.match(new RegExp(`^${directive}=(.*)$`, "m"))?.[1];
      expect(units?.split(/\s+/)).toContain(guard);
    }
  },
);

const fixtureAncestors = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: async (path: string) => {
      const info = await fs.lstat(path);
      // Model the controlled host ancestors while testing actual fixture modes.
      if (fixtureAncestors.has(path)) {
        info.mode &= ~0o022;
        info.uid = 0;
      }
      return info;
    },
  };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  fixtureAncestors.clear();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true });
});
async function fixture() {
  // Do not create root files or relax /tmp's permissions for this test. The
  // injected trusted UID applies only to this pure read-only boundary check.
  const root = await mkdtemp(join(tmpdir(), "setup-ca-fixture-"));
  directories.push(root);
  for (
    let ancestor = dirname(root);
    ancestor !== "/";
    ancestor = dirname(ancestor)
  )
    fixtureAncestors.add(ancestor);
  fixtureAncestors.add("/");
  await chmod(root, 0o700);
  const path = join(root, "ca.pem");
  await writeFile(path, "fixture CA content", { mode: 0o600 });
  await chmod(path, 0o600);
  return { root, path, uid: process.getuid?.() ?? 0 };
}

it.each(["deploy/apt/launcher.sh", "deploy/scripts/n624-latex-launcher.sh"])(
  "uses a system-trusted private CA through %s",
  async (source) => {
    const tls = signedIngressTlsFixture();
    const server = createServer(
      { cert: tls.certificate, key: tls.key },
      (request, response) => {
        response.statusCode = request.url === "/api/v1/health" ? 200 : 404;
        response.end(JSON.stringify({ status: "ok" }));
      },
    );
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test HTTPS port");
      const origin = `https://127.0.0.1:${address.port}`;
      const entry = "server/deploy/scripts/n624-latex-server.mjs";
      const launcher = join(tls.root, "n624-latex");
      await mkdir(join(tls.root, dirname(entry)), { recursive: true });
      await mkdir(join(tls.root, "runtime/bin"), { recursive: true });
      await symlink(process.execPath, join(tls.root, "runtime/bin/node"));
      const ingress = new URL(
        "../deploy/scripts/server-ingress.mjs",
        import.meta.url,
      );
      await writeFile(
        join(tls.root, entry),
        `
        import { checkIngressHttpsHealth } from ${JSON.stringify(ingress.href)};
        if (process.argv[2] !== "config") process.exit(3);
        await checkIngressHttpsHealth(process.argv[3]);
      `,
      );
      // Relocate the installed paths and give Linux OpenSSL a fixture trust
      // store. The real launcher's environment sanitization still runs.
      const installed = (
        await readFile(new URL("../" + source, import.meta.url), "utf8")
      )
        .replaceAll(
          "/usr/bin/env -i ",
          '/usr/bin/env -i SSL_CERT_FILE="$FIXTURE_CA" ',
        )
        .replace("/usr/bin/id -u", "echo 1000")
        .replace("root=/usr/lib/n624-latex", 'root="$FIXTURE_ROOT"')
        .replaceAll(
          "/opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs",
          `"$FIXTURE_ROOT/${entry}"`,
        )
        .replaceAll("/usr/local/bin/node", '"$FIXTURE_ROOT/runtime/bin/node"');
      const options = {
        timeout: 7000,
        env: {
          PATH: "/usr/bin:/bin",
          FIXTURE_ROOT: tls.root,
          FIXTURE_CA: tls.caPath,
          NODE_USE_SYSTEM_CA: "0",
          NODE_OPTIONS: "--no-such-ambient-option",
        },
      };
      const run = () =>
        promisify(execFile)(
          "/bin/sh",
          [launcher, "server", "config", origin],
          options,
        );
      await writeFile(launcher, installed);
      await expect(run()).resolves.toMatchObject({ stderr: "" });
      await writeFile(
        launcher,
        installed.replaceAll("NODE_USE_SYSTEM_CA=1", "NODE_USE_SYSTEM_CA=0"),
      );
      const rejected = run();
      await expect(rejected).rejects.toMatchObject({ code: 1 });
      await expect(rejected).rejects.toThrow("Ingress HTTPS health failed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      tls.cleanup();
    }
  },
);

it("sets system CA trust on both systemd recovery entry points", async () => {
  const boot = await readFile(
    new URL(
      "../deploy/systemd/latex-renderer-authentication-recovery.service",
      import.meta.url,
    ),
    "utf8",
  );
  expect(boot).toMatch(/^Environment=NODE_USE_SYSTEM_CA=1$/m);
  const run = vi.fn();
  const selected = "/opt/latex-renderer/releases/selected";
  queueSetupRecoveryActivation("ingress", run, selected);
  expect(run).toHaveBeenCalledWith(
    "/usr/bin/systemd-run",
    expect.arrayContaining([
      "--setenv=NODE_USE_SYSTEM_CA=1",
      `${selected}/deploy/scripts/server-setup-recovery.mjs`,
      "--finish-ingress-activation",
    ]),
    expect.anything(),
  );
});

it("activates and verifies sockets from the selected recovery release", async () => {
  const { root } = await fixture();
  const source = join(root, "selected");
  const scripts = join(source, "deploy/scripts");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "http-idle-server.mjs"), "");
  await writeFile(join(scripts, "passive-health.py"), "");
  const run = vi
    .fn<(...args: string[]) => string>()
    .mockReturnValue(
      "LoadState=loaded\nActiveState=active\nSubState=listening\n",
    );
  const services = { run, source, values: { HTTP_IDLE_ENABLED: "true" } };
  controlService("enable", "latex-renderer-api.service", services);
  controlService("start", "latex-renderer-api.service", services);
  expect(run).toHaveBeenCalledWith("enable", "latex-renderer-api.socket");
  expect(run).toHaveBeenCalledWith("start", "latex-renderer-api.socket");
  run.mockClear();
  verifyIdleActivation(services);
  expect(run.mock.calls.map((args) => args.at(-1))).toEqual([
    "latex-renderer-status.socket",
  ]);
});

it.each(["classic", "compact"])(
  "uses a scoped worker Docker helper during %s boot recovery",
  async (mode) => {
    const guard = await readFile(
      "deploy/systemd/latex-renderer-authentication-recovery.service",
      "utf8",
    );
    expect(guard).toContain("ProtectHome=true");
    expect(guard).toContain("NoNewPrivileges=true");
    expect(guard).not.toContain("BindReadOnlyPaths=/run/user");
    const image = `sha256:${"a".repeat(64)}`;
    const args = setupRuntimeRecoveryArgs(
      "/opt/latex-renderer/releases/v1.7.3",
      1234,
      mode,
      "confirm",
      image,
    );
    expect(args).toEqual(
      expect.arrayContaining([
        "--pipe",
        "--wait",
        "--property=Requires=user@1234.service",
        "--property=After=user@1234.service network-online.target",
        "--property=BindReadOnlyPaths=/run/user/1234",
        "--property=ProtectHome=tmpfs",
        "--property=ProtectSystem=strict",
        "--property=PrivateDevices=yes",
        "--setenv=NODE_USE_SYSTEM_CA=1",
      ]),
    );
    expect(args.slice(-3)).toEqual([mode, "confirm", image]);
    expect(
      setupRuntimeRecoveryArgs(
        "/opt/latex-renderer/current",
        1234,
        mode,
        "replace",
        image,
      ).slice(-3),
    ).toEqual([mode, "replace", image]);
  },
);

it.each([
  ["unsupported", "restore", undefined],
  ["classic", "unsupported", undefined],
  ["classic", "replace", "--help"],
  ["classic", "restore", ""],
])(
  "rejects invalid recovery requests before preparing a subprocess (%s, %s, %s)",
  async (mode, action, image) => {
    expect(() =>
      setupRuntimeRecoveryArgs(
        "/opt/latex-renderer/current",
        1000,
        mode,
        action,
        image,
      ),
    ).toThrow("Invalid privileged Runtime recovery request");
    const exec = vi.fn();
    const withEngine = vi.fn();
    await expect(
      recoverSetupRuntime(mode, action, image, { exec, withEngine }),
    ).rejects.toThrow("Invalid privileged Runtime recovery request");
    expect(exec).not.toHaveBeenCalled();
    expect(withEngine).not.toHaveBeenCalled();
  },
);

it("rejects unmanaged release paths and invalid worker UIDs", () => {
  expect(() =>
    setupRuntimeRecoveryArgs(
      "/opt/latex-renderer/releases/..",
      1000,
      "classic",
      "restore",
    ),
  ).toThrow("Invalid Runtime recovery release or worker UID");
  expect(() =>
    setupRuntimeRecoveryArgs(
      "/opt/latex-renderer/current",
      -1,
      "classic",
      "restore",
    ),
  ).toThrow("Invalid Runtime recovery release or worker UID");
});

it.each([
  ["confirm", "restore-managed-runtime.sh", "--confirm-initial-image"],
  ["replace", "image-manager.mjs", "--prepare-initial-runtime"],
  ["restore", "restore-managed-runtime.sh", "--cold"],
])(
  "passes compact activation settings through boot recovery for %s",
  async (action, script, flag) => {
    const image = action === "restore" ? undefined : `sha256:${"a".repeat(64)}`;
    const release = vi.fn(() => Promise.resolve());
    const prepare = vi.fn(() => Promise.resolve({ release }));
    const exec =
      vi.fn<
        (command: string, args: string[], options: ExecFileSyncOptions) => void
      >();
    await recoverSetupRuntime("compact", action, image, {
      exec,
      withEngine: (operation, values) =>
        withScopedContainerEngine(operation, values, { prepare }),
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(exec).toHaveBeenCalledTimes(2);
    const [wait, run] = exec.mock.calls;
    const selected = dirname(import.meta.dirname);
    expect(wait?.[1]).toEqual([
      `${selected}/deploy/scripts/wait-rootless-docker.sh`,
    ]);
    expect(run?.[1]).toEqual([
      `${selected}/deploy/scripts/${script}`,
      flag,
      ...(image ? [image] : ["--defer-rebuild"]),
    ]);
    for (const [, , options] of exec.mock.calls) {
      expect(runtimeMode(options.env)).toBe("compact");
      expect(options.env).toMatchObject({
        IMAGE_MANAGER_REPO_ROOT: selected,
        HTTP_IDLE_ENABLED: "true",
        WORKER_IDLE_ENABLED: "true",
        LATEX_RENDERER_RESTORE_LOCK_HELD: "1",
      });
    }
    expect(release).toHaveBeenCalledOnce();
  },
);

describe("prepared settings child environment", () => {
  it("also rejects recovery ordering missing fresh-host Web/HTTPS consumers", () => {
    const consumers = [
      ...serverSetupUnits,
      "latex-renderer-web.service",
      "latex-renderer-ingress.service",
    ];
    expect(() =>
      requireServerSetupRecoveryOrdering(
        serverSetupUnits.join(" "),
        "latex-renderer-authentication-recovery.service",
        consumers,
      ),
    ).toThrow("Compatible recovery ordering");
    expect(() =>
      requireServerSetupRecoveryOrdering(
        consumers.join(" "),
        "latex-renderer-authentication-recovery.service",
        consumers,
      ),
    ).not.toThrow();
  });
  it("requires the actually loaded selected-consumer recovery ordering, not merely an active old unit", () => {
    expect(() =>
      requireServerSetupRecoveryOrdering(
        serverSetupUnits.join(" "),
        "latex-renderer-authentication-recovery.service",
      ),
    ).not.toThrow();
    expect(() =>
      requireServerSetupRecoveryOrdering(
        "latex-renderer-admin-api.service latex-renderer-remote-mcp.service",
        "latex-renderer-authentication-recovery.service",
      ),
    ).toThrow("Compatible recovery ordering");
    expect(() =>
      requireServerSetupRecoveryOrdering(
        serverSetupUnits.join(" "),
        "network.target",
      ),
    ).toThrow("Compatible recovery ordering");
    expect(() => requireServerSetupRecoveryOrdering(null, null)).toThrow(
      "Compatible recovery ordering",
    );
    for (const missing of serverSetupUnits)
      expect(() =>
        requireServerSetupRecoveryOrdering(
          serverSetupUnits.filter((unit) => unit !== missing).join(" "),
          "latex-renderer-authentication-recovery.service",
        ),
      ).toThrow("Compatible recovery ordering");
  });
  it("does not forward ambient credentials, loader hooks or TLS-disable switches", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    vi.stubEnv("NODE_OPTIONS", "--require /untrusted-hook");
    vi.stubEnv("PRIVATE_API_TOKEN", "fixture-token");
    expect(await serverSetupChildEnvironment()).toEqual({
      PATH: "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
    });
  });
  it("retains only an explicitly selected bounded trusted CA path, not its contents", async () => {
    const f = await fixture(),
      result = await serverSetupChildEnvironment(f.path, f.uid);
    expect(result.NODE_EXTRA_CA_CERTS).toBe(f.path);
    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain("fixture CA content");
    expect(await readFile(f.path, "utf8")).toBe("fixture CA content");
  });
  it("refuses group-writable files/parents instead of chmodding them", async () => {
    const f = await fixture();
    await chmod(f.path, 0o660);
    await expect(serverSetupChildEnvironment(f.path, f.uid)).rejects.toThrow(
      "root-controlled regular file",
    );
    await chmod(f.path, 0o600);
    await chmod(f.root, 0o770);
    await expect(serverSetupChildEnvironment(f.path, f.uid)).rejects.toThrow(
      "root-controlled directories",
    );
  });
  it("resolves an explicitly selected symlink only to a trusted regular CA, never a directory", async () => {
    const f = await fixture(),
      alias = join(f.root, "alias");
    await symlink(f.path, alias);
    expect(
      (await serverSetupChildEnvironment(alias, f.uid)).NODE_EXTRA_CA_CERTS,
    ).toBe(f.path);
    await expect(serverSetupChildEnvironment(f.root, f.uid)).rejects.toThrow(
      "regular file",
    );
  });
  it("rejects relative paths and oversized or empty CA files without modifying them", async () => {
    const f = await fixture();
    await expect(
      serverSetupChildEnvironment("relative.pem", f.uid),
    ).rejects.toThrow("absolute path");
    await writeFile(f.path, "");
    await expect(serverSetupChildEnvironment(f.path, f.uid)).rejects.toThrow(
      "bounded",
    );
    await writeFile(f.path, Buffer.alloc(2 * 1024 ** 2 + 1));
    await expect(serverSetupChildEnvironment(f.path, f.uid)).rejects.toThrow(
      "bounded",
    );
    expect((await readFile(f.path)).length).toBe(2 * 1024 ** 2 + 1);
  });
});
