import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AppError } from "@latex-renderer/shared";

// A body transfer holds an intake slot. The default deadline matches
// the Source HTTP listener. Other routes can set a shorter deadline.
const bodyProgressIntervalMs = 30_000;
const minBodyProgressBytes = 64 * 1024;
const maxBodyIntervals = 10;

export async function writeUploadBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  path: string,
  options: {
    maxBytes: number;
    claimedSize?: number;
    tooLarge: () => AppError;
    checkWritable?: () => void;
    maxIntervals?: number;
    readOnlyGroup?: boolean;
  },
) {
  const intervalsAllowed = options.maxIntervals ?? maxBodyIntervals;
  let received = 0;
  const digest = createHash("sha256"),
    meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > options.maxBytes) callback(options.tooLarge());
        else {
          digest.update(chunk);
          callback(null, chunk);
        }
      },
    });
  // A small file need not reach the usual rate, only finish in the total time.
  const minProgress = Math.min(
    minBodyProgressBytes,
    Math.ceil((options.claimedSize ?? 1) / intervalsAllowed),
  );
  let checked = 0,
    intervals = 0;
  const progress = setInterval(() => {
    intervals += 1;
    if (received - checked < minProgress || intervals >= intervalsAllowed)
      meter.destroy(
        new AppError(
          "UPLOAD_TIMEOUT",
          "Upload did not finish in time. Retry the upload.",
          408,
          { retryable: true },
        ),
      );
    checked = received;
  }, bodyProgressIntervalMs);
  const check = options.checkWritable;
  const maintenance =
    check &&
    setInterval(() => {
      try {
        check();
      } catch (error) {
        meter.destroy(error as Error);
      }
    }, 1000);
  try {
    await pipeline(
      Readable.fromWeb(
        body as unknown as Parameters<typeof Readable.fromWeb>[0],
      ),
      meter,
      createWriteStream(path, {
        flags: "wx",
        mode: options.readOnlyGroup ? 0o640 : 0o660,
      }),
      { signal },
    );
  } finally {
    clearInterval(progress);
    clearInterval(maintenance);
  }
  return { received, sha256: digest.digest("hex") };
}
