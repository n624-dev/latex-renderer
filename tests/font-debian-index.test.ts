import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  checkDebianPackages,
  findDebianFont,
  debianFontNames,
  debianRelease,
} from "../packages/renderer-core/src/font-debian-index.js";
import { debianFixture } from "./helpers/debian-font.js";
import { identity } from "./helpers/web-font.js";

const { policy, stanza, metadata, record, file, indexPath } = debianFixture(
  Date.UTC(2026, 11, 29, 1),
);
const { release, packages } = metadata();
const approved = new Map([
  [
    "fonts-axis",
    {
      architecture: "all" as const,
      filename: file.path,
      version: record.entry.source.version,
      artifact: record.entry.source.artifact,
    },
  ],
]);
const pin = identity(packages.bytes);
function check(chunks: Iterable<Uint8Array>, index = pin) {
  checkDebianPackages({ chunks }, index, "amd64", approved);
}

it("selects only the signed plain Packages entry alongside DEP-11 and compressed indexes", () => {
  const extra = " " + "a".repeat(64) + "  123 ";
  const text =
    release.bytes.toString() +
    extra +
    "main/dep11/icons-64x64@2.tar.gz\n" +
    extra +
    indexPath +
    ".xz\n";
  expect(debianRelease(Buffer.from(text), policy, indexPath).index).toEqual(
    pin,
  );
  for (const path of [indexPath + ".gz", indexPath + "@2", "../Packages"])
    expect(() =>
      debianRelease(
        Buffer.from(text.replace(indexPath, path)),
        policy,
        indexPath,
      ),
    ).toThrow();
});

it("scans a plain index above 64 MiB with one reusable input buffer", () => {
  const block = Buffer.from(
    stanza
      .replaceAll("fonts-axis", "other-binary")
      .replace(
        "Description:",
        "Provides: " + "virtual-item, ".repeat(5000) + "last\nDescription:",
      ),
  );
  const hash = createHash("sha256");
  let size = 0;
  function* chunks() {
    const scratch = Buffer.alloc(block.length * 2);
    for (let i = 0; i < 500; i++) {
      scratch.set(block);
      scratch.set(block, block.length);
      yield scratch;
    }
    scratch.set(packages.bytes);
    yield scratch.subarray(0, packages.bytes.length);
  }
  for (const chunk of chunks()) {
    size += chunk.length;
    hash.update(chunk);
  }
  expect(size).toBeGreaterThan(64 * 1024 ** 2);
  check(chunks(), { size, sha256: hash.digest("hex") });
});

it("handles split UTF-8 and delimiters and independently enforces the signed hash and size", () => {
  const bytes = Buffer.from(stanza.replace("Example", "Exämple"));
  const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
  check(chunks, identity(bytes));
  const drift = Buffer.from(stanza.replace("Example", "Changed"));
  expect(() => check([drift])).toThrow();
  for (const size of [pin.size - 1, pin.size + 1])
    expect(() => check([packages.bytes], { ...pin, size })).toThrow();
  for (const tail of [
    stanza,
    stanza.replace("Package: fonts-axis", "Package: alias"),
    "truncated",
  ]) {
    const extra = Buffer.from(tail);
    expect(() =>
      check(
        [packages.bytes, extra],
        identity(Buffer.concat([packages.bytes, extra])),
      ),
    ).toThrow();
  }
});

it("stops before reading an oversized index and bounds chunks and incomplete paragraphs", () => {
  let reads = 0;
  function* reader() {
    reads++;
    yield packages.bytes;
  }
  expect(() =>
    check(reader(), { ...pin, size: 256 * 1024 ** 2 + 1 }),
  ).toThrow();
  expect(reads).toBe(0);
  expect(() => check([Buffer.alloc(0), packages.bytes])).toThrow();
  const large = Buffer.from(
    stanza.replaceAll("fonts-axis", "other-binary").repeat(5000) + stanza,
  );
  expect(large.length).toBeGreaterThan(1024 ** 2);
  expect(() => check([large], identity(large))).toThrow();
  const oversized = Buffer.from(
    stanza.replace(
      "Description:",
      "Depends: " + "a".repeat(128 * 1024) + "\nDescription:",
    ),
  );
  expect(() => check([oversized], identity(oversized))).toThrow();
});

it.each(["amd64", "arm64"] as const)(
  "only accepts all or the signed target architecture %s",
  (target) => {
    const read = (arch: string) => {
      const bytes = Buffer.from(
        stanza
          .replace("Architecture: all", "Architecture: " + arch)
          .replace("_all.deb", "_" + arch + ".deb"),
      );
      return findDebianFont(
        { bytes },
        identity(bytes),
        target,
        "fonts-axis",
        () => {},
      );
    };
    expect(read("all").architecture).toBe("all");
    expect(read(target).architecture).toBe(target);
    for (const other of [
      target === "amd64" ? "arm64" : "amd64",
      "i386",
      "any",
      "ALL",
    ])
      expect(() => read(other)).toThrow();
  },
);

it("derives the exact pool path from the signed source, binary, version and architecture", () => {
  const path = "pool/main/l/lmodern/fonts-lmodern_2.0-1_all.deb";
  const fields = stanza
    .replace(
      "Package: fonts-axis",
      "Package: fonts-lmodern\nSource: lmodern (2.0-1)",
    )
    .replace("Version: 1", "Version: 1:2.0-1")
    .replace(file.path, path);
  const read = (input: string) => {
    const bytes = Buffer.from(input);
    return findDebianFont(
      { bytes },
      identity(bytes),
      "amd64",
      "fonts-lmodern",
      () => {},
    );
  };
  expect(read(fields)).toMatchObject({ filename: path, version: "1:2.0-1" });
  const library = fields
    .replace("Source: lmodern (2.0-1)", "Source: libdemo")
    .replace("/l/lmodern/", "/libd/libdemo/");
  expect(read(library).filename).toContain("pool/main/libd/libdemo/");
  for (const changed of [
    fields.replace("/l/lmodern/", "/f/fonts-lmodern/"),
    fields.replace("/l/", "/x/"),
    fields.replace("/l/", "/l/../"),
    fields.replace("/l/", "/l/%2e%2e/"),
    fields.replace("/fonts-lmodern_", "/lmodern_"),
    fields.replace("2.0-1_all", "2.0-2_all"),
    fields.replace("_all.deb", "_amd64.deb"),
    fields.replace("Source: lmodern", "Source: library"),
    fields.replace("Section: fonts", "Section: games"),
    fields + fields.replace("Package: fonts-lmodern", "Package: alias"),
    library.replace("/libd/", "/l/"),
  ])
    expect(() => read(changed)).toThrow();
});

it("publishes only unique font packages after checking the complete local index", () => {
  const other = stanza.replaceAll("fonts-axis", "fonts-extra");
  const read = (value: string) => {
    const bytes = Buffer.from(value);
    return debianFontNames(
      { chunks: [bytes.subarray(0, 20), bytes.subarray(20)] },
      identity(bytes),
      "amd64",
      () => {},
    );
  };
  expect(read(stanza + other)).toEqual(["fonts-axis", "fonts-extra"]);
  expect(
    read(stanza + other.replace("Section: fonts", "Section: utils")),
  ).toEqual(["fonts-axis"]);
  expect(read(stanza + stanza + other)).toEqual(["fonts-extra"]);
  expect(
    read(
      stanza +
        stanza
          .replace("Package: fonts-axis", "Package: alias")
          .replace("Section: fonts", "Section: utils"),
    ),
  ).toEqual([]);
  expect(() => read(stanza + "broken")).toThrow();
  expect(() =>
    debianFontNames(
      { bytes: packages.bytes },
      { ...pin, sha256: "0".repeat(64) },
      "amd64",
      () => {},
    ),
  ).toThrow();
});
