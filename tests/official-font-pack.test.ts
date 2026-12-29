import { createPublicKey } from "node:crypto";
import { expect, it, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import {
  maxOfficialFontManifestBytes,
  officialFontPackManifestBytes,
  type OfficialFontPackManifest,
  type OfficialFontPackRef,
} from "../packages/contracts/src/font-supply.js";
import { packHeader, unpack } from "../packages/renderer-core/src/font-pack.js";
import {
  assembleOfficialFontPack,
  verifyOfficialFontPack,
} from "../packages/renderer-core/src/official-font-pack.js";
import {
  created,
  runtime,
  pack,
  describeBlob,
  original,
  file,
  reviewed,
  inputs,
  assembled,
  decoded,
  contents,
  fixtureKey,
  signed,
  verifyFixture,
  release,
  good,
} from "./fixtures/official-font-pack.js";

function check(
  candidate = good,
  blobs = contents,
  verifyProof = verifyFixture,
  runtimeDigest = runtime,
) {
  return verifyOfficialFontPack(
    [candidate.pin],
    runtimeDigest,
    new Map([[candidate.pin.subject.id, candidate.detached]]),
    blobs,
    verifyProof,
  );
}

it("assembles a repeatable subject and SPDX inventory, checking exactly the detached bytes", async () => {
  const { pack: identity, ...rest } = reviewed;
  expect(
    assembleOfficialFontPack({ ...rest, pack: identity }, created, inputs),
  ).toStrictEqual(assembled);
  expect(assembled.manifest).toEqual(officialFontPackManifestBytes(decoded));
  expect(assembled.subject).toEqual(good.pin.subject);
  expect(decoded.inventory).toEqual(describeBlob(assembled.inventory));
  expect(JSON.parse(assembled.inventory.toString())).toMatchObject({
    spdxVersion: "SPDX-2.3",
    creationInfo: { created, creators: ["Tool: builder-2"] },
  });
  for (const hash of inputs.keys())
    expect(assembled.inventory.toString()).toContain(`./blobs/sha256/${hash}`);
  expect(assembled.inventory.toString()).not.toContain(
    file.source.artifact.sha256,
  );
  const verifier = vi.fn(verifyFixture);
  expect(await check(good, contents, verifier)).toEqual([
    {
      manifest: decoded,
      attestation: { subject: good.pin.subject, bundle: good.pin.bundle },
    },
  ]);
  expect(verifier).toHaveBeenCalledExactlyOnceWith(
    Buffer.from(assembled.manifest),
    good.detached.provenance,
  );
});

it("rejects declarations and unclear redistribution at assembly and after signing", async () => {
  const { license } = file;
  for (const changed of [
    { ...license, basis: "declaration" as const },
    ...(["unknown", "deny"] as const).map((redistributeInPack) => ({
      ...license,
      rights: { ...license.rights, redistributeInPack },
    })),
  ]) {
    const files = [{ ...file, license: changed }];
    expect(() =>
      assembleOfficialFontPack({ ...reviewed, files }, created, inputs),
    ).toThrow();
    await expect(
      check(release(Buffer.from(JSON.stringify({ ...decoded, files })))),
    ).rejects.toThrow();
  }
});

it("rejects incomplete, oversized or inconsistent reviewed inputs", () => {
  for (const changes of [
    { files: Array.from({ length: 33 }, () => file) },
    { runtimeDigests: [runtime, runtime] },
    { files: [file, { ...file, filename: "B.ttf" }] },
    { tools: [...reviewed.tools, ...reviewed.tools] },
    {
      files: [
        {
          ...file,
          source: { ...file.source, artifact: { ...file.original, size: 1 } },
        },
      ],
    },
  ])
    expect(() =>
      assembleOfficialFontPack({ ...reviewed, ...changes }, created, inputs),
    ).toThrow();
  expect(() =>
    assembleOfficialFontPack(reviewed, created, new Map()),
  ).toThrow();
  expect(() =>
    assembleOfficialFontPack(reviewed, "2026-02-30T00:00:00Z", inputs),
  ).toThrow();
  const huge = { sha256: "c".repeat(64), size: 32 * 1024 ** 2 };
  const files = [
    {
      ...file,
      original: huge,
      license: {
        ...file.license,
        evidence: { ...huge, sha256: "d".repeat(64) },
      },
    },
  ];
  expect(() =>
    assembleOfficialFontPack({ ...reviewed, files }, created, inputs),
  ).toThrow(/Oversized/);
});

it("rejects even authenticated noncanonical, malformed or extended manifests", async () => {
  const wire = Buffer.from(assembled.manifest).toString();
  const { pack: identity, ...rest } = decoded;
  for (const bytes of [
    Buffer.from(wire + "\n"),
    Buffer.from("\ufeff" + wire),
    Buffer.from(
      wire.replace('{"format"', '{"format":"official-font-pack-v1","format"'),
    ),
    Buffer.from(wire.replace("©", "\\u00a9")),
    Buffer.from(JSON.stringify({ ...rest, pack: identity })),
    Buffer.from(JSON.stringify({ ...decoded, publicKey: "untrusted" })),
    Buffer.from(
      JSON.stringify({
        ...decoded,
        files: Array.from({ length: 10000 }, () => 0),
      }),
    ),
    Buffer.from([0xff]),
    Buffer.from("{"),
    Buffer.alloc(maxOfficialFontManifestBytes + 1),
  ])
    await expect(check(release(bytes))).rejects.toThrow();
});

it("requires independently pinned pack identity, digest, commit and compatible Runtime", async () => {
  const wrong = "d".repeat(40);
  await expect(
    check(good, contents, verifyFixture, "sha256:" + "e".repeat(64)),
  ).rejects.toThrow();
  for (const candidate of [
    release(assembled.manifest, {}, { ...pack, id: "other" }),
    release(assembled.manifest, {}, { ...pack, version: "1.0.1" }),
    release(officialFontPackManifestBytes({ ...decoded, sourceCommit: wrong })),
    { ...good, pin: { ...good.pin, sourceCommit: wrong } },
    {
      ...good,
      pin: {
        ...good.pin,
        subject: { ...good.pin.subject, manifestSha256: "0".repeat(64) },
      },
    },
  ])
    await expect(check(candidate)).rejects.toThrow();
});

it("checks every authenticated publisher and SLSA claim including a single exact subject", async () => {
  const { subject, signerWorkflow } = good.claims;
  for (const change of [
    { repository: "another/repo" },
    { signerWorkflow: signerWorkflow.replace("font-pack", "server") },
    { sourceRef: "refs/tags/v1.0.0" },
    { sourceDigest: "a".repeat(40) },
    { predicateType: "other" },
    { runnerEnvironment: "self-hosted" },
    { subject: [] },
    { subject: [...subject, ...subject] },
    {
      subject: [
        {
          name: "./manifest.json",
          digest: { sha256: good.pin.subject.manifestSha256 },
        },
      ],
    },
    {
      subject: [{ name: "manifest.json", digest: { sha256: "0".repeat(64) } }],
    },
  ])
    await expect(check(release(assembled.manifest, change))).rejects.toThrow(
      /provenance/,
    );
});

it("requires the pinned single proof and a trusted signature, even with a supplied public key", async () => {
  const { provenance } = good.detached;
  const untrusted = fixtureKey(2);
  const publicKey = createPublicKey(untrusted)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  const forged = signed(good.claims, untrusted);
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.alloc(1024 ** 2 + 1),
    Buffer.from([0xff]),
    Buffer.from("{}"),
    Buffer.concat([provenance, provenance]),
    forged,
    Buffer.from(provenance.toString().replace("github-hosted", "self-hosted")),
    Buffer.from(forged.toString().replace("{", `{"publicKey":"${publicKey}",`)),
  ]) {
    await expect(
      check({
        ...good,
        pin: { ...good.pin, bundle: describeBlob(bytes) },
        detached: { ...good.detached, provenance: bytes },
      }),
    ).rejects.toThrow();
  }
  const extra = { ...good.detached, publicKey };
  await expect(check({ ...good, detached: extra })).rejects.toThrow();
  await expect(
    check({ ...good, detached: { ...good.detached, provenance: forged } }),
  ).rejects.toThrow(/digest/);
  await expect(
    check(good, contents, () => Promise.reject(new Error("No trust"))),
  ).rejects.toThrow("No trust");
  await expect(
    check(good, contents, (manifest, proof) => {
      manifest.fill(0);
      return verifyFixture(manifest, proof);
    }),
  ).rejects.toThrow();
});

it("checks every required blob and rejects falsely described inventory or invalid licence bytes", async () => {
  for (const [hash, bytes] of contents) {
    const damaged = new Map(contents);
    damaged.delete(hash);
    await expect(check(good, damaged)).rejects.toThrow();
    for (const replacement of [Buffer.alloc(bytes.length), bytes.subarray(1)]) {
      damaged.set(hash, replacement);
      await expect(check(good, damaged)).rejects.toThrow();
    }
  }
  const inventory = Buffer.from(
    assembled.inventory.toString().replace("SPDX-2.3", "SPDX-2.2"),
  );
  const invalid = Buffer.from([0xff]);
  const replacements: [Uint8Array, Partial<OfficialFontPackManifest>][] = [
    [inventory, { inventory: describeBlob(inventory) }],
    [
      invalid,
      {
        files: [
          {
            ...file,
            license: { ...file.license, licenseText: describeBlob(invalid) },
          },
        ],
      },
    ],
  ];
  for (const [bytes, changes] of replacements) {
    const manifest = officialFontPackManifestBytes({ ...decoded, ...changes });
    await expect(
      check(release(manifest), new Map(contents).set(sha256Hex(bytes), bytes)),
    ).rejects.toThrow();
  }
});

it("requires the full dependency closure with a separate verification per release", async () => {
  function dependent(id: string, dependencies: OfficialFontPackRef[]) {
    const identity = { ...pack, id };
    return release(
      officialFontPackManifestBytes({
        ...decoded,
        pack: identity,
        dependencies,
      }),
      {},
      identity,
    );
  }
  const root = dependent("root", [good.pin.subject]);
  const run = (parent: typeof root, child: typeof good) =>
    verifyOfficialFontPack(
      [parent.pin, child.pin],
      runtime,
      new Map([
        ["root", parent.detached],
        ["latin", child.detached],
      ]),
      contents,
      verifyFixture,
    );
  expect(
    (await run(root, good)).map(({ manifest }) => manifest.pack.id),
  ).toEqual(["latin", "root"]);
  await expect(check(root)).rejects.toThrow();
  await expect(
    run(root, release(assembled.manifest, { repository: "another/repo" })),
  ).rejects.toThrow();
  await expect(run(dependent("root", []), good)).rejects.toThrow();
  await expect(
    run(dependent("root", [{ ...good.pin.subject, version: "1.0.1" }]), good),
  ).rejects.toThrow();
  const cyclic = dependent("latin", [root.pin.subject]);
  await expect(
    run(dependent("root", [cyclic.pin.subject]), cyclic),
  ).rejects.toThrow();
});

it("keeps LF-framed unsigned administrator transfers separate in both directions", async () => {
  const header = packHeader([
    {
      filename: file.filename,
      version: "1",
      licenseName: "Example",
      licenseText: "Test",
      ...file.original,
    },
  ]);
  const legacy = Buffer.concat([header, original]);
  expect(unpack(legacy, header.length - 1)).toHaveLength(1);
  await expect(check(release(legacy))).rejects.toThrow();
  expect(() =>
    unpack(
      Buffer.concat([assembled.manifest, Buffer.from("\n"), original]),
      assembled.manifest.length,
    ),
  ).toThrow();
});
