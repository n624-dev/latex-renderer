import { spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderServerIngressNginx,
  wrapManagedIngressNginx,
} from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { planManagedIngressMigration } from "../deploy/scripts/managed-ingress-layout.mjs";
import {
  assertManagedIngressRestored,
  ingressDigest,
} from "../deploy/scripts/managed-ingress-state.mjs";
import {
  managedIngressBackup,
  managedIngressPending,
  migrateManagedIngress,
  recoverManagedIngress,
  restoreManagedIngressBeforeStart,
} from "../deploy/scripts/managed-ingress-update.mjs";
import { predecessorIngress } from "./fixtures/managed-ingress.js";

const review = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
const current = wrapManagedIngressNginx(renderServerIngressNginx(review));
const gid = process.getgid?.() ?? 0;

describe("managed Nginx route migration", () => {
  let root: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "managed-nginx-update-"));
    path = join(root, "ingress.conf");
    await writeFile(path, predecessorIngress, { mode: 0o640 });
    await chmod(path, 0o640);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("installs the current setup output once and retains the previous file and permissions", async () => {
    const validate = vi.fn(async (staged: string) => {
      expect(await readFile(staged, "utf8")).toBe(current);
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
    });
    const reload = vi.fn(async () => {
      expect(await readFile(path, "utf8")).toBe(current);
    });
    const verify = vi.fn(async () => {});
    const options = {
      path,
      gid,
      ingress: review,
      validate,
      reload,
      verify,
      restore: vi.fn(),
    };
    expect(await migrateManagedIngress(options)).toEqual({
      status: "migrated",
      mode: "custom-tls",
    });
    expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
      predecessorIngress,
    );
    expect((await lstat(path)).mode & 0o777).toBe(0o640);
    expect(verify).toHaveBeenCalledOnce();
    expect(await migrateManagedIngress(options)).toEqual({ status: "current" });
    expect(validate).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
      predecessorIngress,
    );
    await expect(lstat(`${path}.update-pending`)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    predecessorIngress.replace("burst=20", "burst=99"),
    predecessorIngress.replace(
      "listen 127.0.0.1:8443",
      "listen 127.0.0.1:8444",
    ),
    predecessorIngress.replace("127.0.0.0/8", "127.0.0.0/9"),
    predecessorIngress.replace(
      "server_name localhost",
      "server_name alternate.test",
    ),
    predecessorIngress.replace(
      "proxy_set_header Host localhost",
      "proxy_set_header Host alternate.test",
    ),
    predecessorIngress.replace(
      "ssl_certificate /etc/",
      "ssl_certificate /operator/",
    ),
    predecessorIngress.replace(
      "# Generated standalone ingress;",
      "# Operator-owned standalone ingress;",
    ),
  ])(
    "keeps changed or operator-owned configurations untouched",
    async (contents) => {
      await writeFile(path, contents);
      const unused = vi.fn();
      expect(
        await migrateManagedIngress({
          path,
          gid,
          ingress: review,
          restore: unused,
          validate: unused,
          reload: unused,
          verify: unused,
        }),
      ).toEqual({ status: "manual-merge" });
      expect(unused).not.toHaveBeenCalled();
      expect(await readFile(path, "utf8")).toBe(contents);
      await expect(lstat(managedIngressBackup(path))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("leaves a site symlink and its target untouched", async () => {
    const link = join(root, "site.conf");
    await symlink(path, link);
    const unused = vi.fn();
    expect(
      await migrateManagedIngress({
        path: link,
        gid,
        ingress: review,
        restore: unused,
        validate: unused,
        reload: unused,
        verify: unused,
      }),
    ).toEqual({ status: "manual-merge" });
    expect(unused).not.toHaveBeenCalled();
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(path, "utf8")).toBe(predecessorIngress);
  });

  it.each(["missing setup state", "wrong group", "wrong mode"])(
    "requires manual merge for the exact historical bytes with %s",
    async (reason) => {
      if (reason === "wrong mode") await chmod(path, 0o644);
      const unused = vi.fn();
      expect(
        await migrateManagedIngress({
          path,
          gid: reason === "wrong group" ? gid + 1 : gid,
          ingress: reason === "missing setup state" ? null : review,
          validate: unused,
          reload: unused,
          verify: unused,
          restore: unused,
        }),
      ).toEqual({ status: "manual-merge" });
      expect(unused).not.toHaveBeenCalled();
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
    },
  );

  it("keeps an edit made while validating the candidate without leaving a pending transaction", async () => {
    const edited = predecessorIngress.replace("127.0.0.0/8", "127.0.0.0/9");
    const unused = vi.fn();
    await expect(
      migrateManagedIngress({
        path,
        gid,
        ingress: review,
        validate: async () => writeFile(path, edited),
        reload: unused,
        verify: unused,
        restore: unused,
      }),
    ).resolves.toEqual({ status: "manual-merge" });
    expect(unused).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(edited);
    await expect(lstat(`${path}.update-pending`)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each(["validate", "reload", "verify"])(
    "restores the previous file when %s fails",
    async (stage) => {
      const failure = new Error(`${stage} failed`);
      const validate = vi.fn(async () => {});
      const reload = vi.fn(async () => {});
      const verify = vi.fn(async () => {});
      const restore = vi.fn(async () => {
        expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      });
      const callbacks = { validate, reload, verify };
      callbacks[stage as keyof typeof callbacks].mockRejectedValueOnce(failure);
      await expect(
        migrateManagedIngress({
          path,
          gid,
          ingress: review,
          restore,
          ...callbacks,
        }),
      ).rejects.toBe(failure);
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
        predecessorIngress,
      );
      expect(reload).toHaveBeenCalledTimes(stage === "validate" ? 0 : 1);
      expect(restore).toHaveBeenCalledTimes(stage === "validate" ? 0 : 1);
      await expect(lstat(`${path}.update-pending`)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("keeps a failed startup local to ingress and uses no second lock when foreground recovery restarts it", async () => {
    const backup = managedIngressBackup(path);
    const pending = `${path}.update-pending`;
    await writeFile(pending,
      `${ingressDigest(predecessorIngress)}\n${ingressDigest(current)}\n`,
      { mode: 0o600 },
    );
    await writeFile(path, current);
    const release = vi.fn(async () => {});
    const acquire = vi.fn(() => Promise.resolve({ release }));
    // Startup cannot restore a missing backup. Keep the journal and fail
    // before nginx can read the unverified candidate.
    await expect(restoreManagedIngressBeforeStart(path, acquire)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(release).toHaveBeenCalledOnce();
    expect(await readFile(path, "utf8")).toBe(current);
    await writeFile(backup, predecessorIngress, { mode: 0o640 });

    await recoverManagedIngress({
      path,
      gid,
      activate: async () => {
        expect(await readFile(path, "utf8")).toBe(predecessorIngress);
        await restoreManagedIngressBeforeStart(path, acquire);
        expect(acquire).toHaveBeenCalledOnce();
        await expect(lstat(pending)).resolves.toBeDefined();
      },
    });
    await expect(lstat(pending)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([true, false])(
    "recovers an interrupted migration without replacing newer edits (published=%s)",
    async (published) => {
      const backup = managedIngressBackup(path);
      await writeFile(backup, predecessorIngress, { mode: 0o640 });
      await chmod(backup, 0o640);
      const pending = `${path}.update-pending`;
      await writeFile(
        pending,
        `${ingressDigest(predecessorIngress)}\n${ingressDigest(current)}\n`,
        { mode: 0o600 },
      );
      const edited = current + "# operator edit\n";
      await writeFile(path, edited);
      const recovery = {
        path,
        gid,
        activate: vi.fn(async () => {
          expect(await readFile(path, "utf8")).toBe(predecessorIngress);
          expect(await readFile(pending, "utf8")).toContain(
            ingressDigest(current),
          );
        }),
      };
      await expect(recoverManagedIngress(recovery)).rejects.toThrow(
        "config changed",
      );
      expect(await readFile(path, "utf8")).toBe(edited);
      await writeFile(path, published ? current : predecessorIngress);
      if (published)
        await expect(assertManagedIngressRestored(path)).rejects.toThrow(
          "does not match the predecessor",
        );
      expect(await recoverManagedIngress({ path, gid })).toBe(true);
      await expect(assertManagedIngressRestored(path)).resolves.toBeUndefined();
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      await expect(lstat(pending)).resolves.toBeDefined();
      const unsafe = vi.fn();
      await expect(
        migrateManagedIngress({
          path,
          gid,
          ingress: review,
          validate: unsafe,
          reload: unsafe,
          verify: unsafe,
          restore: unsafe,
        }),
      ).rejects.toThrow("recovery is pending");
      expect(unsafe).not.toHaveBeenCalled();
      recovery.activate.mockRejectedValueOnce(
        new Error("listener unavailable"),
      );
      await expect(recoverManagedIngress(recovery)).rejects.toThrow(
        "listener unavailable",
      );
      await expect(lstat(pending)).resolves.toBeDefined();
      expect(await recoverManagedIngress(recovery)).toBe(true);
      expect(await recoverManagedIngress(recovery)).toBe(false);
      expect(await readFile(backup, "utf8")).toBe(predecessorIngress);
    },
  );

  it("keeps a valid managed IPv6 endpoint and its reviewed client networks", () => {
    const v6 = predecessorIngress
      .replaceAll("localhost", "[::1]")
      .replace("listen 127.0.0.1:", "listen [::1]:");
    const plan = planManagedIngressMigration(Buffer.from(v6), {
      ...review,
      listenAddress: "::1",
      publicOrigin: "https://[::1]:8443",
    });
    expect(plan.status).toBe("migrated");
    expect(plan.contents).toContain("listen [::1]:8443 ssl http2;");
    expect(plan.contents).toContain("  ::1/128 1;");
  });
});

it("runs the migration CLI through its release entrypoint", () => {
  const entry = new URL(
    "../deploy/scripts/migrate-managed-ingress.mjs",
    import.meta.url,
  );
  const script = `
    import { mock } from "node:test";
    import { fileURLToPath } from "node:url";
    import * as commands from "node:child_process";
    const entry = process.argv[1];
    process.argv[1] = fileURLToPath(entry);
    process.geteuid = () => 0;
    process.env.LATEX_RENDERER_PARENT_MUTATION_LOCK = "application-update";
    const mockHost = async (path, overrides) => {
      const url = new URL(path, entry);
      mock.module(url, { namedExports: { ...await import(url), ...overrides } });
    };
    await mockHost("./server-install-files.mjs", {
      installationStore: () => ({
        journal: async () => null,
        read: async () => null,
        slot: () => "environment",
      }),
    });
    await mockHost("./managed-ingress-update.mjs", {
      managedIngressPending: async () => false,
      migrateManagedIngress: async () => ({ status: "manual-merge" }),
    });
    mock.module("node:child_process", {
      namedExports: {
        ...commands,
        execFileSync(command) {
          if (!command.endsWith("/getent")) throw Error("Unexpected host command");
          return "latex-renderer:x:123:";
        },
      },
    });
    await import(entry);
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--input-type=module",
      "-e",
      script,
      entry.href,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(
    "Managed Nginx ingress update: manual merge required",
  );
});

it.each([false, true])(
  "starts the shared guard before taking the lock and restarts rejected workers (restart fails=%s)",
  async (restartFails) => {
    const root = await mkdtemp(join(tmpdir(), "managed-ingress-cli-"));
    try {
      const path = join(root, "ingress.conf");
      await writeFile(path, current, { mode: 0o640 });
      await writeFile(managedIngressBackup(path), predecessorIngress, { mode: 0o640 });
      await writeFile(`${path}.update-pending`,
        `${ingressDigest(predecessorIngress)}\n${ingressDigest(current)}\n`,
        { mode: 0o600 },
      );
      const entry = new URL(
        "../deploy/scripts/migrate-managed-ingress.mjs",
        import.meta.url,
      );
      const script = `
        import assert from "node:assert/strict";
        import { mock } from "node:test";
        import { fileURLToPath } from "node:url";
        import { readFileSync } from "node:fs";
        import * as commands from "node:child_process";
        const [entry, path, predecessor, restartFails] = process.argv.slice(1);
        process.argv.splice(1, process.argv.length, fileURLToPath(entry), "--recover");
        delete process.env.LATEX_RENDERER_PARENT_MUTATION_LOCK;
        process.geteuid = () => 0;
        let locked = false;
        let guardReady = false;
        let workers = "candidate";
        const mockHost = (name, namedExports) =>
          mock.module(new URL(name, entry), { namedExports });
        const update = await import(new URL("./managed-ingress-update.mjs", entry));
        mockHost("./managed-ingress-update.mjs", {
          ...update,
          managedIngressPending: () => update.managedIngressPending(path),
          recoverManagedIngress: (options) =>
            update.recoverManagedIngress({ ...options, path, gid: process.getgid() }),
        });
        mockHost("./mutation-lock.mjs", {
          acquireMutationLock: async () => {
            assert(guardReady);
            locked = true;
            return { release: async () => { locked = false; } };
          },
        });
        mockHost("./server-install-files.mjs", {
          installationStore: () => ({
            journal: async () => null,
            read: async () => "",
            slot: () => "environment",
          }),
        });
        mockHost("../../packages/server-setup-core/src/deployment-review.mjs", {
          importServerSetupDeploymentReview: () => ({
            ingress: { mode: "standalone", tlsProvider: "custom", listenAddress: "127.0.0.1" },
          }),
        });
        mockHost("./server-ingress.mjs", {
          ingressHttpsJson: async () => {
            assert.equal(workers, "predecessor");
            return { status: 200, body: { status: "ok" } };
          },
        });
        mock.module("node:child_process", {
          namedExports: {
            ...commands,
            execFileSync(command, args) {
              if (command.endsWith("/getent")) return "latex-renderer:x:123:";
              assert(command.endsWith("/systemctl"));
              console.log(args.join(" "));
              switch (args[0]) {
                case "start":
                  assert.equal(args[1], "latex-renderer-authentication-recovery.service");
                  assert(!locked);
                  guardReady = true;
                  break;
                case "restart":
                  assert(locked);
                  assert.equal(readFileSync(path, "utf8"), predecessor);
                  if (restartFails === "true") throw Error("listener restart failed");
                  workers = "predecessor";
                  break;
                case "stop":
                  workers = "stopped";
                  break;
                default:
                  throw Error("Unexpected service action " + args[0]);
              }
              return "";
            },
          },
        });
        await import(entry);
      `;
      const result = spawnSync(process.execPath, [
        "--experimental-test-module-mocks",
        "--input-type=module",
        "-e",
        script,
        entry.href,
        path,
        predecessorIngress,
        String(restartFails),
      ], { encoding: "utf8", timeout: 5000 });
      expect(result.status, result.stderr).toBe(restartFails ? 1 : 0);
      expect(result.stdout.trim().split("\n")).toEqual([
        "start latex-renderer-authentication-recovery.service",
        "restart latex-renderer-ingress.service",
        ...(restartFails ? ["stop latex-renderer-lan-https.service latex-renderer-ingress.service"] : []),
      ]);
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      expect(await managedIngressPending(path)).toBe(restartFails);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
