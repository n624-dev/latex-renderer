import { createPrivateKey, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";

export const newInstanceId = () =>
  "instance_" + randomUUID().replaceAll("-", "");
export const newInstanceKey = () => generateKeyPairSync("ed25519").privateKey;
const validId = /^instance_[a-f0-9]{32}$/;

function invalid(): never {
  throw new Error("Invalid Renderer installation identity");
}

async function entry(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
    return null;
  });
}

async function directory(path: string) {
  const info = await entry(path);
  if (!info) return false;
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    (await realpath(path)) !== path
  )
    invalid();
  return true;
}

async function read(path: string, publicId = false) {
  const file = await entry(path);
  if (!file) return null;
  if (
    !file.isFile() ||
    file.uid !== process.getuid?.() ||
    file.nlink !== 1 ||
    file.mode & (publicId ? 0o022 : 0o077) ||
    file.size > 8192
  )
    invalid();
  return readFile(path);
}

export async function readInstance(root: string) {
  if (!(await directory(root))) return null;
  const id = await read(join(root, "instance-id"), true);
  const agent = await read(join(root, "agent.env"));
  const pem = await read(join(root, "instance.pem"));
  if (!id && !pem && !agent) return null;
  try {
    const instanceId = id?.toString().trim();
    if (!instanceId || !validId.test(instanceId) || !pem) invalid();
    if (agent) {
      const ids = [
        ...agent.toString().matchAll(/^RENDERER_RELAY_INSTANCE_ID=(.*)$/gm),
      ];
      if (ids.length !== 1 || ids[0]?.[1] !== instanceId) invalid();
    }
    const instancePrivateKey = createPrivateKey(pem);
    if (instancePrivateKey.asymmetricKeyType !== "ed25519") invalid();
    return { instanceId, instancePrivateKey };
  } finally {
    pem?.fill(0);
  }
}

async function sync(path: string) {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const stagingName = (id: string, name: string) => "." + id + "." + name;

// Publish without overwriting a key, even if a different writer wins the race.
async function publish(
  root: string,
  name: string,
  id: string,
  content: string | Buffer,
) {
  const temporary = join(root, stagingName(id, name));
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
    await link(temporary, join(root, name));
  } finally {
    await handle.close();
    await unlink(temporary);
  }
  await sync(root);
}

async function publishKey(root: string, stagingId: string) {
  const pem = Buffer.from(
    newInstanceKey().export({ type: "pkcs8", format: "pem" }),
  );
  try {
    await publish(root, "instance.pem", stagingId, pem);
  } finally {
    pem.fill(0);
  }
}

export async function createInstance(
  root: string,
  instanceId = newInstanceId(),
) {
  if (!validId.test(instanceId)) invalid();
  if (!(await directory(root))) {
    await mkdir(root, { mode: 0o700 });
    await sync(dirname(root));
  }
  if (await readInstance(root)) invalid();
  await publishKey(root, instanceId);
  await publish(root, "instance-id", instanceId, instanceId + "\n");
  const keys = await readInstance(root);
  if (keys?.instanceId !== instanceId) invalid();
  return keys;
}

// rc.3 wrote the ID first. Keep that file as the retry record. Use a
// distinct staging name so a retry never cleans up another setup's files.
async function resumeLegacy(root: string, raw: Buffer, linked: boolean) {
  const id = raw.toString().trim();
  const path = join(root, "instance-id");
  if (
    !validId.test(id) ||
    !raw.equals(Buffer.from(id + "\n")) ||
    ((await lstat(path)).mode & 0o7777) !== 0o600
  )
    invalid();
  const stagingId = "legacy-" + id;
  const temporary = stagingName(stagingId, "instance.pem");
  const allowed = new Set([".enrollment", "instance-id", temporary]);
  if (linked) {
    // Only the link left between publication and cleanup is recoverable.
    if ((await entry(join(root, temporary)))?.nlink !== 2) invalid();
    allowed.add("instance.pem");
  }
  if ((await readdir(root)).some((name) => !allowed.has(name))) invalid();

  // A relay-only host could have lost its key without leaving any agent
  // files. Treat a Remote MCP override as ambiguous on the installed host.
  if (!linked && root === "/etc/latex-renderer/chatgpt") {
    const dropIns = "/etc/systemd/system/latex-renderer-remote-mcp.service.d";
    const info = await entry(dropIns);
    if (
      info &&
      (!info.isDirectory() ||
        (await readdir(dropIns)).some((name) => name.endsWith(".conf")))
    )
      invalid();
  }

  await removeTemporary(root, stagingId, "instance.pem");
  if (!linked) {
    await sync(path);
    await sync(root);
    await publishKey(root, stagingId);
  }
  const instance = await readInstance(root);
  if (instance?.instanceId !== id) invalid();
  return instance;
}

// Called under the enrollment lock, before cleaning up any staged agent files.
export async function ensureInstance(root: string) {
  if (!(await directory(root))) invalid();
  const journal = join(root, ".instance-id.pending");
  const saved = (await read(journal))?.toString().trim();
  const raw = await read(join(root, "instance-id"), true);
  const key = await entry(join(root, "instance.pem"));
  // A journaled setup always publishes the key first. An ID alone with
  // any journal is ambiguous, even if the journal looks superseded.
  if (raw && !key && saved !== undefined) invalid();
  if (raw && saved === undefined && (!key || key.nlink === 2))
    return resumeLegacy(root, raw, !!key);
  if (
    !key &&
    (await readdir(root)).some(
      (name) =>
        name.startsWith("agent.") ||
        name === "agent-limits.env" ||
        name === "local-secret" ||
        name === "admin-secret",
    )
  )
    invalid();
  const published = raw?.toString().trim();
  // An incomplete record means that nothing had been published yet. Another
  // published ID means that a different setup finished in the meantime.
  const pending =
    saved && validId.test(saved) && (!published || published === saved)
      ? saved
      : undefined;
  if (pending) await recoverInstance(root, pending);
  else if (saved !== undefined) await unlink(journal);
  let instance = await readInstance(root);
  if (!instance) {
    const id = pending ?? newInstanceId();
    if (!pending) {
      const handle = await open(journal, "wx", 0o600);
      try {
        await handle.writeFile(id + "\n");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await sync(root);
    }
    instance = await createInstance(root, id);
  }
  if (await entry(journal)) {
    await unlink(journal);
    await sync(root);
  }
  return instance;
}

async function removeTemporary(root: string, id: string, name: string) {
  const path = join(root, stagingName(id, name));
  const temp = await entry(path);
  if (!temp) return;
  const file = await entry(join(root, name));
  if (
    !temp.isFile() ||
    temp.uid !== process.getuid?.() ||
    temp.mode & 0o077 ||
    (temp.nlink !== 1 &&
      !(temp.nlink === 2 && file?.ino === temp.ino && file.dev === temp.dev))
  )
    invalid();
  await unlink(path);
  await sync(root);
}

// Only a durable setup journal authorizes completing an interrupted pair.
// A published key is never removed, including on rollback.
export async function recoverInstance(root: string, id: string) {
  if (!validId.test(id)) invalid();
  if (!(await directory(root))) return;
  for (const name of ["instance.pem", "instance-id"])
    await removeTemporary(root, id, name);
  if (
    (await entry(join(root, "instance.pem"))) &&
    !(await entry(join(root, "instance-id")))
  )
    await publish(root, "instance-id", id, id + "\n");
  const instance = await readInstance(root);
  if (instance && instance.instanceId !== id) invalid();
}
