import {
  mkdir,
  mkdtemp,
  rename,
  readFile,
  readdir,
  writeFile,
  rm,
  chmod,
  symlink,
  link,
  stat,
} from "node:fs/promises";
import {
  ticketOperation,
  ticketUnits,
  type TicketRequest,
} from "../deploy/scripts/ticket-key-change.mjs";
import {
  ticketCommand,
  ticketMenu,
} from "../deploy/scripts/ticket-key-command.mjs";
import { ServerSetupSecrets } from "../deploy/scripts/server-setup-secrets.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { format, isDeepStrictEqual } from "node:util";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { readableBackupPath } from "./fixtures/readable-backup.js";
import { retainedProvider } from "./fixtures/retained-oidc.js";
import { createOidcRecoveryClient } from "../apps/admin-api/src/services/oidc-recovery.js";
import { createOidcRecoveryServer } from "../deploy/scripts/oidc-recovery-server.mjs";
import { readSetupDiagnostics } from "../deploy/scripts/server-setup-diagnostics.mjs";
import { diagnosticWriter } from "../deploy/scripts/service-diagnostics.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { encodePasswordHash } from "../packages/auth/src/password-kdf.mjs";
import {
  BrowserAuthenticationService,
  createBrowserAuthenticationFromEnvironment,
  createOidcRecoveryInteraction,
  recoveryEndpoint,
  OidcClient,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import { createHash, randomUUID } from "node:crypto";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import {
  importServerSetupAuthenticationReview,
  importServerSetupReview,
  importServerIdleReview,
  parseEnvironmentFile,
  productionAuthenticationPlan,
} from "../packages/server-setup-core/src/index.mjs";
import {
  AuthenticationChangeStore,
  authenticationChangeReview,
  authenticationUnits,
  applyAuthenticationChange,
  applyAuthenticationReturn,
  applyRetainedOidcReturn,
  applyServerSetupChange,
  applyOwnerPreparation,
  completeAuthenticationReturn,
  confirmOidcGeneration,
  consumeAuthenticationReturnReview,
  consumeRetainedOidc,
  discardRetainedOidc,
  oidcRetentionStatus,
  oidcSecretBinding,
  planAuthenticationReturn,
  planRetainedOidcReturn,
  serverSetupChangeReview,
  serverSetupUnits,
  recoverAuthenticationChange,
  verifyRetainedOidc,
  type AuthenticationChangeHost,
  type AuthenticationReturnReview,
} from "../deploy/scripts/authentication-change.mjs";
import {
  authenticationChangeStatus,
  authenticationFailureDiagnostic,
  createAuthenticationChangeHost,
  requireAuthenticationOwner,
} from "../deploy/scripts/configure-authentication.mjs";
import {
  prepareIdleActivation,
  refreshTimerGuard,
  verifyIdleActivation,
} from "../deploy/scripts/http-services.mjs";
import { queueSetupRecoveryActivation } from "../deploy/scripts/setup-recovery-activation.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: vi.fn(() => "latex-renderer:x:123:\n"),
}));
vi.mock("../deploy/scripts/on-demand-engine.mjs", async (original) => ({
  ...(await original<
    typeof import("../deploy/scripts/on-demand-engine.mjs")
  >()),
  workerEngineCommand: vi.fn(),
}));

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true });
});
const before = [
  "# keep operator annotations",
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=https://renderer.example.test",
  "RENDERER_PUBLIC_URL=https://renderer.example.test",
  "OIDC_ISSUER=https://id.example.test/tenant",
  "OIDC_CLIENT_ID=fixture-client",
  "STORAGE_ROOT=/private/storage",
  "SECRET_MARKER=never-export-private-value",
  "API_KEY_PEPPER_FILE=/private/pepper",
  "",
].join("\n");
const review = importServerSetupAuthenticationReview(
  before.replace(
    "AUTH_MODE=password",
    "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=true\nAUTH_OIDC_ENABLED=true\nOIDC_DISPLAY_NAME=School Account",
  ),
);
const fixtureSecret = "fixture-managed-oidc-secret";
const fixturePepper = Buffer.alloc(32, 83);
const fixturePasswordHash = encodePasswordHash(
  17,
  Buffer.alloc(16),
  Buffer.alloc(32),
);
const managedRuntime = `DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3\nRENDERER_IMAGE=sha256:${"1".repeat(64)}\n`;
if (
  review.authentication.backend !== "native" ||
  !review.authentication.oidcEnabled
)
  throw new Error("Fixture requires an OIDC provider");
const fixtureBinding = oidcSecretBinding(
  review.authentication.oidc,
  fixtureSecret,
);
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "authentication-change-"));
  directories.push(directory);
  await chmod(directory, 0o700);
  const environmentPath = join(directory, "renderer.env"),
    root = join(directory, "authentication-transaction");
  await writeFile(environmentPath, before, { mode: 0o640 });
  await chmod(environmentPath, 0o640);
  const store = new AuthenticationChangeStore(
    environmentPath,
    root,
    process.getuid?.() ?? 0,
    process.getgid?.() ?? 0,
  );
  // /tmp is outside the production trust root. Exercise the real slot I/O.
  vi.spyOn(ServerInstallStore.prototype, "parents").mockResolvedValue(
    undefined,
  );
  await mkdir(join(directory, "secrets"), { mode: 0o700 });
  const pepperPath = join(directory, "secrets/auth-password-pepper");
  await writeFile(pepperPath, fixturePepper, { mode: 0o440 });
  await chmod(pepperPath, 0o440);
  await store.replaceOidcSecret(fixtureSecret);
  await store.replaceOidcSecretBinding(fixtureBinding);
  const active = new Set<string>(authenticationUnits),
    events: string[] = [];
  const host: AuthenticationChangeHost = {
    active: (unit) => active.has(unit),
    queueRecoveryActivation: vi.fn(),
    run: (action, unit) => {
      events.push(`${action}:${unit}`);
      if (action === "stop") active.delete(unit);
      else active.add(unit);
    },
    requireOwner: vi.fn(),
    preflight: (contents) => {
      productionAuthenticationPlan(parseEnvironmentFile(contents));
      events.push("preflight");
    },
    health: async (contents) => {
      expect(await store.environment()).toBe(contents);
      events.push("health");
    },
  };
  return {
    directory,
    environmentPath,
    pepperPath,
    returnPath: join(root, "return.json"),
    root,
    store,
    host,
    active,
    events,
    ...authenticationChangeReview(before, review),
  };
}

describe("reviewed authentication transaction", () => {
  it.each([1, 2])(
    "checks OIDC provider and managed secret before format-%s cutover",
    async (format) => {
      const f = await fixture();
      const runtime = format === 1 ? "" : managedRuntime;
      const disabled = before + runtime;
      const enabled = f.after + runtime;
      const apply = (contents: string, target: string) =>
        format === 1
          ? applyAuthenticationChange(
              f.store,
              f.host,
              authenticationChangeReview(
                contents,
                importServerSetupAuthenticationReview(target),
              ).envelope,
            )
          : applyServerSetupChange(
              f.store,
              f.host,
              serverSetupChangeReview(contents, importServerSetupReview(target))
                .envelope,
            );
      const activate = async (contents: string) => {
        await f.store.replaceEnvironment(contents);
        for (const unit of serverSetupUnits) f.active.add(unit);
      };
      const alternate = "OIDC_CLIENT_SECRET_FILE=/private/previous-provider\n";
      await activate(disabled + alternate);
      await expect(
        apply(disabled + alternate, enabled + alternate),
      ).rejects.toMatchObject({ code: "OIDC_SECRET_PATH_MIGRATION_REQUIRED" });
      await activate(enabled);
      for (const target of [
        enabled.replace("id.example.test", "different.example.test"),
        enabled.replace("fixture-client", "different-client"),
      ])
        await expect(apply(enabled, target)).rejects.toMatchObject({
          code: "ACTIVE_OIDC_PROVIDER",
        });
      await activate(disabled);
      await f.store.replaceOidcSecretBinding(null);
      await expect(apply(disabled, enabled)).rejects.toMatchObject({
        code: "OIDC_SECRET_REQUIRED",
      });
      await f.store.replaceOidcSecretBinding(fixtureBinding);
      await f.store.replaceOidcSecret("different-raw-fixture-secret");
      await expect(apply(disabled, enabled)).rejects.toMatchObject({
        code: "OIDC_SECRET_REQUIRED",
      });
      expect(f.events).toEqual([]);
      expect(await f.store.journal()).toBeNull();
      await f.store.replaceOidcSecret(fixtureSecret);
      await apply(disabled, enabled);
      // Legacy active OIDC configurations can still retain their own secret.
      await f.store.replaceOidcSecretBinding(null);
      const current = await f.store.environment();
      await apply(
        current,
        current.replace("School Account", "Provider Account"),
      );
      expect(await f.store.environment()).toContain(
        "OIDC_DISPLAY_NAME=Provider Account",
      );
    },
  );
  it("shares the same exclusive mutation lock and releases it for subsequent operations", async () => {
    const f = await fixture();
    const path = join(f.directory, "mutation.lock");
    const first = await acquireMutationLockForPath(path);
    try {
      await expect(acquireMutationLockForPath(path)).rejects.toMatchObject({
        code: "MUTATION_LOCK_BUSY",
      });
      await applyAuthenticationChange(f.store, f.host, f.envelope);
    } finally {
      await first.release();
    }
    const second = await acquireMutationLockForPath(path);
    await second.release();
    await second.release();
  });
  it("rollback restores configuration but never revives a cookie durably retired by real runtime startup", async () => {
    const f = await fixture();
    const database = new RendererDatabase(":memory:");
    database.migrate();
    const now = new Date().toISOString();
    const token = "synthetic-unused-password-cookie",
      hash = createHash("sha256").update(token).digest("hex");
    try {
      database.users.insertInvitation({
        id: "user_owner",
        displayName: "Owner",
        role: "owner",
        createdBy: "fixture",
        timestamp: now,
      });
      database.browserAuth.insertSession({
        token_hash: hash,
        user_id: "user_owner",
        auth_mode: "password",
        identity_id: null,
        user_security_version: 1,
        csrf_hash: "a".repeat(64),
        created_at: now,
        last_seen_at: now,
        idle_expires_at: new Date(Date.now() + 60_000).toISOString(),
        absolute_expires_at: new Date(Date.now() + 120_000).toISOString(),
        revoked_at: null,
      });
      await writeFile(
        join(f.directory, "auth-password-pepper"),
        Buffer.alloc(32, 7),
        { mode: 0o600 },
      );
      await writeFile(
        join(f.directory, "oidc-client-secret"),
        "synthetic-client-secret",
        { mode: 0o600 },
      );
      const target = importServerSetupAuthenticationReview(
        before.replace(
          "AUTH_MODE=password",
          "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=false\nAUTH_OIDC_ENABLED=true",
        ),
      );
      const prepared = authenticationChangeReview(before, target);
      f.host.health = (contents) => {
        createBrowserAuthenticationFromEnvironment(database, undefined, {
          ...Object.fromEntries(parseEnvironmentFile(contents)),
          CREDENTIALS_DIRECTORY: f.directory,
        });
        if (contents !== before)
          throw new Error("fixture candidate unhealthy AFTER retirement");
      };
      await expect(
        applyAuthenticationChange(f.store, f.host, prepared.envelope),
      ).rejects.toThrow(/recovery completed/);
      expect(await f.store.environment()).toBe(before);
      expect(database.browserAuth.getSession(hash)?.revoked_at).not.toBeNull();
      const auth = createBrowserAuthenticationFromEnvironment(
        database,
        undefined,
        {
          ...Object.fromEntries(parseEnvironmentFile(before)),
          CREDENTIALS_DIRECTORY: f.directory,
        },
      ).browserAuth;
      expect(
        auth.authenticateSession(
          new Request("https://renderer.example.test", {
            headers: { Cookie: `${SESSION_COOKIE}=${token}` },
          }),
        ),
      ).toBeUndefined();
      expect(database.users.get("user_owner")?.security_version).toBe(1);
    } finally {
      database.close();
    }
  });
  it("merges only auth keys, preserves private/unrelated lines, and exports only metadata/hashes", () => {
    const prepared = authenticationChangeReview(before, review);
    expect(prepared.after).toContain(
      "SECRET_MARKER=never-export-private-value",
    );
    expect(prepared.after).toContain("# keep operator annotations");
    expect(prepared.after).toContain("API_KEY_PEPPER_FILE=/private/pepper");
    expect(prepared.after).not.toContain("AUTH_MODE=");
    expect(JSON.stringify(prepared.envelope)).not.toMatch(
      /never-export|private\/|SECRET_MARKER|API_KEY_PEPPER/,
    );
    expect(
      productionAuthenticationPlan(parseEnvironmentFile(prepared.after)),
    ).toMatchObject({
      authMode: "native",
      passwordEnabled: true,
      oidcEnabled: true,
    });
  });
  it("requires an unchanged deployment/origin and unambiguous EnvironmentFile values", () => {
    for (const contents of [
      before.replace("standalone", "cloudflare"),
      before.replaceAll("renderer.example.test", "other.example.test"),
    ])
      expect(() => authenticationChangeReview(contents, review)).toThrow(
        /deployment or origin/,
      );
    const labelled = (displayName: string) => ({
      ...review,
      authentication: {
        ...review.authentication,
        oidc: {
          issuer: "https://id.example.test/tenant",
          clientId: "fixture-client",
          displayName,
        },
      },
    });
    for (const displayName of ['"School"', "Example\\", "School #1"])
      expect(() =>
        authenticationChangeReview(before, labelled(displayName)),
      ).toThrow(
        "OIDC display name must not start with a quote or contain a backslash or #",
      );
    // A quote after the first character is text for every reader.
    for (const displayName of ['My "School"', "Bob's SSO"])
      expect(
        authenticationChangeReview(before, labelled(displayName)).after,
      ).toContain(`OIDC_DISPLAY_NAME=${displayName}\n`);
    expect(() =>
      authenticationChangeReview(before, {
        ...review,
        authentication: {
          ...review.authentication,
          oidc: {
            issuer: "https://id.example.test/tenant",
            clientId: 'fixture"client',
          },
        },
      }),
    ).toThrow(/quoting/);
  });
  it("durably journals before any stop, stops both before publication, starts both before commit, then clears", async () => {
    const f = await fixture();
    const run = f.host.run;
    f.host.run = async (action, unit) => {
      expect((await f.store.journal())?.phase).toBe("pending");
      if (action === "stop") expect(await f.store.environment()).toBe(before);
      else {
        expect(
          f.events.filter((event) => event.startsWith("stop:")),
        ).toHaveLength(2);
        expect(await f.store.environment()).toBe(f.after);
      }
      await run(action, unit);
    };
    expect(
      await applyAuthenticationChange(f.store, f.host, f.envelope),
    ).toMatchObject({ authMode: "native" });
    expect(await f.store.environment()).toBe(f.after);
    expect(await f.store.journal()).toBeNull();
    expect(f.active.size).toBe(2);
    expect((await stat(f.environmentPath)).mode & 0o777).toBe(0o640);
  });
  it("rolls back when the last target-eligible Owner unlinks during Admin API shutdown", async () => {
    const f = await fixture();
    const database = new RendererDatabase(":memory:");
    database.migrate();
    try {
      const ownerId = "user_owner";
      const timestamp = new Date().toISOString();
      database.users.insertInvitation({
        id: ownerId,
        displayName: "Owner",
        role: "owner",
        email: null,
        createdBy: "fixture",
        timestamp,
      });
      database.browserAuth.upsertCredential({
        user_id: ownerId,
        login_name: "owner",
        password_hash: fixturePasswordHash,
        password_updated_at: timestamp,
      });
      database.browserAuth.insertIdentity({
        id: "identity_target",
        user_id: ownerId,
        provider: "oidc",
        issuer: "https://id.example.test/tenant",
        subject: "target-owner",
        preferred_username: null,
        email_at_provider: null,
        linked_at: timestamp,
        last_seen_at: timestamp,
      });
      const target = importServerSetupAuthenticationReview(
        before.replace(
          "AUTH_MODE=password",
          "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=false\nAUTH_OIDC_ENABLED=true",
        ),
      );
      const { envelope, after } = authenticationChangeReview(before, target);
      const check = (contents: string) =>
        requireAuthenticationOwner(
          database.raw,
          productionAuthenticationPlan(parseEnvironmentFile(contents)),
        );
      f.host.preflight = vi.fn(check);
      f.host.requireOwner = vi.fn((contents: string) => {
        expect(f.active.size).toBe(0);
        check(contents);
      });
      const run = f.host.run;
      f.host.run = (action, unit) => {
        if (action === "stop" && unit === authenticationUnits[0])
          database.browserAuth.deleteIdentity(ownerId, "identity_target");
        return run(action, unit);
      };
      const publish = vi.spyOn(f.store, "replaceEnvironment");
      await expect(
        applyAuthenticationChange(f.store, f.host, envelope),
      ).rejects.toThrow(/recovery completed/);
      expect(f.host.preflight).toHaveBeenCalledWith(after, authenticationUnits);
      expect(f.host.requireOwner).toHaveBeenCalledWith(after);
      expect(publish).not.toHaveBeenCalledWith(after);
      expect(await f.store.environment()).toBe(before);
      expect(f.active).toEqual(new Set(authenticationUnits));
      expect(await f.store.journal()).toBeNull();
      expect(() => check(before)).not.toThrow();
    } finally {
      database.close();
    }
  });
  it.each(["base", "candidate", "review", "extra"])(
    "rejects stale/edited %s before stops or publication",
    async (kind) => {
      const f = await fixture();
      const envelope = {
        ...f.envelope,
        ...(kind === "base" ? { baseSha256: "a".repeat(64) } : {}),
        ...(kind === "candidate" ? { candidateSha256: "b".repeat(64) } : {}),
        ...(kind === "review"
          ? { review: importServerSetupAuthenticationReview(before) }
          : {}),
        ...(kind === "extra" ? { arbitraryCommand: "forbidden" } : {}),
      };
      await expect(
        applyAuthenticationChange(f.store, f.host, envelope),
      ).rejects.toThrow();
      expect(f.events).toEqual([]);
      expect(await f.store.environment()).toBe(before);
    },
  );
  it.each(["secret", "owner", "inactive", "pre-health"])(
    "%s preflight failure leaves running configuration unchanged",
    async (kind) => {
      const f = await fixture();
      if (kind === "inactive") f.active.delete(authenticationUnits[1]);
      else if (kind === "pre-health")
        f.host.health = () => {
          throw new Error("Private response must not propagate");
        };
      else
        f.host.preflight = () => {
          throw new Error("Missing required credential/owner");
        };
      await expect(
        applyAuthenticationChange(f.store, f.host, f.envelope),
      ).rejects.toThrow();
      expect(f.events.some((event) => event.startsWith("stop:"))).toBe(false);
      expect(await f.store.journal()).toBeNull();
      expect(await f.store.environment()).toBe(before);
    },
  );
  it.each(["stop", "publish", "start", "health"])(
    "recovers old configuration after %s failure",
    async (kind) => {
      const f = await fixture();
      let injected = false;
      const run = f.host.run,
        publish = f.store.replaceEnvironment.bind(f.store);
      f.host.run = async (action, unit) => {
        if (!injected && action === kind) {
          injected = true;
          throw new Error("synthetic service failure");
        }
        await run(action, unit);
      };
      if (kind === "publish")
        vi.spyOn(f.store, "replaceEnvironment").mockImplementation(
          async (contents) => {
            if (!injected) {
              injected = true;
              throw Object.assign(new Error("ENOSPC fixture"), {
                code: "ENOSPC",
              });
            }
            await publish(contents);
          },
        );
      if (kind === "health")
        f.host.health = (contents) => {
          if (contents !== before) throw new Error("unhealthy candidate");
        };
      await expect(
        applyAuthenticationChange(f.store, f.host, f.envelope),
      ).rejects.toThrow(/recovery completed/);
      expect(await f.store.environment()).toBe(before);
      expect(await f.store.journal()).toBeNull();
      expect(f.active.size).toBe(2);
    },
  );
  it("retains private recovery authority and fails closed when rollback cannot start a consumer", async () => {
    const f = await fixture();
    f.host.run = (action, unit) => {
      if (action === "stop") f.active.delete(unit);
      else throw new Error("private failed service response");
    };
    await expect(
      applyAuthenticationChange(f.store, f.host, f.envelope),
    ).rejects.toThrow(/recovery incomplete/);
    expect(await f.store.environment()).toBe(before);
    expect((await f.store.journal())?.phase).toBe("pending");
    await expect(
      applyAuthenticationChange(f.store, f.host, f.envelope),
    ).rejects.toThrow(/recover the previous/);
    expect((await stat(join(f.root, "journal.json"))).mode & 0o777).toBe(0o600);
  });
  it.each(["before", "after"])(
    "boot recovery of uncommitted %s publication restores config without starting services",
    async (phase) => {
      const f = await fixture();
      await f.store.initialize();
      await f.store.saveJournal({
        format: 1,
        phase: "pending",
        before,
        after: f.after,
      });
      if (phase === "after") await f.store.replaceEnvironment(f.after);
      f.active.clear();
      f.events.length = 0;
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      expect(await recoverAuthenticationChange(reopened, f.host, true)).toBe(
        true,
      );
      expect(await reopened.environment()).toBe(before);
      expect(f.events).toEqual([]);
      expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
      expect(await reopened.journal()).toMatchObject({
        phase: "restoring-activation",
      });
      await expect(
        recoverAuthenticationChange(reopened, f.host, false, true),
      ).resolves.toBe(true);
      expect(await reopened.journal()).toBeNull();
      expect(await recoverAuthenticationChange(reopened, f.host, true)).toBe(
        false,
      );
    },
  );
  it("boot recovery never modifies a running consumer's configuration", async () => {
    const f = await fixture();
    await f.store.initialize();
    await f.store.saveJournal({
      format: 1,
      phase: "pending",
      before,
      after: f.after,
    });
    await f.store.replaceEnvironment(f.after);
    await expect(
      recoverAuthenticationChange(f.store, f.host, true),
    ).rejects.toThrow(/stopped consumers/);
    expect(await f.store.environment()).toBe(f.after);
    expect(await f.store.journal()).not.toBeNull();
  });
  it("keeps durable committed configuration if interrupted during cleanup", async () => {
    const f = await fixture();
    vi.spyOn(f.store, "clear").mockRejectedValueOnce(
      new Error("fixture unlink interrupted"),
    );
    await expect(
      applyAuthenticationChange(f.store, f.host, f.envelope),
    ).rejects.toThrow();
    expect((await f.store.journal())?.phase).toBe("committed");
    f.events.length = 0;
    await recoverAuthenticationChange(f.store, f.host);
    expect(await f.store.environment()).toBe(f.after);
    expect(f.events).toEqual([]);
  });
  it("does not overwrite out-of-transaction operator edits or a corrupt journal", async () => {
    const f = await fixture();
    await f.store.initialize();
    await f.store.saveJournal({
      format: 1,
      phase: "pending",
      before,
      after: f.after,
    });
    await writeFile(f.environmentPath, before + "EXTERNAL_EDIT=yes\n");
    await expect(recoverAuthenticationChange(f.store, f.host)).rejects.toThrow(
      /outside the transaction/,
    );
    expect(await f.store.environment()).toContain("EXTERNAL_EDIT");
    expect(f.events).toEqual([]);
    await writeFile(join(f.root, "journal.json"), '{"format":999}');
    await expect(
      recoverAuthenticationChange(f.store, f.host),
    ).rejects.toThrow();
    expect(f.events).toEqual([]);
  });
  it.each(["symlink", "hardlink", "mode", "directory"])(
    "rejects unsafe %s state without modifying external data",
    async (kind) => {
      const f = await fixture();
      await f.store.initialize();
      const external = join(f.directory, "external");
      await writeFile(external, "untouched", { mode: 0o600 });
      if (kind === "directory") {
        await rm(f.root, { recursive: true });
        await symlink(f.directory, f.root);
      } else if (kind === "symlink")
        await symlink(external, join(f.root, "journal.json"));
      else if (kind === "hardlink")
        await link(external, join(f.root, "journal.json"));
      else await chmod(f.environmentPath, 0o666);
      await expect(
        applyAuthenticationChange(f.store, f.host, f.envelope),
      ).rejects.toThrow();
      expect(await readFile(external, "utf8")).toBe("untouched");
      expect(f.events).toEqual([]);
    },
  );
  it("collects empty private interrupted temporaries without treating them as published config", async () => {
    const f = await fixture();
    await f.store.initialize();
    await writeFile(join(f.root, ".journal.tmp"), "", { mode: 0o600 });
    await writeFile(join(f.directory, ".authentication-env.tmp"), "", {
      mode: 0o640,
    });
    await chmod(join(f.directory, ".authentication-env.tmp"), 0o640);
    await f.store.initialize();
    expect(await f.store.environment()).toBe(before);
    await expect(stat(join(f.root, ".journal.tmp"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("recovers an actual SIGKILL after atomic candidate publication using a reopened store", async () => {
    const f = await fixture();
    const moduleUrl = new URL(
      "../deploy/scripts/authentication-change.mjs",
      import.meta.url,
    ).href;
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { AuthenticationChangeStore, authenticationChangeReview, applyAuthenticationChange } from ${JSON.stringify(moduleUrl)};
      import { ServerInstallStore } from ${JSON.stringify(new URL("../deploy/scripts/server-install-store.mjs", import.meta.url).href)};
      ServerInstallStore.prototype.parents = async () => {};
      const before = ${JSON.stringify(before)}, review = ${JSON.stringify(review)};
      const store = new AuthenticationChangeStore(${JSON.stringify(f.environmentPath)}, ${JSON.stringify(f.root)}, process.getuid(), process.getgid());
      const active = new Set(['latex-renderer-admin-api.service','latex-renderer-remote-mcp.service']);
      await applyAuthenticationChange(store, {
        active: unit => active.has(unit), preflight: () => {}, requireOwner: () => {},
        run: (action,unit) => action === 'stop' ? active.delete(unit) : active.add(unit),
        health: text => { if(text !== before) process.kill(process.pid, 'SIGKILL'); }
      }, authenticationChangeReview(before, review).envelope);
    `,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    expect(child.signal).toBe("SIGKILL");
    expect(await f.store.environment()).toBe(f.after);
    f.active.clear();
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(await f.store.environment()).toBe(before);
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    await recoverAuthenticationChange(f.store, f.host, false, true);
    expect(await f.store.journal()).toBeNull();
  });
});

describe("private authentication return record", () => {
  async function replacement() {
    const f = await fixture();
    await applyAuthenticationChange(f.store, f.host, f.envelope);
    const original = await readFile(f.returnPath, "utf8");
    const next = authenticationChangeReview(
      f.after,
      importServerSetupAuthenticationReview(before),
    );
    f.events.length = 0;
    return {
      ...f,
      original,
      next,
      apply: () => applyAuthenticationChange(f.store, f.host, next.envelope),
    };
  }

  it("keeps only the approved sign-in review and required credential evidence", async () => {
    const f = await replacement();
    expect((await stat(f.root)).mode & 0o777).toBe(0o700);
    expect((await stat(f.returnPath)).mode & 0o777).toBe(0o600);
    const record = JSON.parse(f.original) as {
      generation: { id: string; activatedAt: string };
    };
    expect(record.generation.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(record.generation.activatedAt).toMatch(/^\d{4}-.*Z$/);
    expect(record).toEqual({
      format: 3,
      generation: {
        id: record.generation.id,
        activatedAt: record.generation.activatedAt,
        binding: fixtureBinding,
        confirmation: null,
      },
      retained: null,
      approval: {
        format: 1,
        baseSha256: f.envelope.baseSha256,
        candidateSha256: f.envelope.candidateSha256,
      },
      previous: importServerSetupAuthenticationReview(before),
      currentSha256: createHash("sha256")
        .update(JSON.stringify(review))
        .digest("hex"),
      credentials: {
        pepperSha256: createHash("sha256").update(fixturePepper).digest("hex"),
        oidc: { binding: fixtureBinding, bound: true },
      },
    });
    expect(f.original).not.toContain(fixtureSecret);
    await f.apply();
    const saved = await readFile(f.returnPath, "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      previous: review,
      retained: null,
    });
    expect(saved).not.toContain(fixtureSecret);
    expect(await oidcRetentionStatus(f.store)).toEqual({
      present: false,
      since: null,
      currentConfirmed: false,
    });
    expect(saved).not.toMatch(
      /SECRET_MARKER|never-export|private\/storage|pepper_file/i,
    );
    expect(JSON.stringify(f.next.envelope)).not.toContain(fixtureSecret);

    const staged = "second-provider-fixture-secret";
    await applyOwnerPreparation(
      f.store,
      f.host,
      {
        before: f.next.after,
        secretBefore: fixtureSecret,
        secretBindingBefore: fixtureBinding,
        secretAfter: staged,
        secretBindingAfter: oidcSecretBinding(
          { issuer: "https://another.example.test", clientId: "another" },
          staged,
        ),
      },
      () => Promise.resolve(),
    );
    expect(await f.store.oidcSecret()).toBe(staged);
    expect(await readFile(f.returnPath, "utf8")).toBe(saved);
    expect(await f.store.journal()).toBeNull();
  });

  it("separates a mixed settings change from later unrelated edits and legacy normalization", async () => {
    const f = await fixture();
    for (const unit of serverSetupUnits) f.active.add(unit);
    await f.store.replaceEnvironment(f.after + managedRuntime);
    await f.store.replaceOidcSecretBinding(null);
    const apply = async (target: string) => {
      const change = serverSetupChangeReview(
        await f.store.environment(),
        importServerSetupReview(target),
      );
      await applyServerSetupChange(f.store, f.host, change.envelope);
      return change;
    };
    const mixed = await apply(
      before + managedRuntime + "MAX_QUEUE_LENGTH=42\n",
    );
    const saved = await readFile(f.returnPath, "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      approval: { format: 2, candidateSha256: mixed.envelope.candidateSha256 },
      previous: review,
      credentials: { oidc: { binding: fixtureBinding, bound: false } },
      retained: null,
    });
    expect(saved).not.toContain(fixtureSecret);
    expect(saved).not.toMatch(
      /maxQueueLength|MAX_QUEUE_LENGTH|RENDERER_IMAGE|sqlite3|never-export/,
    );
    await apply(before + managedRuntime + "MAX_QUEUE_LENGTH=43\n");
    expect(await f.store.environment()).toContain("MAX_QUEUE_LENGTH=43");
    await f.store.replaceEnvironment(before);
    await applyAuthenticationChange(
      f.store,
      f.host,
      authenticationChangeReview(
        before,
        importServerSetupAuthenticationReview(before),
      ).envelope,
    );
    expect(await readFile(f.returnPath, "utf8")).toBe(saved);
  });

  it.each(["hard link", "mode", "size"])(
    "rejects an unsafe return file (%s) before stopping consumers",
    async (kind) => {
      const f = await replacement();
      if (kind === "hard link") await link(f.returnPath, join(f.root, "alias"));
      if (kind === "mode") await chmod(f.returnPath, 0o640);
      if (kind === "size")
        await writeFile(f.returnPath, Buffer.alloc(128 * 1024 + 1));
      await expect(f.apply()).rejects.toThrow(/Unsafe installation file/);
      expect(f.events).toEqual([]);
      expect(await f.store.journal()).toBeNull();
      expect(await f.store.environment()).toBe(f.after);
    },
  );

  it("refuses to attribute a different provider's secret to outgoing OIDC", async () => {
    const f = await replacement();
    await f.store.replaceOidcSecretBinding("a".repeat(64));
    await expect(f.apply()).rejects.toMatchObject({
      code: "OIDC_SECRET_REQUIRED",
    });
    expect(f.events).toEqual([]);
    expect(await readFile(f.returnPath, "utf8")).toBe(f.original);
  });

  it.each(["health", "pepper", "binding"])(
    "preserves the previous return point on %s failure before commit",
    async (failure) => {
      const f = await replacement();
      f.host.health = async (contents) => {
        if (contents !== f.next.after) return;
        if (failure === "health") throw new Error("unhealthy candidate");
        if (failure === "binding") await f.store.replaceOidcSecretBinding(null);
        else {
          await chmod(f.pepperPath, 0o600);
          await writeFile(f.pepperPath, Buffer.alloc(32, 7));
          await chmod(f.pepperPath, 0o440);
        }
      };
      await expect(f.apply()).rejects.toThrow(/recovery completed/);
      expect(await f.store.environment()).toBe(f.after);
      expect(await f.store.journal()).toBeNull();
      expect(await readFile(f.returnPath, "utf8")).toBe(f.original);
    },
  );

  it.each(["before rename", "after rename"])(
    "resumes an interrupted replacement %s without replaying the cutover",
    async (failure) => {
      const f = await replacement();
      const temporary = f.returnPath + ".server-setup-tmp";
      if (failure === "before rename")
        vi.spyOn(f.store, "saveReturn").mockImplementationOnce(async () => {
          await writeFile(temporary, "partial", { mode: 0o600 });
          throw new Error("fixture disk full");
        });
      else
        vi.spyOn(ServerInstallStore.prototype, "sync").mockRejectedValueOnce(
          new Error("fixture directory sync"),
        );
      await expect(f.apply()).rejects.toThrow(/fixture/);
      expect(await f.store.environment()).toBe(f.next.after);
      const journal = await f.store.journal();
      expect(journal?.phase).toBe("committed");
      expect(await f.store.returnHash()).toBe(
        failure === "before rename"
          ? journal?.returnChange?.replacesSha256
          : journal?.returnChange?.recordSha256,
      );
      f.events.length = 0;
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      const write = vi.spyOn(reopened, "saveReturn");
      await expect(
        recoverAuthenticationChange(reopened, f.host, true),
      ).resolves.toBe(true);
      expect(write).toHaveBeenCalledTimes(failure === "before rename" ? 1 : 0);
      expect(await reopened.returnHash()).toBe(
        journal?.returnChange?.recordSha256,
      );
      expect(await reopened.journal()).toBeNull();
      expect(await recoverAuthenticationChange(reopened, f.host)).toBe(false);
      expect(f.events).toEqual([]);
      await expect(stat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it.each(["secret", "record", "journal"])(
    "rejects stale %s evidence during committed recovery",
    async (kind) => {
      const f = await replacement();
      vi.spyOn(f.store, "saveReturn").mockRejectedValueOnce(
        new Error("fixture interruption"),
      );
      await expect(f.apply()).rejects.toThrow(/interruption/);
      if (kind === "secret") {
        const different = "another-usable-fixture-secret";
        await f.store.replaceOidcSecret(different);
        await f.store.replaceOidcSecretBinding(
          oidcSecretBinding(
            {
              issuer: "https://id.example.test/tenant",
              clientId: "fixture-client",
            },
            different,
          ),
        );
      } else if (kind === "record")
        await writeFile(f.returnPath, "outside replacement");
      else {
        const journal = await f.store.journal();
        await writeFile(
          join(f.root, "journal.json"),
          JSON.stringify({
            ...journal,
            before: f.after + "# outside change\n",
          }),
        );
      }
      await expect(
        recoverAuthenticationChange(f.store, f.host),
      ).rejects.toThrow(/return evidence/);
      expect(await readFile(f.returnPath, "utf8")).toBe(
        kind === "record" ? "outside replacement" : f.original,
      );
      expect(await f.store.environment()).toBe(f.next.after);
      await expect(stat(join(f.root, "journal.json"))).resolves.toBeDefined();
    },
  );

  it.each([1, 2] as const)(
    "clears an old committed format-%s journal without inventing evidence",
    async (format) => {
      const f = await replacement();
      const prior = format === 1 ? before : before + managedRuntime;
      const after =
        format === 1
          ? f.after
          : serverSetupChangeReview(
              prior,
              importServerSetupReview(f.after + managedRuntime),
            ).after;
      await f.store.replaceEnvironment(after);
      await f.store.saveJournal({
        format,
        phase: "committed",
        before: prior,
        after,
      });
      await recoverAuthenticationChange(f.store, f.host);
      expect(await f.store.journal()).toBeNull();
      expect(await readFile(f.returnPath, "utf8")).toBe(f.original);
      expect(f.events).toEqual([]);
    },
  );
});

describe("one retained OIDC generation", () => {
  const provider = {
    issuer: "https://id.example.test/tenant",
    clientId: "fixture-client",
  };
  const second = "second-oidc-generation";
  const third = "third-oidc-generation";
  const fourth = "fourth-oidc-generation";
  const absent = { present: false, since: null, currentConfirmed: false };
  const databases: RendererDatabase[] = [];
  afterEach(() => {
    for (const db of databases.splice(0)) db.close();
    vi.useRealTimers();
  });

  function ownerLogins(f: {
    directory: string;
    store: AuthenticationChangeStore;
  }) {
    const ownerId = "user_" + "1".repeat(32);
    const databasePath = join(f.directory, "renderer.sqlite3");
    const database = new RendererDatabase(databasePath);
    databases.push(database);
    database.migrate();
    database.users.insertInvitation({
      id: ownerId,
      displayName: "Owner",
      role: "owner",
      createdBy: "fixture",
      timestamp: new Date().toISOString(),
    });
    const publicOrigin = "https://renderer.example.test";
    const subject = "fixture-owner";
    const timestamp = new Date().toISOString();
    database.browserAuth.insertIdentity({
      id: "identity_owner",
      user_id: ownerId,
      provider: "oidc",
      issuer: provider.issuer,
      subject,
      linked_at: timestamp,
      last_seen_at: timestamp,
      preferred_username: null,
      email_at_provider: null,
    });
    async function login() {
      const clientSecret = await f.store.oidcSecret();
      if (!clientSecret) throw new Error("Missing fixture secret");
      const oidc = new OidcClient({ ...provider, publicOrigin, clientSecret });
      const browser = new BrowserAuthenticationService({
        database,
        mode: "oidc",
        oidc,
        publicOrigin,
      });
      vi.spyOn(oidc, "callback").mockResolvedValue({
        identity: {
          provider: "oidc",
          issuer: provider.issuer,
          subject,
          payload: {},
        },
        returnTo: "/app/",
      });
      vi.setSystemTime(Date.now() + 1000);
      await browser.finishOidc({
        code: "code",
        state: "state",
        stateCookie: "state",
      });
    }
    const host = {
      databasePath,
      uid: f.store.uid,
      readHost: vi.fn(() => Promise.resolve("first-host")),
    };
    const approve = vi.fn((review: symbol): Promise<symbol | null> =>
      Promise.resolve(review),
    );
    function confirm(waitForSignIn = login) {
      return confirmOidcGeneration(
        f.store,
        ownerId,
        { waitForSignIn, approve },
        host,
      );
    }
    return {
      confirm,
      login,
      approve,
      host,
      database,
      db: database.raw,
      ownerId,
    };
  }

  async function confirmed(algorithmRestricted = false) {
    const f = await active();
    if (algorithmRestricted)
      await f.changePolicy(
        f.after.replace(
          /^OIDC_ALLOWED_ALGORITHMS=.*$/m,
          "OIDC_ALLOWED_ALGORITHMS=RS256",
        ),
      );
    await expect(f.signIn.confirm()).resolves.toBe(true);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual({
      ...absent,
      currentConfirmed: true,
    });
    return f;
  }

  async function active() {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    await applyAuthenticationChange(f.store, f.host, f.envelope);
    f.active.add("latex-renderer-authentication-recovery.service");
    f.host.requireRecoveryOrdering = vi.fn();
    f.host.ownerUnitStatus = (unit) =>
      unit.endsWith(".socket")
        ? null
        : {
            active: f.active.has(unit),
            enabled: "enabled",
          };
    f.host.runOwnerUnit = f.host.run;
    const provision = vi.fn(() => Promise.resolve());
    const rotate = async (secret: string, target = provider) =>
      applyOwnerPreparation(
        f.store,
        f.host,
        {
          before: await f.store.environment(),
          secretBefore: await f.store.oidcSecret(),
          secretBindingBefore: await f.store.oidcSecretBinding(),
          secretAfter: secret,
          secretBindingAfter: oidcSecretBinding(target, secret),
        },
        provision,
      );
    const changePolicy = async (target: string) => {
      const approved = authenticationChangeReview(
        await f.store.environment(),
        importServerSetupAuthenticationReview(target),
      );
      await applyAuthenticationChange(f.store, f.host, approved.envelope);
    };
    f.events.length = 0;
    return {
      ...f,
      signIn: ownerLogins(f),
      rotate,
      changePolicy,
      provision,
      read: () => readFile(f.returnPath, "utf8"),
    };
  }

  const returnRefused = "Authentication return review failed";
  async function passwordReturn() {
    const f = await active();
    f.signIn.database.browserAuth.upsertCredential({
      user_id: f.signIn.ownerId,
      login_name: "owner",
      password_hash: fixturePasswordHash,
      password_updated_at: new Date().toISOString(),
    });
    const offline = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", offline);
    return { ...f, offline };
  }

  const approveReturn = (review: AuthenticationReturnReview) =>
    Promise.resolve(review);
  const failedReturn = "Authentication policy return failed";

  it.each([...authenticationUnits, "Requires", "ordered"])(
    "checks loaded recovery dependencies before a policy return with active recovery (%s)",
    async (scenario) => {
      const f = await passwordReturn();
      const recovery = "latex-renderer-authentication-recovery.service";
      expect(f.active.has(recovery)).toBe(true);
      const check =
        createAuthenticationChangeHost(false).host.requireRecoveryOrdering;
      if (!check) throw new Error("Missing recovery ordering check");
      f.host.requireRecoveryOrdering = check;
      const plan = await planAuthenticationReturn(f.store, f.signIn.host);
      const record = await f.store.returnHash();
      const initialize = vi.spyOn(f.store, "initialize");
      const save = vi.spyOn(f.store, "saveJournal");
      const systemctl = vi.mocked(execFileSync).mockClear();
      systemctl
        .mockReturnValueOnce(
          authenticationUnits.filter((unit) => unit !== scenario).join(" "),
        )
        .mockReturnValueOnce(
          scenario === "Requires" ? "network.target" : recovery,
        );
      const applied = applyAuthenticationReturn(
        f.store,
        f.host,
        plan,
        approveReturn,
      );
      if (scenario === "ordered") {
        await expect(applied).resolves.toBe(true);
      } else {
        await expect(applied).rejects.toThrow(failedReturn);
        expect(initialize).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(f.events).toEqual([]);
        expect(await f.store.journal()).toBeNull();
        expect(await f.store.returnHash()).toBe(record);
        expect((await f.store.environment()) === f.after).toBe(true);
      }
      expect(systemctl.mock.calls.map(([, args]) => args)).toEqual([
        ["show", "--property=Before", "--value", recovery],
        [
          "show",
          "--property=Requires",
          "--value",
          "latex-renderer-api.service",
        ],
      ]);
      expect(f.offline).not.toHaveBeenCalled();
    },
  );

  it("returns to password despite unhealthy current sign-in, preserving later edits and revocations", async () => {
    const f = await passwordReturn();
    await f.signIn.login();
    f.signIn.db.exec("UPDATE web_sessions SET revoked_at=created_at");
    const sessions = () =>
      f.signIn.db.prepare("SELECT * FROM web_sessions").all();
    const revoked = sessions();
    const live = f.after + "# later edit\nMAX_QUEUE_LENGTH=43\n";
    await f.store.replaceEnvironment(live);
    const expected = authenticationChangeReview(
      live,
      importServerSetupAuthenticationReview(before),
    ).after;
    const ownerPrompt = vi.fn(() =>
      Promise.reject(new Error("Unexpected OIDC")),
    );
    const plan = await planAuthenticationReturn(
      f.store,
      f.signIn.host,
      ownerPrompt,
    );
    expect(ownerPrompt).not.toHaveBeenCalled();
    const apply = (candidate: AuthenticationReturnReview) =>
      applyAuthenticationReturn(f.store, f.host, candidate, approveReturn);
    await expect(apply({ ...plan })).rejects.toThrow(failedReturn);
    f.host.health = (contents) => {
      if (contents !== expected) throw new Error("Current policy unavailable");
      f.events.push("health");
    };
    await expect(apply(plan)).resolves.toBe(true);
    await expect(apply(plan)).rejects.toThrow(failedReturn);
    expect(f.events).toEqual([
      "preflight",
      ...authenticationUnits.map((unit) => "stop:" + unit),
      ...authenticationUnits.map((unit) => "start:" + unit),
      "health",
    ]);
    expect(f.offline).not.toHaveBeenCalled();
    expect((await f.store.environment()) === expected).toBe(true);
    expect(isDeepStrictEqual(sessions(), revoked)).toBe(true);
    expect(await f.store.oidcSecretBinding()).toBe(fixtureBinding);
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.readReturn()).toBeNull();
  });

  it("burns the private plan on rejected approval before any consumer change", async () => {
    const f = await passwordReturn();
    const saved = await f.store.returnHash();
    const plan = await planAuthenticationReturn(f.store, f.signIn.host);
    expect(
      await applyAuthenticationReturn(f.store, f.host, plan, (review) =>
        Promise.resolve({ ...review }),
      ),
    ).toBe(false);
    await expect(
      applyAuthenticationReturn(f.store, f.host, plan, approveReturn),
    ).rejects.toThrow(failedReturn);
    expect(f.events).toEqual([]);
    expect(await f.store.returnHash()).toBe(saved);
    expect(await f.store.journal()).toBeNull();
  });

  it.each(["pepper", "owner", "record", "host", "address"])(
    "rechecks %s after the environment temporary has been synced",
    async (change) => {
      const f = await passwordReturn();
      const plan = await planAuthenticationReturn(f.store, f.signIn.host);
      let record = await f.read();
      const replace = f.store.replaceEnvironment.bind(f.store);
      let injected = false;
      vi.spyOn(f.store, "replaceEnvironment").mockImplementationOnce(
        (contents, verify) =>
          replace(contents, async () => {
            if (change === "pepper") {
              await chmod(f.pepperPath, 0o600);
              await writeFile(f.pepperPath, Buffer.alloc(32, 7));
              await chmod(f.pepperPath, 0o440);
            }
            if (change === "owner")
              f.signIn.db.exec("UPDATE users SET status='disabled'");
            if (change === "host")
              f.signIn.host.readHost.mockResolvedValue("other");
            if (change === "record") {
              record += "\n";
              await writeFile(f.returnPath, record);
            }
            if (change === "address")
              await writeFile(
                f.environmentPath,
                f.after.replaceAll(
                  "renderer.example.test",
                  "changed.example.test",
                ),
              );
            injected = true;
            await verify?.();
          }),
      );
      await expect(
        applyAuthenticationReturn(f.store, f.host, plan, approveReturn),
      ).rejects.toThrow(failedReturn);
      expect(injected).toBe(true);
      expect((await f.read()) === record).toBe(true);
      if (change === "address") {
        expect(
          (await f.store.environment()).includes("changed.example.test"),
        ).toBe(true);
        expect((await f.store.journal())?.phase).toBe("pending");
      } else {
        expect((await f.store.environment()) === f.after).toBe(true);
        expect(await f.store.journal()).toBeNull();
      }
    },
  );

  it.each(["success", "expired", "changed slot", "removed identity"])(
    "checks acceptance of the bound OIDC slot through publication (%s)",
    async (fault) => {
      const f = await active();
      await f.changePolicy(before);
      const live = await f.store.environment();
      const hash = await f.store.returnHash();
      const idp = await retainedProvider(provider, fixtureSecret, "short");
      vi.stubGlobal("fetch", idp.fetchImpl);
      const plan = await planAuthenticationReturn(f.store, f.signIn.host, {
        ownerId: f.signIn.ownerId,
        interact: idp.interact,
      });
      f.host.requireOwner = async () => {
        if (fault === "expired") vi.setSystemTime(Date.now() + 11_000);
        if (fault === "changed slot") await f.store.replaceOidcSecret(second);
        if (fault === "removed identity")
          f.signIn.db.exec("DELETE FROM user_identities");
      };
      const applied = applyAuthenticationReturn(
        f.store,
        f.host,
        plan,
        approveReturn,
      );
      if (fault === "success") {
        await expect(applied).resolves.toBe(true);
        expect(
          importServerSetupAuthenticationReview(await f.store.environment()),
        ).toEqual(review);
        expect(await f.store.readReturn()).toBeNull();
      } else {
        await expect(applied).rejects.toThrow(failedReturn);
        expect((await f.store.environment()) === live).toBe(true);
        expect(await f.store.returnHash()).toBe(hash);
      }
      expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
      expect(await f.store.journal()).toBeNull();
      expect(f.signIn.db.prepare("SELECT * FROM web_sessions").all()).toEqual(
        [],
      );
    },
  );

  it.each(["rollback", "interrupted"])(
    "restores the prior policy and leaves the return record on failed readiness (%s)",
    async (fault) => {
      const f = await passwordReturn();
      const plan = await planAuthenticationReturn(f.store, f.signIn.host);
      const hash = await f.store.returnHash();
      const health = f.host.health;
      f.host.health = async (contents) => {
        if (contents === f.after) return health(contents);
        if (fault === "interrupted")
          vi.spyOn(f.host, "run").mockImplementationOnce(() => {
            throw new Error("interrupted");
          });
        throw new Error(fixtureSecret);
      };
      await expect(
        applyAuthenticationReturn(f.store, f.host, plan, approveReturn),
      ).rejects.toEqual(new Error(failedReturn + ". Check recovery status."));
      if (fault === "interrupted") {
        expect((await f.store.journal())?.phase).toBe("pending");
        expect((await f.store.environment()) === f.after).toBe(false);
        const reopened = new AuthenticationChangeStore(
          f.environmentPath,
          f.root,
          f.store.uid,
          f.store.gid,
        );
        f.active.clear();
        await recoverAuthenticationChange(reopened, f.host, true);
        expect((await reopened.journal())?.phase).toBe("restoring-activation");
        await recoverAuthenticationChange(reopened, f.host, false, true);
      }
      expect((await f.store.environment()) === f.after).toBe(true);
      expect(await f.store.returnHash()).toBe(hash);
      expect(await f.store.journal()).toBeNull();
    },
  );

  it.each(["before unlink", "after unlink", "replaced"])(
    "finishes only the committed policy return after interruption (%s)",
    async (fault) => {
      const f = await confirmed();
      await f.rotate(second);
      await f.changePolicy(f.after.replace("School Account", "Edited"));
      const saved = await f.read();
      expect(saved.includes(fixtureSecret)).toBe(true);
      const idp = await retainedProvider(provider, second);
      vi.stubGlobal("fetch", idp.fetchImpl);
      const plan = await planAuthenticationReturn(f.store, f.signIn.host, {
        ownerId: f.signIn.ownerId,
        interact: idp.interact,
      });
      const save = f.store.saveReturn.bind(f.store);
      vi.spyOn(f.store, "saveReturn").mockImplementationOnce(
        async (contents, verify) => {
          if (fault === "after unlink") await save(contents, verify);
          if (fault === "replaced") {
            await writeFile(f.returnPath, saved + "\n");
            await save(contents, verify);
          }
          throw new Error("interrupted");
        },
      );
      await expect(
        applyAuthenticationReturn(f.store, f.host, plan, approveReturn),
      ).rejects.toThrow(failedReturn);
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      const journal = await reopened.journal();
      expect(journal?.phase).toBe("committed");
      expect(journal?.returnChange).toBeUndefined();
      expect(JSON.stringify(journal).includes(fixtureSecret)).toBe(false);
      expect((await reopened.environment()) === f.after).toBe(true);
      f.events.length = 0;
      if (fault === "replaced") {
        await expect(
          recoverAuthenticationChange(reopened, f.host),
        ).rejects.toThrow();
        expect((await f.read()) === saved + "\n").toBe(true);
        await writeFile(f.returnPath, saved);
      }
      expect(await recoverAuthenticationChange(reopened, f.host, true)).toBe(
        true,
      );
      expect(await recoverAuthenticationChange(reopened, f.host)).toBe(false);
      expect(await reopened.readReturn()).toBeNull();
      expect(await reopened.journal()).toBeNull();
      expect((await reopened.oidcSecret()) === second).toBe(true);
      expect(f.events).toEqual([]);
    },
  );

  it("reviews only the previous password policy on today's environment without contacting OIDC", async () => {
    const f = await passwordReturn();
    const live = f.after + "# later edit\nMAX_QUEUE_LENGTH=43\n";
    await f.store.replaceEnvironment(live);
    const saved = await f.store.returnHash();
    const pepper = vi.spyOn(f.store, "passwordPepperHash");
    const plan = await planAuthenticationReturn(f.store, f.signIn.host);
    expect(plan).toStrictEqual({ kind: "policy", authMode: "password" });
    const expected = authenticationChangeReview(
      live,
      importServerSetupAuthenticationReview(before),
    );
    expect(pepper.mock.calls[0]?.[0] === expected.after).toBe(true);
    await expect(
      consumeAuthenticationReturnReview(f.store, { ...plan }),
    ).rejects.toThrow(returnRefused);
    await consumeAuthenticationReturnReview(f.store, plan);
    await expect(
      consumeAuthenticationReturnReview(f.store, plan),
    ).rejects.toThrow(returnRefused);
    expect(f.offline).not.toHaveBeenCalled();
    expect((await f.store.environment()) === live).toBe(true);
    expect(await f.store.returnHash()).toBe(saved);
    expect(await f.store.journal()).toBeNull();
    expect(f.events).toEqual([]);
  });

  it.each(["pepper", "owner", "record", "environment", "host", "expiry"])(
    "invalidates the private password review on %s change",
    async (change) => {
      const f = await passwordReturn();
      const plan = await planAuthenticationReturn(f.store, f.signIn.host);
      if (change === "pepper") {
        await chmod(f.pepperPath, 0o600);
        await writeFile(f.pepperPath, Buffer.alloc(32, 7));
        await chmod(f.pepperPath, 0o440);
      }
      if (change === "owner") f.signIn.db.exec("DELETE FROM local_credentials");
      if (change === "record")
        await writeFile(f.returnPath, (await f.read()) + "\n");
      if (change === "environment")
        await f.store.replaceEnvironment(f.after + "# edited\n");
      if (change === "host") f.signIn.host.readHost.mockResolvedValue("other");
      if (change === "expiry") vi.setSystemTime(Date.now() + 300_000);
      await expect(
        consumeAuthenticationReturnReview(f.store, plan),
      ).rejects.toThrow(returnRefused);
      expect(f.offline).not.toHaveBeenCalled();
    },
  );

  it.each([
    "accepted",
    "rejected",
    "unbound",
    "restaged",
    "other client",
    "origin",
    "owner",
    "missing",
  ])(
    "requires fresh acceptance of the still-bound slot after OIDC disable (%s)",
    async (fault) => {
      const f = await active();
      await f.changePolicy(
        f.after.replace(
          "AUTH_PASSWORD_ENABLED=true",
          "AUTH_PASSWORD_ENABLED=false",
        ),
      );
      await f.changePolicy(before);
      const { host, ownerId, db } = f.signIn;
      const idp = await retainedProvider(provider, fixtureSecret, fault);
      vi.stubGlobal("fetch", idp.fetchImpl);
      if (fault === "unbound") await f.store.replaceOidcSecretBinding(null);
      if (fault === "restaged") await f.rotate(second);
      if (fault === "other client")
        await f.store.replaceOidcSecretBinding(
          oidcSecretBinding({ ...provider, clientId: "other" }, fixtureSecret),
        );
      if (fault === "origin")
        await f.store.replaceEnvironment(
          (await f.store.environment()).replaceAll(
            "renderer.example.test",
            "changed.example.test",
          ),
        );
      if (fault === "owner") db.exec("UPDATE users SET status='disabled'");
      if (fault === "missing")
        await f.store.saveReturn(null, () => Promise.resolve());
      const saved = await f.store.returnHash();
      const live = await f.store.environment();
      const request = planAuthenticationReturn(f.store, host, {
        ownerId,
        interact: idp.interact,
      });
      if (fault === "accepted") {
        const plan = await request;
        expect(plan).toStrictEqual({ kind: "policy", authMode: "oidc" });
        await consumeAuthenticationReturnReview(f.store, plan);
        expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
      } else {
        await expect(request).rejects.toThrow(returnRefused);
        expect(idp.requests).toEqual(
          fault === "rejected" ? ["discovery", "retained"] : [],
        );
      }
      expect((await f.store.environment()) === live).toBe(true);
      expect(await f.store.returnHash()).toBe(saved);
      expect(db.prepare("SELECT * FROM web_sessions").all()).toEqual([]);
    },
  );

  it("uses the managed slot for policy edits even when a different generation is retained", async () => {
    const f = await confirmed();
    await f.rotate(second);
    await f.changePolicy(f.after.replace("School Account", "Edited"));
    await f.changePolicy(f.after);
    const idp = await retainedProvider(provider, second);
    vi.stubGlobal("fetch", idp.fetchImpl);
    const { host, ownerId } = f.signIn;
    const hash = await f.store.returnHash();
    if (!hash) throw new Error("Missing return record");
    await expect(
      verifyRetainedOidc(f.store, hash, ownerId, host, idp.interact),
    ).rejects.toThrow(refused);
    await expect(planAuthenticationReturn(f.store, host)).rejects.toThrow(
      returnRefused,
    );
    const ownerPrompt = vi.fn(() =>
      Promise.resolve({
        ownerId,
        interact: idp.interact,
      }),
    );
    const plan = await planAuthenticationReturn(f.store, host, ownerPrompt);
    expect(ownerPrompt).toHaveBeenCalledExactlyOnceWith();
    expect(plan).toStrictEqual({ kind: "policy", authMode: "native" });
    await f.store.replaceOidcSecret(third);
    await expect(
      consumeAuthenticationReturnReview(f.store, plan),
    ).rejects.toThrow(returnRefused);
    expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
  });

  async function acceptance(fault = "") {
    const f = await confirmed(fault === "algorithm");
    if (fault === "policy")
      await f.changePolicy(f.after.replace("School Account", "Renamed"));
    await f.rotate(second);
    f.events.length = 0;
    const { db, host, ownerId } = f.signIn;
    db.exec(`UPDATE web_sessions SET revoked_at=created_at;
      UPDATE users SET email='owner@example.test'`);
    const snapshot = async () => ({
      environment: await f.store.environment(),
      secret: await f.store.oidcSecret(),
      binding: await f.store.oidcSecretBinding(),
      record: await f.store.returnHash(),
      journal: await f.store.journal(),
      sessions: db.prepare("SELECT * FROM web_sessions").all(),
      keys: db.prepare("SELECT * FROM api_keys").all(),
      users: db.prepare("SELECT * FROM users").all(),
      identities: db.prepare("SELECT * FROM user_identities").all(),
      audits: db.prepare("SELECT * FROM audit_logs").all(),
    });
    const original = await snapshot();
    const hash = original.record;
    if (!hash) throw new Error("Missing retained generation");
    const idp = await retainedProvider(provider, fixtureSecret, fault);
    vi.stubGlobal("fetch", idp.fetchImpl);
    const verify = (
      interact: Parameters<typeof verifyRetainedOidc>[4] = idp.interact,
    ) => verifyRetainedOidc(f.store, hash, ownerId, host, interact);
    const consume = (proof: symbol, target = hash) =>
      consumeRetainedOidc(f.store, target, ownerId, proof);
    async function unchanged() {
      expect(f.events).toEqual([]);
      expect(isDeepStrictEqual(await snapshot(), original)).toBe(true);
    }
    return { f, db, host, idp, verify, consume, unchanged, snapshot };
  }

  const refused = "Retained OIDC verification failed";
  const swapFailed = "Retained OIDC return failed";
  async function retainedReturn(fault = "") {
    const fixture = await acceptance(fault);
    const { f, host, idp } = fixture;
    const oidc = { ownerId: f.signIn.ownerId, interact: idp.interact };
    const readSlot = vi.fn(() => Promise.resolve("original-slot"));
    const plan = () =>
      planRetainedOidcReturn(f.store, { ...host, readSlot }, oidc);
    const apply = (
      review: AuthenticationReturnReview,
      approve: Parameters<typeof applyRetainedOidcReturn>[3] = approveReturn,
    ) => applyRetainedOidcReturn(f.store, f.host, review, approve);
    const reopen = () =>
      new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
    return {
      ...fixture,
      plan,
      apply,
      readSlot,
      reopen,
      slot: join(f.directory, "secrets/oidc-client-secret"),
      binding: join(f.directory, "secrets/oidc-client-secret-binding"),
    };
  }

  it("returns only the accepted slot, discarding even a confirmed outgoing generation", async () => {
    const { f, idp, plan, apply, snapshot, slot, binding } =
      await retainedReturn();
    await expect(f.signIn.confirm()).resolves.toBe(true);
    const original = await snapshot();
    const prior = JSON.parse(await f.read()) as {
      generation: { id: string };
      retained: { generation: { id: string } };
    };
    const writes = vi.spyOn(f.store, "replaceEnvironment");
    f.provision.mockClear();
    const review = await plan();
    const approve = vi.fn(approveReturn);
    await expect(apply({ ...review }, approve)).rejects.toThrow(swapFailed);
    await expect(apply(review, approve)).resolves.toBe(true);
    await expect(apply(review, approve)).rejects.toThrow(swapFailed);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve.mock.calls[0]?.[0]).toBe(review);
    expect(f.host.requireRecoveryOrdering).toHaveBeenCalledWith(
      authenticationUnits,
    );
    expect(f.events).toEqual([
      "preflight",
      ...authenticationUnits.map((unit) => "stop:" + unit),
      ...authenticationUnits.map((unit) => "start:" + unit),
      "health",
    ]);
    expect(writes).not.toHaveBeenCalled();
    expect(f.provision).not.toHaveBeenCalled();
    const after = await snapshot();
    expect(
      isDeepStrictEqual(after, {
        ...original,
        secret: fixtureSecret,
        binding: fixtureBinding,
        record: after.record,
      }),
    ).toBe(true);
    const contents = await f.read();
    expect(
      [fixtureSecret, second].some((value) => contents.includes(value)),
    ).toBe(false);
    const current = JSON.parse(contents) as {
      format: string;
      generation: { id: string; confirmation: unknown };
    };
    expect(current.format).toBe("tracking");
    expect(current.generation.confirmation).toBeNull();
    expect(
      [prior.generation.id, prior.retained.generation.id].includes(
        current.generation.id,
      ),
    ).toBe(false);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    expect(await readdir(f.root)).toEqual(["return.json"]);
    for (const [path, mode, gid] of [
      [slot, 0o440, f.store.gid],
      [binding, 0o600, f.store.uid],
      [f.returnPath, 0o600, f.store.uid],
    ] as const) {
      const info = await stat(path);
      expect([info.mode & 0o7777, info.uid, info.gid, info.nlink]).toEqual([
        mode,
        f.store.uid,
        gid,
        1,
      ]);
    }
    await expect(plan()).rejects.toThrow(returnRefused);
    expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
    await expect(f.signIn.confirm()).resolves.toBe(true);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual({
      ...absent,
      currentConfirmed: true,
    });
  });

  it.each(["rejected", "offline", "subject", "policy"])(
    "refuses retained return review before mutation (%s)",
    async (fault) => {
      const { plan, unchanged } = await retainedReturn(fault);
      await expect(plan()).rejects.toThrow(returnRefused);
      await unchanged();
    },
  );

  it("rejects policy-only evidence before interaction or retained approval", async () => {
    const f = await passwordReturn();
    const interact = vi.fn();
    await expect(
      planRetainedOidcReturn(f.store, f.signIn.host, {
        ownerId: f.signIn.ownerId,
        interact,
      }),
    ).rejects.toThrow(returnRefused);
    const policyPlan = await planAuthenticationReturn(f.store, f.signIn.host);
    const approve = vi.fn(approveReturn);
    await expect(
      applyRetainedOidcReturn(f.store, f.host, policyPlan, approve),
    ).rejects.toThrow(swapFailed);
    expect(interact).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
  });

  it.each(["cancel", "copy", "ordering", "inactive", "replaced slot"])(
    "burns refused retained plans without mutation (%s)",
    async (fault) => {
      const { f, apply, plan, unchanged, readSlot } = await retainedReturn();
      const review = await plan();
      if (fault === "ordering")
        f.host.requireRecoveryOrdering = () => {
          throw new Error(second);
        };
      if (fault === "inactive")
        f.active.delete("latex-renderer-authentication-recovery.service");
      if (fault === "replaced slot") readSlot.mockResolvedValue("replacement");
      if (fault === "cancel" || fault === "copy")
        await expect(
          apply(review, () =>
            Promise.resolve(fault === "cancel" ? null : { ...review }),
          ),
        ).resolves.toBe(false);
      else await expect(apply(review)).rejects.toThrow(swapFailed);
      await expect(apply(review)).rejects.toThrow(swapFailed);
      await unchanged();
    },
  );

  it.each(["secret", "binding", "record", "root"])(
    "refuses unsafe %s permissions after review",
    async (fault) => {
      const { f, plan, apply, slot, binding } = await retainedReturn();
      const review = await plan();
      const path =
        fault === "secret"
          ? slot
          : fault === "binding"
            ? binding
            : fault === "record"
              ? f.returnPath
              : f.root;
      await chmod(path, fault === "root" ? 0o750 : 0o644);
      await expect(apply(review)).rejects.toThrow(swapFailed);
      expect(f.events).toEqual([]);
      expect((await readFile(slot, "utf8")) === second).toBe(true);
    },
  );

  it.each([
    "owner",
    "pepper",
    "record",
    "expired",
    "host",
    "staged secret",
    "binding rename",
    "health",
    "readiness",
    "commit",
  ])(
    "guards both renames and rolls back a failed retained return (%s)",
    async (fault) => {
      const { f, plan, apply, db, host, slot } = await retainedReturn("short");
      const review = await plan();
      let record = await f.read();
      const replace = f.store.replaceOidcSecret.bind(f.store);
      let reached = false;
      vi.spyOn(f.store, "replaceOidcSecret").mockImplementationOnce(
        (value, guard) =>
          replace(value, async () => {
            reached = true;
            if (fault === "owner")
              db.exec("UPDATE users SET status='disabled'");
            if (fault === "pepper") {
              await chmod(f.pepperPath, 0o600);
              await writeFile(f.pepperPath, Buffer.alloc(32, 19));
              await chmod(f.pepperPath, 0o440);
            }
            if (fault === "record") {
              record += "\n";
              await writeFile(f.returnPath, record);
            }
            if (fault === "expired") vi.setSystemTime(Date.now() + 11_000);
            if (fault === "host") host.readHost.mockResolvedValue("changed");
            if (fault === "staged secret") {
              const temporary = slot + ".server-setup-tmp";
              await chmod(temporary, 0o600);
              await writeFile(temporary, third);
              await chmod(temporary, 0o440);
            }
            await guard?.();
          }),
      );
      const writeBinding = f.store.replaceOidcSecretBinding.bind(f.store);
      const binding = vi.spyOn(f.store, "replaceOidcSecretBinding");
      if (fault === "binding rename")
        binding.mockImplementationOnce((value, guard) =>
          writeBinding(value, async () => {
            db.exec("UPDATE users SET security_version=security_version+1");
            await guard?.();
          }),
        );
      f.host.health = () => {
        if (fault === "health") throw new Error(fixtureSecret);
        if (fault === "readiness")
          db.exec("UPDATE users SET status='disabled'");
      };
      if (fault === "commit") {
        const save = f.store.saveJournal.bind(f.store);
        vi.spyOn(f.store, "saveJournal").mockImplementation((journal, guard) =>
          save(journal, async () => {
            if (journal.phase === "committed")
              vi.setSystemTime(Date.now() + 11_000);
            await guard?.();
          }),
        );
      }
      const result = await apply(review).catch((error: unknown) =>
        String(error),
      );
      expect(result).toBe(
        "Error: Retained OIDC return failed. Check recovery status.",
      );
      expect(reached).toBe(true);
      if (!["binding rename", "health", "readiness", "commit"].includes(fault))
        expect(binding).not.toHaveBeenCalled();
      expect((await f.store.oidcSecret()) === second).toBe(true);
      expect(await f.store.oidcSecretBinding()).toBe(
        oidcSecretBinding(provider, second),
      );
      expect((await f.read()) === record).toBe(true);
      expect(await f.store.journal()).toBeNull();
      expect(authenticationUnits.every((unit) => f.active.has(unit))).toBe(
        true,
      );
      await expect(apply(review)).rejects.toThrow(swapFailed);
    },
  );

  it("preserves a foreign live slot and blocks recovery until the reviewed pair is restored", async () => {
    const { f, plan, apply } = await retainedReturn();
    const review = await plan();
    const hash = await f.store.returnHash();
    f.host.requireOwner = () => f.store.replaceOidcSecret(third);
    await expect(apply(review)).rejects.toThrow(swapFailed);
    expect((await f.store.oidcSecret()) === third).toBe(true);
    expect(await f.store.returnHash()).toBe(hash);
    expect((await f.store.journal())?.phase).toBe("pending");
    await expect(
      recoverAuthenticationChange(f.store, f.host),
    ).rejects.toThrow();
    await f.store.replaceOidcSecret(second);
    await expect(recoverAuthenticationChange(f.store, f.host)).resolves.toBe(
      true,
    );
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.returnHash()).toBe(hash);
  });

  it.each(["before secret", "between files", "after binding"])(
    "recovers the previous pair and original return record at boot (%s)",
    async (fault) => {
      const { f, apply, plan, reopen, slot, binding } = await retainedReturn();
      const review = await plan();
      const record = await f.store.returnHash();
      // Simulate loss of the process, including its in-process rollback.
      const interrupt = () => {
        vi.spyOn(f.store, "initialize").mockRejectedValueOnce(
          new Error("interrupted"),
        );
        throw new Error("interrupted");
      };
      if (fault === "before secret")
        vi.spyOn(f.store, "replaceOidcSecret").mockImplementationOnce(
          interrupt,
        );
      if (fault === "between files")
        vi.spyOn(f.store, "replaceOidcSecretBinding").mockImplementationOnce(
          interrupt,
        );
      if (fault === "after binding") f.host.health = interrupt;
      await expect(apply(review)).rejects.toThrow(swapFailed);
      const reopened = reopen();
      expect((await reopened.journal())?.phase).toBe("pending");
      const info = await stat(join(f.root, "journal.json"));
      expect([info.mode & 0o7777, info.uid, info.nlink]).toEqual([
        0o600,
        f.store.uid,
        1,
      ]);
      expect(
        (await reopened.oidcSecret()) ===
          (fault === "before secret" ? second : fixtureSecret),
      ).toBe(true);
      expect(await reopened.oidcSecretBinding()).toBe(
        fault === "after binding"
          ? fixtureBinding
          : oidcSecretBinding(provider, second),
      );
      const temporary =
        (fault === "before secret" ? slot : binding) + ".server-setup-tmp";
      const mode = fault === "before secret" ? 0o440 : 0o600;
      await writeFile(
        temporary,
        fault === "before secret" ? fixtureSecret : fixtureBinding,
        { mode },
      );
      await chmod(temporary, mode);
      for (const unit of authenticationUnits) f.active.delete(unit);
      await expect(
        recoverAuthenticationChange(reopened, f.host, true),
      ).resolves.toBe(true);
      expect((await reopened.journal())?.phase).toBe("restoring-activation");
      expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
      expect((await reopened.oidcSecret()) === second).toBe(true);
      expect(await reopened.oidcSecretBinding()).toBe(
        oidcSecretBinding(provider, second),
      );
      await expect(stat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        recoverAuthenticationChange(reopened, f.host, false, true),
      ).resolves.toBe(true);
      expect(await reopened.journal()).toBeNull();
      expect(await reopened.returnHash()).toBe(record);
      expect(authenticationUnits.every((unit) => f.active.has(unit))).toBe(
        true,
      );
    },
  );

  it.each(["before rename", "after rename", "foreign record", "binding drift"])(
    "finishes the exact committed activation once without keeping either secret (%s)",
    async (fault) => {
      const { f, apply, plan, reopen } = await retainedReturn();
      const review = await plan();
      const prior = await f.read();
      const save = f.store.saveReturn.bind(f.store);
      vi.spyOn(f.store, "saveReturn").mockImplementationOnce(
        async (contents, guard) => {
          if (fault === "after rename") await save(contents, guard);
          if (fault === "foreign record") {
            await writeFile(f.returnPath, prior + "\n");
            await save(contents, guard);
          }
          throw new Error("interrupted");
        },
      );
      await expect(apply(review)).rejects.toThrow(swapFailed);
      const reopened = reopen();
      const journal = await reopened.journal();
      expect(journal?.phase).toBe("committed");
      const id = journal?.returnChange?.generation?.id;
      expect(id).toBeDefined();
      expect(
        [fixtureSecret, second].some((value) =>
          JSON.stringify(journal).includes(value),
        ),
      ).toBe(false);
      expect((await reopened.oidcSecret()) === fixtureSecret).toBe(true);
      f.events.length = 0;
      if (fault === "binding drift")
        await reopened.replaceOidcSecretBinding(
          oidcSecretBinding(provider, third),
        );
      if (fault === "foreign record" || fault === "binding drift") {
        await expect(
          recoverAuthenticationChange(reopened, f.host, true),
        ).rejects.toThrow();
        expect(
          (await f.read()) ===
            (fault === "foreign record" ? prior + "\n" : prior),
        ).toBe(true);
        expect((await reopened.journal())?.phase).toBe("committed");
        if (fault === "foreign record") await writeFile(f.returnPath, prior);
        else await reopened.replaceOidcSecretBinding(fixtureBinding);
      }
      await expect(
        recoverAuthenticationChange(reopened, f.host, true),
      ).resolves.toBe(true);
      await expect(recoverAuthenticationChange(reopened, f.host)).resolves.toBe(
        false,
      );
      expect(await reopened.returnHash()).toBe(
        journal?.returnChange?.recordSha256,
      );
      const tracked = await f.read();
      expect(
        [fixtureSecret, second].some((value) => tracked.includes(value)),
      ).toBe(false);
      expect(JSON.parse(tracked)).toMatchObject({
        format: "tracking",
        generation: { id, confirmation: null },
      });
      expect(await oidcRetentionStatus(reopened)).toStrictEqual(absent);
      expect(f.events).toEqual([]);
      expect(await readdir(f.root)).toEqual(["return.json"]);
    },
  );

  it("rejects secret swaps before interaction and refuses an already reviewed rotation", async () => {
    const { f, idp, host, unchanged } = await acceptance();
    const oidc = { ownerId: f.signIn.ownerId, interact: idp.interact };
    await expect(
      planAuthenticationReturn(f.store, host, oidc, true),
    ).rejects.toThrow(returnRefused);
    expect(idp.requests).toEqual([]);
    const plan = await planAuthenticationReturn(f.store, host, oidc);
    const approve = vi.fn(approveReturn);
    await expect(
      applyAuthenticationReturn(f.store, f.host, plan, approve),
    ).rejects.toThrow(failedReturn);
    expect(approve).not.toHaveBeenCalled();
    await unchanged();
  });
  it.each(["accepted", "policy"])(
    "keeps the original rotation constraints (%s)",
    async (fault) => {
      const { f, host, idp, unchanged } = await acceptance(fault);
      const request = planAuthenticationReturn(f.store, host, {
        ownerId: f.signIn.ownerId,
        interact: idp.interact,
      });
      if (fault === "policy") {
        await expect(request).rejects.toThrow(returnRefused);
        expect(idp.requests).toEqual([]);
      } else {
        const plan = await request;
        expect(plan).toStrictEqual({
          kind: "retained-secret",
          authMode: "native",
        });
        await consumeAuthenticationReturnReview(f.store, plan);
      }
      await unchanged();
    },
  );
  it.each(["accepted", "rejected", "expired", "wrong issuer"])(
    "keeps the paired exchange inside the review without signing in (%s)",
    async (outcome) => {
      const { verify, consume, idp, unchanged } = await acceptance();
      if (outcome === "expired") {
        const delayedDiscovery: typeof fetch = (input, init) => {
          vi.setSystemTime(Date.now() + 298_500);
          return idp.fetchImpl(input, init);
        };
        vi.stubGlobal("fetch", delayedDiscovery);
      }
      let forwarded: boolean | undefined;
      const interact = createOidcRecoveryInteraction(
        async (pairing, browser) => {
          const start = browser.pair("pairing=" + pairing);
          if (!start) throw new Error("Missing browser pairing");
          const { code, state } = await idp.interact(start.authorizationUrl);
          const cookie = start.setCookie.split(";")[0];
          const iss = provider.issuer + "/";
          const search = new URLSearchParams(
            outcome === "wrong issuer" ? { state, code, iss } : { state, code },
          ).toString();
          if (outcome === "expired") vi.setSystemTime(Date.now() + 1500);
          forwarded = browser.callback(
            search,
            outcome === "rejected" ? undefined : cookie,
          );
        },
      );
      if (outcome === "accepted") {
        await consume(await verify(interact));
        expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
      } else {
        await expect(verify(interact)).rejects.toEqual(new Error(refused));
        expect(idp.requests).toEqual(["discovery"]);
      }
      expect(forwarded).toBe(outcome === "accepted");
      await unchanged();
    },
  );

  it
    .skipIf(process.platform !== "linux")
    .each(["absent", "exact", "case change"])(
    "checks callback iss against the locked target before exchange over IPC (%s)",
    async (variant) => {
      const { f, verify, consume, idp, unchanged } = await acceptance();
      const run = f.directory;
      const { uid, gid } = await stat(run);
      const endpoint = recoveryEndpoint(gid, { run, uid });
      const client = createOidcRecoveryClient(endpoint);
      let delivered: Promise<boolean> | undefined;
      const interact = createOidcRecoveryServer(async (pairing) => {
        const start = await client.pair("pairing=" + pairing);
        if (!start) throw new Error("Missing browser pairing");
        const { state, code } = await idp.interact(start.authorizationUrl);
        const query = new URLSearchParams({ state, code });
        if (variant !== "absent")
          query.set(
            "iss",
            variant === "exact"
              ? provider.issuer
              : provider.issuer.replace("id.", "ID."),
          );
        delivered = client.callback(
          query.toString(),
          start.setCookie.split(";")[0],
        );
        await delivered;
      }, endpoint);
      if (variant === "case change") {
        await expect(verify(interact)).rejects.toEqual(new Error(refused));
        expect(idp.requests).toEqual(["discovery"]);
      } else {
        await consume(await verify(interact));
        expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
      }
      expect(await delivered).toBe(variant !== "case change");
      await unchanged();
    },
  );

  it("exchanges only the retained secret and consumes the proof once without signing in", async () => {
    const { verify, consume, idp, unchanged } = await acceptance();
    const proof = await verify();
    expect(idp.requests).toEqual(["discovery", "retained", "keys"]);
    expect(JSON.stringify({ proof })).toBe("{}");
    await expect(consume(Symbol())).rejects.toThrow(refused);
    const first = consume(proof);
    await expect(consume(proof)).rejects.toThrow(refused);
    await expect(first).resolves.toBeUndefined();
    await unchanged();
  });

  it.each([
    "offline",
    "discovery",
    "transport",
    "state",
    "cookie",
    "denied",
    "rejected",
    "unavailable",
    "grant",
    "mixed",
    "partial",
    "missing",
    "signature",
    "algorithm",
    "issuer",
    "audience",
    "azp",
    "nonce",
    "subject",
  ])(
    "refuses provider evidence (%s) without exposing private details",
    async (fault) => {
      const { verify, idp, unchanged } = await acceptance(fault);
      const logged = vi.fn();
      for (const method of ["log", "warn", "error", "info"] as const)
        vi.spyOn(console, method).mockImplementation(() => {
          logged();
        });
      await expect(verify()).rejects.toEqual(new Error(refused));
      expect(logged).not.toHaveBeenCalled();
      const beforeExchange = [
        "offline",
        "discovery",
        "transport",
        "state",
        "cookie",
        "denied",
      ];
      expect(idp.requests.includes("retained")).toBe(
        !beforeExchange.includes(fault),
      );
      await unchanged();
    },
  );

  it("rejects a callback from a previous review and a changed target before exchange", async () => {
    const { verify, idp, f } = await acceptance();
    let replay = idp.interact;
    await verify(async (url) => {
      const response = await idp.interact(url);
      replay = () => Promise.resolve(response);
      return response;
    });
    await expect(verify(replay)).rejects.toThrow(refused);
    await expect(
      verify(async (url) => {
        await f.rotate(third);
        return idp.interact(url);
      }),
    ).rejects.toThrow(refused);
    expect(idp.requests).toEqual([
      "discovery",
      "retained",
      "keys",
      "discovery",
      "discovery",
    ]);
  });

  it("expires the interaction before sending a late code to the provider", async () => {
    const { verify, idp, unchanged } = await acceptance();
    await expect(
      verify((url) => {
        vi.setSystemTime(Date.now() + 300_000);
        return idp.interact(url);
      }),
    ).rejects.toThrow(refused);
    expect(idp.requests).toEqual(["discovery"]);
    await unchanged();
  });

  it.each(["policy", "disabled", "unlinked", "role", "origin"])(
    "requires the original policy and an active registered owner before discovery (%s)",
    async (fault) => {
      const { db, verify, idp, f } = await acceptance(fault);
      if (fault === "disabled") db.exec("UPDATE users SET status='disabled'");
      if (fault === "unlinked") db.exec("DELETE FROM user_identities");
      if (fault === "role") db.exec("UPDATE users SET role='admin'");
      if (fault === "origin")
        await f.store.replaceEnvironment(
          f.after.replaceAll("renderer.example.test", "other.example.test"),
        );
      await expect(verify()).rejects.toThrow(refused);
      expect(idp.requests).toEqual([]);
    },
  );

  it.each([
    "expired",
    "short",
    "review",
    "version",
    "host",
    "generation",
    "environment",
    "slot",
  ])("burns a stale proof at consumption (%s)", async (fault) => {
    const { db, verify, consume, host, f } = await acceptance(fault);
    const proof = await verify();
    if (fault === "expired") vi.setSystemTime(Date.now() + 300_000);
    if (fault === "short") vi.setSystemTime(Date.now() + 11_000);
    if (fault === "version")
      db.exec("UPDATE users SET security_version=security_version+1");
    if (fault === "host") host.readHost.mockResolvedValue("other");
    if (fault === "generation") {
      await f.rotate(third);
      await f.rotate(second);
    }
    if (fault === "environment")
      await f.store.replaceEnvironment(f.after + "# edited\n");
    if (fault === "slot") await f.store.replaceOidcSecret(third);
    await expect(
      consume(proof, fault === "review" ? "0".repeat(64) : undefined),
    ).rejects.toThrow(refused);
    await expect(consume(proof)).rejects.toThrow(refused);
  });

  it("starts tracking an installed slot without trusting earlier login metadata", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    await f.store.replaceEnvironment(f.after);
    const signIn = ownerLogins(f);
    await signIn.login();
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    await expect(signIn.confirm(() => Promise.resolve())).rejects.toThrow(
      /Fresh owner/,
    );
    expect(signIn.approve).not.toHaveBeenCalled();
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    expect(await signIn.confirm()).toBe(true);
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
  });

  it("never promotes two successive secrets without an owner login", async () => {
    const f = await active();
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    await f.rotate(second);
    await f.changePolicy(f.after.replace("School Account", "Updated Account"));
    await f.rotate(third);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    for (const value of [fixtureSecret, second, third])
      expect(await f.read()).not.toContain(value);
  });

  it("does not rebind a confirmed generation to a later display name", async () => {
    const f = await confirmed();
    const edited = f.after.replace("School Account", "Updated Account");
    await f.changePolicy(edited);
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
    await f.rotate(second);
    expect(JSON.parse(await f.read())).toMatchObject({
      previous: importServerSetupAuthenticationReview(edited),
      retained: {
        secret: fixtureSecret,
        generation: { confirmation: { policy: review } },
      },
    });
  });

  it("cannot bypass generation tracking with an unbound preparation", async () => {
    const f = await confirmed();
    await expect(
      applyOwnerPreparation(
        f.store,
        f.host,
        {
          before: f.after,
          secretBefore: fixtureSecret,
          secretAfter: second,
        },
        f.provision,
      ),
    ).rejects.toThrow(/provider binding/);
    expect(f.provision).not.toHaveBeenCalled();
    expect(await f.store.oidcSecret()).toBe(fixtureSecret);
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
  });

  it("rejects a preactivation login even after reactivating the same secret", async () => {
    const f = await active();
    await f.signIn.login();
    vi.setSystemTime(Date.now() + 1000);
    await f.rotate(second);
    await f.rotate(fixtureSecret);
    const saved = await f.read();
    await expect(f.signIn.confirm(() => Promise.resolve())).rejects.toThrow(
      /Fresh owner/,
    );
    expect(f.signIn.approve).not.toHaveBeenCalled();
    expect(await f.read()).toBe(saved);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
  });

  it.each(["same instant", "future", "multiple logins"])(
    "rejects ambiguous login timing (%s)",
    async (kind) => {
      const f = await active();
      const { confirm, login, approve } = f.signIn;
      await expect(
        confirm(async () => {
          if (kind === "same instant") vi.setSystemTime(Date.now() - 1000);
          await login();
          if (kind === "future") vi.setSystemTime(Date.now() - 500);
          if (kind === "multiple logins") await login();
        }),
      ).rejects.toThrow(/Fresh owner/);
      expect(approve).not.toHaveBeenCalled();
      expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    },
  );

  it("requires a new sign-in and a one-use local approval for the same review", async () => {
    const f = await active();
    const { approve, confirm } = f.signIn;
    approve.mockResolvedValueOnce(null);
    expect(await confirm()).toBe(false);
    const previous = approve.mock.calls[0]?.[0];
    if (!previous) throw new Error("Missing local approval request");
    await expect(confirm(() => Promise.resolve())).rejects.toThrow(
      /Fresh owner/,
    );
    approve.mockResolvedValueOnce(previous);
    expect(await confirm()).toBe(false);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual(absent);
    expect(await confirm()).toBe(true);
    const published = await f.read();
    const waitForSignIn = vi.fn(f.signIn.login);
    const save = vi.spyOn(f.store, "saveReturn");
    expect(await confirm(waitForSignIn)).toBe(true);
    expect(waitForSignIn).not.toHaveBeenCalled();
    expect(approve).toHaveBeenCalledTimes(3);
    expect(save).not.toHaveBeenCalled();
    expect(await f.read()).toBe(published);
    expect(await oidcRetentionStatus(f.store)).toStrictEqual({
      ...absent,
      currentConfirmed: true,
    });
    expect(await f.read()).not.toMatch(
      /fixture-owner|identity_|user_|audit_|token_hash|csrf_hash/,
    );
  });

  it.each([
    ["role", "UPDATE users SET role='admin'"],
    ["disabled", "UPDATE users SET status='disabled'"],
    ["method", "UPDATE web_sessions SET auth_mode='password'"],
    [
      "provider",
      "UPDATE user_identities SET issuer='https://other.example.test'",
    ],
    ["version", "UPDATE users SET security_version=security_version+1"],
    ["revocation", "UPDATE web_sessions SET revoked_at=created_at"],
    ["expiry", "UPDATE web_sessions SET idle_expires_at=created_at"],
    ["session repair", "DELETE FROM audit_logs WHERE action='auth.login'"],
  ])(
    "rejects mismatched or invalid evidence before approval (%s)",
    async (_, change) => {
      const f = await active();
      const { confirm, login, db, approve } = f.signIn;
      await expect(
        confirm(async () => {
          await login();
          db.exec(change);
        }),
      ).rejects.toThrow(/Fresh owner/);
      expect(approve).not.toHaveBeenCalled();
      expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    },
  );

  it.each([
    "actor",
    "failure",
    "identityId",
    "issuer",
    "clientId",
    "generationId",
  ])("refuses login audit evidence with a different %s", async (field) => {
    const f = await active();
    const { database, confirm, approve } = f.signIn;
    const audit = database.audit.bind(database);
    vi.spyOn(database, "audit").mockImplementationOnce((event) => {
      if (field === "actor") audit({ ...event, actorId: "other" });
      else if (field === "failure") audit({ ...event, result: "failure" });
      else
        audit({ ...event, metadata: { ...event.metadata, [field]: "other" } });
    });
    await expect(confirm()).rejects.toThrow(/Fresh owner/);
    expect(approve).not.toHaveBeenCalled();
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it("refuses a fork that reused the audit sequence after restore", async () => {
    const f = await active();
    const { confirm, login, db, approve } = f.signIn;
    await login();
    await expect(
      confirm(async () => {
        db.exec(
          "UPDATE audit_export_sequence SET token=lower(hex(randomblob(32)))",
        );
        await login();
      }),
    ).rejects.toThrow(/checkpoint anchor/);
    expect(approve).not.toHaveBeenCalled();
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it("rechecks the same session at the final return file rename", async () => {
    const f = await active();
    const saved = await f.read();
    const save = f.store.saveReturn.bind(f.store);
    vi.spyOn(f.store, "saveReturn").mockImplementationOnce(
      (contents, beforeRename) =>
        save(contents, async () => {
          f.signIn.db.exec(
            "UPDATE web_sessions SET token_hash=lower(hex(randomblob(32)))",
          );
          await beforeRename();
        }),
    );
    await expect(f.signIn.confirm()).rejects.toThrow(/Fresh owner/);
    expect(f.signIn.approve).toHaveBeenCalledOnce();
    expect(await f.read()).toBe(saved);
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it.each([
    "host",
    "restore",
    "rotation",
    "policy",
    "client",
    "expiration",
    "revocation",
  ])(
    "rechecks %s after the administrator reviews the login",
    async (change) => {
      const f = await active();
      const { approve, confirm, host, db } = f.signIn;
      approve.mockImplementationOnce(async (review) => {
        if (change === "host") host.readHost.mockResolvedValue("other-host");
        if (change === "restore") {
          await rename(host.databasePath, host.databasePath + ".old");
          await writeFile(host.databasePath, "replacement");
        }
        if (change === "rotation") await f.rotate(second);
        if (change === "policy")
          await f.changePolicy(f.after.replace("School Account", "Renamed"));
        if (change === "client")
          await f.store.replaceEnvironment(
            f.after.replace("fixture-client", "other-client"),
          );
        if (change === "expiration") vi.setSystemTime(Date.now() + 300_000);
        if (change === "revocation")
          db.exec("UPDATE web_sessions SET revoked_at=created_at");
        return review;
      });
      await expect(confirm()).rejects.toThrow(
        /Fresh owner|return evidence|Stage the target/,
      );
      expect(approve).toHaveBeenCalledOnce();
      expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    },
  );

  it("cancels an expired login window before requesting approval", async () => {
    const f = await active();
    await expect(
      f.signIn.confirm(async () => {
        await f.signIn.login();
        vi.setSystemTime(Date.now() + 300_000);
      }),
    ).rejects.toMatchObject({ code: "OIDC_CANCELLED" });
    expect(f.signIn.approve).not.toHaveBeenCalled();
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it("keeps the original confirmed policy across display edits and unconfirmed rotations", async () => {
    const f = await confirmed();
    await f.rotate(second);
    const status = await oidcRetentionStatus(f.store);
    expect(status.since).toMatch(/^\d{4}-.*Z$/);
    expect(status).toStrictEqual({
      present: true,
      since: status.since,
      currentConfirmed: false,
    });
    const first = {
      secret: fixtureSecret,
      generation: {
        binding: fixtureBinding,
        confirmation: {
          policy: review,
          policySha256: createHash("sha256")
            .update(JSON.stringify(review))
            .digest("hex"),
        },
      },
      since: status.since,
    };
    expect(JSON.parse(await f.read())).toMatchObject({
      previous: review,
      retained: first,
    });
    const edited = f.after.replace("School Account", "Updated Account");
    await f.changePolicy(edited);
    expect(await oidcRetentionStatus(f.store)).toEqual(status);
    await f.rotate(third);
    expect(JSON.parse(await f.read())).toMatchObject({ retained: first });
    expect(await f.read()).not.toContain(second);
    expect(await oidcRetentionStatus(f.store)).toEqual(status);

    expect(await f.signIn.confirm()).toBe(true);
    expect(await oidcRetentionStatus(f.store)).toEqual({
      ...status,
      currentConfirmed: true,
    });
    await f.rotate(fourth);
    expect(JSON.parse(await f.read())).toMatchObject({
      retained: {
        secret: third,
        generation: {
          binding: oidcSecretBinding(provider, third),
          confirmation: {
            policy: importServerSetupAuthenticationReview(edited),
          },
        },
      },
    });
    expect(await f.read()).not.toContain(fixtureSecret);
    expect(await f.store.oidcSecret()).toBe(fourth);
    expect(await f.store.journal()).toBeNull();
  });

  it("publishes confirmation atomically and rechecks the active slot", async () => {
    const f = await active();
    const saved = await f.read();
    vi.spyOn(f.store, "saveReturn").mockRejectedValueOnce(
      new Error("interrupted"),
    );
    await expect(f.signIn.confirm()).rejects.toThrow(/interrupted/);
    expect(await f.read()).toBe(saved);
    await expect(
      f.signIn.confirm(async () => {
        await f.signIn.login();
        await f.store.replaceOidcSecret(second);
        await f.store.replaceOidcSecretBinding(
          oidcSecretBinding(provider, second),
        );
      }),
    ).rejects.toThrow(/return evidence/);
    expect(await f.read()).toBe(saved);
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it("retries confirmation after rename without consuming a second login", async () => {
    const f = await active();
    const observe = vi.fn(f.signIn.login);
    vi.spyOn(ServerInstallStore.prototype, "sync").mockRejectedValueOnce(
      new Error("sync interrupted"),
    );
    await expect(f.signIn.confirm(observe)).rejects.toThrow(/sync interrupted/);
    const published = await f.read();
    const sync = vi.spyOn(f.store, "sync");
    expect(await f.signIn.confirm(observe)).toBe(true);
    expect(sync).toHaveBeenCalledWith(f.root);
    expect(observe).toHaveBeenCalledOnce();
    expect(f.signIn.approve).toHaveBeenCalledOnce();
    expect(await f.read()).toBe(published);
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
  });

  it("removes the retained secret on disable and ignores inactive preparations", async () => {
    const f = await confirmed();
    await f.rotate(second);
    await f.changePolicy(before);
    const removed = await f.read();
    expect(removed).not.toContain(fixtureSecret);
    expect(removed).not.toContain(second);
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    await f.rotate(third);
    await f.rotate(fourth, { ...provider, clientId: "other-client" });
    expect(await f.read()).toBe(removed);
    expect(await f.store.oidcSecret()).toBe(fourth);
  });

  it("binds a legacy live secret to its policy and rejects altered retained material", async () => {
    const f = await confirmed();
    await f.store.replaceOidcSecretBinding(null);
    await f.rotate(second);
    const saved = await f.read();
    expect(JSON.parse(saved)).toMatchObject({
      retained: {
        secret: fixtureSecret,
        generation: { binding: fixtureBinding },
      },
    });
    for (const changed of [
      saved.replace("fixture-client", "other-client"),
      saved.replace("School Account", "Other Account"),
      saved.replace(fixtureSecret, fourth),
    ]) {
      await writeFile(f.returnPath, changed);
      await expect(oidcRetentionStatus(f.store)).rejects.toThrow(
        "Invalid authentication return record",
      );
      await expect(f.rotate(third)).rejects.toThrow(
        "Invalid authentication return record",
      );
      expect(await f.store.oidcSecret()).toBe(second);
    }
  });

  it.each(["issuer", "client", "policy", "slot"])(
    "refuses a mismatched %s before starting rotation",
    async (mismatch) => {
      const f = await confirmed();
      await f.rotate(second);
      const saved = await f.read();
      if (mismatch === "policy")
        await f.store.replaceEnvironment(
          f.after.replace("School Account", "Outside Edit"),
        );
      if (mismatch === "slot") {
        await f.store.replaceOidcSecret(fourth);
        await f.store.replaceOidcSecretBinding(
          oidcSecretBinding(provider, fourth),
        );
      }
      const target = {
        issuer:
          mismatch === "issuer"
            ? "https://other.example.test"
            : provider.issuer,
        clientId: mismatch === "client" ? "other-client" : provider.clientId,
      };
      f.events.length = 0;
      await expect(f.rotate(third, target)).rejects.toThrow(/return evidence/);
      expect(f.events).toEqual([]);
      expect(f.provision).toHaveBeenCalledOnce();
      expect(await f.store.journal()).toBeNull();
      expect(await f.read()).toBe(saved);
    },
  );

  it("rolls back a failed rotation without replacing retained material", async () => {
    const f = await confirmed();
    await f.rotate(second);
    const saved = await f.read();
    f.provision.mockRejectedValueOnce(new Error("fixture failure"));
    await expect(f.rotate(third)).rejects.toThrow(/fixture failure/);
    expect(await f.store.oidcSecret()).toBe(second);
    expect(await f.read()).toBe(saved);
    expect(await f.store.journal()).toBeNull();
  });

  it("discards locally without promoting an unconfirmed credential or deleting the live slot", async () => {
    const f = await confirmed();
    await f.rotate(second);
    const used = await f.store.returnHash();
    if (!used) throw new Error("Expected a return record");
    await discardRetainedOidc(f.store);
    await discardRetainedOidc(f.store);
    expect(await f.store.oidcSecret()).toBe(second);
    expect(await f.read()).not.toContain(fixtureSecret);
    await f.rotate(third);
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    expect(await f.read()).not.toContain(second);
    await expect(completeAuthenticationReturn(f.store, used)).rejects.toThrow(
      /return evidence/,
    );
    expect(await f.store.journal()).toBeNull();
  });

  async function retainedDuringRecovery() {
    const f = await confirmed();
    await f.rotate(second);
    // Interrupt the next rotation between commit and return.json publication.
    vi.spyOn(f.store, "saveReturn").mockRejectedValueOnce(
      new Error("interrupted"),
    );
    await expect(f.rotate(third)).rejects.toThrow("interrupted");
    const record = await f.read();
    const journal = await f.store.journal();
    expect(journal).toMatchObject({
      format: 3,
      phase: "committed",
      secretBefore: second,
      secretAfter: third,
      returnChange: { retained: { secret: fixtureSecret } },
    });
    expect(record).toContain(fixtureSecret);
    expect(record).toContain(fixtureBinding);
    expect(JSON.stringify(journal)).toContain("never-export-private-value");
    const { retained } = JSON.parse(record) as {
      retained: {
        generation: { id: string; confirmation: { policySha256: string } };
      };
    };
    const markers = [
      fixtureSecret,
      second,
      third,
      "never-export-private-value",
      fixtureBinding,
      retained.generation.id,
      retained.generation.confirmation.policySha256,
      "authentication-transaction",
      "return.json",
      "journal.json",
    ];
    function expectPublic(bytes: Buffer | string) {
      for (const marker of markers) expect(bytes.includes(marker)).toBe(false);
    }
    return { f, record, journal, expectPublic };
  }

  it.runIf(process.platform === "linux")(
    "excludes private OIDC recovery files from the snapshot, tar, manifest and backup logs",
    async () => {
      const { f, expectPublic } = await retainedDuringRecovery();
      // Put the protected files inside the candidate storage tree, alongside
      // the live database containing the actual owner login and audit event.
      const destination = join(f.directory, "backups");
      await mkdir(destination);
      const created = spawnSync(
        process.execPath,
        [resolve("deploy/scripts/backup.mjs"), "--create-only"],
        {
          cwd: f.directory,
          encoding: "utf8",
          timeout: 15_000,
          env: {
            PATH: readableBackupPath(f.directory),
            TMPDIR: f.directory,
            DATABASE_PATH: f.signIn.host.databasePath,
            STORAGE_ROOT: f.directory,
            BACKUP_DIRECTORY: destination,
            BACKUP_AGE_RECIPIENT_FILE: join(f.directory, "recipient"),
          },
        },
      );
      expectPublic(created.stdout + created.stderr);
      expect(created.status, created.stderr).toBe(0);
      expect(created.stdout).toContain("backup.completed");
      const files = (await readdir(destination)).filter((name) =>
        name.endsWith(".tar.age"),
      );
      expect(files).toHaveLength(1);
      const archive = join(destination, files[0] ?? "");
      expectPublic(await readFile(archive));
      const entries = spawnSync("tar", ["-tf", archive], { encoding: "utf8" });
      expect(entries.status).toBe(0);
      expect(entries.stdout.trim().split("\n").sort()).toEqual([
        "manifest.json",
        "renderer.sqlite3",
      ]);
      const manifest = spawnSync("tar", ["-xOf", archive, "manifest.json"], {
        encoding: "utf8",
      });
      expect(manifest.status).toBe(0);
      expectPublic(manifest.stdout);
      expect(JSON.parse(manifest.stdout)).toMatchObject({
        format: 2,
        database: { name: "renderer.sqlite3" },
      });
      const snapshot = spawnSync("tar", ["-xOf", archive, "renderer.sqlite3"], {
        maxBuffer: 32 * 1024 ** 2,
      });
      expect(snapshot.status).toBe(0);
      expect(snapshot.stdout.includes("auth.login")).toBe(true);
      expectPublic(snapshot.stdout);
    },
    25_000,
  );

  it("publishes only safe recovery status, setup diagnostics and service log fields", async () => {
    const logs: string[] = [];
    for (const method of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(format(...args));
      });
    }
    const { f, record, journal, expectPublic } = await retainedDuringRecovery();
    const privateFailure = new Error(record + JSON.stringify(journal));
    // Substitute only the fixed /etc store read, retaining the status projection.
    vi.spyOn(
      AuthenticationChangeStore.prototype,
      "journal",
    ).mockResolvedValueOnce(journal);
    const status = await authenticationChangeStatus();
    expect(status).toStrictEqual({ format: 3, phase: "committed" });
    const current = importServerSetupReview(f.after + managedRuntime);
    const diagnostics = await readSetupDiagnostics({
      readHost: () =>
        Promise.resolve({
          current,
          overrides: {},
          configuredEnvironment: [],
          record,
          journal,
        }),
      ownerReady: () => {
        throw privateFailure;
      },
      run: () => {
        throw privateFailure;
      },
      readResources: () => {
        throw privateFailure;
      },
      stat: (path) => stat(join(f.directory, "secrets", basename(path))),
    });
    expect(diagnostics?.ownerReady).toBeNull();
    expect(diagnostics?.credentials).toContainEqual({
      id: "oidc-client-secret",
      ready: true,
    });
    expect(diagnostics?.services).toContainEqual({
      service: "latex-renderer-api.service",
      state: "unknown",
    });
    const failure = authenticationFailureDiagnostic(privateFailure);
    expect(failure).toContain("[phase=unknown]");
    expectPublic(JSON.stringify({ status, diagnostics, failure }));
    for (const channel of ["remote-mcp", "renderer-worker"] as const) {
      const write = diagnosticWriter(f.directory, channel);
      write({
        event: "fixture.failed",
        outcome: "failed",
        record,
        journal,
        secret: fixtureSecret,
        error: privateFailure,
        message: privateFailure.message,
      });
      await write.flush();
      const line = await readFile(
        join(f.directory, "diagnostics", channel + ".jsonl"),
        "utf8",
      );
      expectPublic(line);
      expect(JSON.parse(line)).toStrictEqual({
        event: "fixture.failed",
        outcome: "failed",
        time: expect.any(String) as unknown,
      });
    }
    expectPublic(logs.join("\n"));
  });

  it("binds discard consent to the exact retained generation before journaling", async () => {
    const f = await confirmed();
    await f.rotate(second);
    const original = await f.read();
    const { since } = await oidcRetentionStatus(f.store);
    await expect(
      discardRetainedOidc(f.store, () => Promise.resolve(false)),
    ).resolves.toBe("cancelled");
    expect(await f.read()).toBe(original);
    await expect(
      discardRetainedOidc(f.store, async (reviewed) => {
        expect(reviewed).toBe(since);
        await f.signIn.confirm();
        await f.rotate(third);
        return true;
      }),
    ).rejects.toMatchObject({ code: "STALE_APPROVAL" });
    expect(await f.read()).toContain(second);
    expect(await f.store.journal()).toBeNull();
    const approve = vi.fn(() => Promise.resolve(true));
    expect(await discardRetainedOidc(f.store, approve)).toBe("discarded");
    expect(await discardRetainedOidc(f.store, approve)).toBe("unchanged");
    expect(approve).toHaveBeenCalledOnce();
    expect(await f.read()).not.toContain(second);
    expect(await f.store.oidcSecret()).toBe(third);
  });

  const moved = (text: string) =>
    text.replaceAll("renderer.example.test", "new.example.test");

  it.each(["rotation", "removal", "discard"])(
    "allows independent %s after an address change without approving an old address return",
    async (operation) => {
      const f = await confirmed();
      await f.rotate(second);
      const original = await f.store.returnHash();
      if (!original) throw new Error("Missing return record");
      await f.store.replaceEnvironment(moved(f.after));
      await expect(
        completeAuthenticationReturn(f.store, original),
      ).rejects.toThrow(/return evidence/);
      if (operation === "rotation") {
        await f.rotate(third);
        expect(JSON.parse(await f.read())).toMatchObject({
          previous: importServerSetupAuthenticationReview(moved(f.after)),
          retained: {
            secret: fixtureSecret,
            generation: { confirmation: { policy: review } },
          },
        });
        expect(await f.read()).not.toContain(second);
        const updated = await f.store.returnHash();
        if (!updated) throw new Error("Missing return record");
        await expect(
          completeAuthenticationReturn(f.store, updated),
        ).rejects.toThrow(/return evidence/);
      } else {
        if (operation === "removal") await f.changePolicy(moved(before));
        else await discardRetainedOidc(f.store);
        expect(await oidcRetentionStatus(f.store)).toEqual(absent);
        expect(await f.read()).not.toContain(fixtureSecret);
      }
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("follows the validated renderer and optional Admin API URLs across address changes", async () => {
    const f = await confirmed();
    const published =
      moved(f.after) + "ADMIN_API_URL=https://new.example.test\n";
    await f.store.replaceEnvironment(published);
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
    await f.rotate(second);
    const retained = await oidcRetentionStatus(f.store);
    expect(retained.present).toBe(true);

    const next = published.replaceAll("new.example.test", "next.example.test");
    await f.store.replaceEnvironment(next.replace(/^ADMIN_API_URL=.*\n/m, ""));
    await expect(f.rotate(third)).rejects.toThrow(/return evidence/);
    await f.store.replaceEnvironment(next);
    await f.rotate(third);
    expect(await oidcRetentionStatus(f.store)).toEqual(retained);
    expect(JSON.parse(await f.read())).toMatchObject({
      previous: importServerSetupAuthenticationReview(next),
      retained: { secret: fixtureSecret },
    });
  });

  it("rejects a mismatched Admin API URL or deployment mode during an address change", async () => {
    const f = await confirmed();
    const original = await f.read();
    await f.store.replaceEnvironment(
      moved(f.after) + "ADMIN_API_URL=https://renderer.example.test\n",
    );
    await expect(f.rotate(second)).rejects.toThrow(/ADMIN_API_URL/);
    await f.store.replaceEnvironment(
      moved(f.after).replace(
        "DEPLOYMENT_MODE=standalone",
        "DEPLOYMENT_MODE=cloudflare",
      ),
    );
    await expect(f.rotate(second)).rejects.toThrow(/return evidence/);
    expect(await f.read()).toBe(original);
    expect(f.provision).not.toHaveBeenCalled();
  });

  it("still rejects sign-in policy or credential drift alongside an address change", async () => {
    const f = await confirmed();
    await f.store.replaceEnvironment(
      moved(f.after).replace("School Account", "Outside Edit"),
    );
    await expect(f.rotate(second)).rejects.toThrow(/return evidence/);
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    await f.store.replaceEnvironment(moved(f.after));
    expect((await oidcRetentionStatus(f.store)).currentConfirmed).toBe(true);
    await f.store.replaceOidcSecret(third);
    await f.store.replaceOidcSecretBinding(oidcSecretBinding(provider, third));
    await expect(f.changePolicy(moved(before))).rejects.toThrow(
      /return evidence/,
    );
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
  });

  it.each(["rotate", "remove", "discard", "complete"])(
    "finishes interrupted %s from a reopened store",
    async (action) => {
      const f = await confirmed();
      if (action !== "rotate") await f.rotate(second);
      const original = await f.read();
      const used = await f.store.returnHash();
      if (!used) throw new Error("Expected a return record");
      const temporary = f.returnPath + ".server-setup-tmp";
      vi.spyOn(f.store, "saveReturn").mockImplementationOnce(async () => {
        await writeFile(temporary, "partial", { mode: 0o600 });
        throw new Error("fixture interruption");
      });
      const operation =
        action === "rotate"
          ? f.rotate(second)
          : action === "remove"
            ? f.changePolicy(before)
            : action === "complete"
              ? completeAuthenticationReturn(f.store, used)
              : discardRetainedOidc(f.store);
      await expect(operation).rejects.toThrow(/fixture interruption/);
      expect(await f.read()).toBe(original);
      const journal = await f.store.journal();
      expect(journal).toMatchObject({
        phase: "committed",
        format: action === "rotate" ? 3 : action === "remove" ? 1 : 6,
      });
      if (action !== "rotate")
        expect(JSON.stringify(journal)).not.toContain(fixtureSecret);
      await expect(discardRetainedOidc(f.store)).rejects.toThrow(/Recover/);
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      f.events.length = 0;
      await recoverAuthenticationChange(reopened, f.host, true);
      expect(await recoverAuthenticationChange(reopened, f.host)).toBe(false);
      expect(f.events).toEqual([]);
      expect(f.provision).toHaveBeenCalledOnce();
      expect(await reopened.oidcSecret()).toBe(second);
      expect(await reopened.journal()).toBeNull();
      await expect(stat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
      if (action === "rotate") {
        expect(journal?.returnChange?.generation?.confirmation).toBeNull();
        expect(JSON.parse(await f.read())).toMatchObject({
          generation: journal?.returnChange?.generation,
          retained: { secret: fixtureSecret },
        });
        expect((await oidcRetentionStatus(reopened)).currentConfirmed).toBe(
          false,
        );
      } else {
        expect(await oidcRetentionStatus(reopened)).toEqual(absent);
        if (action === "complete")
          expect(await reopened.returnHash()).toBeNull();
        else expect(await f.read()).not.toContain(fixtureSecret);
      }
    },
  );

  it("resumes discard after rename without rewriting or restoring the old secret", async () => {
    const f = await confirmed();
    await f.rotate(second);
    vi.spyOn(ServerInstallStore.prototype, "sync").mockRejectedValueOnce(
      new Error("sync interrupted"),
    );
    await expect(discardRetainedOidc(f.store)).rejects.toThrow(
      /sync interrupted/,
    );
    expect(await f.read()).not.toContain(fixtureSecret);
    const write = vi.spyOn(f.store, "saveReturn");
    await recoverAuthenticationChange(f.store, f.host);
    expect(write).not.toHaveBeenCalled();
    expect(await oidcRetentionStatus(f.store)).toEqual(absent);
    expect(await f.store.journal()).toBeNull();
  });

  it("refuses to discard a generation that changed after the intent was saved", async () => {
    const f = await confirmed();
    await f.rotate(second);
    const first = await f.read();
    await f.rotate(third);
    vi.spyOn(f.store, "saveReturn").mockRejectedValueOnce(
      new Error("fixture interruption"),
    );
    await expect(discardRetainedOidc(f.store)).rejects.toThrow(/interruption/);
    await writeFile(f.returnPath, first);
    await expect(recoverAuthenticationChange(f.store, f.host)).rejects.toThrow(
      /return evidence/,
    );
    expect(await f.read()).toBe(first);
    expect(await f.store.journal()).toMatchObject({
      format: 6,
      phase: "committed",
    });
  });

  it.each(["mode", "directory", "symlink", "hardlink", "corrupt"])(
    "rejects unsafe %s on status and discard without disclosure",
    async (kind) => {
      const f = await confirmed();
      await f.rotate(second);
      const info = await stat(f.returnPath);
      expect([info.uid, info.gid, info.mode & 0o7777, info.nlink]).toEqual([
        f.store.uid,
        f.store.uid,
        0o600,
        1,
      ]);
      if (kind === "mode") await chmod(f.returnPath, 0o640);
      if (kind === "directory") await chmod(f.root, 0o750);
      if (kind === "hardlink")
        await link(f.returnPath, join(f.directory, "copy"));
      if (kind === "symlink") {
        const source = join(f.directory, "outside");
        await rename(f.returnPath, source);
        await symlink(source, f.returnPath);
      }
      if (kind === "corrupt") await writeFile(f.returnPath, fixtureSecret);
      await expect(oidcRetentionStatus(f.store)).rejects.toThrow(
        /Invalid|Unsafe|private|ELOOP/,
      );
      await expect(discardRetainedOidc(f.store)).rejects.toThrow(
        /Invalid|Unsafe|private|ELOOP/,
      );
      expect(await f.read()).toContain(fixtureSecret);
    },
  );
});

describe("shared idle and Owner preparation transaction", () => {
  it("reads every historical Owner journal shape and the combined extensions", async () => {
    const f = await fixture();
    await f.store.initialize();
    const consumerStates = Object.fromEntries(
      authenticationUnits.map((unit) => [
        unit,
        { active: true, enabled: "enabled-runtime" },
      ]),
    );
    const bootId = "00000000-0000-0000-0000-000000000001";
    const binding = {
      secretBindingBefore: null,
      secretBindingAfter: fixtureBinding,
    };
    const journal = {
      format: 3,
      phase: "pending",
      before: f.after,
      after: f.after,
      secretBefore: null,
      secretAfter: fixtureSecret,
    } as const;
    const path = join(f.root, "journal.json");
    for (const state of [{}, { consumerStates }, { consumerStates, bootId }])
      for (const fields of [{}, binding]) {
        const historical = { ...journal, ...state, ...fields };
        await writeFile(path, JSON.stringify(historical), { mode: 0o600 });
        expect(await f.store.journal()).toEqual(historical);
        await f.store.saveJournal(historical);
      }
    for (const invalid of [
      { ...journal, bootId, ...binding },
      { ...journal, consumerStates, bootId: "other", ...binding },
      {
        ...journal,
        consumerStates,
        bootId,
        secretBindingAfter: fixtureBinding,
      },
      {
        ...journal,
        consumerStates,
        bootId,
        ...binding,
        secretBindingAfter: null,
      },
    ]) {
      await writeFile(path, JSON.stringify(invalid), { mode: 0o600 });
      await expect(f.store.journal()).rejects.toThrow(/Invalid/);
    }
  });

  it.each([undefined, "other-fixture-secret"])(
    "rejects an alternate secret path before calling the Owner provisioner (staged secret: %s)",
    async (secretAfter) => {
      const f = await fixture();
      const alternate = before + "OIDC_CLIENT_SECRET_FILE=/private/alternate\n";
      await f.store.replaceEnvironment(alternate);
      const provision = vi.fn();
      await expect(
        applyOwnerPreparation(
          f.store,
          f.host,
          {
            before: alternate,
            secretBefore: fixtureSecret,
            ...(secretAfter === undefined ? {} : { secretAfter }),
          },
          provision,
        ),
      ).rejects.toMatchObject({ code: "OIDC_SECRET_PATH_MIGRATION_REQUIRED" });
      expect(provision).not.toHaveBeenCalled();
      expect(await f.store.oidcSecret()).toBe(fixtureSecret);
      expect(await f.store.journal()).toBeNull();
    },
  );

  it.each(["journal commit", "journal cleanup"])(
    "reports a durable Owner change when %s fails",
    async (failure) => {
      const f = await fixture();
      const save = f.store.saveJournal.bind(f.store);
      if (failure === "journal commit")
        vi.spyOn(f.store, "saveJournal").mockImplementation((journal) =>
          journal.phase === "committed"
            ? Promise.reject(new Error("commit failure"))
            : save(journal),
        );
      else
        vi.spyOn(f.store, "clear").mockRejectedValueOnce(
          new Error("cleanup failure"),
        );
      await expect(
        applyOwnerPreparation(
          f.store,
          f.host,
          {
            before,
            secretBefore: fixtureSecret,
            secretAfter: "new-fixture-secret",
          },
          () => Promise.resolve("committed"),
        ),
      ).rejects.toMatchObject({ code: "OWNER_PREPARATION_COMMITTED" });
      expect(await f.store.environment()).toBe(before);
      if (failure === "journal cleanup")
        expect(await recoverAuthenticationChange(f.store, f.host)).toBe(true);
      expect(await f.store.journal()).toBeNull();
    },
  );

  const existing = before + managedRuntime;

  it("restores the older installation if the builder switch stops after publishing renderer.env", async () => {
    const f = await fixture();
    await writeFile(f.environmentPath, existing);
    for (const unit of serverSetupUnits) f.active.add(unit);
    const { after } = serverSetupChangeReview(
      existing,
      importServerSetupReview(existing + "RENDERER_MANAGER_BUILDER=true\n"),
    );
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before: existing,
      after,
    });
    await f.store.replaceEnvironment(after);
    expect(await recoverAuthenticationChange(f.store, f.host)).toBe(true);
    expect(await f.store.environment()).toBe(existing);
    expect(await f.store.journal()).toBeNull();
  });

  it("checks the builder before switching and can roll back without the builder", async () => {
    const builder = await import("../deploy/scripts/runtime-builder.mjs");
    const check = vi
      .spyOn(builder, "preflightBuilder")
      .mockRejectedValueOnce(new Error("Insufficient free space"))
      .mockResolvedValue({});
    const f = await fixture();
    await writeFile(f.environmentPath, existing);
    for (const unit of serverSetupUnits) f.active.add(unit);
    const change = serverSetupChangeReview(
      existing,
      importServerSetupReview(existing + "RENDERER_MANAGER_BUILDER=true\n"),
    );
    await expect(
      applyServerSetupChange(f.store, f.host, change.envelope),
    ).rejects.toThrow("Insufficient free space");
    expect(f.events).toEqual([]);
    expect(await f.store.environment()).toBe(existing);
    expect(await f.store.journal()).toBeNull();
    await applyServerSetupChange(f.store, f.host, change.envelope);
    const enabled = await f.store.environment();
    expect(enabled).toContain("RENDERER_MANAGER_BUILDER=true");
    const off = serverSetupChangeReview(
      enabled,
      importServerSetupReview(
        enabled.replace(
          "RENDERER_MANAGER_BUILDER=true",
          "RENDERER_MANAGER_BUILDER=false",
        ),
      ),
    );
    await applyServerSetupChange(f.store, f.host, off.envelope);
    expect(check).toHaveBeenCalledTimes(2);
    expect(
      parseEnvironmentFile(await f.store.environment()).get("RENDERER_IMAGE"),
    ).toBe(parseEnvironmentFile(existing).get("RENDERER_IMAGE"));
  });

  it("applies the same effective settings without preflight or service activity", async () => {
    const f = await fixture();
    await writeFile(f.environmentPath, existing);
    const approved = serverSetupChangeReview(existing, {
      ...importServerSetupReview(existing),
      idle: importServerIdleReview(existing),
    });
    expect(approved.unchanged).toBe(true);
    await applyServerSetupChange(f.store, f.host, approved.envelope);
    expect(f.events).toEqual([]);
    expect(await f.store.environment()).toBe(existing);
    expect(await f.store.journal()).toBeNull();
  });

  it("leaves no journal when inspecting a refresh timer fails before any change", async () => {
    const f = await fixture();
    await writeFile(f.environmentPath, existing);
    for (const unit of [
      ...serverSetupUnits,
      "latex-renderer-image-manager.service",
      "latex-renderer-update-manager.service",
    ])
      f.active.add(unit);
    f.host.refreshTimers = refreshTimerGuard(() => {
      throw new Error("state query failed");
    }, f.directory);
    const candidate = importServerSetupReview(
      existing + "WORKER_IDLE_ENABLED=true\n",
    );
    await expect(
      applyServerSetupChange(
        f.store,
        f.host,
        serverSetupChangeReview(existing, candidate).envelope,
      ),
    ).rejects.toThrow("state query failed");
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.environment()).toBe(existing);
    expect(f.events.filter((event) => event.startsWith("stop:"))).toEqual([]);
  });

  it.each(["classic", "compact"])(
    "applies idle and authentication settings on %s without restoring missing inventory",
    async (mode) => {
      const f = await fixture();
      await writeFile(f.environmentPath, existing);
      for (const unit of [
        ...serverSetupUnits,
        "latex-renderer-image-manager.service",
        "latex-renderer-update-manager.service",
      ])
        f.active.add(unit);
      const timer = "latex-renderer-update-refresh.timer";
      const refresh = "latex-renderer-update-refresh.service";
      const running = new Set([timer, refresh]);
      f.host.refreshTimers = refreshTimerGuard((action, ...args) => {
        const unit = args.at(-1) ?? "";
        if (action === "show")
          return running.has(unit)
            ? "LoadState=loaded\nActiveState=active\n"
            : "LoadState=not-found\n";
        f.events.push(`${action}:${unit}`);
        if (action === "stop") running.delete(unit);
        if (action === "start") running.add(unit);
        return "";
      }, f.directory);
      const { activateEngine } = createAuthenticationChangeHost().host;
      if (!activateEngine) throw new Error("Missing setup engine activation");
      f.host.activateEngine = activateEngine;
      const restore = vi.fn();
      vi.stubGlobal(Symbol.for("latex-renderer.runRecovery"), restore);
      const publish = vi.fn();
      f.host.prepareServices = publish;
      const candidate = importServerSetupReview(
        existing.replace(
          "AUTH_MODE=password",
          "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=true\nAUTH_OIDC_ENABLED=true",
        ) + `WORKER_IDLE_ENABLED=true\nRENDERER_RUNTIME_MODE=${mode}\n`,
      );
      await applyServerSetupChange(
        f.store,
        f.host,
        serverSetupChangeReview(existing, candidate).envelope,
      );
      expect(f.events).toContain("start:latex-renderer-image-manager.service");
      expect(restore).not.toHaveBeenCalled();
      expect(
        f.events.filter((event) => event.startsWith("stop:")).slice(0, 2),
      ).toEqual([`stop:${timer}`, `stop:${refresh}`]);
      expect(f.events.at(-1)).toBe(`start:${timer}`);
      expect([...running]).toEqual([timer]);
      expect(importServerSetupReview(await f.store.environment())).toEqual(
        candidate,
      );
      expect(publish).toHaveBeenCalledWith(
        expect.arrayContaining(["latex-renderer-image-manager.service"]),
        expect.stringContaining(`RENDERER_RUNTIME_MODE=${mode}`),
      );
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("restores the idle policy during rollback and later recovery", async () => {
    const f = await fixture();
    await writeFile(f.environmentPath, existing);
    for (const unit of [
      ...serverSetupUnits,
      "latex-renderer-image-manager.service",
      "latex-renderer-update-manager.service",
    ])
      f.active.add(unit);
    const policy: string[] = [];
    f.host.prepareServices = (_units, contents) => {
      policy.push(importServerIdleReview(contents).runtimeMode);
    };
    const healthy = f.host.health;
    f.host.health = async (contents) => {
      if (policy.length) throw new Error("injected readiness outage");
      await healthy(contents);
    };
    const candidate = importServerSetupReview(
      existing + "RENDERER_RUNTIME_MODE=compact\nWORKER_IDLE_ENABLED=true\n",
    );
    await expect(
      applyServerSetupChange(
        f.store,
        f.host,
        serverSetupChangeReview(existing, candidate).envelope,
      ),
    ).rejects.toThrow(/recovery incomplete/);
    expect(policy).toEqual(["compact", "classic"]);
    expect(await f.store.environment()).toBe(existing);
    expect(await f.store.journal()).toMatchObject({
      phase: "pending",
      format: 2,
    });
    f.host.health = healthy;
    await expect(recoverAuthenticationChange(f.store, f.host)).resolves.toBe(
      true,
    );
    expect(policy).toEqual(["compact", "classic", "classic"]);
    expect(await f.store.journal()).toBeNull();
  });

  it("queues boot rollback without the worker bus and waits for the bus and restored worker timer", async () => {
    const f = await fixture();
    const restored = existing + "WORKER_IDLE_ENABLED=true\n";
    const candidate = {
      ...importServerSetupReview(existing),
      idle: importServerIdleReview(existing),
    };
    const { after } = serverSetupChangeReview(restored, candidate);
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before: restored,
      after,
    });
    await f.store.replaceEnvironment(after);
    f.active.clear();
    const source = join(f.directory, "release");
    await mkdir(join(source, "deploy/scripts"), { recursive: true });
    await writeFile(join(source, "deploy/scripts/worker-demand.mjs"), "");
    const timer = "latex-renderer-worker-reconcile.timer";
    let timerEnabled = false;
    let timerActive = false;
    let workerBusReady = false;
    const activateEngine = vi.fn(() => {
      if (!workerBusReady) throw new Error("worker bus unavailable");
    });
    const start = vi.fn();
    f.host.prepareServices = (_units, contents, beforeStart) => {
      expect(contents).toBe(restored);
      expect(beforeStart).toBe(true);
      prepareIdleActivation(source, {
        values: { WORKER_IDLE_ENABLED: "true" },
        beforeStart: Boolean(beforeStart),
        run: (...args) => {
          if (args[0] === "show") return "LoadState=not-found\n";
          if (args[0] === "daemon-reload") return "";
          expect(args).toEqual(["enable", timer]);
          timerEnabled = true;
          return "";
        },
      });
    };
    f.host.activateEngine = activateEngine;
    f.host.finishServices = () => {
      expect(timerEnabled).toBe(true);
      f.events.push("activate timer");
    };
    f.host.verifyActivation = () =>
      verifyIdleActivation({
        source,
        values: { WORKER_IDLE_ENABLED: "true" },
        run: (...args: string[]) => {
          expect(args.at(-1)).toBe(timer);
          return `ActiveState=${timerActive ? "active" : "inactive"}\n`;
        },
      });
    f.host.queueRecoveryActivation = async () => {
      expect(await f.store.journal()).toMatchObject({
        phase: "restoring-activation",
      });
      queueSetupRecoveryActivation(
        "authentication",
        start,
        "/opt/latex-renderer/releases/selected",
      );
    };
    await expect(
      recoverAuthenticationChange(f.store, f.host, true),
    ).resolves.toBe(true);
    expect(timerEnabled).toBe(true);
    expect(f.events).toEqual([]);
    expect(activateEngine).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith(
      "/usr/bin/systemd-run",
      expect.arrayContaining([
        "--no-block",
        "--property=After=latex-renderer-authentication-recovery.service",
        "--recover-activation",
      ]),
      expect.anything(),
    );
    await expect(
      recoverAuthenticationChange(f.store, f.host, false, true),
    ).rejects.toThrow("worker bus unavailable");
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    expect(f.events).toEqual([]);
    workerBusReady = true;
    await expect(
      recoverAuthenticationChange(f.store, f.host, false, true),
    ).rejects.toThrow(/idle activation unit/);
    expect(f.events).toContain("activate timer");
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    timerActive = true;
    await expect(
      recoverAuthenticationChange(f.store, f.host, false, true),
    ).resolves.toBe(true);
    expect(await f.store.journal()).toBeNull();
  });

  it.each([
    ["success", false],
    ["rollback", false],
    ["boot rollback", false],
    ["success", true],
    ["rollback", true],
    ["boot rollback", true],
    ["runtime success", false],
    ["runtime boot rollback", false],
  ])(
    "preserves the listening Admin API and stopped Remote MCP after %s (incoming request: %s)",
    async (scenario, incomingRequest) => {
      const f = await fixture();
      const contents = f.after;
      await f.store.replaceEnvironment(contents);
      const [admin, remote] = authenticationUnits;
      const adminSocket = admin.replace(".service", ".socket");
      const remoteSocket = remote.replace(".service", ".socket");
      const guard = "latex-renderer-authentication-recovery.service";
      const success = scenario.endsWith("success");
      const bootId = scenario.startsWith("runtime")
        ? (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim()
        : undefined;
      const states = new Map([
        [admin, { active: false, enabled: "disabled" }],
        [
          adminSocket,
          {
            active: true,
            enabled: bootId
              ? "enabled-runtime"
              : success
                ? "enabled"
                : "disabled",
          },
        ],
        [
          remote,
          { active: false, enabled: bootId ? "masked-runtime" : "disabled" },
        ],
        [remoteSocket, { active: false, enabled: "disabled" }],
      ]);
      const expected = Object.fromEntries(
        [...states].map(([unit, state]) => [unit, { ...state }]),
      );
      f.host.active = (unit) =>
        unit === guard ||
        [unit, unit.replace(".service", ".socket")].some(
          (name) => states.get(name)?.active,
        );
      f.host.ownerUnitStatus = (unit) => states.get(unit) ?? null;
      f.host.runOwnerUnit = (action, unit) => {
        f.events.push(`native:${action}:${unit}`);
        const state = states.get(unit);
        if (!state) throw new Error("unexpected native unit");
        state.active = action === "start";
        if (incomingRequest && action === "start" && unit === adminSocket) {
          // systemd dispatches a request waiting on the listener.
          const backend = states.get(admin);
          if (!backend) throw new Error("Admin API fixture is missing");
          backend.active = true;
        }
      };
      f.host.run = (action, unit) => {
        if (action !== "stop")
          throw new Error("logical start changes boot links");
        for (const name of [unit, unit.replace(".service", ".socket")]) {
          const state = states.get(name);
          if (state) state.active = false;
        }
      };
      f.host.ownerHealth = (_contents, units) => {
        expect(units).toEqual(incomingRequest ? [admin] : []);
      };
      let secret = "previous-fixture-secret";
      vi.spyOn(f.store, "oidcSecret").mockImplementation(() =>
        Promise.resolve(secret),
      );
      vi.spyOn(f.store, "replaceOidcSecret").mockImplementation((value) => {
        secret = value ?? "";
        return Promise.resolve();
      });
      const provision = vi.fn(async () => {
        const journal = await f.store.journal();
        expect(journal?.consumerStates).toEqual(expected);
        expect(journal?.bootId).toBe(bootId);
        if (scenario === "rollback")
          throw new Error("fixture provisioning failed");
      });
      const nextSecret = "rotated-fixture-secret";
      const bootRollback = scenario.endsWith("boot rollback");
      if (bootRollback) {
        await f.store.initialize();
        await f.store.saveJournal({
          format: 3,
          phase: "pending",
          before: contents,
          after: contents,
          secretBefore: secret,
          secretAfter: nextSecret,
          consumerStates: expected,
          ...(bootId ? { bootId } : {}),
        });
        await f.store.replaceOidcSecret(nextSecret);
        for (const state of states.values()) state.active = false;
        await expect(
          recoverAuthenticationChange(f.store, f.host, true),
        ).resolves.toBe(true);
        const journal = await f.store.journal();
        expect(journal).toMatchObject({
          phase: "restoring-activation",
        });
        expect(f.events).toEqual([]);
        if (bootId && journal) {
          if (journal.format !== 3)
            throw new Error("Expected Owner preparation");
          states.set(adminSocket, { active: false, enabled: "disabled" });
          states.set(remote, { active: false, enabled: "enabled" });
          await expect(
            recoverAuthenticationChange(f.store, f.host, false, true),
          ).rejects.toThrow("Owner consumer state was not restored");
          expect(await f.store.journal()).toEqual(journal);
          await f.store.saveJournal({ ...journal, bootId: randomUUID() });
          states.set(remoteSocket, { active: false, enabled: "enabled" });
          await expect(
            recoverAuthenticationChange(f.store, f.host, false, true),
          ).rejects.toThrow("Owner consumer state was not restored");
          states.set(remoteSocket, { active: false, enabled: "disabled" });
        }
        await expect(
          recoverAuthenticationChange(f.store, f.host, false, true),
        ).resolves.toBe(true);
      } else {
        const apply = applyOwnerPreparation(
          f.store,
          f.host,
          {
            before: contents,
            secretBefore: secret,
            secretAfter: nextSecret,
          },
          provision,
        );
        if (scenario === "rollback")
          await expect(apply).rejects.toThrow(/fixture provisioning failed/);
        else await expect(apply).resolves.toBeUndefined();
      }
      expect(Object.fromEntries(states)).toEqual({
        ...expected,
        [admin]: { ...expected[admin], active: incomingRequest },
        ...(bootId && bootRollback
          ? {
              [adminSocket]: { active: true, enabled: "disabled" },
              [remote]: { active: false, enabled: "enabled" },
            }
          : {}),
      });
      expect(f.events).not.toContain(`native:start:${remote}`);
      expect(f.events).not.toContain(`native:start:${remoteSocket}`);
      expect(secret).toBe(success ? nextSecret : "previous-fixture-secret");
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("recovers the OIDC secret through the existing journal without replaying Owner provisioning", async () => {
    const f = await fixture();
    let secret: string | null = null;
    let failRestore = true;
    vi.spyOn(f.store, "oidcSecret").mockImplementation(() =>
      Promise.resolve(secret),
    );
    vi.spyOn(f.store, "replaceOidcSecret").mockImplementation((value) => {
      if (!value && failRestore)
        return Promise.reject(new Error("injected disk failure"));
      secret = value;
      return Promise.resolve();
    });
    const newSecret = "private-fixture-oidc-client-secret";
    const provision = vi.fn(() =>
      Promise.reject(new Error("injected provisioning failure")),
    );
    await expect(
      applyOwnerPreparation(
        f.store,
        f.host,
        { before, secretBefore: null, secretAfter: newSecret },
        provision,
      ),
    ).rejects.toThrow(/disk failure/);
    expect(secret).toBe(newSecret);
    expect(await f.store.journal()).toMatchObject({
      format: 3,
      phase: "pending",
    });
    failRestore = false;
    await expect(recoverAuthenticationChange(f.store, f.host)).resolves.toBe(
      true,
    );
    expect(secret).toBeNull();
    expect(provision).toHaveBeenCalledTimes(1);
    expect(await f.store.journal()).toBeNull();
    expect(f.events).toEqual([]);
  });

  it.each([false, true])(
    "stages the secret and its provider together, including recovery (failure: %s)",
    async (fail) => {
      const f = await fixture();
      const secretBefore = "previous-fixture-secret";
      const secretAfter = "new-fixture-client-secret";
      const secretBindingBefore = "a".repeat(64);
      const secretBindingAfter = "b".repeat(64);
      await f.store.replaceOidcSecret(secretBefore);
      await f.store.replaceOidcSecretBinding(secretBindingBefore);
      const preparation = applyOwnerPreparation(
        f.store,
        f.host,
        {
          before,
          secretBefore,
          secretAfter,
          secretBindingBefore,
          secretBindingAfter,
        },
        async () => {
          expect(await f.store.oidcSecret()).toBe(secretAfter);
          expect(await f.store.oidcSecretBinding()).toBe(secretBindingAfter);
          if (fail) throw new Error("fixture preparation failed");
        },
      );
      if (fail)
        await expect(preparation).rejects.toThrow("fixture preparation failed");
      else await preparation;
      expect(await f.store.oidcSecret()).toBe(
        fail ? secretBefore : secretAfter,
      );
      expect(await f.store.oidcSecretBinding()).toBe(
        fail ? secretBindingBefore : secretBindingAfter,
      );
      expect(await f.store.journal()).toBeNull();
      expect(f.events).toEqual([]);
    },
  );
});

describe("read-only cutover owner guard", () => {
  it("requires an active explicitly provisioned owner; never links email or repairs the DB", () => {
    const database = new RendererDatabase(":memory:");
    database.migrate();
    try {
      const plan = productionAuthenticationPlan(
        parseEnvironmentFile(authenticationChangeReview(before, review).after),
      );
      expect(() => requireAuthenticationOwner(database.raw, plan)).toThrow(
        /active owner/,
      );
      database.users.insertInvitation({
        id: "user_owner",
        displayName: "Owner",
        role: "owner",
        email: "same@example.test",
        createdBy: "fixture",
        timestamp: new Date().toISOString(),
      });
      expect(() => requireAuthenticationOwner(database.raw, plan)).toThrow();
      database.browserAuth.upsertCredential({
        user_id: "user_owner",
        login_name: "owner",
        password_hash: fixturePasswordHash,
        password_updated_at: new Date().toISOString(),
      });
      expect(() =>
        requireAuthenticationOwner(database.raw, plan),
      ).not.toThrow();
      database.raw.exec("UPDATE users SET status='disabled'");
      expect(() => requireAuthenticationOwner(database.raw, plan)).toThrow();
      expect(database.browserAuth.identitiesForUser("user_owner")).toEqual([]);
    } finally {
      database.close();
    }
  });
  it("orders boot recovery before both consumers and exposes no privileged command through sudoers", async () => {
    for (const name of ["admin-api", "remote-mcp"]) {
      const unit = await readFile(
        new URL(
          `../deploy/systemd/latex-renderer-${name}.service`,
          import.meta.url,
        ),
        "utf8",
      );
      expect(unit).toContain(
        "Requires=latex-renderer-authentication-recovery.service",
      );
      expect(unit).toContain(
        "After=latex-renderer-authentication-recovery.service",
      );
    }
    const sudoers = await readFile(
      new URL("../deploy/sudoers.d/latex-renderer-update", import.meta.url),
      "utf8",
    );
    expect(sudoers).not.toContain("configure-authentication");
  });
});

describe("host ticket keys", () => {
  async function tickets() {
    const f = await fixture();
    const dir = join(f.directory, "ticket-keys");
    await mkdir(dir, { mode: 0o700 });
    const original = join(dir, "v1.key");
    await writeFile(original, Buffer.alloc(32, 8));
    await chmod(original, 0o440);
    const contents =
      before + "TICKET_SIGNING_KEY_DIR=/etc/latex-renderer/ticket-keys\n";
    await f.store.replaceEnvironment(contents);
    const events: string[] = [],
      revocations = new Map<string, string>();
    const host = {
      ...f.host,
      operational: () => true,
      ticketRevocations: () => revocations,
      restartTicket: vi.fn(async (unit: string) => {
        const env = await f.store.environment();
        events.push(unit + ":" + (env === contents ? "old" : "new"));
      }),
      probeTicket: vi.fn((_keys: unknown, kid: string) => {
        events.push("check:" + kid);
      }),
      ticketAudit: vi.fn(() => "recorded"),
    };
    const run = (request: TicketRequest) =>
      ticketOperation(f.store, host, request, "release");
    const apply = async (request: TicketRequest) => {
      const { approval } = await run(request);
      if (!approval) throw new Error("missing preview");
      return run({ ...request, approval });
    };
    return {
      ...f,
      original,
      contents,
      dir,
      run,
      apply,
      events,
      host,
      revocations,
    };
  }
  const rotate = { action: "rotate", reason: "routine" },
    remove = { action: "remove", kid: "v1", reason: "expired" };
  it("loads both keys before publishing the new ID and waits for the last ticket plus skew", async () => {
    const f = await tickets();
    const preview = await f.run(rotate);
    expect(JSON.stringify(preview)).not.toContain("SECRET_MARKER");
    expect(f.events).toEqual([]);
    expect(await f.store.journal()).toBeNull();
    const { activeKid } = await f.apply(rotate);
    if (!activeKid) throw new Error("Missing active key");
    expect(activeKid).toMatch(/^k[a-f0-9]{32}$/);
    expect(activeKid).toBe(preview.kid);
    expect(f.events).toEqual([
      "check:v1",
      ticketUnits[0] + ":old",
      "check:v1",
      "check:" + activeKid,
      ticketUnits[1] + ":new",
      ticketUnits[2] + ":new",
      "check:" + activeKid,
      "check:v1",
    ]);
    const path = join(f.dir, activeKid + ".key");
    const info = await stat(f.original);
    expect(await stat(path)).toMatchObject({
      mode: info.mode,
      gid: info.gid,
      uid: info.uid,
      nlink: 1,
      size: 32,
    });
    expect(await readFile(path)).not.toEqual(await readFile(f.original));
    expect(await readFile(f.original)).toEqual(Buffer.alloc(32, 8));
    expect(f.host.ticketAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ reason: "routine" }) as unknown,
      }),
    );
    await expect(f.run({ ...remove, kid: activeKid })).rejects.toMatchObject({
      code: "ticketWait",
    });
    const result = await f.run({ action: "status" });
    const deadline = Date.parse(result.verification?.[0]?.removeAfter ?? "");
    expect(deadline - Date.now()).toBeGreaterThan(34 * 60000);
    const now = vi.spyOn(Date, "now").mockReturnValue(deadline - 1);
    await expect(f.run(remove)).rejects.toMatchObject({ code: "ticketWait" });
    now.mockReturnValue(deadline);
    await f.apply(remove);
    await expect(stat(f.original)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("leaves the original key untouched if journal preparation fails", async () => {
    const f = await tickets();
    vi.spyOn(f.store, "saveJournal").mockRejectedValueOnce(new Error("disk"));
    await expect(f.apply(rotate)).rejects.toThrow("disk");
    expect(f.host.restartTicket).not.toHaveBeenCalled();
    expect(await f.store.environment()).toBe(f.contents);
    expect(await readFile(f.original)).toEqual(Buffer.alloc(32, 8));
  });
  it("retains the journal if rollback fails and retries every unit", async () => {
    const f = await tickets();
    f.host.restartTicket.mockRejectedValue(new Error("service"));
    await expect(f.apply(rotate)).rejects.toMatchObject({
      code: "ticketRecover",
    });
    expect(await f.store.journal()).toMatchObject({ phase: "pending" });
    f.host.restartTicket.mockResolvedValue(undefined);
    await recoverAuthenticationChange(f.store, f.host);
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.environment()).toBe(f.contents);
  });
  it.each([false, true])(
    "recovers interrupted removal (committed=%s)",
    async (committed) => {
      const f = await tickets();
      await f.apply(rotate);
      const contents = await f.store.environment();
      await f.store.saveJournal({
        ...remove,
        format: 4,
        before: contents,
        after: contents,
        phase: committed ? "committed" : "pending",
      });
      const hidden = join(f.dir, ".remove-v1.pending");
      await rename(f.original, hidden);
      await recoverAuthenticationChange(f.store, f.host);
      await expect(stat(hidden)).rejects.toMatchObject({ code: "ENOENT" });
      if (committed)
        await expect(stat(f.original)).rejects.toMatchObject({
          code: "ENOENT",
        });
      else expect(await readFile(f.original)).toEqual(Buffer.alloc(32, 8));
      expect(await f.store.environment()).toBe(contents);
    },
  );
  it("permits early removal only while revocation is effective and undoes failed removal", async () => {
    const f = await tickets();
    await f.apply(rotate);
    f.revocations.set("v1", new Date(Date.now() - 1).toISOString());
    await expect(f.run(remove)).rejects.toMatchObject({ code: "ticketWait" });
    f.revocations.set("v1", new Date(Date.now() + 3600000).toISOString());
    f.host.restartTicket.mockRejectedValueOnce(new Error());
    await expect(f.apply(remove)).rejects.toMatchObject({ code: "ticketUndo" });
    expect(await readFile(f.original)).toEqual(Buffer.alloc(32, 8));
    await f.apply(remove);
    await expect(stat(f.original)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each([
    "create",
    "verifier",
    "probe",
    "publish",
    "internal",
    "admin",
    "final",
    "audit",
    "commit",
  ])("restores the original ID after failure at %s", async (stage) => {
    const f = await tickets();
    const error = new Error("private");
    if (stage === "create")
      vi.spyOn(ServerSetupSecrets.prototype, "ensure").mockRejectedValueOnce(
        error,
      );
    if (stage === "publish")
      vi.spyOn(f.store, "replaceEnvironment").mockRejectedValueOnce(error);
    if (stage === "audit") f.host.ticketAudit.mockReturnValueOnce("failed");
    if (stage === "commit") {
      const save = f.store.saveJournal.bind(f.store);
      vi.spyOn(f.store, "saveJournal").mockImplementation(async (j) => {
        if (j.phase === "committed") throw error;
        await save(j);
      });
    }
    let n = 0;
    if (stage === "probe" || stage === "final")
      f.host.probeTicket.mockImplementation(() => {
        if (++n === (stage === "probe" ? 3 : 5)) throw error;
      });
    const index = ["verifier", "internal", "admin"].indexOf(stage);
    if (index >= 0)
      f.host.restartTicket.mockImplementation(() =>
        n++ === index ? Promise.reject(error) : Promise.resolve(),
      );
    await expect(f.apply(rotate)).rejects.toMatchObject({ code: "ticketUndo" });
    expect(await f.store.environment()).toBe(f.contents);
    expect(await f.store.journal()).toBeNull();
    expect(
      f.host.restartTicket.mock.calls.slice(-3).map(([unit]) => unit),
    ).toEqual(ticketUnits);
  });
  it.each([false, true])(
    "recovers a durable interrupted switch (committed=%s)",
    async (committed) => {
      const f = await tickets();
      const kid = "k" + "a".repeat(32);
      const after = f.contents + "TICKET_SIGNING_KID=" + kid + "\n";
      const j = {
        ...rotate,
        before: f.contents,
        after,
        kid,
        format: 4,
        phase: committed ? "committed" : "pending",
      } as const;
      await f.store.initialize();
      await f.store.saveJournal(j);
      const file = join(f.dir, kid + ".key");
      await writeFile(file, Buffer.alloc(32, 9));
      await chmod(file, 0o440);
      await f.store.replaceEnvironment(after);
      await recoverAuthenticationChange(f.store, f.host, true);
      expect(f.host.restartTicket).not.toHaveBeenCalled();
      if (!committed) {
        expect(f.host.queueRecoveryActivation).toHaveBeenCalled();
        await recoverAuthenticationChange(f.store, f.host, false, true);
      }
      expect(await f.store.environment()).toBe(committed ? after : f.contents);
      expect(await f.store.journal()).toBeNull();
      expect(await stat(file)).toMatchObject({ size: 32 });
    },
  );
  it("rejects single files, custom directories, unsafe permissions and stale approvals", async () => {
    const f = await tickets();
    const approval = String((await f.run(rotate)).approval);
    await expect(
      f.run({ ...rotate, reason: "changed", approval }),
    ).rejects.toMatchObject({ code: "restoreChanged" });
    for (const text of [
      f.contents + "TICKET_SIGNING_KEY_FILE=/private/key\n",
      f.contents.replace("/etc/latex-renderer/ticket-keys", "/custom"),
    ]) {
      await f.store.replaceEnvironment(text);
      await expect(f.run(rotate)).rejects.toMatchObject({
        code: "ticketUnsupported",
      });
    }
    await f.store.replaceEnvironment(f.contents);
    await chmod(f.original, 0o644);
    await expect(f.run(rotate)).rejects.toThrow();
    expect(f.events).toEqual([]);
  });
  it("shares preview and confirmation across text, JSON and the terminal menu", async () => {
    const f = await tickets(),
      print = vi.fn<(line: string) => void>();
    await ticketCommand(["status"], print, f.run);
    expect(JSON.parse(print.mock.calls[0]?.[0] ?? "")).toMatchObject({
      activeKid: "v1",
    });
    await ticketCommand(
      ["rotate", "--reason", "routine", "--format", "text"],
      print,
      f.run,
    );
    expect(print.mock.calls[1]?.[0]).toContain("approval:");
    const approval = String((await f.run(rotate)).approval);
    const answers = ["routine", "y"];
    await ticketMenu(
      { print, ask: () => Promise.resolve(answers.shift() ?? "") },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.ticketAudit).toHaveBeenCalledOnce();
    expect(JSON.stringify(print.mock.calls.slice(2))).not.toContain(approval);
    expect(JSON.stringify(print.mock.calls)).not.toContain("SECRET_MARKER");
  });
});
