import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validateIngressReloadJournal } from "./ingress-reload.mjs";
import {
  installationJournalRoot,
  installationStore,
} from "./server-install-files.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";

// The checksum covers phase and host evidence as well as the snapshots.
// Authority comes from the protected store and the template validator.
function encode(journal, continuity = undefined) {
  return (
    JSON.stringify({
      journal,
      sha256: installationSnapshotDigest(journal),
      continuity,
    }) + "\n"
  );
}

// Rename preserves creation identity, unlike ctime. Never transfer a decision
// to a different inode, including a newly created copy of the same bytes.
function creation(info) {
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    info.uid !== 0n ||
    info.gid !== 0n ||
    (info.mode & 0o7777n) !== 0o600n ||
    ![info.dev, info.ino, info.birthtimeNs].every(
      (n) => typeof n === "bigint" && n > 0n,
    )
  )
    throw new Error("Unverified ingress journal identity");
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}

function retainedBytes(current, binding, file) {
  if (
    !["committed", "restoring", "rollback-reloading"].includes(current?.phase)
  )
    throw new Error("Missing retained ingress decision");
  const version = 1;
  const decision = current.phase === "committed" ? "committed" : "restored";
  const proof = installationSnapshotDigest([
    version,
    decision,
    binding,
    file,
    encode(current),
  ]);
  return encode(current, { version, decision, proof });
}

const temporary = (path) => path + ".server-setup-tmp";

// One instance per inherited mutation lock scope. Only the trusted adapter
// supplies the installation store (isolated roots in filesystem tests).
export function ingressReloadStore(
  gid,
  setup = installationStore(gid),
  { fresh = false, health = undefined } = {},
) {
  if (!Number.isSafeInteger(gid) || gid <= 0 || gid >= 0xffffffff)
    throw new Error("Invalid ingress group");
  const legacy = setup.journalSlot();
  const root = dirname(legacy.path);
  const slot = {
    ...legacy,
    path: join(root, "ingress-reload.json"),
    maximum: 192 * 1024,
  };
  const nginx = { ...setup.slot("nginx") };
  const record = { ...setup.slot("ingressManagement") };
  if (
    (health &&
      (!fresh || root !== installationJournalRoot || slot.gid !== 0)) ||
    root !== join(dirname(root), "installation-transaction") ||
    legacy.path !== join(root, "journal.json") ||
    slot.mode !== 0o600 ||
    nginx.path !== join(dirname(root), "ingress-nginx.conf") ||
    record.path !== join(dirname(root), "ingress-management.json") ||
    nginx.gid !== gid ||
    nginx.mode !== 0o640 ||
    record.gid !== slot.gid ||
    record.mode !== 0o600
  )
    throw new Error("Invalid ingress installation slots");

  const completing = health && !health.stopped;
  let observed, attempted;
  let retained = false;
  let advanced = false;
  const identity = async (path) =>
    creation(await lstat(path, { bigint: true }));
  const staging = new Set();
  async function absent(path) {
    try {
      await lstat(path);
    } catch (error) {
      if (
        error.code === "ENOENT" &&
        (!health || (error.syscall === "lstat" && error.path === path))
      )
        return;
      throw error;
    }
    throw new Error("Pending installation transaction");
  }

  // Fresh apply cannot adopt a prior writer's staging files. The publication
  // guard can itself write a journal while the configuration is staged.
  async function writeFile(
    file,
    contents,
    beforeRename,
    beforeUnlink = undefined,
  ) {
    if (!fresh) return setup.write(file, contents, beforeRename, beforeUnlink);
    if (staging.has(file)) throw new Error("Concurrent ingress write");
    if (contents !== null) staging.add(file);
    try {
      return await setup.write(file, contents, beforeRename, beforeUnlink, {
        exclusive: true,
      });
    } finally {
      staging.delete(file);
    }
  }
  async function readBytes() {
    health?.verify();
    await setup.privateRoot();
    // An interrupted setup write also owns the shared temporary file slots.
    // Never parse, replace or clean up any part of its journal.
    await absent(legacy.path);
    await absent(temporary(legacy.path));
    if (fresh) {
      for (const file of [slot, nginx, record])
        if (!staging.has(file)) await absent(temporary(file.path));
    }
    const bytes = await setup.read(slot);
    health?.verify();
    if (observed !== undefined && bytes !== observed && bytes !== attempted)
      throw new Error("Ingress reload journal changed");
    return bytes;
  }

  function validate(value) {
    const journal = validateIngressReloadJournal(value);
    if (journal.rendererGid !== gid) throw new Error("Ingress group changed");
    return journal;
  }

  async function journal() {
    const bytes = await readBytes();
    let current = null;
    let sealed = false;
    if (bytes !== null) {
      try {
        const envelope = JSON.parse(bytes);
        current = validate(envelope.journal);
        sealed = Object.hasOwn(envelope, "continuity");
        const expected =
          sealed && health && !advanced
            ? retainedBytes(current, health.binding, await identity(slot.path))
            : encode(current);
        if (expected !== bytes) {
          if (completing && sealed && !advanced) health.refusedContinuity?.();
          throw new Error();
        }
      } catch {
        throw new Error("Invalid ingress reload journal encoding");
      }
    }
    if (completing && !sealed && !advanced)
      throw new Error("Missing retained ingress decision");
    if (sealed || completing) {
      if (!sealed && current?.phase !== "rollback-reloading")
        throw new Error("Invalid post-start intent");
      await checkFiles(
        current.phase === "committed" ? current.after : current.before,
      );
      health.verify();
    }
    retained = sealed;
    observed = bytes;
    attempted = undefined;
    return current;
  }

  async function staged(file, bytes) {
    if ((await setup.read({ ...file, path: temporary(file.path) })) !== bytes)
      throw new Error("Staged ingress file changed");
  }

  async function persist(bytes) {
    health?.beforeWrite(bytes === null);
    const guard = async () => {
      if (bytes !== null) await staged(slot, bytes);
      if (health) {
        await health.recheck();
        await journal();
      } else await readBytes();
      // A directory sync failure can follow a successful rename or unlink.
      // The next read may see exactly either side of this write.
      attempted = bytes;
    };
    if (bytes === null) await writeFile(slot, null, undefined, guard);
    else await writeFile(slot, bytes, guard);
    health?.published(bytes === null);
    if (completing) advanced = true;
    observed = bytes;
    attempted = undefined;
  }

  async function checkFiles(expected) {
    if (
      (await setup.read(nginx)) !== expected.nginx ||
      (await setup.read(record)) !== expected.ingressManagement
    )
      throw new Error("Ingress files changed");
  }

  // Only the trusted stopped provider calls this after recover(true) has
  // returned its loan. Bind the bytes to the newly created staging handle.
  async function retain() {
    if (!fresh || !health?.stopped || observed === undefined)
      throw new Error("Invalid boot handoff");
    await health.recheck();
    const current = await journal();
    if (retained) {
      // A previous attempt may have lost the acknowledgement after rename.
      await setup.sync(root);
      return;
    }
    // Refuse a filesystem without creation evidence before opening a stage.
    await identity(slot.path);
    const pair = current.phase === "committed" ? current.after : current.before;
    await checkFiles(pair);
    const path = temporary(slot.path);
    const handle = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      slot.mode,
    );
    staging.add(slot);
    let file;
    try {
      await handle.chown(0, 0);
      await handle.chmod(slot.mode);
      // Read creation time the same way before and after rename. Some
      // filesystems expose it on the directory entry but not via fstat.
      const opened = await handle.stat({ bigint: true });
      const entry = await lstat(path, { bigint: true });
      if (opened.dev !== entry.dev || opened.ino !== entry.ino)
        throw new Error("Changed ingress staging entry");
      file = creation(entry);
      const bytes = retainedBytes(current, health.binding, file);
      if (Buffer.byteLength(bytes) > slot.maximum)
        throw new Error("Oversized ingress handoff");
      await handle.writeFile(bytes);
      await handle.sync();
      await health.recheck();
      await journal();
      await checkFiles(pair);
      await staged(slot, bytes);
      if ((await identity(path)) !== file)
        throw new Error("Changed ingress staging entry");
      health.verify();
      await rename(path, slot.path);
      file = undefined;
      health.published(false);
      observed = bytes;
      await setup.sync(root);
    } finally {
      staging.delete(slot);
      try {
        if (file && (await identity(path)) === file) await unlink(path);
      } finally {
        await handle.close();
      }
    }
    await journal();
  }

  return {
    journal,
    retain,
    async saveJournal(value, priorRollback) {
      const next = validate(value);
      const seen = observed !== undefined;
      const current = await journal();
      if (
        (retained && !completing) ||
        (completing && next.phase !== "rollback-reloading")
      )
        throw new Error("Invalid post-start intent");
      if (current === null) {
        if (next.phase !== "prepared")
          throw new Error("Missing reload journal");
        await checkFiles(next.before);
      } else {
        const expected = { ...current, phase: next.phase };
        // A repeat signal may change only the generation and must name
        // the exact durable intent it supersedes.
        if (
          priorRollback !== undefined &&
          !isDeepStrictEqual(current, priorRollback)
        )
          throw new Error("Conflicting ingress reload journal");
        if (
          (current.phase === "restoring" ||
            (current.phase === "rollback-reloading" &&
              priorRollback !== undefined)) &&
          next.phase === "rollback-reloading"
        ) {
          await checkFiles(current.before);
          expected.rollbackGeneration = next.rollbackGeneration;
        }
        if (!seen || !isDeepStrictEqual(expected, next))
          throw new Error("Conflicting ingress reload journal");
      }
      await persist(encode(next));
    },
    async replace(entries, beforeRename) {
      const current = await journal();
      if (
        completing ||
        retained ||
        !current ||
        typeof beforeRename !== "function"
      )
        throw new Error("Guarded ingress replacement required");
      const { before, after, phase } = current;
      const mixed = { ...before, nginx: after.nginx };
      // The config guard itself saves the publication intent after LAN checks.
      function write(name, expected, target, intent = phase) {
        const file = name === "nginx" ? nginx : record;
        const bytes = target[name];
        if (!isDeepStrictEqual(entries, { [name]: bytes }))
          throw new Error("Invalid ingress replacement");
        return writeFile(file, bytes, async () => {
          await beforeRename();
          await staged(file, bytes);
          if (
            !isDeepStrictEqual(await journal(), { ...current, phase: intent })
          )
            throw new Error("Missing ingress write intent");
          await checkFiles(expected);
        });
      }
      switch (phase) {
        case "prepared":
          return write("nginx", before, after, "publishing");
        case "recording":
          return write("ingressManagement", mixed, after);
        case "restoring-record":
          return write("ingressManagement", after, before);
        case "restoring":
          return write("nginx", mixed, before);
        default:
          throw new Error("Invalid ingress replacement phase");
      }
    },
    async clear() {
      if (observed === undefined)
        throw new Error("Unread ingress reload journal");
      const current = await journal();
      if (retained && !completing)
        throw new Error("Pending post-start verification");
      if (current === null) return;
      if (
        !["prepared", "publishing", "rollback-reloading", "committed"].includes(
          current.phase,
        )
      )
        throw new Error("Incomplete ingress reload");
      await checkFiles(
        current.phase === "committed" ? current.after : current.before,
      );
      await persist(null);
    },
  };
}
