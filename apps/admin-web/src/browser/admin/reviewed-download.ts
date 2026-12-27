import type { AdminInput } from "./view.js";

interface Destination {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

type Picker = (options: { suggestedName: string }) => Promise<{
  createWritable(): Promise<Destination>;
}>;

// Bound both the payload and the number of parts, even for tiny network reads.
// Blob construction may temporarily need a second copy.
class DownloadBuffer {
  private readonly parts: Uint8Array<ArrayBuffer>[] = [];
  private used = 0;

  append(bytes: Uint8Array) {
    while (bytes.length) {
      let part = this.parts.at(-1);
      if (!part || this.used === part.length) {
        part = new Uint8Array(64 * 1024);
        this.parts.push(part);
        this.used = 0;
      }
      const count = Math.min(bytes.length, part.length - this.used);
      part.set(bytes.subarray(0, count), this.used);
      this.used += count;
      bytes = bytes.subarray(count);
    }
  }

  blob(type: string) {
    const last = this.parts.pop();
    if (last) this.parts.push(last.subarray(0, this.used));
    return new Blob(this.parts, { type });
  }
}

export async function reviewedDownload(
  suggestedName: string,
  request: () => Promise<unknown>,
  adminMessage: AdminInput["adminMessage"],
  picker = (globalThis as typeof globalThis & { showSaveFilePicker?: Picker })
    .showSaveFilePicker,
  limit = 32 * 1024 * 1024,
): Promise<Blob | undefined> {
  const failed = adminMessage("reviewedSaveFailed");
  let file: Destination | undefined;
  if (typeof picker === "function") {
    // Invoke synchronously while the submit gesture is still active.
    let handle: Awaited<ReturnType<Picker>>;
    try {
      handle = await picker.call(globalThis, { suggestedName });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      throw new Error(failed, { cause: error });
    }
    try {
      file = await handle.createWritable();
    } catch (error) {
      throw new Error(failed, { cause: error });
    }
  }

  try {
    const response = await request();
    if (!(response instanceof Response) || !response.body)
      throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
    const overflow = new Error(adminMessage("reviewedDownloadLimit"));
    const reader = response.body.getReader();
    const buffer = new DownloadBuffer();
    let size = 0;
    try {
      const length = response.headers.get("Content-Length");
      const expected =
        length !== null &&
        /^\d+$/.test(length) &&
        !response.headers.has("Content-Encoding")
          ? Number(length)
          : undefined;
      if (!file && expected !== undefined && expected > limit) throw overflow;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (file) await file.write(chunk.value);
        else {
          if (size > limit) throw overflow;
          buffer.append(chunk.value);
        }
      }
      if (expected !== undefined && size !== expected) throw new Error(failed);
      if (file) await file.close();
      else return buffer.blob(response.headers.get("Content-Type") ?? "");
    } catch (error) {
      void reader.cancel().catch(() => undefined);
      if (error === overflow) throw overflow;
      throw new Error(failed, { cause: error });
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    await file?.abort().catch(() => undefined);
    throw error;
  }
}
