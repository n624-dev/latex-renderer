import { expect, it, vi } from "vitest";
import { reviewedDownload } from "../apps/admin-web/src/browser/admin/reviewed-download.js";

const message = (key: string) => key;

function transfer(chunks: number[][], length?: string, interrupt = false) {
  const cancel = vi.fn();
  const pull = vi.fn(
    (controller: ReadableStreamDefaultController<Uint8Array>) => {
      const next = chunks.shift();
      if (next) controller.enqueue(Uint8Array.from(next));
      else if (interrupt) controller.error(new Error("disconnected"));
      else controller.close();
    },
  );
  const body = new ReadableStream<Uint8Array>(
    { pull, cancel },
    { highWaterMark: 0 },
  );
  const headers = new Headers();
  if (length !== undefined) headers.set("Content-Length", length);
  const response = new Response(body, { headers });
  return {
    response,
    request: vi.fn(() => Promise.resolve(response)),
    pull,
    cancel,
    body,
  };
}

function destination() {
  const file = {
    write: vi
      .fn<(bytes: Uint8Array) => Promise<void>>()
      .mockResolvedValue(undefined),
    close: vi.fn(() => Promise.resolve()),
    abort: vi.fn(() => Promise.resolve()),
  };
  const picker = vi.fn(() =>
    Promise.resolve({
      createWritable: () => Promise.resolve(file),
    }),
  );
  return { file, picker };
}

it("opens the picker synchronously and waits for each write before reading more", async () => {
  const { request, pull, body } = transfer([
    [0, 255],
    [1, 2],
  ]);
  const { file, picker } = destination();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  file.write.mockImplementationOnce(() => {
    started();
    return gate;
  });
  const saving = reviewedDownload(
    "job-bundle.zip",
    request,
    message,
    picker,
    1,
  );
  expect(picker).toHaveBeenCalledWith({ suggestedName: "job-bundle.zip" });
  expect(request).not.toHaveBeenCalled();
  await writing;
  expect(pull).toHaveBeenCalledTimes(1);
  expect(file.close).not.toHaveBeenCalled();
  release();
  await expect(saving).resolves.toBeUndefined();
  expect(file.write.mock.calls.map(([bytes]) => [...bytes])).toEqual([
    [0, 255],
    [1, 2],
  ]);
  expect(file.close).toHaveBeenCalledTimes(1);
  expect(file.abort).not.toHaveBeenCalled();
  expect(body.locked).toBe(false);
});

it("does not submit when opening the destination fails", async () => {
  const request = vi.fn<() => Promise<Response>>();
  await expect(
    reviewedDownload("file", request, message, () =>
      Promise.resolve({
        createWritable: () => Promise.reject(new Error("denied")),
      }),
    ),
  ).rejects.toThrow("reviewedSaveFailed");
  expect(request).not.toHaveBeenCalled();
});

it.each(["request", "read", "write", "close", "truncated"])(
  "aborts the destination on %s failure without a second request",
  async (failure) => {
    const { request, cancel } = transfer(
      [[1], [2]],
      failure === "truncated" ? "3" : undefined,
      failure === "read",
    );
    const { file, picker } = destination();
    const error = new Error("denied");
    if (failure === "request") request.mockRejectedValueOnce(error);
    if (failure === "write") file.write.mockRejectedValueOnce(error);
    if (failure === "close") file.close.mockRejectedValueOnce(error);
    await expect(
      reviewedDownload("file", request, message, picker),
    ).rejects.toThrow(failure === "request" ? "denied" : "reviewedSaveFailed");
    expect(file.abort).toHaveBeenCalledTimes(1);
    expect(file.close).toHaveBeenCalledTimes(failure === "close" ? 1 : 0);
    if (failure === "write") expect(cancel).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it.each([undefined, "3"])(
  "saves exact fallback bytes at the limit with length %s",
  async (length) => {
    const { request } = transfer([[0], [1, 255]], length);
    const blob = await reviewedDownload("file", request, message, undefined, 3);
    expect(await blob?.arrayBuffer()).toEqual(Uint8Array.of(0, 1, 255).buffer);
  },
);

it.each([undefined, "1", "invalid", "10"])(
  "stops the fallback immediately on overflow with length %s",
  async (length) => {
    const { request, pull, cancel, body } = transfer(
      [[1], [2, 3], [4]],
      length,
    );
    await expect(
      reviewedDownload("file", request, message, undefined, 2),
    ).rejects.toThrow("reviewedDownloadLimit");
    expect(pull).toHaveBeenCalledTimes(length === "10" ? 0 : 2);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  },
);

it("rejects an oversized decoded Source before reading a compressed response", async () => {
  const { request, pull, cancel, response } = transfer([[1, 2, 3]], "1");
  response.headers.set("Content-Encoding", "gzip");
  response.headers.set("X-Source-Download-Size", "3");
  await expect(
    reviewedDownload("file", request, message, undefined, 2),
  ).rejects.toThrow("reviewedDownloadLimit");
  expect(pull).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("does not offer a partial fallback after a stream error", async () => {
  const { request } = transfer([[1]], undefined, true);
  await expect(reviewedDownload("file", request, message)).rejects.toThrow(
    "reviewedSaveFailed",
  );
});
