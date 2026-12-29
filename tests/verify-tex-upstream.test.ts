import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
vi.mock("node:child_process", async (original) => {
  const cp = await original<typeof import("node:child_process")>();
  return { ...cp, spawnSync: vi.fn(cp.spawnSync) };
});

describe.runIf(process.env.CI === "true" && process.platform === "linux")(
  "offline TeX Live verification",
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

    function gpg(args: string[], data?: Buffer) {
      return execFileSync(
        "/usr/bin/gpg",
        [
          "--no-options",
          "--batch",
          "--disable-dirmngr",
          "--pinentry-mode",
          "loopback",
          "--passphrase",
          "",
          ...args,
        ],
        {
          cwd: root,
          env: { HOME: root, GNUPGHOME: root, LC_ALL: "C" },
          input: data ?? Buffer.alloc(0),
          stdio: "pipe",
          timeout: 10000,
          killSignal: "SIGKILL",
        },
      );
    }

    function create(args: string[]) {
      const status = gpg(["--status-fd", "1", ...args]).toString();
      const fingerprint = status.match(/KEY_CREATED [PSB] ([A-F0-9]{40})/)?.[1];
      if (!fingerprint) throw new Error("Missing fixture key");
      return fingerprint;
    }

    function sign(data: Buffer, signer = pin) {
      return gpg(
        ["--local-user", signer, "--armor", "--detach-sign", "--output", "-"],
        data,
      );
    }

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "tl-"));
      mkdirSync(join(root, "verify"));
      pin = create([
        "--quick-generate-key",
        "Database fixture",
        "ed25519",
        "cert",
        "0",
      ]);
      subkey = create(["--quick-add-key", pin, "ed25519", "sign", "0"]);
      other = create([
        "--quick-generate-key",
        "Other fixture",
        "ed25519",
        "sign",
        "0",
      ]);
      input = {
        architecture: "amd64",
        expectedRelease: 2026,
        database,
        checksum,
        publicKey: gpg(["--armor", "--export", pin]),
        signature: sign(checksum),
      };
    }, 30000);

    afterAll(() => {
      if (!root) return;
      try {
        execFileSync("/usr/bin/gpgconf", ["--kill", "gpg-agent"], {
          env: { HOME: root, GNUPGHOME: root },
          timeout: 5000,
          killSignal: "SIGKILL",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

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
