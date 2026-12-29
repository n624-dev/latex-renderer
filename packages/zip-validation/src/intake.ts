import { spawn } from "node:child_process";
import { constants, type BigIntStatsFs } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { AppError } from "@latex-renderer/shared";
import type { ZipLimits } from "./index.js";

const maxConcurrent = 3;
export const intakeSlots = Array.from({ length: maxConcurrent }, (_, i) =>
  String(i),
);
const maxConcurrentPerUser = 2;
const maxAdmissionChecks = 2 * maxConcurrent;
const maxTemporaryBytes = 512n * 1024n ** 2n;
const maxTemporaryInodes = 32_768n;
const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const retryAfterSeconds = 2;
const exclusiveRetryMs = 10_000;
const maxExclusiveWaitMs = 5 * 60_000;
let admissionChecks = 0;

interface Footprint {
  bytes: number;
  inodes: number;
}

interface IntakeFootprint extends Footprint {
  destination?: Footprint & { directory: string };
  // Identifies the same operation across client retries. Without it, a large
  // request cannot keep a turn and has to find enough free capacity.
  requestKey?: string;
}

interface Allocation extends Footprint {
  device: string;
  blockSize: number;
}

interface IntakeOwner {
  userId: string;
  requestKey?: string;
}

interface Reservation extends Footprint, IntakeOwner {
  destination?: Allocation;
}

interface ExclusiveTurn extends IntakeOwner {
  expiresAt: number;
  deadline: number;
}

interface Volume {
  device: string;
  stats: BigIntStatsFs;
}

export function zipExtractionFootprint(limits: ZipLimits): Footprint {
  return {
    bytes: limits.maxExtractedBytes,
    // Every file may create a distinct chain of parents. Directory-only ZIP
    // entries do not create paths in validateAndExtract.
    inodes: 1 + Math.min(limits.maxEntries, limits.maxFiles) * limits.maxDepth,
  };
}

export function zipIntakeFootprint(
  limits: ZipLimits,
  archiveBytes: number,
): Footprint {
  const tree = zipExtractionFootprint(limits);
  return { bytes: tree.bytes + archiveBytes, inodes: tree.inodes + 1 };
}

function busy(): AppError {
  return new AppError(
    "ZIP_INTAKE_BUSY",
    "Source intake capacity is in use. Retry shortly.",
    503,
    { retryable: true, retryAfterSeconds },
  );
}

// The filesystem slots cover all processes sharing one store. Also cap
// operations that need a random-access buffer across stores in this process.
const buffered = new Set<IntakeOwner>();

export async function withBufferedIntake<T>(
  storageRoot: string,
  userId: string,
  footprint: IntakeFootprint,
  operation: (workspace: string) => Promise<T>,
): Promise<T> {
  if (
    buffered.size >= maxConcurrent ||
    [...buffered].filter((entry) => entry.userId === userId).length >=
      maxConcurrentPerUser
  )
    throw busy();
  const owner = { userId };
  buffered.add(owner);
  try {
    return await withZipIntake(storageRoot, userId, footprint, operation);
  } finally {
    buffered.delete(owner);
  }
}

export async function withZipIntake<T>(
  storageRoot: string,
  userId: string,
  footprint: IntakeFootprint,
  operation: (workspace: string) => Promise<T>,
): Promise<T> {
  if (admissionChecks >= maxAdmissionChecks) throw busy();
  admissionChecks += 1;
  let slot: Slot;
  try {
    const reserved = await scanSlots(storageRoot, {
      ...footprint,
      userId,
      inodes: footprint.inodes + 1, // The workspace directory itself.
    });
    if (reserved === undefined) throw busy();
    slot = reserved;
  } finally {
    admissionChecks -= 1;
  }
  try {
    await mkdir(slot.workspace, { mode: 0o770 });
    return await operation(slot.workspace);
  } finally {
    try {
      await rm(slot.workspace, { recursive: true, force: true });
    } catch (error) {
      // The next scan retries removal after it acquires this slot.
      console.error(
        JSON.stringify({
          event: "zip_intake.cleanup_failed",
          code: (error as NodeJS.ErrnoException).code ?? "UNKNOWN",
        }),
      );
    } finally {
      await slot.handle.close();
    }
  }
}

export async function reclaimZipIntake(storageRoot: string): Promise<void> {
  await scanSlots(storageRoot);
}

interface Slot {
  handle: FileHandle;
  workspace: string;
  record: string;
}

async function scanSlots(
  storageRoot: string,
  requested?: IntakeFootprint & IntakeOwner,
): Promise<Slot | undefined> {
  const root = join(storageRoot, ".zip-intake");
  if (requested) await mkdir(root, { recursive: true, mode: 0o770 });
  const coordinator = await open(root, directoryFlags).catch(
    (error: unknown) => {
      if (!requested && (error as NodeJS.ErrnoException).code === "ENOENT")
        return undefined;
      throw error;
    },
  );
  if (coordinator === undefined) return;
  let available: Slot | undefined;
  try {
    if (
      !(await lock(
        coordinator,
        requested ? ["--timeout", "2"] : ["--nonblock"],
      ))
    )
      return;
    const active: Reservation[] = [];
    for (let index = 0; index < maxConcurrent; index += 1) {
      const directory = join(root, String(index));
      await mkdir(directory, { recursive: true, mode: 0o770 });
      const handle = await open(directory, directoryFlags),
        workspace = join(directory, "work"),
        record = join(directory, "reservation.json");
      try {
        if (await lock(handle, ["--nonblock"])) {
          await rm(workspace, { recursive: true, force: true });
          await rm(record, { force: true });
          if (requested && available === undefined)
            available = { handle, workspace, record };
        } else if (requested) {
          active.push(
            JSON.parse(await readFile(record, "utf8")) as Reservation,
          );
        }
      } finally {
        if (available?.handle !== handle) await handle.close();
      }
    }
    const turnPath = join(root, "exclusive.json");
    await rm(`${turnPath}.tmp`, { force: true });
    const turn = await readTurn(turnPath);
    if (!requested) return;
    if (
      turn &&
      (requested.requestKey === undefined ||
        turn.userId !== requested.userId ||
        turn.requestKey !== requested.requestKey)
    )
      return;
    const { destination, ...workspace } = requested;
    const rootVolume = await volumeAt(root);
    const target =
      destination && (await destinationVolume(destination.directory));
    const reservation: Reservation = {
      ...workspace,
      ...(destination &&
        target && {
          destination: {
            bytes: destination.bytes,
            inodes: destination.inodes + target.missingDirectories,
            device: target.volume.device,
            blockSize: Number(target.volume.stats.bsize),
          },
        }),
    };
    const own = reservationCost(reservation, rootVolume.stats.bsize);
    const exclusive =
      own.bytes > maxTemporaryBytes || own.inodes > maxTemporaryInodes;
    const volumes =
      target && target.volume.device !== rootVolume.device
        ? [rootVolume, target.volume]
        : [rootVolume];
    if (exclusive && active.length > 0) {
      if (requested.requestKey === undefined) return;
      if (
        !volumes.every((volume) =>
          fitsVolume(volume, rootVolume.device, [reservation], active),
        )
      ) {
        if (turn) await rm(turnPath, { force: true });
        return;
      }
      // Keep one turn across processes. A client must retry to keep its place,
      // and an abandoned turn expires without a background waiter.
      await saveTurn(turnPath, reservation, turn);
      return;
    }
    if (!available) return;
    if (
      active.filter(({ userId }) => userId === requested.userId).length >=
      maxConcurrentPerUser
    )
      return;
    const all = [reservation, ...active];
    if (
      (!exclusive && !fitsBudget(all, rootVolume.stats.bsize)) ||
      !volumes.every((volume) => fitsVolume(volume, rootVolume.device, all))
    ) {
      if (turn) await rm(turnPath, { force: true });
      return;
    }
    await writeFile(available.record, JSON.stringify(reservation), {
      mode: 0o660,
    });
    if (turn) await rm(turnPath, { force: true });
    const reserved = available;
    available = undefined;
    return reserved;
  } finally {
    try {
      await available?.handle.close();
    } finally {
      await coordinator.close();
    }
  }
}

async function readTurn(path: string): Promise<ExclusiveTurn | undefined> {
  const record = await readFile(path, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (record === undefined) return;
  const turn = JSON.parse(record) as ExclusiveTurn;
  if (turn.expiresAt > Date.now()) return turn;
  await rm(path, { force: true });
}

async function saveTurn(
  path: string,
  { userId, requestKey }: IntakeOwner,
  previous?: ExclusiveTurn,
): Promise<void> {
  const now = Date.now();
  const deadline = previous?.deadline ?? now + maxExclusiveWaitMs;
  const next = {
    userId,
    requestKey,
    deadline,
    expiresAt: Math.min(deadline, now + exclusiveRetryMs),
  };
  const temporary = `${path}.tmp`;
  await writeFile(temporary, JSON.stringify(next), { mode: 0o660 });
  await rename(temporary, path);
}

async function volumeAt(path: string): Promise<Volume> {
  const device = (await stat(path, { bigint: true })).dev.toString();
  return { device, stats: await statfs(path, { bigint: true }) };
}

async function destinationVolume(directory: string) {
  let path = resolve(directory);
  let missingDirectories = 0;
  for (;;) {
    try {
      return { volume: await volumeAt(path), missingDirectories };
    } catch (error) {
      const parent = dirname(path);
      if (parent === path || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
      path = parent;
      missingDirectories += 1;
    }
  }
}

function blockCharge(footprint: Footprint, blockSize: bigint): bigint {
  // Allow space for per-path block rounding and filesystem metadata.
  return BigInt(footprint.bytes) + 2n * blockSize * BigInt(footprint.inodes);
}

function reservationCost(reservation: Reservation, rootBlockSize: bigint) {
  const destination = reservation.destination;
  return {
    bytes:
      blockCharge(reservation, rootBlockSize) +
      (destination
        ? blockCharge(destination, BigInt(destination.blockSize))
        : 0n),
    inodes: BigInt(reservation.inodes) + BigInt(destination?.inodes ?? 0),
  };
}

function fitsBudget(
  reservations: readonly Reservation[],
  rootBlockSize: bigint,
) {
  let bytes = 0n,
    inodes = 0n;
  for (const reservation of reservations) {
    const cost = reservationCost(reservation, rootBlockSize);
    bytes += cost.bytes;
    inodes += cost.inodes;
  }
  return bytes <= maxTemporaryBytes && inodes <= maxTemporaryInodes;
}

function volumeCost(
  { device, stats }: Volume,
  rootDevice: string,
  reservations: readonly Reservation[],
) {
  let bytes = 0n,
    inodes = 0n;
  for (const reservation of reservations) {
    if (device === rootDevice) {
      bytes += blockCharge(reservation, stats.bsize);
      inodes += BigInt(reservation.inodes);
    }
    if (reservation.destination?.device === device) {
      bytes += blockCharge(reservation.destination, stats.bsize);
      inodes += BigInt(reservation.destination.inodes);
    }
  }
  return { bytes, inodes };
}

function fitsVolume(
  volume: Volume,
  rootDevice: string,
  reservations: readonly Reservation[],
  draining: readonly Reservation[] = [],
): boolean {
  const { stats } = volume;
  const { bytes, inodes } = volumeCost(volume, rootDevice, reservations);
  // Active work can release up to its workspace before an exclusive turn.
  // Its destination normally stays on disk as a published archive.
  const reclaimed = volumeCost(
    volume,
    rootDevice,
    draining.map(({ userId, bytes, inodes }) => ({ userId, bytes, inodes })),
  );
  // A zero inode total means the filesystem has no reported inode pool.
  return (
    bytes <= stats.blocks * stats.bsize &&
    bytes <= stats.bavail * stats.bsize + reclaimed.bytes &&
    (stats.files === 0n ||
      (inodes <= stats.files && inodes <= stats.ffree + reclaimed.inodes))
  );
}

function lock(handle: FileHandle, wait: string[]): Promise<boolean> {
  return new Promise((resolve, reject) => {
    // The inherited descriptor keeps the lock in this process after flock exits.
    // A process exit releases the slot even if workspace cleanup was interrupted.
    const child = spawn(
      "/usr/bin/flock",
      ["--conflict-exit-code", "75", ...wait, "3"],
      { stdio: ["ignore", "ignore", "ignore", handle.fd] },
    );
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(true);
      else if (code === 75) resolve(false);
      else reject(new Error("Could not lock source intake storage"));
    });
  });
}
