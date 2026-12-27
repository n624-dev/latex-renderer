import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { ensureActivationVerifier } from "../deploy/scripts/host-mutation-policy.mjs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureGitHubCli,
  githubCliEnvironment,
  openGitHubCli,
  resolveGitHubCli,
  requireRollbackVerifier,
} from "../deploy/scripts/github-cli.mjs";

const local = "/usr/local/bin/gh";
const distro = "/usr/bin/gh";

function candidate(path: string, fd = 1) {
  return { path, fd, close: vi.fn(() => Promise.resolve()) };
}

describe("GitHub CLI candidate fallback", () => {
  it("selects the first candidate that meets both requirements", async () => {
    const first = candidate(local);
    const openCandidate = vi.fn(() => Promise.resolve(first));
    const capture = vi.fn(() =>
      Promise.resolve("gh version 2.98.0 (fixture)\n"),
    );
    const environment = { PATH: "/usr/bin:/bin" };
    const selected = await resolveGitHubCli(environment, {
      openCandidate,
      capture,
    });
    expect(selected).toBe(first);
    expect(openCandidate).toHaveBeenCalledExactlyOnceWith(local, {
      allowLink: true,
    });
    expect(capture.mock.calls).toEqual([
      [first, ["--version"], environment],
      [first, ["attestation", "verify", "--help"], environment],
    ]);
    expect(first.close).not.toHaveBeenCalled();
    await selected.close();
  });

  it.each(["missing", "ownership", "version", "capability"])(
    "continues to the distro candidate after a local %s failure",
    async (problem) => {
      const first = candidate(local);
      const second = candidate(distro);
      const openCandidate = vi.fn((path: string) => {
        if (path === distro) return Promise.resolve(second);
        if (problem === "missing")
          return Promise.reject(
            Object.assign(new Error("missing"), { code: "ENOENT" }),
          );
        if (problem === "ownership")
          return Promise.reject(new Error("host path requirements"));
        return Promise.resolve(first);
      });
      const capture = vi.fn((selected: { path: string }, args: string[]) => {
        if (selected === first && problem === "version")
          return Promise.resolve("gh version 2.97.9");
        if (selected === first && args[0] === "attestation")
          return Promise.reject(new Error("unsupported"));
        return Promise.resolve("gh version 2.100.0");
      });
      const selected = await resolveGitHubCli({}, { openCandidate, capture });
      expect(selected).toBe(second);
      expect(openCandidate.mock.calls.map(([path]) => path)).toEqual([
        local,
        distro,
      ]);
      expect(first.close).toHaveBeenCalledTimes(
        ["version", "capability"].includes(problem) ? 1 : 0,
      );
      await selected.close();
    },
  );

  it("reports stable host requirements and closes unsuccessful probes", async () => {
    const first = candidate(local);
    const second = candidate(distro);
    const openCandidate = (path: string) =>
      Promise.resolve(path === local ? first : second);
    const capture = () => Promise.resolve("fixture version output");
    await expect(
      resolveGitHubCli({}, { openCandidate, capture }),
    ).rejects.toThrow(
      "Checked /usr/local/bin/gh (version requirement), /usr/bin/gh (version requirement).",
    );
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
  });

  it("requires the local regular-file candidate for bootstrap", async () => {
    const openCandidate = vi.fn(() =>
      Promise.reject(new Error("host path requirements")),
    );
    await expect(
      resolveGitHubCli({}, { bootstrap: true, openCandidate }),
    ).rejects.toThrow("Checked /usr/local/bin/gh (unusable host path).");
    expect(openCandidate).toHaveBeenCalledExactlyOnceWith(local, {
      allowLink: false,
    });
  });
});

// Model root ownership in a temporary package tree with real directory descriptors.
const host = vi.hoisted(() => ({
  root: "",
  otherOwner: "",
  opened: new Set<number>(),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async open(path: string, flags: number) {
      const file = await fs.open(
        host.root && path === "/" ? host.root : path,
        flags,
      );
      if (!host.root) return file;
      const resolved = await fs.readlink(`/proc/self/fd/${file.fd}`);
      const fd = file.fd;
      host.opened.add(fd);
      return {
        fd,
        async stat() {
          const info = await file.stat({ bigint: true });
          info.uid = resolved === host.otherOwner ? 1000n : 0n;
          return info;
        },
        createReadStream: file.createReadStream.bind(file),
        readFile: file.readFile.bind(file),
        async close() {
          await file.close();
          host.opened.delete(fd);
        },
      };
    },
    async lstat(path: string) {
      if (!host.root) return fs.lstat(path);
      const info = await fs.lstat(path, { bigint: true });
      const parent = await fs.readlink(path.slice(0, path.lastIndexOf("/")));
      info.uid =
        parent + path.slice(path.lastIndexOf("/")) === host.otherOwner
          ? 1000n
          : 0n;
      return info;
    },
  };
});

describe.skipIf(process.platform !== "linux")(
  "GitHub CLI package requirements",
  () => {
    const receipt = "/var/lib/dpkg/info/gh.md5sums";
    beforeEach(async () => {
      host.root = await mkdtemp(join(tmpdir(), "github-cli-host-"));
      for (const path of ["/usr/local/bin", "/usr/bin", "/var/lib/dpkg/info"]) {
        await mkdir(host.root + path, { recursive: true, mode: 0o755 });
      }
      await writeFile(host.root + distro, "fixture package\n", { mode: 0o755 });
      await writeFile(
        host.root + receipt,
        "fbfb1f4afb89295a54629f9636eee76e  ./usr/bin/gh\n",
        { mode: 0o644 },
      );
      return async () => {
        await rm(host.root, { recursive: true, force: true });
        host.root = host.otherOwner = "";
        expect(host.opened.size).toBe(0);
      };
    });

    it("prepares a supported verifier before activating with a newer legacy regular gh", async () => {
      await writeFile(
        host.root + local,
        "#!/bin/sh\necho 'gh version 2.99.0'\n",
        { mode: 0o755 },
      );
      await rm(host.root + distro);
      const install = vi.fn(() => {
        const packageBytes = "#!/bin/sh\necho 'gh version 2.98.0'\n";
        writeFileSync(host.root + distro, packageBytes, { mode: 0o755 });
        const digest = createHash("md5").update(packageBytes).digest("hex");
        writeFileSync(host.root + receipt, `${digest}  usr/bin/gh\n`);
        return Buffer.alloc(0);
      });
      const env = { HOME: host.root, PATH: "/usr/bin:/bin" };
      await ensureActivationVerifier(env, install);
      await ensureActivationVerifier(env, install);
      expect(install).toHaveBeenCalledExactlyOnceWith(
        "/usr/bin/python3",
        ["-I", "-B", "-S", "/usr/local/libexec/install-github-cli.py"],
        expect.objectContaining({ env }),
      );
      await rm(host.root + distro);
      await expect(
        ensureActivationVerifier(env, () => Buffer.alloc(0)),
      ).rejects.toThrow("GitHub CLI 2.98.0 or newer");
    });

    it.each([distro, "../../bin/gh"])(
      "supports a direct package link to %s",
      async (target) => {
        await symlink(target, host.root + local);
        const file = await openGitHubCli(local);
        expect(file.path).toBe(distro);
        await file.close();
        await expect(
          openGitHubCli(local, { allowLink: false }),
        ).rejects.toThrow("sealed");
      },
    );

    it.each(["/proc/self/exe", "/usr/bin/../bin/gh", "/usr/bin/other", local])(
      "rejects unsupported link %s",
      async (target) => {
        await symlink(target, host.root + local);
        await expect(openGitHubCli(local)).rejects.toThrow("sealed");
      },
    );

    it.each([
      "/",
      "/usr",
      "/usr/local/bin",
      local,
      "/usr/bin",
      distro,
      receipt,
    ])("requires root ownership at %s", async (path) => {
      await symlink(distro, host.root + local);
      host.otherOwner = path === "/" ? host.root : host.root + path;
      await expect(openGitHubCli(local)).rejects.toThrow("sealed");
    });

    it.each([
      ["/usr/local/bin", 0o2775],
      ["/usr", 0o757],
      [distro, 0o644],
      [distro, 0o775],
      [receipt, 0o666],
    ] as const)("checks permissions on %s mode %i", async (path, mode) => {
      await symlink(distro, host.root + local);
      await chmod(host.root + path, mode);
      await expect(openGitHubCli(local)).rejects.toThrow("sealed");
    });

    async function expectDistroFallback() {
      const openCandidate = vi.fn(openGitHubCli);
      const capture = vi.fn(() => Promise.resolve("gh version 2.99.0"));
      const selected = await resolveGitHubCli({}, { openCandidate, capture });
      try {
        expect(openCandidate.mock.calls).toEqual([
          [local, { allowLink: true }],
          [distro, { allowLink: true }],
        ]);
        expect(selected.path).toBe(distro);
        expect(capture.mock.calls).toEqual([
          [selected, ["--version"], {}],
          [selected, ["attestation", "verify", "--help"], {}],
        ]);
      } finally {
        await selected.close();
      }
    }

    it("falls back from a dangling local link", async () => {
      await symlink("missing-gh", host.root + local);
      await expectDistroFallback();
    });

    it("falls back from a link under an unsealed ancestor", async () => {
      await symlink(distro, host.root + local);
      await chmod(host.root + "/usr/local", 0o757);
      await expectDistroFallback();
    });

    it("rejects a regular file in a group-writable directory before checking its package", async () => {
      await writeFile(host.root + local, "fixture package\n", { mode: 0o755 });
      await chmod(host.root + "/usr/local/bin", 0o2775);
      await expect(openGitHubCli(local)).rejects.toThrow("unsealed directory");
      await expectDistroFallback();
    });

    it("reports both paths when the supported link target is missing", async () => {
      await symlink("../../bin/gh", host.root + local);
      await rm(host.root + distro);
      const capture = vi.fn();
      await expect(resolveGitHubCli({}, { capture })).rejects.toThrow(
        "Checked /usr/local/bin/gh (missing), /usr/bin/gh (missing).",
      );
      expect(capture).not.toHaveBeenCalled();
    });

    it("explains the directory requirement when neither candidate works", async () => {
      await writeFile(host.root + local, "fixture package\n", { mode: 0o755 });
      await chmod(host.root + "/usr/local/bin", 0o2775);
      await rm(host.root + distro);
      const capture = vi.fn();
      await expect(resolveGitHubCli({}, { capture })).rejects.toThrow(
        "GitHub CLI 2.98.0 or newer with attestation verify is required from a sealed, verified package. Checked /usr/local/bin/gh (unsealed directory, must be root-owned and writable only by root), /usr/bin/gh (missing).",
      );
      expect(capture).not.toHaveBeenCalled();
    });

    it("checks both package identities before probing", async () => {
      await writeFile(host.root + local, "fixture package\n", { mode: 0o755 });
      await writeFile(host.root + distro, "other package\n");
      const capture = vi.fn(() => Promise.resolve("gh version 2.98.0"));
      await expect(resolveGitHubCli({}, { capture })).rejects.toThrow(
        "unusable host path",
      );
      expect(capture).not.toHaveBeenCalled();
    });
  },
);

describe.skipIf(process.platform !== "linux")(
  "GitHub CLI file identity",
  () => {
    it("keeps the same opened verifier during probes and verification", async () => {
      const root = await mkdtemp(join(tmpdir(), "github-cli-pin-"));
      try {
        const gh = join(root, "gh");
        const replacement = join(root, "next");
        await writeFile(
          gh,
          `#!/bin/sh
case "$1" in
  --version) echo 'gh version 2.98.0' ;;
  attestation) echo 'selected verifier' ;;
esac
`,
          { mode: 0o700 },
        );
        await writeFile(replacement, "#!/bin/sh\nexit 7\n", { mode: 0o700 });
        const environment = await githubCliEnvironment(root);
        const file = await open(gh);
        try {
          const opened = { path: gh, fd: file.fd, close: () => file.close() };
          const selected = await resolveGitHubCli(environment, {
            openCandidate: () => Promise.resolve(opened),
            capture: async (
              verifier: typeof opened,
              args: string[],
              env: typeof environment,
            ) => {
              const output = await captureGitHubCli(verifier, args, env);
              if (args[0] === "--version") await rename(replacement, gh);
              return output;
            },
          });
          expect(
            await captureGitHubCli(
              selected,
              ["attestation", "verify", "fixture"],
              environment,
            ),
          ).toBe("selected verifier\n");
        } finally {
          await file.close();
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  },
);

it("uses a checked descriptor for each modern GitHub CLI consumer", async () => {
  const read = (name: string) => readFile(`deploy/scripts/${name}.mjs`, "utf8");
  for (const name of ["update-manager", "update-manager-helper"]) {
    const code = await read(name);
    expect(code).toContain("await resolveGitHubCli(");
    expect(code).toContain("executableFd: githubCli.fd");
    expect(code).toContain("await githubCli.close()");
    expect(code).toContain("/proc/self/fd/");
    expect(code).not.toContain(local);
  }
  const manager = await read("image-manager");
  expect(manager).toContain("runGitHubCli(args,");
  expect(manager).not.toContain(local);
  const setup = await read("server-setup-prepare");
  expect(setup).toContain("await resolveGitHubCli(");
  expect(setup).not.toContain(local);
});

it("checks the regular local verifier for the v1.7.4 rollback target", async () => {
  const root = await mkdtemp(join(tmpdir(), "rollback-verifier-"));
  const manifest = join(root, ".latex-renderer-release.json");
  const probe = vi.fn().mockRejectedValue(new Error("missing"));
  try {
    await writeFile(manifest, JSON.stringify({ version: "1.7.4" }));
    await expect(requireRollbackVerifier(root, root, probe)).rejects.toThrow(
      "Rollback to v1.7.4 requires a supported, root-owned /usr/local/bin/gh regular executable.",
    );
    expect(probe).toHaveBeenCalledWith(expect.anything(), { bootstrap: true });
    const regular = candidate(local);
    probe.mockResolvedValueOnce(regular);
    await requireRollbackVerifier(root, root, probe);
    expect(regular.close).toHaveBeenCalledOnce();
    await writeFile(manifest, JSON.stringify({ version: "1.7.8" }));
    await requireRollbackVerifier(root, root, probe);
    expect(probe).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
