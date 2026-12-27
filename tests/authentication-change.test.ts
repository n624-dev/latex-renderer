import {
  mkdir,
  mkdtemp,
  rename,
  readFile,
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
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  createBrowserAuthenticationFromEnvironment,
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
  applyServerSetupChange,
  applyOwnerPreparation,
  oidcSecretBinding,
  serverSetupChangeReview,
  serverSetupUnits,
  recoverAuthenticationChange,
  type AuthenticationChangeHost,
} from "../deploy/scripts/authentication-change.mjs";
import {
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
    root = join(directory, "state");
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
        password_hash: "x".repeat(80),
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
        password_hash: "x".repeat(80),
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
    const answers = ["routine", String((await f.run(rotate)).approval)];
    await ticketMenu(
      { print, ask: () => Promise.resolve(answers.shift() ?? "") },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.ticketAudit).toHaveBeenCalledOnce();
    expect(JSON.stringify(print.mock.calls)).not.toContain("SECRET_MARKER");
  });
});
