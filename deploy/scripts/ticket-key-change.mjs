import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, readdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { controlled, optional } from "./server-setup-preflight.mjs";
import { ServerSetupSecrets } from "./server-setup-secrets.mjs";
import { recordSetupAudit } from "./server-setup-audit.mjs";
import { readSetupDatabase, setupDatabasePath } from "./server-setup-state.mjs";
import { HTTP_SERVICE_PORTS, httpUnitProperties } from "./http-services.mjs";

const directory = "/etc/latex-renderer/ticket-keys";
const valid = /^[a-zA-Z0-9._-]{1,100}$/;
const verifier = "latex-renderer-api.service";
const internal = "latex-renderer-internal-api.service";
const admin = "latex-renderer-admin-api.service";
export const ticketUnits = Object.freeze([verifier, internal, admin]);
const lifetimeMs = 35 * 60_000;

function fail(code = "ticketUnsupported") {
  throw Object.assign(new Error(code), { code });
}
function active(contents) {
  const kid = /^TICKET_SIGNING_KID=(.*)$/m.exec(contents)?.[1] ?? "v1";
  if (
    !valid.test(kid) ||
    /^TICKET_SIGNING_KEY_FILE=/m.test(contents) ||
    /^TICKET_SIGNING_KEY_DIR=(.*)$/m.exec(contents)?.[1] !== directory
  )
    fail();
  return kid;
}
function change(contents, kid) {
  const line = "TICKET_SIGNING_KID=" + kid;
  return /^TICKET_SIGNING_KID=/m.test(contents)
    ? contents.replace(/^TICKET_SIGNING_KID=.*$/m, line)
    : contents + (contents.endsWith("\n") ? "" : "\n") + line + "\n";
}
export function checkTicketJournal(j) {
  if (
    Object.keys(j).sort().join() !==
      "action,after,before,format,kid,phase,reason" ||
    !["pending", "committed", "restoring-activation"].includes(j.phase) ||
    typeof j.kid !== "string" ||
    !valid.test(j.kid) ||
    j.kid === active(j.before) ||
    typeof j.reason !== "string" ||
    !j.reason.trim() ||
    j.reason.length > 500 ||
    /[\p{Cc}]/u.test(j.reason) ||
    !(
      (j.action === "rotate" &&
        /^k[a-f0-9]{32}$/.test(j.kid) &&
        j.after === change(j.before, j.kid)) ||
      (j.action === "remove" && j.after === j.before)
    )
  )
    fail();
  return j;
}
function ring(store) {
  return new ServerSetupSecrets(
    join(dirname(store.environmentPath), "ticket-keys"),
    store.gid,
    store.uid,
    store.uid,
    true,
    true,
  );
}
function marker(store, kid) {
  return join(store.root, "retired-" + kid);
}
async function retire(store, kid) {
  await store.atomic(
    marker(store, kid),
    join(store.root, ".journal.tmp"),
    new Date(Date.now() + lifetimeMs).toISOString(),
    0o600,
    store.uid,
  );
}
function revocations() {
  return readSetupDatabase(
    setupDatabasePath,
    (db) =>
      new Map(
        db
          .prepare(
            "SELECT selector_value,expires_at FROM revoked_tickets WHERE selector_type='kid'",
          )
          .all()
          .map((row) => [row.selector_value, row.expires_at]),
      ),
  );
}
async function ticketStatus(store, before, revoked) {
  const activeKid = active(before),
    keys = ring(store);
  await keys.directory();
  const verification = [];
  (await keys.read(activeKid + ".key")).fill(0);
  for (const file of (await readdir(keys.root)).sort()) {
    if (!file.endsWith(".key")) continue;
    const kid = file.slice(0, -4);
    if (!valid.test(kid)) fail();
    if (kid === activeKid) continue;
    (await keys.read(file)).fill(0);
    const path = marker(store, kid);
    const removeAfter = (await optional(path))
      ? await store.read(path, 0o600, store.uid, 24, 24)
      : null;
    const revokedUntil = revoked.get(kid) ?? null;
    verification.push({
      kid,
      removeAfter,
      revokedUntil,
      removable:
        Date.parse(removeAfter) <= Date.now() ||
        Date.parse(revokedUntil) > Date.now(),
    });
  }
  return { activeKid, verification };
}

// Exercise the running verifier without creating a job, a credential or a
// privileged health route. JOB_NOT_FOUND follows signature and scope checks.
export async function probeTicket(keys, kid, TicketService) {
  if (!TicketService) {
    const entry = join(
      import.meta.dirname,
      "../../packages/ticket/dist/index.js",
    );
    if ((await controlled(entry)) !== entry) fail("hostFailure");
    ({ TicketService } = await import(entry));
  }
  const secret = await keys.read(kid + ".key");
  try {
    const jobId = "job_" + randomBytes(16).toString("hex");
    const token = await new TicketService(
      null,
      "latex-renderer",
      "latex-render",
      { kid, secret },
      [],
    ).issueDraftPreview(
      {
        jobId,
        userId: "probe",
        apiKeyId: "probe",
        serviceAccountId: "probe",
        userSecurityVersion: 0,
        serviceAccountSecurityVersion: 0,
      },
      30,
    );
    const response = await globalThis.fetch(
      "http://127.0.0.1:3100/v1/jobs/" + jobId,
      {
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + token },
      },
    );
    if (
      response.status !== 404 ||
      (await response.json()).error?.code !== "JOB_NOT_FOUND"
    )
      fail("hostFailure");
  } finally {
    secret.fill(0);
  }
}
async function restart(host, unit, expected) {
  await host.runOwnerUnit("restart", unit);
  if (!(await host.operational(unit))) fail("hostFailure");
  if (unit !== verifier) {
    const result = await globalThis.fetch(
      "http://127.0.0.1:" + HTTP_SERVICE_PORTS[unit] + "/health",
      { redirect: "error", signal: globalThis.AbortSignal.timeout(5000) },
    );
    if (!result.ok || (await result.json()).status !== "ok")
      fail("hostFailure");
    // Check the effective service environment, including any unit overrides.
    const pid = httpUnitProperties(unit).MainPID;
    if (!/^[1-9][0-9]*$/.test(pid)) fail("hostFailure");
    const settings = (await readFile("/proc/" + pid + "/environ", "utf8"))
      .split("\0")
      .filter((entry) => entry.startsWith("TICKET_SIGNING_"))
      .join("\n");
    if (active(settings) !== expected) fail("hostFailure");
  }
}
async function refresh(store, host, j, forward) {
  const old = active(j.before),
    keys = ring(store),
    test = host.probeTicket ?? probeTicket;
  const expected = active(forward ? j.after : j.before);
  const reload =
    host.restartTicket ?? ((unit) => restart(host, unit, expected));
  if (!forward) {
    // Even if one unit stays down, restore both issuers. Keep the journal
    // until all consumers and the original signature are healthy.
    let failed = false;
    for (const unit of j.action === "rotate"
      ? ticketUnits
      : [verifier, admin]) {
      try {
        await reload(unit);
      } catch {
        failed = true;
      }
    }
    if (failed) fail("ticketRecover");
    await test(keys, old);
    return;
  }
  await reload(verifier);
  await test(keys, old);
  if (j.action === "rotate") {
    await test(keys, j.kid);
    await store.replaceEnvironment(j.after);
    await reload(internal);
  }
  await reload(admin);
  if (j.action === "rotate") await test(keys, j.kid);
  await test(keys, old);
}

function audit(host, j, result) {
  return (host.ticketAudit ?? recordSetupAudit)({
    action: "server.settings.applied",
    result,
    metadata: {
      scope: "ticket-keys",
      operation: j.action,
      activeKid: active(j.before),
      kid: j.kid,
      reason: j.reason,
    },
  });
}
export async function recoverTicketChange(store, host, j, beforeStart = false) {
  const current = await store.environment(),
    keys = ring(store);
  const file = j.kid + ".key",
    path = join(keys.root, file),
    hidden = join(keys.root, ".remove-" + j.kid + ".pending");
  const committed = j.phase === "committed";
  if (current !== j.after && (committed || current !== j.before)) fail();
  await keys.recover(file);
  if (committed) {
    if (j.action === "remove" && (await optional(hidden))) {
      await unlink(hidden);
      await store.sync(keys.root);
    }
  } else {
    if (current !== j.before) await store.replaceEnvironment(j.before);
    if (j.action === "remove" && (await optional(hidden))) {
      if (await optional(path)) fail();
      await rename(hidden, path);
      await store.sync(keys.root);
    }
    if (beforeStart) {
      await store.saveJournal({ ...j, phase: "restoring-activation" });
      await host.queueRecoveryActivation();
      return true;
    }
    await refresh(store, host, j, false);
    // A signer may have issued tickets before a later step failed.
    if (j.action === "rotate" && (await optional(path)))
      await retire(store, j.kid);
    if ((await audit(host, j, "failure")) !== "recorded") fail("hostFailure");
  }
  await store.clear();
  return true;
}

export async function ticketOperation(
  store,
  host,
  { action, kid = "", reason = "", approval = "" },
  release,
) {
  if (await store.journal()) fail("ticketRecover");
  const before = await store.environment();
  active(before);
  const revoked = (host.ticketRevocations ?? revocations)();
  const status = await ticketStatus(store, before, revoked);
  if (action === "status" && !kid && !approval && !reason) return status;
  if (
    action === "remove" &&
    !status.verification.some((key) => key.kid === kid && key.removable)
  )
    fail("ticketWait");
  if (action === "rotate" && kid) fail();
  if (
    !["rotate", "remove"].includes(action) ||
    typeof reason !== "string" ||
    !reason.trim() ||
    reason.length > 500 ||
    /[\p{Cc}]/u.test(reason)
  )
    fail("ticketReason");
  const keys = ring(store);
  const identity = await Promise.all(
    [status.activeKid, ...status.verification.map((item) => item.kid)].map(
      async (id) => {
        const { dev, ino, ctimeMs } = await lstat(join(keys.root, id + ".key"));
        return [dev, ino, ctimeMs];
      },
    ),
  );
  const digest = createHash("sha256")
    .update(
      JSON.stringify([release, before, status, identity, action, kid, reason]),
    )
    .digest("hex");
  const units = action === "rotate" ? ticketUnits : [verifier, admin];
  // Bind the proposed ID to the snapshot without creating a file on preview.
  if (action === "rotate")
    kid =
      "k" +
      createHash("sha256")
        .update("ticket-id:" + digest)
        .digest("hex")
        .slice(0, 32);
  if (!approval)
    return { ...status, action, kid, reason, units, approval: digest };
  if (approval !== digest) fail("restoreChanged");
  const file = kid + ".key",
    path = join(keys.root, file),
    hidden = join(keys.root, ".remove-" + kid + ".pending");
  if (
    (await optional(hidden)) ||
    (action === "rotate" &&
      (revoked.has(kid) ||
        (await optional(path)) ||
        (await optional(marker(store, kid)))))
  )
    fail();
  await store.initialize();
  await host.preflight(before, units);
  for (const unit of units)
    if (!(await host.operational(unit))) fail("hostNotReady");
  await (host.probeTicket ?? probeTicket)(keys, status.activeKid);
  // Recheck revocation expiry after readiness checks, immediately before removal.
  if (action === "remove") {
    const latest = (host.ticketRevocations ?? revocations)();
    const current = await ticketStatus(store, before, latest);
    if (!current.verification.some((key) => key.kid === kid && key.removable))
      fail("ticketWait");
  }
  const j = checkTicketJournal({
    format: 4,
    before,
    after: action === "rotate" ? change(before, kid) : before,
    phase: "pending",
    action,
    kid,
    reason,
  });
  await store.saveJournal(j);
  try {
    if (action === "rotate") {
      if ((await keys.ensure(file)).status !== "created") fail();
    } else {
      await rename(path, hidden);
      await store.sync(keys.root);
    }
    await refresh(store, host, j, true);
    if (action === "rotate") await retire(store, status.activeKid);
    if ((await audit(host, j, "success")) !== "recorded") fail("hostFailure");
    await store.saveJournal({ ...j, phase: "committed" });
  } catch {
    await store.initialize();
    const saved = await store.journal();
    if (!saved) fail("ticketRecover");
    await recoverTicketChange(store, host, saved);
    if (saved.phase !== "committed") fail("ticketUndo");
    return {
      action,
      kid,
      activeKid: active(j.after),
      previousKid: status.activeKid,
    };
  }
  await recoverTicketChange(store, host, { ...j, phase: "committed" });
  return {
    action,
    kid,
    activeKid: active(j.after),
    previousKid: status.activeKid,
  };
}
