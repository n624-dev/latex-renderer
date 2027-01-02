import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  verifyTexDatabase,
  verifyTexUpstream,
} from "../deploy/ci/verify-tex-upstream.mjs";
import { sha256Hex } from "@latex-renderer/shared";
import { debianFontSource } from "../packages/renderer-core/src/font-debian-source.js";
import { debianFixture, utc } from "./helpers/debian-font.js";
import { offlineSigningKeys } from "./helpers/offline-signing.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
vi.mock("node:child_process", async (original) => {
  const cp = await original<typeof import("node:child_process")>();
  return { ...cp, spawnSync: vi.fn(cp.spawnSync) };
});

describe.runIf(process.env.CI === "true" && process.platform === "linux")(
  "offline upstream signature verification",
  () => {
    const database = readFileSync("tests/fixtures/texlive/texlive.tlpdb");
    const hash = (data: Buffer) =>
      createHash("sha512").update(data).digest("hex");
    const checksum = Buffer.from(hash(database) + "  texlive.tlpdb\n");
    let root: string;
    let pin: string;
    let subkey: string;
    let other: string;
    let input: Parameters<typeof verifyTexUpstream>[0];

    let gpg: ReturnType<typeof offlineSigningKeys>["gpg"];
    let sign: ReturnType<typeof offlineSigningKeys>["sign"];
    let close: (() => void) | undefined;

    beforeAll(() => {
      const keys = offlineSigningKeys();
      ({ root, pin, subkey, other, gpg, sign, close } = keys);
      mkdirSync(join(root, "verify"));
      input = {
        architecture: "amd64",
        expectedRelease: 2026,
        database,
        checksum,
        publicKey: gpg(["--armor", "--export", pin]),
        signature: sign(checksum),
      };
    }, 30000);
    afterAll(() => close?.());

    beforeEach(() => {
      vi.stubEnv("TMPDIR", join(root, "verify"));
      vi.stubEnv("GNUPGHOME", root);
      vi.mocked(spawnSync).mockClear();
      // Only this test's Dockerfile read trusts the disposable primary.
      vi.mocked(readFileSync).mockReturnValue(
        "ARG TEXLIVE_SIGNING_FINGERPRINT=" + pin,
      );
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.mocked(readFileSync).mockReset();
      expect(readdirSync(join(root, "verify"))).toEqual([]);
    });

    it("verifies a bound signing subkey and preserves exact revisions and provenance", () => {
      const { signedAt } = verifyTexDatabase(input);
      expect(Math.abs(Date.now() - Date.parse(signedAt))).toBeLessThan(60000);
      expect(verifyTexUpstream(input)).toEqual({
        architecture: "amd64",
        release: 2026,
        primaryFingerprint: pin,
        signerFingerprint: subkey,
        databaseSha512: hash(database),
        packages: [
          { name: "latex", revision: "123" },
          { name: "luatex.x86_64-linux", revision: "9007199254740993" },
          { name: "luatex.aarch64-linux", revision: "456" },
        ],
      });
      for (const [, , options] of vi.mocked(spawnSync).mock.calls) {
        expect(options).toMatchObject({
          timeout: 10000,
          killSignal: "SIGKILL",
          maxBuffer: 65536,
        });
        expect(options?.env).toEqual({
          HOME: options?.cwd,
          GNUPGHOME: options?.cwd,
          LC_ALL: "C",
        });
        expect(options?.cwd).not.toBe(root);
      }
    });

    it("binds a Debian Release to the independent primary and signing subkey in an empty keyring", () => {
      const { policy, metadata, record, file } = debianFixture(Date.now());
      const publicKey = gpg(["--export", pin]);
      const trusted = {
        ...policy,
        publicKey,
        keySha256: sha256Hex(publicKey),
        primaryFingerprint: pin,
        signerFingerprint: subkey,
      };
      const files = metadata();
      files.signature.bytes = sign(files.release.bytes);
      const source = debianFontSource(trusted);
      expect(source.refresh(files)).toMatchObject({
        primaryFingerprint: pin,
        signerFingerprint: subkey,
      });
      expect(
        source
          .forActor(() => "acquire")
          .acquire(record.entry.source, file, new AbortController().signal)
          .bytes,
      ).toEqual(file.bytes);
      for (const change of [
        { primaryFingerprint: other },
        { signerFingerprint: pin },
      ])
        expect(() =>
          debianFontSource({ ...trusted, ...change }).refresh(files),
        ).toThrow();
      const signature = {
        ...files.signature,
        bytes: sign(files.release.bytes, other),
      };
      expect(() => source.refresh({ ...files, signature })).toThrow();
      files.release.bytes = Buffer.from(
        files.release.bytes.toString().replace("amd64 arm64", "arm64 amd64"),
      );
      expect(() => source.refresh(files)).toThrow(/signature/);
    });

    it("authenticates only a single fresh InRelease under both disposable key pins", () => {
      const { policy, metadata, until, date } = debianFixture(
        Math.floor(Date.now() / 1000) * 1000,
        "arm64",
      );
      const trusted = {
        ...policy,
        publicKey: input.publicKey,
        keySha256: sha256Hex(input.publicKey),
        primaryFingerprint: pin,
        signerFingerprint: subkey,
      };
      const { release, packages } = metadata();
      // Exercise the plaintext pipe above the status channel's limit.
      release.bytes = Buffer.from(
        release.bytes.toString() +
          Array.from(
            { length: 800 },
            (_, i) => ` ${"a".repeat(64)}  1 main/i18n/Translation-${i}\n`,
          ).join(""),
      );
      function clearSign(data: Buffer, signers = [pin]) {
        return gpg(
          [
            ...signers.flatMap((id) => ["--local-user", id]),
            "--digest-algo",
            "SHA256",
            "--clearsign",
            "--output",
            "-",
          ],
          data,
        );
      }
      const bytes = clearSign(release.bytes);
      const inRelease = { path: "dists/fixture/InRelease", bytes };
      const files = {
        inRelease,
        packages: {
          path: packages.path,
          chunks: [packages.bytes.subarray(0, -1), packages.bytes.subarray(-1)],
        },
      };
      const source = debianFontSource(trusted);
      expect(source.refresh(files)).toMatchObject({
        primaryFingerprint: pin,
        signerFingerprint: subkey,
        releaseSha256: sha256Hex(release.bytes),
        signatureSha256: sha256Hex(bytes),
        validUntil: until,
      });
      // The identical detached payload shares the same rollback identity.
      source.refresh({
        release,
        packages,
        signature: {
          path: release.path + ".gpg",
          bytes: sign(release.bytes),
        },
      });
      for (const change of [
        { primaryFingerprint: other },
        { signerFingerprint: pin },
      ])
        expect(() =>
          debianFontSource({ ...trusted, ...change }).refresh(files),
        ).toThrow();
      for (const changed of [
        Buffer.from(bytes.toString().replace("amd64 arm64", "arm64 amd64")),
        clearSign(release.bytes, [other]),
        clearSign(release.bytes, [pin, other]),
        clearSign(
          Buffer.from(release.bytes.toString().replace(utc(until), utc(date))),
        ),
      ])
        expect(() =>
          debianFontSource(trusted).refresh({
            ...files,
            inRelease: { ...inRelease, bytes: changed },
          }),
        ).toThrow();
    });

    it("rejects fixture keys under the repository pin even with a matching environment variable", () => {
      vi.mocked(readFileSync).mockReset();
      vi.stubEnv("TEXLIVE_SIGNING_FINGERPRINT", pin);
      expect(() => verifyTexUpstream(input)).toThrow(/public key/);
    });

    it("also verifies a primary signature with binary public key material", () => {
      vi.mocked(readFileSync).mockReturnValueOnce(
        "ARG TEXLIVE_SIGNING_FINGERPRINT=" + other,
      );
      const publicKey = gpg(["--export", other]);
      const signature = sign(checksum, other);
      expect(
        verifyTexUpstream({ ...input, publicKey, signature }),
      ).toMatchObject({
        primaryFingerprint: other,
        signerFingerprint: other,
      });
    });

    it("rejects a different signer, ambient trust and a second key after the pinned one", () => {
      const signature = sign(checksum, other);
      const publicKey = Buffer.concat([
        gpg(["--export", pin]),
        gpg(["--export", other]),
      ]);
      expect(() => verifyTexUpstream({ ...input, signature })).toThrow(
        /signature/,
      );
      expect(() =>
        verifyTexUpstream({ ...input, publicKey, signature }),
      ).toThrow(/public key/);
      expect(() => verifyTexUpstream({ ...input, publicKey })).toThrow(
        /public key/,
      );
      expect(() =>
        verifyTexUpstream({
          ...input,
          publicKey: gpg(["--export", other]),
          signature,
        }),
      ).toThrow(/public key/);
    });

    it("checks the actual VALIDSIG primary even after a successful import and exit", () => {
      const success = (stdout: string) => ({
        pid: 1,
        status: 0,
        signal: null,
        stdout,
        stderr: "",
        output: [],
      });
      vi.mocked(spawnSync)
        .mockReturnValueOnce(
          success(
            "[GNUPG:] IMPORT_OK 1 " +
              pin +
              "\n[GNUPG:] IMPORT_RES 1 0 1 0 0 0 0 0 0 0 0 0 0 0 0",
          ),
        )
        .mockReturnValueOnce(
          success(
            "[GNUPG:] NEWSIG\n[GNUPG:] GOODSIG 123 Fixture\n[GNUPG:] VALIDSIG " +
              pin +
              " 2026-01-01 1 0 4 0 22 8 00 " +
              other,
          ),
        );
      expect(() => verifyTexUpstream(input)).toThrow(/signer/);
    });

    it("requires a valid detached signature over the exact checksum bytes", () => {
      expect(() =>
        verifyTexUpstream({ ...input, signature: Buffer.from("broken") }),
      ).toThrow(/signature/);
      expect(() =>
        verifyTexUpstream({ ...input, checksum: checksum.subarray(0, -1) }),
      ).toThrow(/signature/);
      expect(() =>
        verifyTexUpstream({ ...input, publicKey: Buffer.from("broken") }),
      ).toThrow();
      const sig = gpg(
        ["--local-user", pin, "--detach-sign", "--output", "-"],
        checksum,
      );
      expect(() =>
        verifyTexUpstream({ ...input, signature: Buffer.concat([sig, sig]) }),
      ).toThrow();
    });

    it("rejects a changed database and signed checksum substitutions", () => {
      expect(() =>
        verifyTexUpstream({ ...input, database: database.subarray(0, -1) }),
      ).toThrow(/checksum/);
      for (const filename of [
        "texlive.tlpdb.xz",
        "./texlive.tlpdb",
        "texlive.tlpdb\nextra",
        "texlive.tlpdb\0",
      ]) {
        const changed = Buffer.from(hash(database) + "  " + filename + "\n");
        expect(() =>
          verifyTexUpstream({
            ...input,
            checksum: changed,
            signature: sign(changed),
          }),
        ).toThrow(/checksum/);
      }
    });

    it("rejects wrong, absent or ambiguous releases and malformed signed records as a whole", () => {
      expect(() =>
        verifyTexUpstream({ ...input, expectedRelease: 2027 }),
      ).toThrow(/release/);
      const text = database.toString();
      for (const changed of [
        text.replace("depend release/", "longdesc release/"),
        text.replace("release/2026", "release/2026\ndepend release/2027"),
        text.replace("00texlive.config", "00texlive.other"),
        text.replace("revision 123", "revision 123\nrevision 124"),
        text.replace("revision 123", "revision 01"),
        text.replace("revision 123\n", ""),
        text.replace("name latex", "name ../bad"),
        text + "\nname latex\nrevision 234\n",
        text + "\nname truncated\n",
        text + "\0",
        Buffer.concat([database, Buffer.from([0xff])]),
      ]) {
        const bytes = Buffer.from(changed);
        const sum = Buffer.from(hash(bytes) + "  texlive.tlpdb\n");
        const signature = sign(sum);
        expect(() =>
          verifyTexUpstream({
            ...input,
            database: bytes,
            checksum: sum,
            signature,
          }),
        ).toThrow();
      }
    });

    it("bounds each input before running GnuPG", () => {
      for (const [field, limit] of [
        ["publicKey", 1024 ** 2],
        ["signature", 65536],
        ["checksum", 1024],
        ["database", 64 * 1024 ** 2],
      ] as const) {
        for (const size of [0, limit + 1]) {
          expect(() =>
            verifyTexUpstream({ ...input, [field]: Buffer.alloc(size) }),
          ).toThrow(/size/);
        }
      }
      expect(spawnSync).not.toHaveBeenCalled();
    });

    it("discards subprocess output on timeout and cleans up", () => {
      vi.mocked(spawnSync).mockReturnValueOnce({
        pid: 1,
        output: [],
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "untrusted diagnostics",
        error: new Error("ETIMEDOUT"),
      });
      expect(() => verifyTexUpstream(input)).toThrow(
        /^TeX Live signature verification failed$/,
      );
    });
  },
);
