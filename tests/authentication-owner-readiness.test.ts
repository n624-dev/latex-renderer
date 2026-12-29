import { RendererDatabase } from "@latex-renderer/database";
import { createHash } from "node:crypto";
import { encodePasswordHash } from "../packages/auth/src/password-kdf.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  authenticationOwnerBinding,
  authenticationOwnerReadiness,
} from "../deploy/scripts/authentication-owner-readiness.mjs";
import { requireAuthenticationOwner } from "../deploy/scripts/configure-authentication.mjs";
import {
  parseEnvironmentFile,
  productionAuthenticationPlan,
} from "../packages/server-setup-core/src/index.mjs";

function plan(mode: "password" | "oidc" | "native" | "cloudflare-access") {
  return productionAuthenticationPlan(
    parseEnvironmentFile(
      [
        "PUBLIC_ORIGIN=https://renderer.example.test",
        "RENDERER_PUBLIC_URL=https://renderer.example.test",
        `DEPLOYMENT_MODE=${mode === "cloudflare-access" ? "cloudflare" : "standalone"}`,
        mode === "native"
          ? "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=true\nAUTH_OIDC_ENABLED=true"
          : `AUTH_MODE=${mode}`,
        "OIDC_ISSUER=https://id.example.test/tenant",
        "OIDC_CLIENT_ID=fixture",
        "CLOUDFLARE_ACCESS_ISSUER=https://fixture.cloudflareaccess.com/",
        `CLOUDFLARE_ADMIN_AUDIENCE=${"a".repeat(64)}`,
        `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"b".repeat(64)}`,
      ].join("\n"),
    ),
  );
}

describe("authentication owner readiness", () => {
  const dual = plan("native");
  const timestamp = "2026-01-01T00:00:00.000Z";
  let db: RendererDatabase;
  beforeEach(() => {
    db = new RendererDatabase(":memory:");
    db.migrate();
    db.users.insertInvitation({
      id: "user_owner",
      role: "owner",
      displayName: "Owner",
      email: "owner@example.test",
      createdBy: "fixture",
      timestamp,
    });
  });
  afterEach(() => db.close());

  const validHash = encodePasswordHash(17, Buffer.alloc(16), Buffer.alloc(32));
  function password(login_name = "Owner", password_hash = validHash) {
    db.browserAuth.upsertCredential({
      user_id: "user_owner",
      login_name,
      password_hash,
      password_updated_at: timestamp,
    });
  }
  function identity(
    provider: "oidc" | "cloudflare-access" = "oidc",
    issuer = dual.externalIssuer,
    subject = "registered",
  ) {
    db.browserAuth.insertIdentity({
      id: "identity_owner",
      user_id: "user_owner",
      provider,
      issuer,
      subject,
      preferred_username: null,
      email_at_provider: "owner@example.test",
      linked_at: timestamp,
      last_seen_at: timestamp,
    });
  }

  it("fails read-only for an active owner without either registration", () => {
    db.raw.exec("PRAGMA query_only=ON");
    expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
      ready: false,
      methods: { password: false, oidc: false },
    });
    expect(() => requireAuthenticationOwner(db.raw, dual)).toThrow(
      expect.objectContaining({ code: "OWNER_NOT_READY" }),
    );
  });

  it("requires the challenged owner to have every enabled method without narrowing the binding", () => {
    const owner = createHash("sha256").update("user_owner").digest("hex");
    password();
    expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(true);
    expect(() => authenticationOwnerBinding(db.raw, dual, owner)).toThrow(
      "not ready",
    );
    identity();
    expect(authenticationOwnerBinding(db.raw, dual, owner)).toBe(
      authenticationOwnerBinding(db.raw, dual),
    );
    expect(() =>
      authenticationOwnerBinding(db.raw, dual, "0".repeat(64)),
    ).toThrow("not ready");
  });

  it("detects a revoked owner even when another eligible owner remains", () => {
    password();
    db.users.insertInvitation({
      id: "user_other",
      role: "owner",
      displayName: "Other",
      createdBy: "fixture",
      timestamp,
    });
    db.browserAuth.upsertCredential({
      user_id: "user_other",
      login_name: "other",
      password_hash: validHash,
      password_updated_at: timestamp,
    });
    const reviewed = authenticationOwnerBinding(db.raw, dual);
    db.raw.exec("UPDATE users SET status='disabled' WHERE id='user_owner'");
    expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(true);
    expect(authenticationOwnerBinding(db.raw, dual)).not.toBe(reviewed);
    db.raw.exec("UPDATE users SET status='disabled'");
    expect(() => authenticationOwnerBinding(db.raw, dual)).toThrow("not ready");
  });

  it.each(["status='disabled'", "role='admin'"])(
    "ignores both registrations when %s",
    (change) => {
      password();
      identity();
      db.raw.exec(`UPDATE users SET ${change}`);
      db.users.insertInvitation({
        id: "user_other",
        role: "owner",
        displayName: "Other",
        createdBy: "fixture",
        timestamp,
      });
      expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
        ready: false,
        methods: { password: false, oidc: false },
      });
    },
  );

  it("requires the exact provider and OIDC issuer even with matching email", () => {
    identity("cloudflare-access");
    expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(false);
    db.raw
      .prepare("UPDATE user_identities SET provider='oidc', issuer=?")
      .run(dual.externalIssuer + "/");
    expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(false);
  });

  it("matches the Access verifier's origin and excludes native methods", () => {
    const access = plan("cloudflare-access");
    password();
    identity("oidc", "https://fixture.cloudflareaccess.com");
    expect(authenticationOwnerReadiness(db.raw, access)).toStrictEqual({
      ready: false,
      methods: { "cloudflare-access": false },
    });
    db.raw.exec("UPDATE user_identities SET provider='cloudflare-access'");
    expect(authenticationOwnerReadiness(db.raw, access)).toStrictEqual({
      ready: true,
      methods: { "cloudflare-access": true },
    });
  });

  it.each(["oidc", "cloudflare-access"] as const)(
    "accepts a whitespace-only opaque %s subject",
    (provider) => {
      const external = plan(provider);
      identity(
        provider,
        provider === "oidc"
          ? external.externalIssuer
          : "https://fixture.cloudflareaccess.com",
        "   ",
      );
      expect(authenticationOwnerReadiness(db.raw, external)).toStrictEqual({
        ready: true,
        methods: { [provider]: true },
      });
    },
  );

  it.each(["bad\nsubject", "a\0b", "😀".repeat(251)])(
    "ignores an unusable subject",
    (subject) => {
      identity("oidc", dual.externalIssuer, subject);
      expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(false);
    },
  );

  it("ignores an unreachable password login", () => {
    password("bad login");
    expect(authenticationOwnerReadiness(db.raw, dual).ready).toBe(false);
  });

  it.each([
    ["placeholder", "x".repeat(80)],
    ["unsupported cost", validHash.replace("ln=17", "ln=19")],
    ["embedded NUL after a valid prefix", validHash + "\0suffix"],
  ])("rejects a malformed password hash (%s)", (_, hash) => {
    password("owner", hash);
    expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
      ready: false,
      methods: { password: false, oidc: false },
    });
    expect(() => requireAuthenticationOwner(db.raw, dual)).toThrow(
      expect.objectContaining({ code: "OWNER_NOT_READY" }),
    );
    identity();
    expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
      ready: true,
      methods: { password: false, oidc: true },
    });
  });

  it.each(["password", "oidc"])(
    "accepts %s alone in dual mode and reports only enabled methods",
    (method) => {
      const local = method === "password";
      if (local) password();
      else identity();
      expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
        ready: true,
        methods: { password: local, oidc: !local },
      });
      expect(requireAuthenticationOwner(db.raw, dual)).toBeUndefined();
      const other = local ? "oidc" : "password";
      expect(authenticationOwnerReadiness(db.raw, plan(other))).toStrictEqual({
        ready: false,
        methods: { [other]: false },
      });
      if (local) identity();
      else password();
      expect(authenticationOwnerReadiness(db.raw, dual)).toStrictEqual({
        ready: true,
        methods: { password: true, oidc: true },
      });
    },
  );
});
