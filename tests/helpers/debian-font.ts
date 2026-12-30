import { sha256Hex } from "@latex-renderer/shared";
import type { DebianFontPolicy } from "../../packages/renderer-core/src/font-debian-source.js";
import { deb, reviewAxis, tarRecord } from "./font-archive.js";

export const utc = (ms: number) =>
  new Date(ms).toUTCString().replace(/GMT$/, "UTC");

export function debianFixture(
  now: number,
  architecture: "amd64" | "arm64" = "amd64",
  packageArchitecture: "all" | "amd64" | "arm64" = "all",
  member = "usr/share/fonts/truetype/axis/Axis.ttf",
  original = Buffer.from("opaque font"),
) {
  const bytes = deb(
    Buffer.concat([tarRecord("./" + member, original), Buffer.alloc(1024)]),
  );
  const packageName = "fonts-axis";
  const path = "f/fonts-axis/fonts-axis_1_" + packageArchitecture + ".deb";
  const file = { path: "pool/main/" + path, bytes };
  const record = {
    ...reviewAxis(bytes, member, original, original, "debian-main"),
    path,
    releaseAssetPath: null,
    chargedBytes: 4096,
  };
  const publicKey = Buffer.from("fixture only");
  const policy: DebianFontPolicy = {
    enabled: true,
    suite: "testing",
    codename: "fixture",
    architecture,
    publicKey,
    keySha256: sha256Hex(publicKey),
    primaryFingerprint: "A".repeat(40),
    signerFingerprint: "B".repeat(40),
    trustExpiresAt: now + 86400000,
    minimumReleaseDate: now - 86400000,
    reviews: [{ packageName, architecture: packageArchitecture, record }],
  };
  const stanza = [
    "Package: " + packageName,
    "Version: 1",
    "Architecture: " + packageArchitecture,
    "Section: fonts",
    "Filename: " + file.path,
    "Size: " + String(bytes.length),
    "SHA256: " + sha256Hex(bytes),
    "Description: Example",
    " One reviewed member.",
    "",
    "",
  ].join("\n");
  const indexPath = "main/binary-" + architecture + "/Packages";
  const base = "dists/fixture/";
  const date = now - 60000;
  const until = now + 3600000;
  function metadata(index = Buffer.from(stanza), issued = date) {
    const hash =
      " " + sha256Hex(index) + "  " + String(index.length) + " " + indexPath;
    const release = [
      "Origin: Debian",
      "Label: Debian",
      "Suite: testing",
      "Codename: fixture",
      "Date: " + utc(issued),
      "Valid-Until: " + utc(until),
      "Architectures: amd64 arm64",
      "Components: main contrib non-free",
      "SHA256:",
      hash,
      "",
    ].join("\n");
    return {
      release: { path: base + "Release", bytes: Buffer.from(release) },
      signature: {
        path: base + "Release.gpg",
        bytes: Buffer.from(
          "-----BEGIN PGP SIGNATURE-----\n\nZml4dHVyZQ==\n-----END PGP SIGNATURE-----\n",
        ),
      },
      packages: { path: base + indexPath, bytes: index },
    };
  }
  return { policy, record, file, stanza, metadata, date, until, indexPath };
}
