import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { LAN_HTTPS_BACKEND_PORT } from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { ownedSocket } from "./ingress-socket-evidence.mjs";

function requireEvidence(condition) {
  if (!condition) throw new Error("Unverified ingress evidence");
}

function startTicks(proc, pid, parent) {
  const stat = proc.readFileSync("/proc/" + pid + "/stat", "utf8");
  const prefix = pid + " (nginx) ";
  const fields = stat.slice(prefix.length).split(" ");
  // Field 22 is expressed in clock ticks since boot. Keep the exact integer.
  requireEvidence(
    stat.startsWith(prefix) &&
      ["R", "S"].includes(fields[0]) &&
      fields[1] === String(parent) &&
      /^[1-9]\d{0,19}$/.test(fields[19]) &&
      BigInt(fields[19]) <= 0xffffffffffffffffn,
  );
  return fields[19];
}

function processStart(proc, pid, parent, title, { uid, gid }, overlap = false) {
  const root = "/proc/" + pid;
  const read = (name) => proc.readFileSync(root + "/" + name, "utf8");
  const start = startTicks(proc, pid, parent);
  const status = read("status").split("\n");
  const ids = (name) => status.filter((line) => line.startsWith(name + ":"));
  const expected = (name, id) => [name + ":" + ("\t" + id).repeat(4)];
  const command = read("cmdline").replace(/\0+$/, "");
  const draining =
    overlap && command === "nginx: worker process is shutting down";
  requireEvidence(
    isDeepStrictEqual(ids("Uid"), expected("Uid", uid)) &&
      isDeepStrictEqual(ids("Gid"), expected("Gid", gid)) &&
      proc.readlinkSync(root + "/exe") === "/usr/sbin/nginx" &&
      (draining || command === "nginx: " + title),
  );
  return { start, draining };
}

export function serving(
  proc,
  { evidence: installation, identity, account },
  allowDrain,
) {
  const { ingress, rendererGid, config } = installation;
  const { pid, invocation } = identity;
  const { uid, gid } = account;
  requireEvidence(
    pid > 1 &&
      gid === rendererGid &&
      [uid, gid].every(
        (id) => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff,
      ),
  );
  const childrenOfMaster = () =>
    proc.readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim();
  const children = childrenOfMaster();
  requireEvidence(/^[1-9]\d*(?: +[1-9]\d*)?$/.test(children));
  const workers = children.split(/ +/).map(Number);
  requireEvidence(new Set(workers).size === workers.length);
  const { start: masterStart } = processStart(
    proc,
    pid,
    1,
    "master process /usr/sbin/nginx -c " + config.path + " -g daemon off;",
    account,
  );
  const endpoint =
    ingress.tlsProvider === "automatic"
      ? { host: "127.0.0.1", port: LAN_HTTPS_BACKEND_PORT }
      : {
          host: ingress.listenAddress,
          port: Number(new URL(ingress.publicOrigin).port || 443),
        };
  const plan = { ...endpoint, uniqueListener: true };
  function workerIdentity(worker) {
    requireEvidence(
      Number.isSafeInteger(worker) && worker > 1 && worker !== pid,
    );
    const { start: workerStart, draining } = processStart(
      proc,
      worker,
      pid,
      "worker process",
      account,
      allowDrain && workers.length === 2,
    );
    requireEvidence(BigInt(workerStart) >= BigInt(masterStart));
    return { worker, workerStart, draining };
  }
  // Pin every child before the first listener scan, including during drain.
  const identities = workers.map(workerIdentity);
  const inode = ownedSocket(proc, plan, uid, pid);
  requireEvidence(inode);
  let listening = false;
  for (const { worker, workerStart, draining } of identities) {
    requireEvidence(startTicks(proc, worker, pid) === workerStart);
    if (!draining) {
      requireEvidence(ownedSocket(proc, plan, uid, worker) === inode);
      listening = true;
    }
    requireEvidence(startTicks(proc, worker, pid) === workerStart);
  }
  requireEvidence(
    listening &&
      childrenOfMaster() === children &&
      startTicks(proc, pid, 1) === masterStart &&
      isDeepStrictEqual(workers.map(workerIdentity), identities),
  );
  return identities.map(({ worker, workerStart }) => ({
    invocation,
    uid,
    gid,
    pid,
    masterStart,
    worker,
    workerStart,
    inode,
  }));
}
