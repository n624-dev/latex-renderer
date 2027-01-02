import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { encodeServerIcon } from "../../packages/renderer-core/src/server-icon.js";
import { crc32, deflateSync } from "node:zlib";

// Fictional school crest. The private comment must disappear on import.
export function schoolIcon(
  size = 64,
  blue = 255,
  variant: "square" | "wide" | "tall" | "transparent" = "square",
) {
  function chunk(type: string, bytes: Buffer) {
    const body = Buffer.concat([Buffer.from(type), bytes]);
    const length = Buffer.alloc(4),
      crc = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  }
  const head = Buffer.alloc(13);
  const width = variant === "tall" ? 32 : 64;
  const height = variant === "wide" ? 32 : 64;
  // Non-default size overrides only the declared size for malformed fixtures.
  head.writeUInt32BE(variant === "square" ? size : width);
  head.writeUInt32BE(variant === "square" ? size : height, 4);
  head[8] = 8;
  head[9] = 6;
  const stride = width * 4 + 1;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (variant === "transparent") continue;
      const mark = Math.abs(x - 32) + Math.abs(y - 32) < 20;
      pixels.set(
        mark ? [255, 255, 255, 255] : [5, 109, blue, 255],
        y * stride + x * 4 + 1,
      );
    }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("tEXt", Buffer.from("Comment\0private school notes")),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// CI fixtures have neither a Worker account nor a container engine.
export async function readFixtureIcon(encoded: string) {
  const pixels = await new Promise<Buffer>((done, fail) => {
    const child = execFile(
      process.execPath,
      [
        "--permission",
        "--max-old-space-size=32",
        resolve("deploy/scripts/server-icon.mjs"),
      ],
      { env: {}, timeout: 3000, maxBuffer: 110000, encoding: "buffer" },
      (error, data) => (error ? fail(new Error("Rejected PNG")) : done(data)),
    );
    child.stdin?.on("error", () => child.kill());
    child.stdin?.end(Buffer.from(encoded, "base64"));
  });
  return encodeServerIcon(pixels);
}
