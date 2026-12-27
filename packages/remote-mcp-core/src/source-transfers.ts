import { watchRequest } from "@latex-renderer/database";
import { createHash, type Hash } from "node:crypto";
import type { openSourceDownload } from "@latex-renderer/renderer-core";
import { AppError } from "@latex-renderer/shared";

type OpenSource = Pick<
  Awaited<ReturnType<typeof openSourceDownload>>,
  "stream" | "closed" | "size" | "sha256"
>;

interface Transfer {
  controller: AbortController;
  unwatch: () => void;
  opened: Promise<OpenSource & { chunks: AsyncIterator<Buffer> }>;
  idle: NodeJS.Timeout;
  busy: boolean;
  position: number;
  buffered: Buffer;
  hash: Hash;
}

/**
 * Keeps one verified Source or Job archive open while a gateway reads it in chunks. Each
 * transfer therefore holds one lease and one deadline, like a direct download.
 */
export class SourceTransfers {
  readonly #active = new Map<string, Transfer>();
  readonly #recentlyClosed = new Set<string>();

  constructor(private readonly idleMs = 2 * 60_000) {}

  async read(
    key: string,
    offset: number,
    limit: number,
    open: (signal: AbortSignal) => Promise<OpenSource>,
  ): Promise<{ size: number; bytes: Buffer }> {
    let transfer = this.#active.get(key);
    if (!transfer) {
      // Chunks never resume a transfer that has ended or expired.
      if (offset !== 0 || limit !== 0 || this.#recentlyClosed.has(key))
        throw interrupted();
      transfer = this.#start(key, open);
    }
    if (transfer.busy) throw interrupted();
    transfer.busy = true;
    // Only a read that asks for bytes keeps the transfer open.
    if (limit > 0) transfer.idle.refresh();
    try {
      const { size, sha256, chunks } = await transfer.opened;
      if (transfer.controller.signal.aborted) throw interrupted();
      if (offset > size)
        throw new AppError(
          "INVALID_ARTIFACT_RANGE",
          "Artifact range is invalid",
          416,
        );
      if (offset < transfer.position) throw interrupted();
      const length = Math.min(limit, size - offset);
      const parts: Buffer[] = [];
      const end = offset + length;
      while (length > 0 && transfer.position < end) {
        if (transfer.buffered.length === 0) {
          const next = await chunks.next();
          if (next.done || this.#active.get(key) !== transfer)
            throw interrupted();
          transfer.buffered = next.value;
          transfer.hash.update(next.value);
          continue;
        }
        const wanted =
          (transfer.position < offset ? offset : end) - transfer.position;
        const part = transfer.buffered.subarray(0, wanted);
        if (transfer.position >= offset) parts.push(part);
        transfer.position += part.length;
        transfer.buffered = transfer.buffered.subarray(part.length);
      }
      if (length > 0 && end === size) {
        if (transfer.hash.digest("hex") !== sha256) throw interrupted();
        await this.close(key);
      }
      return { size, bytes: Buffer.concat(parts) };
    } catch (error) {
      if (this.#active.get(key) === transfer) await this.close(key);
      throw error;
    } finally {
      transfer.busy = false;
    }
  }

  async close(key: string): Promise<void> {
    // A relay close can overtake its initial probe. Each new download uses
    // a fresh ID, so only retain a bounded window of ended transfers.
    this.#recentlyClosed.add(key);
    if (this.#recentlyClosed.size > 1024) {
      const oldest = this.#recentlyClosed.values().next().value;
      if (oldest !== undefined) this.#recentlyClosed.delete(oldest);
    }
    const transfer = this.#active.get(key);
    if (!transfer) return;
    this.#active.delete(key);
    transfer.unwatch();
    clearTimeout(transfer.idle);
    transfer.controller.abort();
    const source = await transfer.opened.catch(() => undefined);
    source?.stream.destroy();
    await source?.closed;
  }

  #start(
    key: string,
    open: (signal: AbortSignal) => Promise<OpenSource>,
  ): Transfer {
    const controller = new AbortController();
    const transfer: Transfer = {
      controller,
      unwatch: watchRequest(() => {
        void this.close(key);
      }),
      opened: open(controller.signal).then((source) => {
        // Between chunks no reader is attached to report a lost lease.
        source.stream.on("error", () => undefined);
        return {
          ...source,
          chunks: source.stream[
            Symbol.asyncIterator
          ]() as AsyncIterator<Buffer>,
        };
      }),
      idle: setTimeout(() => {
        if (transfer.busy) transfer.idle.refresh();
        else void this.close(key);
      }, this.idleMs).unref(),
      busy: false,
      position: 0,
      buffered: Buffer.alloc(0),
      hash: createHash("sha256"),
    };
    this.#active.set(key, transfer);
    return transfer;
  }
}

function interrupted(): AppError {
  return new AppError(
    "SOURCE_DOWNLOAD_INTERRUPTED",
    "Source download was interrupted. Start it again.",
    503,
  );
}
