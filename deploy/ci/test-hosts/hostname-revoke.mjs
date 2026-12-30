// Fed over a private pipe by the sealed disposable guest after a direction,
// including on lost OAuth or login responses. No token material is needed.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";

const [, entry, action, owner] = process.argv;
assert(
  entry === "-" &&
    process.getuid() !== 0 &&
    ["link", "revoke", "retire"].includes(action),
);
assert(process.cwd() === realpathSync("/opt/latex-renderer/current"));
assert(readFileSync("/proc/1/comm", "utf8") === "systemd\n");
assert(lstatSync("/.dockerenv").isFile());
for (const path of [
  "/etc/latex-renderer-ci-host.json",
  "/run/hostname-acceptance.json",
]) {
  const info = lstatSync(path);
  assert(info.isFile() && info.uid === 0 && (info.mode & 0o777) === 0o600);
}
assert(/^user_[0-9a-f]{32}$/.test(owner));
const { RendererDatabase } = await import("./packages/database/dist/index.js");
const db = new RendererDatabase("/var/lib/latex-renderer/renderer.sqlite3");
let linking;
try {
  const loginName = "release-e2e";
  const user = db.users.get(owner);
  assert(
    user?.role === "owner" &&
      user.display_name === "Release E2E owner" &&
      db.browserAuth.getCredentialByLogin(loginName)?.user_id === owner,
  );
  const issuer = "https://issuer.renderer.test:9443";
  const identity = (subject) =>
    db.browserAuth.findIdentity("oidc", issuer, subject);
  const id = (prefix) => prefix + "_" + randomUUID().replaceAll("-", "");
  const result = db.transaction(() => {
    const now = new Date().toISOString();
    if (action === "link") {
      linking = "identities";
      assert(!identity("primary") && !identity("other"));
      const other = id("user");
      linking = "invitation";
      db.users.insertInvitation({
        id: other,
        displayName: "Disposable second owner",
        email: null,
        role: "owner",
        createdBy: "local-bootstrap",
        timestamp: now,
      });
      linking = "principal";
      db.webPrincipals.ensure(other);
      for (const [subject, user_id] of [
        ["primary", owner],
        ["other", other],
      ]) {
        linking = subject === "primary" ? "first-owner" : "second-owner";
        db.browserAuth.insertIdentity({
          id: id("identity"),
          user_id,
          provider: "oidc",
          issuer,
          subject,
          preferred_username: null,
          email_at_provider: null,
          linked_at: now,
          last_seen_at: now,
        });
      }
      linking = "commit";
      return { other };
    }
    const second = identity("other");
    const accounts = [owner];
    if (second) {
      assert(
        identity("primary")?.user_id === owner &&
          second.user_id !== owner &&
          db.users.get(second.user_id)?.display_name ===
            "Disposable second owner",
      );
      accounts.push(second.user_id);
    }
    let grantsCount = 0,
      sessions = 0,
      otherSessions = 0;
    for (const account of accounts) {
      const grants = db.raw
        .prepare(
          "SELECT id FROM remote_mcp_token_families WHERE user_id=? AND revoked_at IS NULL",
        )
        .all(account);
      grantsCount += grants.length;
      for (const grant of grants) db.remoteMcp.revokeFamily(grant.id, now);
      const count = db.browserAuth.revokeUserSessions(account, now);
      sessions += count;
      if (account !== owner) otherSessions = count;
      assert(
        !db.raw
          .prepare(
            "SELECT 1 FROM web_sessions WHERE user_id=? AND revoked_at IS NULL",
          )
          .get(account),
      );
      assert(
        !db.raw
          .prepare(
            "SELECT 1 FROM remote_mcp_tokens t JOIN remote_mcp_token_families f ON f.id=t.family_id WHERE f.user_id=? AND (f.revoked_at IS NULL OR t.revoked_at IS NULL)",
          )
          .get(account),
      );
    }
    if (action === "retire" && second) {
      for (const subject of ["primary", "other"]) {
        const row = identity(subject);
        assert(
          db.browserAuth.deleteIdentity(row.user_id, row.id) === 1 &&
            !identity(subject),
        );
      }
    }
    return { grants: grantsCount, sessions, otherSessions };
  });
  if (action === "retire") {
    const { BrowserAuthenticationService } =
      await import("./packages/auth/dist/browser.js");
    const auth = new BrowserAuthenticationService({
      database: db,
      mode: "password",
      publicOrigin: "https://before.renderer.test:8443",
      passwordPepper: readFileSync(
        "/etc/latex-renderer/secrets/auth-password-pepper",
      ),
    });
    await auth.createPasswordCredential({
      userId: owner,
      loginName,
      password: randomBytes(32).toString("base64url"),
    });
  }
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  if (!linking) throw error;
  process.stdout.write(linking);
  process.exitCode = 1;
} finally {
  db.close();
}
