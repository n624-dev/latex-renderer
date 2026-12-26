import { Readable } from "node:stream";
import { sha256Hex } from "@latex-renderer/shared";
import { afterEach, expect, it, vi } from "vitest";
import { SourceTransfers } from "../packages/remote-mcp-core/src/source-transfers.js";

const bytes = Buffer.from("0123456789");

function source(content = bytes) {
  const stream = Readable.from([content.subarray(0, 4), content.subarray(4)], {
    objectMode: false,
  });
  const closed = new Promise<void>((resolve) => stream.once("close", resolve));
  return {
    stream,
    open: vi.fn(() =>
      Promise.resolve({
        stream,
        closed,
        filename: "main.tex",
        size: bytes.length,
        sha256: sha256Hex(bytes),
        mimeType: "application/octet-stream" as const,
        expiresAt: null,
      }),
    ),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("reads one open Source in order and closes it after the last byte", async () => {
  const transfers = new SourceTransfers();
  const { stream, open } = source();
  expect(await transfers.read("a", 0, 0, open)).toEqual({
    size: 10,
    bytes: Buffer.alloc(0),
  });
  expect((await transfers.read("a", 1, 5, open)).bytes.toString()).toBe(
    "12345",
  );
  expect(stream.destroyed).toBe(false);
  expect((await transfers.read("a", 6, 9, open)).bytes.toString()).toBe("6789");
  expect(stream.destroyed).toBe(true);
  expect(open).toHaveBeenCalledOnce();
  await expect(transfers.read("a", 6, 4, open)).rejects.toMatchObject({
    code: "SOURCE_DOWNLOAD_INTERRUPTED",
  });
});

it("rejects late probes after a close or the final byte without opening a new lease", async () => {
  const transfers = new SourceTransfers();
  await transfers.close("early");
  await transfers.read("closed", 0, 0, source().open);
  await transfers.close("closed");
  const finished = source();
  await transfers.read("finished", 0, 0, finished.open);
  await transfers.read("finished", 0, bytes.length, finished.open);
  const next = source();
  for (const key of ["early", "closed", "finished"])
    await expect(transfers.read(key, 0, 0, next.open)).rejects.toMatchObject({
      code: "SOURCE_DOWNLOAD_INTERRUPTED",
    });
  expect(next.open).not.toHaveBeenCalled();
  await transfers.read("fresh", 0, 0, next.open);
  await transfers.close("fresh");
  expect(next.open).toHaveBeenCalledOnce();
});

it("never returns the last bytes of changed or shortened content", async () => {
  for (const content of ["012345678X", "01234"]) {
    const transfers = new SourceTransfers();
    const { stream, open } = source(Buffer.from(content));
    await transfers.read("a", 0, 0, open);
    await expect(transfers.read("a", 0, 10, open)).rejects.toMatchObject({
      code: "SOURCE_DOWNLOAD_INTERRUPTED",
    });
    expect(stream.destroyed).toBe(true);
  }
});

it("does not repeat earlier bytes, and ends an idle or closed transfer", async () => {
  vi.useFakeTimers();
  const transfers = new SourceTransfers(1000);
  const rewound = source(),
    idle = source(),
    closed = source();
  await transfers.read("rewound", 0, 0, rewound.open);
  await transfers.read("rewound", 0, 6, rewound.open);
  await expect(
    transfers.read("rewound", 2, 2, rewound.open),
  ).rejects.toMatchObject({ status: 503 });
  expect(rewound.stream.destroyed).toBe(true);
  await transfers.read("idle", 0, 0, idle.open);
  await transfers.read("closed", 0, 0, closed.open);
  await transfers.close("closed");
  expect(closed.stream.destroyed).toBe(true);
  await vi.advanceTimersByTimeAsync(999);
  await transfers.read("idle", 0, 0, idle.open);
  expect(idle.stream.destroyed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(idle.stream.destroyed).toBe(true);
  await expect(transfers.read("idle", 0, 0, idle.open)).rejects.toMatchObject({
    status: 503,
  });
  expect(idle.open).toHaveBeenCalledOnce();
});
