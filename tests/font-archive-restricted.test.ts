import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { planFetchedFont } from "@latex-renderer/database/font-handoff";
import {
  absent,
  config,
  image,
  required,
  results,
  worker,
} from "./helpers/restricted-font.js";
import { defined } from "./helpers/assert-defined.js";
import { metadataFont, requiredNames } from "./helpers/fonts.js";
import {
  zipSourceFiles,
  zipStoredFiles,
} from "../packages/shared/src/zip-writer.js";
import { deb, reviewAxis, tarRecord } from "./helpers/font-archive.js";
import { declaration, identity, wrapFixture } from "./helpers/web-font.js";

// Same exclusive disposable daemon and pinned image as the B2/B4 suite.
// Build archives here. Only the restricted entry point opens any of them.
const { inspectFontArchiveIsolated } = worker;
const inspect = async (
  bytes: Buffer,
  supply: Parameters<typeof inspectFontArchiveIsolated>[1] = declaration(
    "Fonts.zip",
    bytes,
  ),
) => {
  const original = identity(bytes);
  try {
    return await inspectFontArchiveIsolated(
      config,
      supply,
      bytes,
      new AbortController().signal,
    );
  } finally {
    await absent();
    expect(identity(bytes)).toEqual(original);
  }
};
const axis = readFileSync("tests/fixtures/managed-fonts/Axis.ttf");
const inside = "fonts/Axis.ttf";
const font = { name: inside, bytes: axis };
const stored = (...names: string[]) =>
  Buffer.from(zipStoredFiles(names.map((name) => ({ name, bytes: axis }))));
const invalid = { code: "INVALID_FONT" };

// Only the later API process receives these opaque inputs. Keep them out
// of the receipts copied to result.json.
function saveHandoff(format: "zip" | "debian", bytes: Buffer) {
  writeFileSync(
    results + "handoff-" + format + ".json",
    JSON.stringify({ image, input: bytes.toString("base64") }),
    { flag: "wx", mode: 0o600 },
  );
}

describe.skipIf(image === undefined)("restricted font ZIP", () => {
  it("unpacks transformed WOFF2 in ZIP with the same original and output as B4", async () => {
    const web = wrapFixture(axis, "woff2", false, "both");
    const name = "fonts/Axis.woff2";
    const zip = Buffer.from(zipStoredFiles([{ name, bytes: web }]));
    const result = await inspect(zip);
    expect(result.artifactBytes).toEqual(zip);
    expect(result.files).toHaveLength(1);
    const file = defined(result.files[0]);
    expect(file.member).toBe(name);
    expect(file.originalBytes).toEqual(web);
    const options: unknown = JSON.parse(defined(file.optionsBytes).toString());
    expect(options).toMatchObject({ transforms: "glyf+loca+hmtx" });
    if (required) {
      saveHandoff("zip", zip);
      writeFileSync(
        results + "zip.json",
        JSON.stringify({
          image,
          member: file.member,
          artifact: identity(result.artifactBytes),
          original: identity(file.originalBytes),
          output: identity(file.bytes),
          options,
        }),
        { flag: "wx" },
      );
    }
  }, 90000);

  it("inspects a mixed batch and keeps the archive, originals, options and all collection faces", async () => {
    const web = wrapFixture(axis, "woff2");
    const pair = readFileSync("tests/fixtures/managed-fonts/Pair.otc");
    const bundle = Buffer.from(
      zipSourceFiles([
        { name: "OFL.txt", bytes: Buffer.from("Licence\n") },
        font,
        { name: "fonts/Web.woff2", bytes: web },
        { name: "fonts/Pair.otc", bytes: pair },
      ]),
    );
    const result = await inspect(bundle);
    expect(result.artifactBytes).toEqual(bundle);
    expect(result.files).toHaveLength(3);
    const collection = result.files.find((file) =>
      file.member.endsWith(".otc"),
    );
    expect(collection?.bytes).toEqual(pair);
    expect(collection?.inspection.filename).toBe("Pair.ttc");
    expect(collection?.inspection.faces).toHaveLength(2);
    const unpacked = result.files.find((file) =>
      file.member.endsWith(".woff2"),
    );
    expect(unpacked?.originalBytes).toEqual(web);
    expect(unpacked?.bytes).toEqual(axis);
    expect(unpacked?.inspection.unpack?.options).toEqual(
      identity(unpacked?.optionsBytes ?? Buffer.alloc(0)),
    );
  }, 90000);

  it("selects exactly the reviewed member before unpacking and repeats the output check", async () => {
    const web = wrapFixture(axis, "woff");
    const name = "release/Actual.woff";
    const zip = Buffer.from(
      zipStoredFiles([
        { name: "Published.woff", bytes: web },
        { name, bytes: web },
      ]),
    );
    const review = reviewAxis(zip, name, web, axis);
    const result = await inspect(zip, review);
    expect(result.files).toMatchObject([
      {
        member: name,
        originalBytes: web,
        bytes: axis,
        inspection: { filename: "Published.ttf" },
        provenance: review,
      },
    ]);
    for (const pin of [
      { ...review, member: name.toUpperCase() },
      { ...review, member: "other.woff" },
      reviewAxis(zip, name, Buffer.alloc(web.length), axis),
      reviewAxis(zip, name, web.subarray(1), axis),
      reviewAxis(zip, name, web, Buffer.alloc(axis.length)),
    ])
      await expect(inspect(zip, pin)).rejects.toMatchObject(invalid);
    const duplicate = Buffer.from(
      zipStoredFiles([
        { name, bytes: web },
        { name, bytes: web },
      ]),
    );
    await expect(
      inspect(duplicate, reviewAxis(duplicate, name, web, axis)),
    ).rejects.toMatchObject(invalid);
  }, 600000);

  it("counts directories, checks all paths and enforces 16 fonts at 64 entries", async () => {
    const dirs = Array.from({ length: 48 }, (_, i) => ({
      name: "d" + String(i) + "/",
      bytes: Buffer.alloc(0),
    }));
    const fonts = Array.from({ length: 16 }, (_, i) => ({
      name: "F" + String(i) + ".ttf",
      bytes: axis,
    }));
    expect(
      (await inspect(Buffer.from(zipStoredFiles([...dirs, ...fonts])))).files,
    ).toHaveLength(16);
    for (const input of [
      Buffer.from(
        zipStoredFiles([
          ...dirs,
          ...fonts,
          { name: "extra/", bytes: Buffer.alloc(0) },
        ]),
      ),
      Buffer.from(zipStoredFiles([...fonts, font])),
      stored(inside, inside),
      stored(inside, "FONTS/b.ttf"),
      stored("e\u0301/A.ttf", "é/B.ttf"),
      stored(inside, inside + "/nested.ttf"),
      stored("../evil.ttf"),
      stored("/abs.ttf"),
      stored("a/".repeat(10) + "b.ttf"),
      stored("file.exe"),
      stored("other.zip"),
      Buffer.from(
        zipStoredFiles([font, { name: "fake.ttf", bytes: stored(inside) }]),
      ),
    ])
      await expect(inspect(input)).rejects.toMatchObject(invalid);
  }, 1200000);

  it("rejects special files, mismatched headers, overlap, truncation, corrupt streams and false expansion sizes", async () => {
    const changed = (
      mutate: (bytes: Buffer, central: number) => void,
      input = stored(inside),
    ) => {
      const bytes = Buffer.from(input);
      mutate(bytes, bytes.readUInt32LE(bytes.length - 6));
      return bytes;
    };
    const compressed = Buffer.from(zipSourceFiles([font]));
    const badFont = Buffer.from(axis);
    badFont.writeUInt16BE(
      2,
      badFont.readUInt32BE(badFont.indexOf("OS/2") + 8) + 8,
    );
    const large = Buffer.alloc(23 * 1024 ** 2);
    axis.copy(large);
    const expanded = Buffer.from(
      zipSourceFiles([
        ...["A.ttf", "B.ttf", "C.ttf"].map((name) => ({ name, bytes: large })),
        font,
      ]),
    );
    await expect(
      inspect(expanded, reviewAxis(expanded, inside, axis)),
    ).rejects.toMatchObject(invalid);
    for (const input of [
      ...[0o120777, 0o010644, 0o100755].map((mode) =>
        changed((b, c) => b.writeUInt32LE(mode * 65536, c + 38)),
      ),
      changed((b, c) => {
        b.writeUInt16LE(1, 6);
        b.writeUInt16LE(1, c + 8);
      }),
      changed((b) => b.write("X", 30)),
      changed((b) => b.writeUInt32LE(1, 22)),
      changed(
        (b, c) => b.writeUInt32LE(0, c + 46 + inside.length + 42),
        stored(inside, "Other.ttf"),
      ),
      changed((b, c) => b.writeUInt16LE(1, c + 34)),
      changed((b, c) => b.writeUInt8(b.readUInt8(c - 4) ^ 1, c - 4)),
      changed(
        (b, c) => b.writeUInt8(b.readUInt8(c - 4) ^ 1, c - 4),
        compressed,
      ),
      changed((b, c) => {
        b.writeUInt32LE(4, 22);
        b.writeUInt32LE(4, c + 24);
      }, expanded),
      stored(inside).subarray(0, -1),
      Buffer.from(
        zipStoredFiles([font, { name: "restricted.ttf", bytes: badFont }]),
      ),
    ])
      await expect(inspect(input)).rejects.toMatchObject(invalid);
  }, 1200000);
});

const path = "usr/share/fonts/truetype/Axis.ttf";
const entry = tarRecord("./" + path, axis);
const end = Buffer.alloc(1024);
const data = Buffer.concat([
  tarRecord("./", Buffer.alloc(0), "5", "0755"),
  entry,
  end,
]);
const official = (bytes: Buffer) =>
  inspect(bytes, reviewAxis(bytes, path, axis, axis, "debian-main"));

const doc = "usr/share/doc/fonts-axis-2.0+demo";
const debianLog = doc + "/changelog.Debian.gz";
const upstreamLog = doc + "/changelog.gz";
const changelog = gzipSync(
  "fonts-axis-2.0+demo (2.0-1) unstable; urgency=medium\n\n  * Initial release.\n",
);

describe.skipIf(image === undefined)("restricted Debian data member", () => {
  it("binds all fetched ZIP and Debian members to their validated archive", async () => {
    const licenseText = "Example License\nTerms";
    const optional = metadataFont([...requiredNames, [13, licenseText]], 0x102);
    for (const [filename, input, member, original] of [
      ["asset.zip", stored(inside), inside, axis],
      ["package.deb", deb(data), path, axis],
      [
        "metadata.zip",
        Buffer.from(zipStoredFiles([{ name: inside, bytes: optional }])),
        inside,
        optional,
      ],
    ] as const) {
      const file = { filename, original: identity(input) };
      try {
        const reply = await worker.inspectFetchedFontIsolated(
          config,
          file,
          input,
          new AbortController().signal,
        );
        const plan = planFetchedFont(file);
        const { files } = plan.verify(input, reply);
        expect(files).toMatchObject([
          { member, originalBytes: original, bytes: original },
        ]);
        if (original === optional)
          expect(defined(files[0]).inspection.faces).toMatchObject([
            {
              version: "",
              fsType: 0x102,
              licenseName: "Example License",
              licenseText,
            },
          ]);
        expect(() => plan.verify(Buffer.alloc(input.length), reply)).toThrow();
        expect(() => plan.verify(input, reply.subarray(32))).toThrow();
      } finally {
        await absent();
      }
    }
  }, 90000);

  it("skips both Debian changelogs before and after the reviewed font", async () => {
    const archive = deb(
      Buffer.concat([
        tarRecord("./", Buffer.alloc(0), "5", "0755"),
        tarRecord("./" + doc + "/", Buffer.alloc(0), "5", "0755"),
        tarRecord(
          "./" + doc + "/copyright",
          Buffer.from("Copyright 2026 Example\n"),
        ),
        tarRecord("./" + debianLog, changelog),
        entry,
        tarRecord("./" + upstreamLog, gzipSync("2.0 - New variable axis\n")),
        end,
      ]),
      "xz",
    );
    const result = await official(archive);
    expect(result.artifactBytes).toEqual(archive);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({
      member: path,
      bytes: axis,
      originalBytes: axis,
    });
    await expect(
      inspect(
        archive,
        reviewAxis(archive, debianLog, changelog, changelog, "debian-main"),
      ),
    ).rejects.toMatchObject(invalid);
  }, 180000);

  it("keeps changelogs opaque and still checks their enclosing records", async () => {
    const opaque = Buffer.from(changelog);
    opaque[10] = 7; // Reserved DEFLATE block type. Opening it would fail.
    const log = tarRecord("./" + debianLog, opaque);
    const withRecords = (...records: Buffer[]) =>
      deb(Buffer.concat([entry, ...records, end]));
    expect((await official(withRecords(log))).files).toHaveLength(1);

    const damaged = Buffer.from(log);
    damaged.write("0600", 103); // Otherwise safe mode with stale TAR checksum.
    const dirs = Array.from({ length: 255 }, (_, i) =>
      tarRecord("./d" + String(i) + "/", Buffer.alloc(0), "5", "0755"),
    );
    for (const archive of [
      withRecords(log, log),
      withRecords(damaged),
      withRecords(...dirs, log),
      ...["1", "2"].map((type) =>
        withRecords(
          tarRecord(
            "./" + debianLog,
            Buffer.alloc(0),
            type,
            "0644",
            "./" + path,
          ),
        ),
      ),
      withRecords(tarRecord("./" + upstreamLog, changelog, "0", "0755")),
    ])
      await expect(official(archive)).rejects.toMatchObject(invalid);
  }, 630000);

  it("refuses other locations, package spellings, filenames, oversized and implausible gzip metadata", async () => {
    const flagged = Buffer.from(changelog);
    flagged[3] = 8;
    for (const extra of [
      ...[
        "usr/share/fonts/fonts-axis/changelog.gz",
        "usr/share/doc/changelog.gz",
        "usr/share/doc/-axis/changelog.gz",
        "usr/share/doc/a/changelog.gz",
        "usr/share/doc/Fonts_Axis/changelog.gz",
        doc + "/extra/changelog.gz",
        doc + "/../changelog.gz",
        doc + "/changelog.debian.gz",
        doc + "/README.gz",
      ].map((name) => tarRecord("./" + name, changelog)),
      ...[
        gzipSync(Buffer.alloc(256 * 1024), { level: 0 }),
        changelog.subarray(0, 10),
        flagged,
        Buffer.from("This is plain text, not gzip.\n"),
      ].map((bytes) => tarRecord("./" + debianLog, bytes)),
    ])
      await expect(
        official(deb(Buffer.concat([entry, extra, end]))),
      ).rejects.toMatchObject(invalid);
  }, 1200000);

  it("refuses both changelogs in manual and reviewed ZIPs", async () => {
    for (const name of [debianLog, upstreamLog]) {
      const zip = Buffer.from(
        zipStoredFiles([font, { name, bytes: changelog }]),
      );
      await expect(inspect(zip)).rejects.toMatchObject(invalid);
      await expect(
        inspect(zip, reviewAxis(zip, inside, axis)),
      ).rejects.toMatchObject(invalid);
    }
  }, 360000);

  it("accepts a reviewed regular file, ignoring the opaque control archive with an executable postinst", async () => {
    for (const compression of ["", "gz", "xz"]) {
      const archive = deb(data, compression);
      const result = await official(archive);
      expect(result.artifactBytes).toEqual(archive);
      expect(result.files).toMatchObject([
        {
          member: path,
          bytes: axis,
          originalBytes: axis,
          inspection: { filename: "Published.ttf", unpack: null },
        },
      ]);
      if (required && compression === "xz") {
        const file = defined(result.files[0]);
        if (!("frame" in file) || !Buffer.isBuffer(file.frame))
          throw new Error("Missing reviewed Debian inspection frame");
        saveHandoff("debian", archive);
        writeFileSync(
          results + "debian.json",
          JSON.stringify({
            image,
            member: file.member,
            artifact: identity(result.artifactBytes),
            original: identity(file.originalBytes),
            output: identity(file.bytes),
            frameSha256: identity(file.frame).sha256,
          }),
          { flag: "wx" },
        );
      }
    }
  }, 270000);

  it("rejects raw TAR, cross-format inputs, ambiguous records, extensions, links and trailing data", async () => {
    const archive = deb(data);
    const broken = Buffer.from(entry);
    broken.write("X", 4);
    await expect(inspect(archive)).rejects.toMatchObject(invalid);
    const oversized = Buffer.alloc(64 * 1024 ** 2 + 512);
    data.copy(oversized);
    const wrongLength = Buffer.from(archive);
    wrongLength.write("9999999999", 8 + 48);
    const brokenXz = deb(data, "xz");
    brokenXz[brokenXz.length - 1] = 0;
    await expect(
      inspect(
        archive,
        reviewAxis(
          archive,
          "usr/share/fonts/Axis.ttf",
          axis,
          axis,
          "debian-main",
        ),
      ),
    ).rejects.toMatchObject(invalid);
    for (const input of [
      brokenXz,
      deb(oversized),
      wrongLength,
      data,
      stored(inside),
      archive.subarray(0, -2),
      Buffer.concat([archive, archive]),
      deb(data, "zst"),
      deb(Buffer.concat([broken, end])),
      deb(entry),
      deb(Buffer.concat([data, entry, end])),
      ...[
        entry,
        tarRecord("./" + path.toUpperCase(), axis),
        tarRecord(path, axis),
        tarRecord("./../Axis.ttf", axis),
        tarRecord("./script", Buffer.from("echo"), "0", "0755"),
        ...["1", "2", "3", "x", "L", "S"].map((type) =>
          tarRecord("./extra", Buffer.alloc(0), type),
        ),
      ].map((extra) => deb(Buffer.concat([entry, extra, end]))),
    ])
      await expect(official(input)).rejects.toMatchObject(invalid);
  }, 1800000);
});
