import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";

function check(value) {
  if (!value) throw new Error("Unverified historical ingress reload");
}

// Supplement the installation store's trusted read. Compare the fixed path
// with the master's view even when systemd uses a private mount namespace.
export function legacyFileIdentity(proc, pid, path) {
  function identity(name) {
    const stat = proc.lstatSync(name, { bigint: true });
    const { dev, ino, ctimeNs } = stat;
    check(
      stat.isFile() &&
        stat.nlink === 1n &&
        [dev, ino, ctimeNs].every((n) => typeof n === "bigint" && n > 0n),
    );
    return [dev, ino, ctimeNs].join(":");
  }
  const id = identity(path);
  check(identity("/proc/" + pid + "/root" + path) === id);
  return id;
}

function field(text, key) {
  const lines = text.split("\n").filter((line) => line.startsWith(key + ":"));
  check(lines.length === 1);
  return lines[0].slice(key.length + 1).trim();
}

// The stock single-threaded master unblocks HUP in sigsuspend and blocks
// it while building the next cycle. Reject a reload already in progress.
export function checkMasterSignals(proc, pid, busy) {
  const status = proc.readFileSync("/proc/" + pid + "/status", "utf8");
  check(field(status, "Threads") === "1");
  for (const key of ["SigPnd", "ShdPnd"])
    check(field(status, key) === "0000000000000000");
  const mask = field(status, "SigBlk");
  check(/^[0-9a-f]{16}$/.test(mask));
  if (busy) check((BigInt("0x" + mask) & 1n) === 1n);
  else
    check(
      BigInt("0x" + mask) === 0n && field(status, "State") === "S (sleeping)",
    );
}

function masterReads(proc, pid, busy) {
  checkMasterSignals(proc, pid, busy);
  const count = field(
    proc.readFileSync("/proc/" + pid + "/io", "utf8"),
    "rchar",
  );
  check(/^[0-9]{1,20}$/.test(count));
  return BigInt(count);
}

// A respawn requires the old worker to have exited. Require both live,
// listening children during the master's successful HUP handoff. Read
// accounting is only corroboration, never evidence of file identity.
export function armLegacyReload(proc, current) {
  const { generation, evidence, journal, fileIdentity } = current;
  const { pid } = generation;
  const pinned = () =>
    check(legacyFileIdentity(proc, pid, evidence.config.path) === fileIdentity);
  check(
    journal.phase === "rollback-reloading" &&
      journal.before.nginx === evidence.config.contents &&
      journal.rollbackGeneration === evidence.generationSha256,
  );
  pinned();
  const before = masterReads(proc, pid, false);
  const minimum = before + BigInt(Buffer.byteLength(journal.before.nginx));
  return {
    overlap(workers) {
      pinned();
      check(
        workers.length === 2 &&
          workers.some((worker) => isDeepStrictEqual(worker, generation)),
      );
      const next = workers.find(
        (worker) => worker.worker !== generation.worker,
      );
      check(next && BigInt(next.workerStart) >= BigInt(generation.workerStart));
      check(masterReads(proc, pid, true) >= minimum);
      return next;
    },
    settled() {
      pinned();
      check(masterReads(proc, pid, false) >= minimum);
    },
  };
}
