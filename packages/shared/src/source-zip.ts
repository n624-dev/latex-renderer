import { ZipDeflate, ZipPassThrough } from "fflate/browser";

const zip64 = 0xffffffff;
const encoder = new TextEncoder();
const empty = new Uint8Array();
const sourceTimestamp = Uint8Array.of(0x55, 0x54, 5, 0, 3, 0, 0, 0, 0);
export const sourceZipBlockSize = 64 * 1024;

export function zipPath(path: string): Uint8Array {
  return encoder.encode(path.replaceAll("\\", "/"));
}

/** Use the writer's CRC calculation without compressing the member. */
export function zipChecksum(bytes: Uint8Array): number {
  const stream = new ZipPassThrough("");
  stream.ondata = () => {};
  stream.push(bytes, true);
  return stream.crc >>> 0;
}

export function sourceZipSizeBound(
  files: readonly { path: string; bytes: Uint8Array }[],
): number {
  let size = 98; // End records, including ZIP64.
  for (const { path, bytes } of files) {
    // fflate chooses stored, fixed or dynamic blocks by cost. Twice the input
    // plus 128 bytes allows for fixed codes, block headers and stream ending.
    const compressed = 2 * bytes.byteLength + 128;
    // Both headers contain the UTF-8 name. Allow for timestamp and ZIP64 fields.
    const headers = 30 + 46 + 2 * zipPath(path).length;
    size += compressed + headers + sourceTimestamp.length + 20 + 28;
  }
  return size;
}

export function sortZipFiles<T>(
  files: readonly T[],
  path: (file: T) => string,
) {
  return files
    .map((file) => ({ file, name: zipPath(path(file)) }))
    .sort((a, b) => compareZipPaths(a.name, b.name));
}

export function compareZipPaths(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

// A fixed chunk sequence makes compression independent of how bytes arrive.
class ZipMember {
  readonly chunks: Uint8Array[] = [];
  compressedSize = 0;
  readonly stream: ZipDeflate | ZipPassThrough;
  private block: Uint8Array | undefined;
  private buffered = 0;

  constructor(
    private readonly compress: boolean,
    maximum: number,
    tooLarge: () => Error,
  ) {
    this.stream = compress
      ? new ZipDeflate("", { level: 6 })
      : new ZipPassThrough("");
    this.stream.ondata = (error, chunk) => {
      if (error) throw error;
      this.compressedSize += chunk.length;
      if (this.compressedSize > maximum) throw tooLarge();
      if (chunk.length > 0) this.chunks.push(chunk);
    };
  }

  push(bytes: Uint8Array): void {
    if (!this.compress) {
      this.stream.push(bytes);
      return;
    }
    for (let offset = 0; offset < bytes.length;) {
      // fflate consumes full chunks synchronously. Only stage fragments.
      if (this.buffered === 0 && bytes.length - offset >= sourceZipBlockSize) {
        this.stream.push(bytes.subarray(offset, offset + sourceZipBlockSize));
        offset += sourceZipBlockSize;
        continue;
      }
      const block = (this.block ??= new Uint8Array(sourceZipBlockSize));
      const count = Math.min(
        sourceZipBlockSize - this.buffered,
        bytes.length - offset,
      );
      block.set(bytes.subarray(offset, offset + count), this.buffered);
      this.buffered += count;
      offset += count;
      if (this.buffered === sourceZipBlockSize) {
        this.stream.push(block);
        this.buffered = 0;
      }
    }
  }

  finish(): void {
    const tail = this.block?.subarray(0, this.buffered) ?? empty;
    this.block = undefined;
    this.stream.push(tail, true);
  }
}

/** Writes local records immediately and retains only the central directory. */
export class SourceZipWriter {
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private directorySize = 0;
  private count = 0;

  constructor(
    private readonly maximum: number,
    private readonly tooLarge: () => Error,
    // Append to an inspected classic ZIP without inflating unrelated members.
    previous?: { records: Uint8Array; directory: Uint8Array; entries: number },
  ) {
    if (previous) {
      this.count = previous.entries;
      this.offset = previous.records.length;
      this.directorySize = previous.directory.length;
      this.central.push(previous.directory);
    }
  }

  member(compress = true, reservedBytes = 0): ZipMember {
    return new ZipMember(
      compress,
      this.maximum - this.offset - this.directorySize - reservedBytes,
      this.tooLarge,
    );
  }

  /** Reuse a generated classic ZIP record. Only its local offset can change. */
  addExisting(local: Uint8Array, central: Uint8Array): void {
    const record = new Uint8Array(central);
    new DataView(record.buffer).setUint32(42, this.offset, true);
    this.addRecord(record, local.length);
  }

  add(name: Uint8Array, member: ZipMember): Uint8Array[] {
    member.finish();
    const { size, crc, compression } = member.stream;
    const { compressedSize } = member;
    const largeSizes = size >= zip64 || compressedSize >= zip64;
    const largeOffset = this.offset >= zip64;
    const timestamp = compression === 0 ? empty : sourceTimestamp;
    const localExtra = largeSizes ? zip64Extra([size, compressedSize]) : empty;
    const centralValues = largeSizes ? [size, compressedSize] : [];
    if (largeOffset) centralValues.push(this.offset);
    const centralExtra =
      centralValues.length > 0 ? zip64Extra(centralValues) : empty;
    const local = new Uint8Array(30 + name.length + localExtra.length);
    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, largeSizes || largeOffset ? 45 : 20, true);
    header.setUint16(6, 0x0800, true);
    header.setUint16(8, compression, true);
    header.setUint16(12, compression === 0 ? 0 : 0x0021, true); // 1980-01-01
    header.setUint32(14, crc, true);
    header.setUint32(18, largeSizes ? zip64 : compressedSize, true);
    header.setUint32(22, largeSizes ? zip64 : size, true);
    header.setUint16(26, name.length, true);
    header.setUint16(28, localExtra.length, true);
    local.set(name, 30);
    local.set(localExtra, 30 + name.length);

    const record = new Uint8Array(
      46 + name.length + timestamp.length + centralExtra.length,
    );
    const directory = new DataView(record.buffer);
    directory.setUint32(0, 0x02014b50, true);
    directory.setUint16(4, compression === 0 ? 20 : 0x033f, true); // Unix, ZIP 6.3
    record.set(local.subarray(4, 28), 6);
    directory.setUint16(30, timestamp.length + centralExtra.length, true);
    directory.setUint32(38, compression === 0 ? 0 : 0o600 << 16, true);
    directory.setUint32(42, largeOffset ? zip64 : this.offset, true);
    record.set(name, 46);
    record.set(timestamp, 46 + name.length);
    record.set(centralExtra, 46 + name.length + timestamp.length);
    this.addRecord(record, local.length + compressedSize);
    return [local, ...member.chunks];
  }

  private addRecord(record: Uint8Array, localSize: number): void {
    this.central.push(record);
    this.count++;
    this.directorySize += record.length;
    this.offset += localSize;
    this.checkSize(22);
  }

  finish(): Uint8Array[] {
    const { count } = this;
    const extended =
      count >= 0xffff || this.offset >= zip64 || this.directorySize >= zip64;
    const end = new Uint8Array(extended ? 98 : 22);
    this.checkSize(end.length);
    const view = new DataView(end.buffer);
    const eocd = extended ? 76 : 0;
    if (extended) {
      view.setUint32(0, 0x06064b50, true);
      view.setBigUint64(4, 44n, true);
      view.setUint16(12, 0x033f, true);
      view.setUint16(14, 45, true);
      view.setBigUint64(24, BigInt(count), true);
      view.setBigUint64(32, BigInt(count), true);
      view.setBigUint64(40, BigInt(this.directorySize), true);
      view.setBigUint64(48, BigInt(this.offset), true);
      view.setUint32(56, 0x07064b50, true);
      view.setBigUint64(64, BigInt(this.offset + this.directorySize), true);
      view.setUint32(72, 1, true);
    }
    view.setUint32(eocd, 0x06054b50, true);
    view.setUint16(eocd + 8, Math.min(count, 0xffff), true);
    view.setUint16(eocd + 10, Math.min(count, 0xffff), true);
    view.setUint32(eocd + 12, Math.min(this.directorySize, zip64), true);
    view.setUint32(eocd + 16, Math.min(this.offset, zip64), true);
    return [...this.central, end];
  }

  private checkSize(remaining: number): void {
    if (this.offset + this.directorySize + remaining > this.maximum)
      throw this.tooLarge();
  }
}

function zip64Extra(values: readonly number[]): Uint8Array {
  const extra = new Uint8Array(4 + values.length * 8);
  const view = new DataView(extra.buffer);
  view.setUint16(0, 1, true);
  view.setUint16(2, extra.length - 4, true);
  values.forEach((value, index) =>
    view.setBigUint64(4 + index * 8, BigInt(value), true),
  );
  return extra;
}
