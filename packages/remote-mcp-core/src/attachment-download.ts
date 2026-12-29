import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import {
  attachmentTimeoutMs,
  openAttachment,
  type AttachmentFormat,
} from "@latex-renderer/shared/attachment-download";

export {
  attachmentOriginForVerification,
  attachmentOrigins,
} from "@latex-renderer/shared/attachment-download";

export async function downloadAttachment(
  source: string,
  origins: ReadonlySet<string>,
  destination: string,
  maxBytes: number,
  format: AttachmentFormat = "ZIP",
  signal = AbortSignal.timeout(attachmentTimeoutMs),
  onPendingLookup?: (pending: Promise<unknown>) => void,
  ownUrls?: readonly string[],
): Promise<void> {
  const chunks = await openAttachment(
    source,
    origins,
    maxBytes,
    format,
    signal,
    "direct",
    onPendingLookup,
    ownUrls,
  );
  await pipeline(
    chunks,
    createWriteStream(destination, { flags: "wx", mode: 0o660 }),
    { signal },
  );
}
