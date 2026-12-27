import { createHash, createPublicKey } from "node:crypto";
import { mkdir, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnvironmentFile } from "../../packages/server-setup-core/src/index.mjs";
import { controlled, optional } from "./server-setup-preflight.mjs";
import { httpUnitProperties } from "./http-services.mjs";
import { recordSetupAudit } from "./server-setup-audit.mjs";
import { writeAtomic } from "./durable-storage.mjs";
import { probeRelayHttps } from "./relay-https-probe.mjs";

const unit = "latex-renderer-remote-mcp.service";
const config = "/etc/latex-renderer/chatgpt";
const managed = "90-renderer-relay-https.conf";
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fail(code = "relayIdentity") {
  throw Object.assign(new Error(code), { code });
}

async function adapter(store, host) {
  const root = join(dirname(store.environmentPath), "chatgpt");
  const directory = host.relayDirectory ?? "/etc/systemd/system/" + unit + ".d";
  const path = join(
    import.meta.dirname,
    "../../apps/public-mcp-agent/dist/instance.js",
  );
  if (!host.instance && (await controlled(path)) !== path) fail();
  return { root, directory, instance: host.instance ?? (await import(path)) };
}

function dropIn(state, id) {
  if (state === "absent") return null;
  if (state === "disabled")
    return "[Service]\nEnvironment=RENDERER_RELAY_HTTPS_ENABLED=0\n";
  return [
    "[Service]",
    "LoadCredential=relay-https.pem:" + config + "/instance.pem",
    "Environment=RENDERER_RELAY_INSTANCE_KEY_FILE=%d/relay-https.pem",
    "Environment=RENDERER_RELAY_INSTANCE_ID=" + id,
    "",
  ].join("\n");
}

async function trustedDirectory(path, uid) {
  const info = await optional(path);
  if (!info) return false;
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    info.mode & 0o022 ||
    (await realpath(path)) !== path
  )
    fail();
  return true;
}

// Keep operator and agent files intact. An explicit off switch also covers
// installations where the local agent still needs the identity credential.
async function settings(store, files, contents) {
  const { directory, root, instance } = files;
  let identity;
  try {
    identity = await instance.readInstance(root);
  } catch {
    fail();
  }
  const id = identity?.instanceId;
  const publicKey = identity
    ? createPublicKey(identity.instancePrivateKey).export({ format: "jwk" }).x
    : null;
  let before = "absent",
    external = false;
  const bindings = [];
  if (/^RENDERER_RELAY_(INSTANCE_|HTTPS_ENABLED=)/m.test(contents)) fail();
  if (!(await trustedDirectory(dirname(directory), store.uid))) fail();
  if (await trustedDirectory(directory, store.uid)) {
    for (const name of (await readdir(directory)).sort()) {
      if (!name.endsWith(".conf") || name.startsWith(".")) continue;
      const path = join(directory, name);
      const info = await optional(path);
      if (
        !info?.isFile() ||
        info.uid !== store.uid ||
        info.mode & 0o022 ||
        info.nlink !== 1 ||
        info.size > 65536
      )
        fail();
      const text = await readFile(path, "utf8");
      if (name === managed) {
        if (id && text === dropIn("disabled")) before = "disabled";
        else if (id && text === dropIn("enabled", id)) before = "enabled";
        else fail();
        continue;
      }
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/^[#;]/.test(line))
        .join("\n");
      if (
        !/RENDERER_RELAY_(?:INSTANCE_|HTTPS_ENABLED)|\/instance\.pem|\/chatgpt\/agent\.env/.test(
          lines,
        )
      )
        continue;
      const credential =
        /^LoadCredential\s*=\s*["']?([a-zA-Z0-9._-]+):\/etc\/latex-renderer\/chatgpt\/instance\.pem["']?$/m.exec(
          lines,
        )?.[1];
      const agent =
        /^EnvironmentFile\s*=\s*[-"']*\/etc\/latex-renderer\/chatgpt\/agent\.env["']?$/m.test(
          lines,
        );
      const environment = lines
        .split("\n")
        .filter((line) => /^Environment\s*=/.test(line))
        .join(" ");
      const paths = [
        ...environment.matchAll(
          /RENDERER_RELAY_INSTANCE_KEY_FILE=["']?([^"'\s]+)/g,
        ),
      ];
      const ids = [
        ...environment.matchAll(/RENDERER_RELAY_INSTANCE_ID=["']?([^"'\s]+)/g),
      ];
      if (
        !id ||
        !credential ||
        lines.includes("RENDERER_RELAY_HTTPS_ENABLED") ||
        !/^\[Service\]$/m.test(lines) ||
        !paths.length ||
        paths.some(
          (m) =>
            ![
              "%d/" + credential,
              "/run/credentials/" + unit + "/" + credential,
            ].includes(m[1]),
        ) ||
        (agent && !(await optional(join(root, "agent.env")))) ||
        (!agent && !ids.length) ||
        ids.some((m) => m[1] !== id)
      )
        fail();
      bindings.push([name, text]);
      external = true;
    }
  }
  return { id, before, external, binding: hash([publicKey, bindings]) };
}

async function publish(store, files, state, id) {
  const { directory } = files;
  if (!(await trustedDirectory(directory, store.uid))) {
    if (state === "absent") return;
    await mkdir(directory, { mode: 0o755 });
    await store.sync(dirname(directory));
  }
  const path = join(directory, managed);
  const text = dropIn(state, id);
  if (text === null) {
    await unlink(path);
    await store.sync(directory);
  } else
    await writeAtomic(path, text, 0o644, undefined, {
      uid: store.uid,
      gid: store.uid,
    });
}

// A failed readiness check alone says nothing about a running process.
// Check the service itself, since host.active also counts its socket.
async function offlineDisable(host) {
  const operational = await host.operational(unit);
  if (operational === true) return false;
  if (operational === false) {
    const state = await host.ownerUnitStatus?.(unit);
    if (state?.active === false && state.stopped === true) return true;
  }
  fail("hostNotReady");
}

async function restart(host, id, state, external) {
  const expected = enabled(state, external);
  await host.reloadUnits();
  await host.runOwnerUnit("restart", unit);
  if (!(await host.operational(unit))) fail("hostNotReady");
  if (host.verifyRelay) return host.verifyRelay(id, expected);
  const pid = httpUnitProperties(unit).MainPID;
  if (!/^[1-9][0-9]*$/.test(pid)) fail("hostNotReady");
  const entries = (await readFile("/proc/" + pid + "/environ", "utf8")).split(
    "\0",
  );
  const activeId = entries
    .find((entry) => entry.startsWith("RENDERER_RELAY_INSTANCE_ID="))
    ?.split("=")[1];
  const off = entries.includes("RENDERER_RELAY_HTTPS_ENABLED=0");
  if (
    (state === "disabled" && !off) ||
    expected !== (!!activeId && !off) ||
    (activeId && activeId !== id)
  )
    fail("hostNotReady");
}

function enabled(state, external) {
  return state === "enabled" || (state === "absent" && external);
}
function target(action, external) {
  return action === "disable" ? "disabled" : external ? "absent" : "enabled";
}
export function checkRelayJournal(j) {
  const offline = Object.hasOwn(j, "offline");
  if (
    Object.keys(j).sort().join() !==
      (offline
        ? "action,after,before,created,external,format,id,offline,phase"
        : "action,after,before,created,external,format,id,phase") ||
    (offline &&
      (j.offline !== true ||
        j.action !== "disable" ||
        j.phase === "restoring-activation")) ||
    j.format !== 5 ||
    !["pending", "restoring-activation", "committed"].includes(j.phase) ||
    !["enable", "disable"].includes(j.action) ||
    typeof j.id !== "string" ||
    !/^instance_[0-9a-f]{32}$/.test(j.id) ||
    typeof j.external !== "boolean" ||
    typeof j.created !== "boolean" ||
    !["absent", "enabled", "disabled"].includes(j.before) ||
    (j.created &&
      (j.external || j.action !== "enable" || j.before !== "absent")) ||
    enabled(j.before, j.external) === (j.action === "enable") ||
    j.after !== target(j.action, j.external)
  )
    fail();
  return j;
}

async function audit(host, j, result) {
  const recorded = await (host.relayAudit ?? recordSetupAudit)({
    action: "server.settings.applied",
    result,
    metadata: {
      scope: "relay-https",
      operation: j.action,
      createdIdentity: j.created,
      ...(j.offline && { offline: true }),
    },
  });
  if (recorded !== "recorded") fail("hostFailure");
}

export async function recoverRelayChange(store, host, j, beforeStart = false) {
  const files = await adapter(store, host);
  if (j.created) await files.instance.recoverInstance(files.root, j.id);
  const current = await settings(store, files, await store.environment());
  const committed = j.phase === "committed";
  if (
    (current.id !== j.id && !(j.created && !current.id && !committed)) ||
    current.external !== j.external ||
    (current.before !== j.after && (committed || current.before !== j.before))
  )
    fail();
  if (!committed) {
    if (current.before !== j.before)
      await publish(store, files, j.before, j.id);
    if (j.offline) {
      // Restore the file without starting a service that was down at approval.
      await host.reloadUnits();
    } else if (beforeStart) {
      await host.reloadUnits();
      await store.saveJournal({ ...j, phase: "restoring-activation" });
      await host.queueRecoveryActivation();
      return true;
    } else await restart(host, j.id, j.before, j.external);
    await audit(host, j, "failure");
  }
  await store.clear();
  return true;
}

export async function relayOperation(
  store,
  host,
  { action, approval = "" },
  release,
) {
  if (
    !["status", "enable", "disable"].includes(action) ||
    (action === "status" && approval)
  )
    fail("invalidSettings");
  if (await store.journal()) fail("ticketRecover");
  const contents = await store.environment();
  const env = parseEnvironmentFile(contents);
  const files = await adapter(store, host);
  const snapshot = await settings(store, files, contents);
  const { id, before, external } = snapshot;
  const probe = () => probeRelayHttps(env.get("PUBLIC_ORIGIN"), host.readRelay);
  const status = { enabled: enabled(before, external), ...(await probe()) };
  if (action === "status") return status;
  const enable = action === "enable";
  if (enable === status.enabled) {
    if (approval) fail("restoreChanged");
    return { ...status, unchanged: true };
  }
  if (enable && !status.reachable) return { ...status, error: status.issue };
  const offline = !enable && (await offlineDisable(host));
  const mode = offline ? { offline: true } : {};
  const digest = hash([
    release,
    contents,
    action,
    { ...snapshot, ...mode },
    status.origin,
  ]);
  if (!approval)
    return {
      ...status,
      action,
      createIdentity: !id,
      ...mode,
      units: offline ? [] : [unit],
      approval: digest,
    };
  if (digest !== approval) fail("restoreChanged");
  await store.initialize();
  await host.preflight(contents, [unit], { relayOnly: true });
  if (enable) {
    if (!(await host.operational(unit))) fail("hostNotReady");
  } else if (offline !== (await offlineDisable(host))) fail("restoreChanged");
  if (
    (await store.environment()) !== contents ||
    hash(await settings(store, files, contents)) !== hash(snapshot)
  )
    fail("restoreChanged");
  const j = checkRelayJournal({
    format: 5,
    ...mode,
    action,
    id: id ?? files.instance.newInstanceId(),
    created: !id,
    phase: "pending",
    before,
    external,
    after: target(action, external),
  });
  await store.saveJournal(j);
  try {
    if (j.created) await files.instance.createInstance(files.root, j.id);
    await publish(store, files, j.after, j.id);
    if (offline) {
      await host.reloadUnits();
      if (
        (await store.environment()) !== contents ||
        hash(await settings(store, files, contents)) !==
          hash({ ...snapshot, before: j.after })
      )
        fail("restoreChanged");
      if (!(await offlineDisable(host))) fail("hostNotReady");
    } else await restart(host, j.id, j.after, j.external);
    if (enable && !(await probe()).reachable) fail("hostNotReady");
    await audit(host, j, "success");
    await store.saveJournal({ ...j, phase: "committed" });
  } catch {
    await store.initialize();
    const saved = await store.journal();
    if (!saved) fail("ticketRecover");
    await recoverRelayChange(store, host, saved);
    if (saved.phase !== "committed") fail("relayUndo");
    return { ...status, action, enabled: enable, ...mode };
  }
  await store.clear();
  return { ...status, action, enabled: enable, ...mode };
}
