import { expect, it, onTestFinished } from "vitest";
import {
  fontToolScopes,
  localFontPreparationScopes,
} from "../packages/contracts/src/index.js";
import {
  fontFetchAccess,
  fontFetchPolicyKey,
  RendererDatabase,
  type FontFetchGrant,
} from "@latex-renderer/database";
import type { FontFetchPolicy } from "../packages/contracts/src/font-supply.js";

const providers = ["google-fonts", "github-releases", "fontsource"] as const;
const user = {
  kind: "web",
  scope: "private",
  userId: "user",
  securityVersion: 1,
  connectionId: "session",
} as const;
const admin = { ...user, userId: "admin" };

function fixture() {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  db.migrate();
  const timestamp = new Date().toISOString();
  for (const role of ["user", "admin", "owner"] as const) {
    db.users.insertInvitation({
      id: role,
      role,
      displayName: role,
      createdBy: "fixture",
      timestamp,
    });
  }
  let revision = 0;
  function save(settings: Partial<FontFetchPolicy> = {}) {
    db.settings.upsert(
      fontFetchPolicyKey,
      {
        enabled: true,
        providers,
        allowUsers: false,
        revision: ++revision,
        ...settings,
      },
      "admin",
      timestamp,
    );
  }
  const access = (grant: FontFetchGrant) => fontFetchAccess(db, () => grant);
  return { db, save, access };
}

it("requires both server permission and the original operation grant for every provider", () => {
  const { db, save, access } = fixture();
  const disabled = access(admin);
  expect(disabled.enabled).toEqual([]);
  save();
  expect(disabled.current("google-fonts")).toBe(false);
  expect(access(admin).enabled).toEqual(providers);
  expect(
    access({ ...admin, userId: "owner", scope: "shared" }).enabled,
  ).toEqual(providers);
  expect(access(user).enabled).toEqual([]);
  expect(fontFetchAccess(db, () => undefined).enabled).toEqual([]);
  save({ allowUsers: true, providers: ["debian-main", "github-releases"] });
  const live = access(user);
  expect(live.enabled).toEqual(["github-releases"]);
  expect(live.current("debian-main")).toBe(false);
  expect(
    access({ ...admin, kind: "update", provider: "debian-main" }).enabled,
  ).toEqual([]);
  expect(access(admin).current("debian-main")).toBe(false);
  expect(live.current("google-fonts")).toBe(false);
  expect(live.current("github-releases")).toBe(true);
  expect(access({ ...user, scope: "shared" }).enabled).toEqual([]);
  save({ enabled: false, allowUsers: true });
  expect(access(admin).enabled).toEqual([]);
  expect(access(user).enabled).toEqual([]);
  save({ allowUsers: true });
  expect(db.transaction(() => live.current("github-releases"))).toBe(false);
  expect(access(user).current("github-releases")).toBe(true);
});

it("does not substitute server policy or legacy consent for the optional preparation scopes", () => {
  const { db, save } = fixture();
  save({ allowUsers: true, providers: [...providers, "debian-main"] });
  for (const [kind, required] of [
    ["render", localFontPreparationScopes],
    ["mcp", fontToolScopes],
  ] as const) {
    let scopes: readonly string[] = required;
    const authorize = () => ({ ...user, kind, scopes });
    const access = fontFetchAccess(db, authorize);
    expect(access.current("google-fonts")).toBe(true);
    expect(access.current("fontsource")).toBe(false);
    expect(access.current("debian-main")).toBe(false);
    for (const missing of required) {
      scopes = required.filter((scope) => scope !== missing);
      expect(access.current("google-fonts")).toBe(false);
      expect(fontFetchAccess(db, authorize).enabled).toEqual([]);
    }
    scopes = ["mcp", "admin:*"];
    expect(fontFetchAccess(db, authorize).enabled).toEqual([]);
  }
});

it("rechecks credentials and user state at publication, including when general access is allowed", () => {
  const { db, save, access } = fixture();
  save({ allowUsers: true });
  let grant: FontFetchGrant | undefined = admin;
  const check = fontFetchAccess(db, () => grant);
  expect(db.transaction(() => check.current("google-fonts"))).toBe(true);
  grant = { ...admin, connectionId: "other" };
  expect(check.current("google-fonts")).toBe(false);
  grant = admin;
  expect(check.current("google-fonts")).toBe(false);
  expect(check.current("github-releases")).toBe(false);
  expect(check.current("debian-main")).toBe(false);
  const switched = fontFetchAccess(db, () => grant);
  grant = user;
  expect(switched.current("google-fonts")).toBe(false);
  const revoked = fontFetchAccess(db, () => grant);
  grant = undefined;
  expect(db.transaction(() => revoked.current("google-fonts"))).toBe(false);
  const before = access(admin);
  db.raw.exec("UPDATE users SET role='user' WHERE id='admin'");
  expect(before.current("google-fonts")).toBe(false);
  db.raw.exec("UPDATE users SET security_version=2 WHERE id='user'");
  expect(access(user).enabled).toEqual([]);
  const fresh = { ...user, securityVersion: 2 };
  const valid = access(fresh);
  expect(valid.current("google-fonts")).toBe(true);
  db.raw.exec("UPDATE users SET status='disabled' WHERE id='user'");
  expect(valid.current("google-fonts")).toBe(false);
});

it("keeps the restore stop independent and checks the update owner on each call", () => {
  const { db, save, access } = fixture();
  save();
  const initial = access(admin);
  expect(initial.current("fontsource")).toBe(true);
  db.raw.exec(
    "UPDATE fontsource_continuity SET paused=1, generation=lower(hex(randomblob(32)))",
  );
  expect(initial.current("fontsource")).toBe(false);
  expect(initial.current("google-fonts")).toBe(true);
  const paused = access(admin);
  expect(paused.enabled).toEqual(providers.slice(0, 2));
  db.raw.exec("UPDATE fontsource_continuity SET paused=0");
  expect(initial.current("fontsource")).toBe(false);
  expect(paused.current("fontsource")).toBe(false);
  expect(access(admin).current("fontsource")).toBe(true);
  let held = true;
  const update = fontFetchAccess(db, () =>
    held
      ? {
          ...admin,
          kind: "update",
          provider: "fontsource",
          connectionId: "lease",
        }
      : undefined,
  );
  expect(update.enabled).toEqual(["fontsource"]);
  expect(update.current("fontsource")).toBe(true);
  held = false;
  expect(db.transaction(() => update.current("fontsource"))).toBe(false);
});

it("fails closed on a damaged setting, failed authentication or maintenance", () => {
  const { db, save, access } = fixture();
  save();
  const live = access(admin);
  expect(
    fontFetchAccess(db, () => {
      throw new Error("revoked");
    }).enabled,
  ).toEqual([]);
  db.settings.upsert(
    fontFetchPolicyKey,
    { enabled: true, providers },
    "fixture",
    new Date().toISOString(),
  );
  expect(live.current("google-fonts")).toBe(false);
  expect(access(admin).enabled).toEqual([]);
  save();
  for (const mode of ["read-only", "lockdown"]) {
    db.settings.upsert(
      "maintenance_mode",
      mode,
      "fixture",
      new Date().toISOString(),
    );
    expect(access(admin).enabled).toEqual([]);
  }
});

it.each(["render", "mcp"] as const)(
  "keeps explicit %s Fontsource searches subject to general access and the restore pause",
  (kind) => {
    const { db, save } = fixture();
    const authorize = () => ({
      ...user,
      kind,
      requestedProvider: "fontsource" as const,
      scopes: kind === "render" ? localFontPreparationScopes : fontToolScopes,
    });
    save();
    expect(fontFetchAccess(db, authorize).enabled).toEqual([]);
    save({ allowUsers: true });
    const active = fontFetchAccess(db, authorize);
    expect(active.enabled).toEqual(["fontsource"]);
    expect(active.current("google-fonts")).toBe(false);
    db.raw.exec(
      "UPDATE fontsource_continuity SET paused=1,generation=lower(hex(randomblob(32)))",
    );
    expect(active.current("fontsource")).toBe(false);
    db.raw.exec("UPDATE fontsource_continuity SET paused=0");
    expect(active.current("fontsource")).toBe(false);
    expect(fontFetchAccess(db, authorize).current("fontsource")).toBe(true);
  },
);
