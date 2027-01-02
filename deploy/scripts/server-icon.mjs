// Loaded by the restricted Worker reader after isolation checks.
// Accept one non-interlaced 8-bit RGB or RGBA image. Never copy chunks.
import { crc32, inflateSync } from "node:zlib";
import { buffer } from "node:stream/consumers";
import assert from "node:assert/strict";

const signature = Buffer.from("89504e470d0a1a0a", "hex");
const input = await buffer(process.stdin);
assert(input.length <= 45056 && input.subarray(0, 8).equals(signature));
let offset = 8;
function chunk() {
  const size = input.readUInt32BE(offset);
  const end = offset + 8 + size;
  assert(
    end + 4 <= input.length &&
      input.readUInt32BE(end) === crc32(input.subarray(offset + 4, end)),
  );
  const type = input.toString("latin1", offset + 4, offset + 8);
  const bytes = input.subarray(offset + 8, end);
  offset = end + 4;
  return { type, bytes };
}
const header = chunk();
assert(header.type === "IHDR" && header.bytes.length === 13);
const width = header.bytes.readUInt32BE(0);
const color = header.bytes[9];
assert(width >= 16 && width <= 1024 && width === header.bytes.readUInt32BE(4));
assert(
  header.bytes[8] === 8 &&
    (color === 2 || color === 6) &&
    header.bytes.subarray(10).every((v) => v === 0),
);
const channels = color === 2 ? 3 : 4;
const stride = 1 + width * channels;
const parts = [];
let done = false;
for (;;) {
  const { type, bytes } = chunk();
  if (type === "IEND") {
    assert(!bytes.length && offset === input.length);
    break;
  }
  if (type === "IDAT") {
    assert(!done);
    parts.push(bytes);
    continue;
  }
  assert(
    /^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(type) &&
      !["acTL", "fdAT", "fcTL", "tRNS"].includes(type),
  );
  if (parts.length) done = true;
}
const compressed = Buffer.concat(parts);
const { buffer: pixels, engine } = inflateSync(compressed, {
  info: true,
  maxOutputLength: stride * width,
});
assert(
  engine.bytesWritten === compressed.length && pixels.length === stride * width,
);
function paeth(a, b, c) {
  const p = a + b - c,
    x = Math.abs(p - a),
    y = Math.abs(p - b),
    z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}
for (let row = 0; row < pixels.length; row += stride) {
  const filter = pixels[row];
  assert(filter <= 4);
  for (let i = row + 1; i < row + stride; i++) {
    const a = i > row + channels ? pixels[i - channels] : 0,
      b = row ? pixels[i - stride] : 0,
      c = row && i > row + channels ? pixels[i - stride - channels] : 0;
    pixels[i] +=
      filter === 0
        ? 0
        : filter === 1
          ? a
          : filter === 2
            ? b
            : filter === 3
              ? (a + b) >> 1
              : paeth(a, b, c);
  }
}
function rgb(size) {
  const out = Buffer.alloc(size * size * 3);
  // A white tile with a dark edge keeps the outline visible in either theme.
  const edge = Math.round(size / 32),
    inner = size - 4 * edge;
  let at = 0,
    visible = false;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.min(x, y, size - x - 1, size - y - 1);
      const index =
        1 +
        Math.floor(((y - edge * 2 + 0.5) * width) / inner) * stride +
        Math.floor(((x - edge * 2 + 0.5) * width) / inner) * channels;
      for (let k = 0; k < 3; k++) {
        let value = distance < edge ? 0 : 255;
        if (distance >= edge * 2) {
          const alpha = channels === 4 ? pixels[index + 3] : 255;
          value = Math.round(255 + ((pixels[index + k] - 255) * alpha) / 255);
          if (value < 240) visible = true;
        }
        out[at++] = value;
      }
    }
  }
  assert(visible);
  return out;
}
process.stdout.write(Buffer.concat([rgb(32), rgb(180)]));
