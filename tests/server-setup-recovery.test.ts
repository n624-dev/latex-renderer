import { beforeEach, expect, it, vi } from "vitest";
import type { AuthenticationChangeHost } from "../deploy/scripts/authentication-change.mjs";
import { applySetupOperation } from "../deploy/scripts/server-setup-operations.mjs";
import { recoverSetupAtBoot } from "../deploy/scripts/server-setup-recovery.mjs";
import { importServerSetupReview } from "../packages/server-setup-core/src/index.mjs";

const fixture = vi.hoisted(() => {
  const events: string[] = [];
  const environment = [
    "DEPLOYMENT_MODE=standalone",
    "AUTH_MODE=password",
    "PUBLIC_ORIGIN=https://localhost:8443",
    "RENDERER_PUBLIC_URL=https://localhost:8443",
    "INGRESS_ACCESS_SCOPE=local",
    "INGRESS_TLS_PROVIDER=custom",
    "INGRESS_LISTEN_ADDRESS=127.0.0.1",
    "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
    "STORAGE_ROOT=/var/lib/latex-renderer/storage",
    `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
    "",
  ].join("\n");
  return {
    environment,
    events,
    ingressPending: vi.fn(() => Promise.resolve(true)),
    acquire: vi.fn(() => {
      events.push("lock");
      return Promise.resolve({
        release: () => {
          events.push("unlock");
          return Promise.resolve();
        },
      });
    }),
    recoverIngress: vi.fn(({ beforeStart } = { beforeStart: false }) => {
      events.push(
        beforeStart ? "restore ingress bytes" : "verify restored ingress",
      );
      return Promise.resolve(true);
    }),
    authenticationStatus: vi.fn<() => Promise<{ format: number } | null>>(
      () => Promise.resolve(null),
    ),
    recoverAuthentication: vi.fn(
      async (_store: unknown, host: AuthenticationChangeHost, beforeStart: boolean) => {
        events.push(
          beforeStart ? "restore authentication" : "verify restored authentication",
        );
        if (beforeStart) await host.queueRecoveryActivation?.();
      },
    ),
    queueActivation: vi.fn(() => {
      events.push("queue finisher");
    }),
    apply: vi.fn(() => {
      events.push("write settings");
      return Promise.resolve();
    }),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: async (path: string) => {
      if (path === "/etc/latex-renderer/installation-transaction/journal.json")
        throw Object.assign(new Error("No installation journal"), {
          code: "ENOENT",
        });
      return fs.lstat(path);
    },
  };
});
vi.mock("../deploy/scripts/server-install-store.mjs", () => ({
  ServerInstallStore: class {
    journal() {
      return Promise.resolve(null);
    }
  },
}));
vi.mock("../deploy/scripts/mutation-lock.mjs", () => ({
  acquireMutationLock: fixture.acquire,
}));
vi.mock("../deploy/scripts/server-setup-prepare.mjs", () => ({
  prepareServerSetupMutationLock: async () => {},
}));
vi.mock("../deploy/scripts/server-setup-initial-host.mjs", () => ({
  controlledServerSetupRelease: () => Promise.resolve("/release"),
}));
vi.mock("../deploy/scripts/managed-ingress-update.mjs", () => ({
  managedIngressPending: fixture.ingressPending,
}));
vi.mock("../deploy/scripts/migrate-managed-ingress.mjs", () => ({
  recoverHostManagedIngress: fixture.recoverIngress,
}));
vi.mock("../deploy/scripts/setup-recovery-activation.mjs", () => ({
  queueSetupRecoveryActivation: fixture.queueActivation,
}));
vi.mock("../deploy/scripts/configure-authentication.mjs", () => ({
  authenticationChangeStatus: fixture.authenticationStatus,
  createAuthenticationChangeHost: () => ({
    store: {
      environment: () => Promise.resolve(fixture.environment),
      oidcSecret: () => Promise.resolve(null),
      oidcSecretBinding: () => Promise.resolve(null),
    },
    host: {},
  }),
  requireAuthenticationOwner: () => {},
}));
vi.mock("../deploy/scripts/authentication-change.mjs", async (importOriginal) => ({
  ...await importOriginal<typeof import("../deploy/scripts/authentication-change.mjs")>(),
  applyServerSetupChange: fixture.apply,
  recoverAuthenticationChange: fixture.recoverAuthentication,
}));
vi.mock("../deploy/scripts/server-setup-state.mjs", async (importOriginal) => ({
  ...await importOriginal<typeof import("../deploy/scripts/server-setup-state.mjs")>(),
  readSetupDatabase: () => {},
  readSetupRuntimeOverrides: () => Promise.resolve({}),
}));

beforeEach(() => {
  vi.resetAllMocks();
  fixture.events.length = 0;
});

it("leaves the lock available to the deployment on a journal-free startup", async () => {
  fixture.ingressPending.mockResolvedValue(false);
  await recoverSetupAtBoot();
  expect(fixture.acquire).not.toHaveBeenCalled();
  expect(fixture.queueActivation).not.toHaveBeenCalled();
});

it("fails the boot guard when it cannot restore the predecessor Nginx bytes", async () => {
  const error = Object.assign(new Error("Filesystem full"), { code: "ENOSPC" });
  fixture.recoverIngress.mockRejectedValueOnce(error);
  await expect(recoverSetupAtBoot()).rejects.toBe(error);
  expect(fixture.recoverIngress).toHaveBeenCalledWith({ beforeStart: true });
  expect(fixture.events).toEqual(["lock", "unlock"]);
  expect(fixture.queueActivation).not.toHaveBeenCalled();
});

it("retries a busy boot lock before restoring ingress and releasing startup", async () => {
  fixture.acquire.mockRejectedValueOnce(
    Object.assign(new Error("Mutation running"), { code: "MUTATION_LOCK_BUSY" }),
  );
  await recoverSetupAtBoot();
  expect(fixture.acquire).toHaveBeenCalledTimes(2);
  expect(fixture.events).toEqual([
    "lock",
    "restore ingress bytes",
    "queue finisher",
    "unlock",
  ]);
});

it("queues one finisher that verifies ingress before authentication under one lock", async () => {
  fixture.authenticationStatus.mockResolvedValue({ format: 2 });
  await recoverSetupAtBoot();
  expect(fixture.events).toEqual([
    "lock",
    "restore ingress bytes",
    "restore authentication",
    "queue finisher",
    "unlock",
  ]);
  await recoverSetupAtBoot(true);
  expect(fixture.events.slice(5)).toEqual([
    "lock",
    "verify restored ingress",
    "verify restored authentication",
    "unlock",
  ]);
  expect(fixture.queueActivation).toHaveBeenCalledTimes(1);
  expect(fixture.recoverAuthentication).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.anything(),
    false,
    true,
  );
});

it("reconciles ingress under the mutation lock before an existing settings write", async () => {
  const current = importServerSetupReview(fixture.environment);
  const candidate = {
    ...current,
    runtime: {
      ...current.runtime,
      limits: { ...current.runtime.limits, maxLogBytes: 123456 },
    },
  };
  const apply = () =>
    applySetupOperation("existing", candidate, undefined, () => {}, "/release");
  const restoreError = new Error("Ingress recovery failed");
  fixture.recoverIngress.mockRejectedValueOnce(restoreError);
  await expect(apply()).rejects.toBe(restoreError);
  expect(fixture.apply).not.toHaveBeenCalled();
  expect(fixture.events).toEqual(["lock", "unlock"]);

  await expect(apply()).resolves.toEqual({ unchanged: false });
  expect(fixture.events.slice(2)).toEqual([
    "lock",
    "verify restored ingress",
    "write settings",
    "unlock",
  ]);
});
