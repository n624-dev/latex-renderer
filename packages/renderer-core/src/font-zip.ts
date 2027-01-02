import { crc32, inflateRawSync } from "node:zlib";
import { InvalidFont, maxFontBytes } from "./font-structure.js";

function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidFont("Invalid font ZIP");
}

// Permit only the extended timestamp. In particular, no alternate names,
// links, ZIP64 lengths or encryption records can override either header.
function extras(data: Buffer, central: boolean) {
  if (!data.length) return;
  check(
    data.length >= 9 &&
      data.readUInt16LE() === 0x5455 &&
      data.readUInt16LE(2) === data.length - 4,
  );
  const flags = data.readUInt8(4);
  check(
    flags & 1 &&
      flags < 8 &&
      data.length ===
        (central ? 9 : 9 + (flags & 2 ? 4 : 0) + (flags & 4 ? 4 : 0)),
  );
}

export function readFontZip(
  bytes: Buffer,
  typeIssue: typeof import("@latex-renderer/shared/source-path").zipEntryTypeIssue,
  visit: (name: string, data: Buffer) => void,
) {
  const end = bytes.length - 22;
  check(
    end >= 0 &&
      bytes.readUInt32LE(end) === 0x06054b50 &&
      !bytes.readUInt32LE(end + 4) &&
      !bytes.readUInt16LE(end + 20),
  );
  const count = bytes.readUInt16LE(end + 10);
  const directory = bytes.readUInt32LE(end + 16);
  check(
    count &&
      count <= 64 &&
      count === bytes.readUInt16LE(end + 8) &&
      directory + bytes.readUInt32LE(end + 12) === end,
  );

  // Require a complete partition in directory order. No prepended data,
  // unlisted local records, reused bytes or gaps (even for directories).
  let central = directory,
    local = 0,
    remaining = 64 * 1024 ** 2;
  for (let i = 0; i < count; i++) {
    check(
      central + 46 <= end &&
        bytes.readUInt32LE(central) === 0x02014b50 &&
        !bytes.readUInt32LE(central + 32) &&
        bytes.readUInt32LE(central + 42) === local &&
        local + 30 <= directory &&
        bytes.readUInt32LE(local) === 0x04034b50,
    );
    const version = bytes.readUInt16LE(central + 6);
    const flags = bytes.readUInt16LE(central + 8);
    const method = bytes.readUInt16LE(central + 10);
    const crc = bytes.readUInt32LE(central + 16);
    const stored = bytes.readUInt32LE(central + 20);
    const size = bytes.readUInt32LE(central + 24);
    const length = bytes.readUInt16LE(central + 28);
    const attributes = bytes.readUInt32LE(central + 38);
    const nameEnd = central + 46 + length;
    const next = nameEnd + bytes.readUInt16LE(central + 30);
    const localNameEnd = local + 30 + length;
    const start = localNameEnd + bytes.readUInt16LE(local + 28);
    const stop = start + stored;
    check(
      length &&
        length <= 2048 &&
        next <= end &&
        stop <= directory &&
        size <= Math.min(maxFontBytes, remaining, stored * 10000) &&
        (version === 20 || (version === 10 && !method && !(flags & 8))) &&
        (method === 0 ? stored === size : method === 8) &&
        !(flags & ~(method === 8 ? 0x80e : 0x808)),
    );
    const raw = bytes.subarray(central + 46, nameEnd);
    check(flags & 0x800 || !raw.some((b) => b > 127));
    const name = raw.toString("utf8");
    const folder = name.endsWith("/");
    check(
      !name.includes("\uFFFD") &&
        Buffer.from(name).equals(raw) &&
        !typeIssue(flags, attributes, folder) &&
        !(attributes & 0xffc8) &&
        (!(attributes & 16) || folder) &&
        !((attributes >>> 16) & (folder ? 0o7000 : 0o7111)) &&
        (!folder || (!size && !stored && !method)),
    );
    extras(bytes.subarray(nameEnd, next), true);
    extras(bytes.subarray(localNameEnd, start), false);
    check(
      bytes
        .subarray(local + 4, local + 14)
        .equals(bytes.subarray(central + 6, central + 16)) &&
        bytes.readUInt16LE(local + 26) === length &&
        raw.equals(bytes.subarray(local + 30, localNameEnd)),
    );
    const sizes = bytes.subarray(central + 16, central + 28);
    if (flags & 8) {
      check(
        !bytes.subarray(local + 14, local + 26).some(Boolean) &&
          stop + 16 <= directory &&
          bytes.readUInt32LE(stop) === 0x08074b50 &&
          bytes.subarray(stop + 4, stop + 16).equals(sizes),
      );
      local = stop + 16;
    } else {
      check(bytes.subarray(local + 14, local + 26).equals(sizes));
      local = stop;
    }
    central = next;
    let data: Buffer = bytes.subarray(start, stop);
    if (method === 8) {
      check(size > 0);
      try {
        data = inflateRawSync(data, {
          maxOutputLength: size,
          rejectGarbageAfterEnd: true,
        });
      } catch {
        throw new InvalidFont("Invalid compressed ZIP member");
      }
    }
    check(data.length === size && crc32(data) === crc);
    remaining -= data.length;
    visit(name, data);
  }
  check(local === directory && central === end);
}
