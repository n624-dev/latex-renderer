import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { hostnameEvidenceEndpoint } from "../../packages/auth/dist/oidc-recovery-ipc.js";
import { profileRecord } from "../../packages/server-setup-core/src/profile-shape.mjs";
import { listenForRecovery } from "./oidc-recovery-server.mjs";
import { databaseIdentity } from "./oidc-confirmation.mjs";
import { readSetupDatabase } from "./server-setup-state.mjs";
import { addressSessionDigest } from "./public-address-session.mjs";

function requireEvidence(value) {
  if (!value) throw new Error("Unavailable hostname owner evidence");
}

function timestamp(value) {
  const ms = Date.parse(value);
  requireEvidence(
    Number.isSafeInteger(ms) && new Date(ms).toISOString() === value,
  );
  return ms;
}

// The timestamp only narrows the search. Match the immutable session and
// linked identity observed inside the successful route, in one read snapshot.
function checkSessions(db, challenge, report) {
  db.exec("BEGIN");
  const lookup = db.prepare(`
    SELECT s.token_hash, s.user_id, s.user_security_version, s.auth_mode, s.identity_id,
           s.created_at, s.idle_expires_at, s.absolute_expires_at,
           i.provider, i.issuer, i.subject, i.linked_at
    FROM web_sessions s JOIN users u ON u.id=s.user_id
    LEFT JOIN user_identities i ON i.id=s.identity_id AND i.user_id=u.id
    WHERE s.created_at=? AND s.auth_mode=? AND s.revoked_at IS NULL
      AND u.role='owner' AND u.status='active'
      AND u.security_version=s.user_security_version
      AND instr(s.token_hash,char(0))=0 AND instr(s.user_id,char(0))=0
      AND instr(s.idle_expires_at,char(0))=0 AND instr(s.absolute_expires_at,char(0))=0
      AND (s.identity_id IS NULL OR (instr(s.identity_id,char(0))=0
        AND instr(i.subject,char(0))=0 AND instr(i.issuer,char(0))=0
        AND instr(i.linked_at,char(0))=0 AND i.provider='oidc'))
    LIMIT 65`);
  const now = Date.now();
  const { admin } = report;
  requireEvidence(
    admin.challengeSha256 === challenge.challengeSha256 &&
      admin.method === "GET" &&
      admin.url === challenge.origin + "/admin/api/v1/me" &&
      admin.status === 200 &&
      admin.role === "owner" &&
      Number.isSafeInteger(admin.at) &&
      admin.at <= now,
  );
  const sessions = new Set();
  for (const method of ["password", "oidc"]) {
    const event = report[method];
    if (event === null) continue;
    requireEvidence(
      event.challengeSha256 === challenge.challengeSha256 &&
        event.ownerIdSha256 === admin.ownerIdSha256 &&
        Number.isSafeInteger(event.at) &&
        challenge.issuedAt <= event.at &&
        event.at <= admin.at &&
        !sessions.has(event.sessionSha256) &&
        (method === "password"
          ? event.event === "password-login"
          : event.event === "oidc-callback" &&
            event.callback === challenge.origin + "/auth/oidc/callback"),
    );
    const rows = lookup.all(new Date(event.at).toISOString(), method);
    requireEvidence(
      rows.length <= 64 &&
        rows.filter(
          (row) =>
            createHash("sha256").update(row.user_id).digest("hex") ===
              event.ownerIdSha256 &&
            (method === "password"
              ? row.identity_id === null
              : row.identity_id &&
                row.provider === "oidc" &&
                row.subject &&
                row.issuer) &&
            addressSessionDigest(
              challenge.challengeSha256,
              row,
              row.identity_id ? row : undefined,
            ) === event.sessionSha256 &&
            timestamp(row.idle_expires_at) > now &&
            timestamp(row.absolute_expires_at) > now,
        ).length === 1,
    );
    sessions.add(event.sessionSha256);
  }
  requireEvidence(sessions.has(admin.sessionSha256));
}

// A service group peer can connect, but only the Admin process reached on
// this attempt's pinned HTTPS request receives the fresh correlation nonce.
// No challenge, event, cookie or session lookup key is returned over HTTP.
async function exchange(
  endpoint,
  challenge,
  signal,
  operation,
  probe,
  ready,
  stage,
) {
  const nonce = randomBytes(32).toString("hex");
  let close, cancel, timer;
  try {
    return await new Promise((resolve, reject) => {
      let armed = false,
        report,
        trustedLeaf;
      cancel = () => reject(new Error("Hostname observation interrupted"));
      signal.throwIfAborted();
      timer = globalThis.setTimeout(cancel, challenge.expiresAt - Date.now());
      signal.addEventListener("abort", cancel, { once: true });
      const complete = () => {
        if (report && trustedLeaf) resolve({ report, trustedLeaf });
      };
      function respond(fields) {
        const [kind, id, value] = fields;
        if (id !== nonce || fields.length !== 3 || signal.aborted)
          return "rejected\n";
        if (kind === "probe" && !armed && value === challenge.origin) {
          armed = true;
          return [
            operation,
            challenge.challengeSha256,
            challenge.issuedAt + ":" + challenge.expiresAt,
            "",
          ].join("\n");
        }
        if (kind !== "events" || !armed || report || !value || value === "-") {
          cancel();
          return "rejected\n";
        }
        report = value;
        complete();
        return "received\n";
      }
      stage?.("listen");
      close = listenForRecovery(endpoint, respond, cancel, async () => {
        signal.throwIfAborted();
        stage?.("probe");
        trustedLeaf = await probe(nonce, signal);
        stage?.("armed");
        requireEvidence(
          armed && trustedLeaf && (operation === "collect" || report),
        );
        if (operation === "collect") ready?.();
        complete();
      });
    });
  } finally {
    globalThis.clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    await close?.();
  }
}

// Create a reader per locked operation. The gate supplies its own private
// transport, and checks the exact configured methods, issuer/client and leaf.
export function hostnameEvidenceReader(
  identity,
  assertLock,
  fixture,
  ready,
  stage,
) {
  let previous, database, snapshot, transport;
  let state = "new";
  return async function attest(challenge, signal, operation, probe) {
    try {
      const current = () => {
        signal.throwIfAborted();
        const now = Date.now();
        requireEvidence(
          Number.isSafeInteger(challenge.issuedAt) &&
            Number.isSafeInteger(challenge.expiresAt) &&
            challenge.issuedAt <= now &&
            now < challenge.expiresAt &&
            challenge.expiresAt - challenge.issuedAt <= 300000,
        );
      };
      requireEvidence(
        typeof probe === "function" &&
          (fixture || process.geteuid() === 0) &&
          /^[a-f0-9]{64}$/.test(challenge.challengeSha256) &&
          (operation === "collect"
            ? state === "new"
            : operation === "recheck" &&
              state === "ready" &&
              transport === probe &&
              isDeepStrictEqual(challenge, previous)),
      );
      state = "reading";
      transport = probe;
      current();
      await assertLock();
      database ??= databaseIdentity(identity);
      requireEvidence(isDeepStrictEqual(database, databaseIdentity(identity)));
      previous = { ...challenge };
      const { report, trustedLeaf } = await exchange(
        fixture ?? hostnameEvidenceEndpoint(identity.gid),
        previous,
        signal,
        operation,
        probe,
        ready,
        stage,
      );
      await assertLock();
      current();
      const events = JSON.parse(report);
      profileRecord(events, "Hostname observations", [
        "origin",
        "challengeSha256",
        "adminApiUrl",
        "password",
        "oidc",
        "admin",
      ]);
      requireEvidence(
        events.origin === previous.origin &&
          events.challengeSha256 === previous.challengeSha256 &&
          (!snapshot || snapshot === report) &&
          isDeepStrictEqual(database, databaseIdentity(identity)),
      );
      readSetupDatabase(identity.databasePath, (db) =>
        checkSessions(db, previous, events),
      );
      requireEvidence(isDeepStrictEqual(database, databaseIdentity(identity)));
      await assertLock();
      current();
      snapshot = report;
      requireEvidence(state === "reading");
      state = "ready";
      return { ...previous, ...events, trustedLeaf };
    } catch {
      state = "refused";
      // Refusal consumes this attempt. Never forward socket or SQLite errors.
      throw new Error("Unavailable hostname owner evidence");
    }
  };
}
