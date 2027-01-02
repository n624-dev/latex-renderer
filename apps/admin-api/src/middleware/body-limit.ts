import type { Hono } from "hono";
import { AppError } from "@latex-renderer/shared";

export function installBodyLimit(app: Hono, maximum: number): void {
  app.use("*", async (c, next) => {
    // Upload handlers bound the stream after authentication. Pairing checks
    // origin first and uses a much smaller limit on the original stream.
    if (
      (c.req.method === "POST" &&
        /^\/app\/api\/v1\/fonts\/transfers\/[a-f0-9-]{36}\/files$/.test(
          c.req.path,
        )) ||
      (c.req.method === "POST" &&
        [
          "/auth/oidc/start",
          "/app/api/v1/fonts",
          "/app/api/v1/fonts/import",
        ].includes(c.req.path)) ||
      (c.req.method === "PUT" &&
        /^\/app\/api\/v1\/projects\/project_[a-f0-9]{32}\/draft\/file\/content$/.test(
          c.req.path,
        ))
    ) {
      await next();
      return;
    }
    if (c.req.raw.body !== null)
      c.req.raw = replayableRequest(
        c.req.raw,
        await readBoundedChunks(c.req.raw, maximum),
      );
    await next();
  });
}

export async function readBoundedChunks(
  request: Request,
  maximum: number,
  upload?: { signal: AbortSignal; buffer: Buffer },
): Promise<Uint8Array[]> {
  if (request.body === null) return [];
  const declared = request.headers.get("Content-Length");
  if (declared !== null && !/^(?:0|[1-9][0-9]{0,9})$/.test(declared))
    throw new AppError(
      "INVALID_CONTENT_LENGTH",
      "Content-Length is invalid",
      400,
    );
  const signal = upload?.signal;
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new AppError(
          "REQUEST_TOO_LARGE",
          "Request body is too large",
          413,
        );
      }
      // A large binary upload may arrive as millions of tiny chunks.
      // Retain only the caller's preallocated, manifest-sized buffer.
      if (upload) upload.buffer.set(value, length - value.byteLength);
      else if (value.byteLength) chunks.push(value);
    }
    if (declared !== null && Number(declared) !== length)
      throw new AppError(
        "CONTENT_LENGTH_MISMATCH",
        "Content-Length does not match the request body",
        400,
      );
    signal?.throwIfAborted();
    return upload ? [upload.buffer.subarray(0, length)] : chunks;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

function replayableRequest(
  request: Request,
  chunks: readonly Uint8Array[],
): Request {
  return new Request(request, {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}
