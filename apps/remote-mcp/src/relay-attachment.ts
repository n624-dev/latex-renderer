import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import {
  attachmentChunkBytes,
  attachmentReplySchema,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";

export class RelayAttachmentReader {
  constructor(
    private readonly origin: string,
    private readonly secret: string,
    private readonly requestSignal: AbortSignal,
    private readonly relayFetch: typeof fetch,
  ) {}

  readonly read = async (
    handle: string,
    path: string,
    maxBytes: number,
    timeout: AbortSignal,
  ) => {
    const signal = AbortSignal.any([timeout, this.requestSignal]);
    const hash = createHash("sha256");
    const file = await open(path, "wx", 0o660);
    let offset = 0;
    try {
      for (;;) {
        const response = await this.relayFetch(
          new URL("/attachment/read", this.origin),
          {
            method: "POST",
            signal,
            redirect: "error",
            headers: {
              Authorization: `Bearer ${this.secret}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ handle, offset, maxBytes }),
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("Attachment channel unavailable");
        }
        const reply = attachmentReplySchema.parse(
          JSON.parse(
            await readBoundedBody(
              response,
              "application/json",
              attachmentChunkBytes * 2,
            ),
          ) as unknown,
        );
        signal.throwIfAborted();
        if ("error" in reply)
          throw new AppError(
            reply.error,
            "Could not retrieve this attachment",
            409,
          );
        if ("sha256" in reply) {
          if (offset !== reply.size || hash.digest("hex") !== reply.sha256)
            throw new Error("Attachment verification failed");
          return;
        }
        const data = Buffer.from(reply.data, "base64");
        if (
          reply.offset !== offset ||
          data.length > attachmentChunkBytes ||
          offset + data.length > maxBytes ||
          data.toString("base64") !== reply.data
        )
          throw new Error("Invalid attachment chunk");
        await file.writeFile(data);
        hash.update(data);
        offset += data.length;
      }
    } finally {
      await file.close();
    }
  };
}
