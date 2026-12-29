import { constants } from "node:fs";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { TextDecoder } from "node:util";
import { validateStoredInstallationJournal } from "./server-install-transaction.mjs";

// Absence is evidence only for the exact entry that was inspected.
async function journalEntry(path) {
  try {
    const entry = await lstat(path);
    if (!entry) throw new Error();
    return entry;
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      error.syscall === "lstat" &&
      error.path === path
    )
      return null;
    throw error;
  }
}

function directoryIdentity(info) {
  if (
    !Number.isInteger(info.dev) ||
    !Number.isInteger(info.ino) ||
    info.ino <= 0 ||
    !Number.isFinite(info.ctimeMs) ||
    !Number.isInteger(info.mode)
  )
    throw new Error("Uncertain installation directory");
  return [info.dev, info.ino, info.ctimeMs].join(":");
}

function recoveryRequired() {
  return Object.assign(
    new Error("Recover the pending setup transaction first"),
    {
      code: "RECOVERY_REQUIRED",
    },
  );
}

async function pendingJournal(path) {
  if (await journalEntry(path + ".server-setup-tmp")) throw recoveryRequired();
  return journalEntry(path);
}

async function requireIngressIdle(root) {
  try {
    if (!(await pendingJournal(root + "/ingress-reload.json"))) return;
  } catch {
    // Missing evidence is also a veto. Keep filesystem details private.
  }
  throw recoveryRequired();
}

const legacyJournalNames = [
  "environment",
  "certificate",
  "privateKey",
  "nginx",
  "oidcSecret",
  "updateEnv",
  "lanConfig",
  "lanInvitation",
];
export const installationJournalSlots = Object.freeze({
  ...Object.fromEntries(legacyJournalNames.map((name) => [name, null])),
  ingressManagement: null,
});

// Older launchers load this release’s store with exactly eight null slots.
// Recognize that metadata-only reader without extending any writable store.
function legacyJournalReader({ root, slots }) {
  return (
    root === "/etc/latex-renderer/installation-transaction" &&
    Object.keys(slots).length === legacyJournalNames.length &&
    legacyJournalNames.every(
      (name) => Object.hasOwn(slots, name) && slots[name] === null,
    )
  );
}

function decodeJournal(bytes) {
  try {
    const value = JSON.parse(bytes);
    // Existing format-1 readers accepted whitespace and alternate escapes.
    // Require the writer's exact encoding for new journals, including all
    // nested keys, so duplicate fields cannot be silently collapsed.
    if (
      Object.hasOwn(value, "publicAddressReturn") &&
      JSON.stringify(value) !== bytes
    )
      throw new Error();
    return value;
  } catch {
    throw new Error("Invalid installation recovery journal");
  }
}

// A plain file map can come from another realm. Compare its own data with
// the decoded snapshot, including keys JSON would omit and array length.
function sameJournalData(value, decoded) {
  if (Object.is(value, decoded)) return true;
  if (
    !value ||
    typeof value !== "object" ||
    !decoded ||
    typeof decoded !== "object" ||
    Array.isArray(value) !== Array.isArray(decoded)
  )
    return false;
  const prototype = Object.getPrototypeOf(value);
  // Exclude class instances and built-ins that serialize as plain maps.
  if (Array.isArray(value)) {
    if (!Array.isArray(prototype)) return false;
  } else if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
    return false;
  const keys = Reflect.ownKeys(value);
  const expected = Reflect.ownKeys(decoded);
  return (
    keys.length === expected.length &&
    keys.every((key, index) => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      return (
        key === expected[index] &&
        Object.hasOwn(field, "value") &&
        sameJournalData(field.value, decoded[key])
      );
    })
  );
}

/** The root adapter supplies fixed slots, never a frontend pathname. Secure
 * reads and atomic writes share the same ownership/type/link/size constraints.
 */
export class ServerInstallStore {
  constructor(root, slots, uid = 0) {
    this.root = root;
    this.slots = slots;
    this.uid = uid;
  }
  async parents(path, allowMissing = false, observed) {
    if (!path.startsWith("/") || resolve(path) !== path)
      throw new Error("Non-canonical installation path");
    const directories = [];
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      directories.unshift(parent);
      if (parent === "/") break;
    }
    // Verify every existing ancestor before treating a missing directory as
    // proof of absence. A symlink or an uncontrolled parent is never absence.
    for (const parent of directories) {
      const info = observed
        ? await journalEntry(parent)
        : await lstat(parent).catch((error) => {
            if (allowMissing && error.code === "ENOENT") return null;
            throw error;
          });
      if (!info) {
        // On a fresh host only the application directory and its private
        // transaction directory may still need to be created.
        if (observed && parent !== this.root && parent !== dirname(this.root))
          throw recoveryRequired();
        return false;
      }
      if (observed) observed.push(directoryIdentity(info));
      if (
        !info.isDirectory() ||
        ![0, this.uid].includes(info.uid) ||
        info.mode & 0o022 ||
        (await realpath(parent)) !== parent
      )
        throw new Error("Installation path is not controlled");
    }
  }
  async privateRoot() {
    await this.parents(`${this.root}/journal.json`);
    const info = await lstat(this.root);
    if (info.uid !== this.uid || (info.mode & 0o7777) !== 0o700)
      throw new Error("Installation journal directory must be private");
  }
  slot(name) {
    if (!Object.hasOwn(this.slots, name))
      throw new Error("Unsupported installation file slot");
    return this.slots[name];
  }
  async read(slot, { allowMissingParents = false } = {}) {
    if ((await this.parents(slot.path, allowMissingParents)) === false)
      return null;
    let handle;
    try {
      handle = await open(
        slot.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.uid !== this.uid ||
        info.gid !== slot.gid ||
        (info.mode & 0o7777) !== slot.mode ||
        info.size > slot.maximum
      )
        throw new Error("Unsafe installation file");
      const bytes = Buffer.alloc(slot.maximum + 1);
      let count = 0;
      while (count < bytes.length) {
        const part = await handle.read(
          bytes,
          count,
          bytes.length - count,
          count,
        );
        if (!part.bytesRead) break;
        count += part.bytesRead;
      }
      const after = await handle.stat(),
        entry = await lstat(slot.path);
      if (
        count !== info.size ||
        entry.dev !== info.dev ||
        entry.ino !== info.ino ||
        ["size", "nlink", "uid", "gid", "mode", "mtimeMs", "ctimeMs"].some(
          (key) => info[key] !== after[key],
        )
      )
        throw new Error("Installation file changed while reading");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, count),
      );
    } finally {
      await handle.close();
    }
  }
  async sync(path) {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  async removeTemporary(slot) {
    const temporary = `${slot.path}.server-setup-tmp`;
    // A killed writer can leave only our exact fixed private temporary slot.
    const stale = await lstat(temporary).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stale) {
      const mode = stale.mode & 0o7777,
        prepared = stale.gid === slot.gid && mode === slot.mode,
        // No bytes are written before chown and chmod have completed. A killed
        // creator can leave only an empty file in its original group, with
        // permissions narrowed by umask. Do not admit partial unsafe contents.
        preparing =
          stale.size === 0 &&
          [slot.gid, process.getgid?.() ?? this.uid].includes(stale.gid) &&
          (mode & ~slot.mode) === 0;
      if (
        !stale.isFile() ||
        stale.nlink !== 1 ||
        stale.uid !== this.uid ||
        (!prepared && !preparing) ||
        stale.size > slot.maximum
      )
        throw new Error("Unsafe installation temporary entry");
      await unlink(temporary);
    }
    return temporary;
  }
  async write(
    slot,
    contents,
    beforeRename,
    beforeUnlink,
    { exclusive = false } = {},
  ) {
    await this.read(slot); // rejects existing unsafe entries, including symlinks
    if (
      contents !== null &&
      (typeof contents !== "string" ||
        Buffer.byteLength(contents) > slot.maximum)
    )
      throw new Error("Installation file exceeds bounds");
    // A fresh ingress apply has no authority to discard a prior writer's
    // staging file. Rely on O_EXCL even if one appears after admission.
    const temporary = exclusive
      ? `${slot.path}.server-setup-tmp`
      : await this.removeTemporary(slot);
    if (contents === null) {
      await beforeUnlink?.();
      await unlink(slot.path).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      await this.sync(dirname(slot.path));
      return;
    }
    const handle = await open(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      slot.mode,
    );
    try {
      await handle.chown(this.uid, slot.gid);
      await handle.chmod(slot.mode);
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await beforeRename?.();
      await rename(temporary, slot.path);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    await this.sync(dirname(slot.path));
  }
  journalSlot() {
    return {
      path: `${this.root}/journal.json`,
      mode: 0o600,
      gid: this.uid,
      maximum: 3 * 1024 ** 2,
    };
  }
  // Called inside the existing exclusive lock at mutation boundaries. Only
  // setup resume/recovery may proceed to the normal protected journal reader.
  // A staged file by itself cannot prove which transaction should own it.
  async checkSetupJournals({ allowSetup = false } = {}) {
    const pending = await this.pendingTransaction();
    if (pending === "none") return false;
    if (allowSetup && pending === "setup-pending") return true;
    throw recoveryRequired();
  }
  // Presence only. Never open either journal or infer a recoverable phase.
  async pendingTransaction() {
    try {
      const slot = this.journalSlot();
      const directories = async () => {
        const observed = [];
        const present =
          (await this.parents(slot.path, true, observed)) !== false;
        if (present) {
          const root = await journalEntry(this.root);
          if (
            !root?.isDirectory() ||
            root.uid !== this.uid ||
            root.gid !== slot.gid ||
            (root.mode & 0o7777) !== 0o700
          )
            throw new Error();
          const identity = directoryIdentity(root);
          if (observed.length && observed.at(-1) !== identity)
            throw recoveryRequired();
          observed.push(identity);
        }
        return { present, identity: observed.join("/") };
      };
      const before = await directories();
      let pending = "none";
      if (before.present) {
        for (const [path, maximum, state] of [
          [this.root + "/ingress-reload.json", 192 * 1024, "reload-pending"],
          [slot.path, slot.maximum, "setup-pending"],
        ]) {
          const entry = await pendingJournal(path);
          if (!entry) continue;
          if (
            pending !== "none" ||
            !entry.isFile() ||
            entry.nlink !== 1 ||
            entry.uid !== this.uid ||
            entry.gid !== slot.gid ||
            (entry.mode & 0o7777) !== 0o600 ||
            !Number.isSafeInteger(entry.size) ||
            entry.size <= 0 ||
            entry.size > maximum
          )
            throw new Error();
          pending = state;
        }
      }
      const after = await directories();
      if (
        before.present !== after.present ||
        before.identity !== after.identity
      )
        throw new Error();
      return pending;
    } catch {
      throw recoveryRequired();
    }
  }
  async journal({ forSetup = false } = {}) {
    if (forSetup && !(await this.checkSetupJournals({ allowSetup: true })))
      return null;
    try {
      await this.privateRoot();
    } catch (error) {
      if (!forSetup && error.code === "ENOENT") return null;
      throw error;
    }
    const value = await this.read(this.journalSlot());
    if (value === null) {
      if (forSetup) throw recoveryRequired();
      return null;
    }
    const journal = await validateStoredInstallationJournal(
      decodeJournal(value),
    );
    for (const name of Object.keys(journal.before)) {
      if (name === "ingressManagement" && legacyJournalReader(this)) continue;
      this.slot(name);
    }
    return journal;
  }
  async saveJournal(value, beforeRename, atRename) {
    // Validate and write the same private snapshot even across async checks.
    const bytes = JSON.stringify(value);
    const journal = decodeJournal(bytes);
    if (!sameJournalData(value, journal))
      throw new Error("Invalid installation recovery journal");
    await this.privateRoot();
    await validateStoredInstallationJournal(journal);
    for (const name of Object.keys(journal.before))
      if (this.slot(name) === null)
        throw new Error("Read-only installation journal slots");
    const slot = this.journalSlot();
    await this.checkSetupJournals({ allowSetup: true });
    await this.write(
      slot,
      bytes,
      async () => {
        await beforeRename?.();
        await requireIngressIdle(this.root);
        if (
          (await this.read({
            ...slot,
            path: slot.path + ".server-setup-tmp",
          })) !== bytes
        )
          throw new Error("Staged installation journal changed");
        // The last asynchronous reads also count against confirmation time.
        atRename?.();
      },
      undefined,
      { exclusive: true },
    );
  }
  async clear(beforeUnlink) {
    await this.privateRoot();
    await this.checkSetupJournals({ allowSetup: true });
    await this.write(
      this.journalSlot(),
      null,
      undefined,
      async () => {
        await beforeUnlink?.();
        await this.checkSetupJournals({ allowSetup: true });
      },
      { exclusive: true },
    );
  }
  async snapshot(candidate, options) {
    const names =
      candidate.deployment.ingress?.mode === "standalone"
        ? [
            "environment",
            "certificate",
            "privateKey",
            "nginx",
            ...(Object.hasOwn(this.slots, "ingressManagement")
              ? ["ingressManagement"]
              : []),
            "oidcSecret",
            ...(Object.hasOwn(this.slots, "updateEnv") ? ["updateEnv"] : []),
          ]
        : [
            "environment",
            "oidcSecret",
            ...(Object.hasOwn(this.slots, "updateEnv") ? ["updateEnv"] : []),
          ];
    if (Object.hasOwn(this.slots, "lanConfig"))
      names.push("lanConfig", "lanInvitation");
    return this.snapshotFiles(
      Object.fromEntries(names.map((name) => [name, null])),
      options,
    );
  }
  async snapshotFiles(entries, options) {
    const result = {};
    for (const name of Object.keys(entries))
      result[name] = await this.read(this.slot(name), options);
    return result;
  }
  async replace(entries, beforeRename, beforeUnlink) {
    for (const [name, contents] of Object.entries(entries)) {
      const guard = async (check) => {
        await check?.(name);
        await this.checkSetupJournals({ allowSetup: true });
      };
      await guard();
      await this.write(
        this.slot(name),
        contents,
        () => guard(beforeRename),
        () => guard(beforeUnlink),
      );
    }
  }
  async assertCompatible(journal) {
    for (const [name, current] of Object.entries(
      await this.snapshotFiles(journal.after),
    ))
      if (
        current !== journal.before[name] &&
        current !== journal.after[name] &&
        current !== journal.rollback?.[name]
      )
        throw new Error("Installation file changed outside transaction");
  }
}
