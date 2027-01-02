import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const source = readFileSync("renderer/install-debian-packages.sh", "utf8");
function resolveGnuTimeout(searchPath = process.env.PATH ?? "") {
  // Resolve before prepending the fixture bin directory. A bare "timeout"
  // would recursively execute our own wrapper on GitHub-hosted runners.
  for (const name of ["gnutimeout", "timeout"])
    for (const directory of searchPath.split(delimiter)) {
      const command = resolve(directory, name);
      const version = spawnSync(command, ["--version"], {
        encoding: "utf8",
        timeout: 1_000,
      });
      if (version.status === 0 && version.stdout.includes("(GNU coreutils)"))
        return command;
    }
}
const timeoutCommand = resolveGnuTimeout();
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    // A regression in termination must not leave this fixture's TERM-ignoring
    // request alive. GNU timeout makes a private process group; its child
    // records that group ID before starting any fake APT command.
    const groupFile = join(root, "process-group");
    if (existsSync(groupFile)) {
      const group = Number(readFileSync(groupFile, "utf8").trim());
      if (!Number.isSafeInteger(group) || group <= 1 || group === process.pid)
        throw new Error("Invalid fixture process group");
      try {
        process.kill(-group, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
function fixture(timeoutExecutable = timeoutCommand) {
  if (!timeoutExecutable)
    throw new Error("GNU timeout or gnutimeout is required to match Debian");
  const root = mkdtempSync(join(tmpdir(), "debian-acquisition-"));
  roots.push(root);
  for (const dir of [
    "bin",
    "etc/apt/sources.list.d",
    "opt/renderer",
    "var/lib/apt/lists",
  ])
    mkdirSync(join(root, dir), { recursive: true });
  const trace = join(root, "trace");
  writeFileSync(trace, "");
  // Rewrite only filesystem destinations in this trusted script. Never execute
  // its real /etc, /opt, /var writes or the host's apt-get/dpkg-query.
  const body = source
    .replaceAll("/etc/apt", '"$TEST_ROOT/etc/apt"')
    .replaceAll("/opt/renderer", '"$TEST_ROOT/opt/renderer"')
    .replaceAll("/usr/share/doc", "$TEST_ROOT/usr/share/doc")
    .replaceAll("/var/lib/apt/lists", '"$TEST_ROOT/var/lib/apt/lists"')
    .replace(
      "shift 4\n",
      'shift 4\nprintf "%s\\n" "$PPID" > "$TEST_ROOT/process-group"\n',
    );
  const script = join(root, "install.sh");
  writeFileSync(script, body);
  writeFileSync(
    join(root, "bin/timeout"),
    `#!/bin/sh\nexec ${shellQuote(timeoutExecutable)} "$@"\n`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(root, "bin/apt-get"),
    `#!/bin/sh
count=0
[ ! -f "$TEST_ROOT/count" ] || read -r count < "$TEST_ROOT/count"
count=$((count + 1))
printf '%s\\n' "$count" > "$TEST_ROOT/count"
printf '%s\\n' "$*" >> "$TEST_TRACE"
sed -n '1p' "$TEST_ROOT/etc/apt/sources.list" >> "$TEST_TRACE"
if [ "$count" = "\${TEST_FAIL:-}" ] || [ "\${TEST_FAIL_ALL:-}" = true ]; then
  printf '%s\\n' "\${TEST_ERROR:-}"
  exit "\${TEST_STATUS:-42}"
fi
if [ "$count" = "\${TEST_SECOND_FAIL:-}" ]; then
  printf '%s\\n' "\${TEST_SECOND_ERROR:-}"
  exit 100
fi
if [ "$count" = "\${TEST_HANG:-}" ]; then
  if [ "\${TEST_IGNORE_TERM:-}" = true ]; then
    trap '' TERM
    while :; do sleep 1; done
  fi
  exec sleep 30
fi
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(root, "bin/dpkg-query"),
    `#!/bin/sh
printf 'dpkg-query\\n' >> "$TEST_TRACE"
[ "\${TEST_DPKG_FAIL:-}" != true ] || exit 42
printf 'z-package\\t2\\na-package\\t1\\n'
`,
    { mode: 0o700 },
  );
  const run = (
    env: Record<string, string> = {},
    snapshot = "20261224T235959Z",
    packages = ["curl", "fontconfig"],
  ) =>
    spawnSync("sh", [script, snapshot, ...packages], {
      encoding: "utf8",
      timeout: 5_000,
      env: {
        ...process.env,
        PATH: `${root}/bin:${process.env.PATH}`,
        TEST_ROOT: root,
        TMPDIR: root,
        TEST_TRACE: trace,
        DEBIAN_INSTALL_TIMEOUT_SECONDS: "1200",
        DEBIAN_ACQUIRE_TIMEOUT_SECONDS: "30",
        DEBIAN_ACQUIRE_RETRIES: "3",
        DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS: "180",
        ...env,
      },
    });
  return { root, trace, script, body, run };
}

describe.skipIf(process.platform === "win32")(
  "bounded signed Debian acquisition",
  () => {
    it("pins the pipe decoder and removes the build toolchain before inventory", () => {
      const f = fixture();
      for (const name of ["libwoff1", "libbrotli1"]) {
        const dir = join(f.root, "usr/share/doc", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "copyright"), "notice");
      }
      const stub = (name: string, body: string) =>
        writeFileSync(
          join(f.root, "bin", name),
          "#!/bin/sh\nset -eu\n" + body,
          { mode: 0o700 },
        );
      stub("dpkg", "echo amd64");
      stub(
        "apt-cache",
        'echo "SHA256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      );
      stub(
        "dpkg-query",
        `
case "$*" in
  *'binary:Package'*)
    printf 'libwoff1\\t1.2-3\\n'
    if [ "$(cat "$TEST_ROOT/count")" = 8 ]; then printf 'g++\\t1.2-3\\nlibbrotli-dev\\t1.2-3\\nlibwoff-dev\\t1.2-3\\n'; fi ;;
  *) printf '1.2-3' ;;
esac`,
      );
      stub(
        "g++",
        `
while [ "$1" != -o ]; do shift; done
grep -q 'WOFF2MemoryOut sink(output, limit)'
printf 'adapter' > "$2"`,
      );
      const result = f.run({}, "20261224T235959Z", ["libwoff1"]);
      expect(result.status, result.stderr).toBe(0);
      const trace = readFileSync(f.trace, "utf8");
      expect(trace).toContain(
        "--download-only --no-install-recommends g++ libwoff-dev=1.2-3 libbrotli-dev=1.2-3",
      );
      expect(trace).toContain(
        "--no-download purge g++ libbrotli-dev libwoff-dev",
      );
      const file = (name: string) =>
        readFileSync(join(f.root, "opt/renderer", name), "utf8");
      expect(file("debian-packages.txt")).toBe("libwoff1\t1.2-3\n");
      expect(file("woff2-reader.pin")).toMatch(
        /^20261224T235959Z 1\.2-3 1\.2-3 [a-f0-9]{64}\n$/,
      );
      expect(file("woff2-packages.tsv")).toContain(
        "amd64\tlibwoff1\t1.2-3\t" + "a".repeat(64),
      );
      expect(JSON.parse(file("woff2-reader.cdx.json"))).toMatchObject({
        bomFormat: "CycloneDX",
        components: ["woff2-reader", "libwoff1", "libbrotli1"].map(
          (name, i) => ({
            name,
            licenses: [{ license: { id: i === 0 ? "Apache-2.0" : "MIT" } }],
          }),
        ),
      });
    });
    it("resolves a timeout-only PATH absolutely before shadowing it with the fixture wrapper", () => {
      if (!timeoutCommand) throw new Error("GNU timeout is required");
      const root = mkdtempSync(join(tmpdir(), "debian-acquisition-"));
      roots.push(root);
      const bin = join(root, "GNU tools 'quoted'");
      mkdirSync(bin);
      const command = join(bin, "timeout");
      writeFileSync(
        command,
        `#!/bin/sh\nexec ${shellQuote(timeoutCommand)} "$@"\n`,
        { mode: 0o700 },
      );
      expect(resolveGnuTimeout(bin)).toBe(command);
      const f = fixture(resolveGnuTimeout(bin));
      const result = f.run();
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      const expired = f.run({
        TEST_HANG: "7",
        DEBIAN_INSTALL_TIMEOUT_SECONDS: "1",
      });
      expect(expired.error, expired.stderr).toBeUndefined();
      expect(expired.status, expired.stderr).toBe(124);
    });
    it("does not accept a non-GNU timeout or fall through to the ambient PATH", () => {
      const root = mkdtempSync(join(tmpdir(), "debian-acquisition-"));
      roots.push(root);
      writeFileSync(
        join(root, "timeout"),
        "#!/bin/sh\nprintf 'timeout (uutils) 0.10.0\\n'\n",
        { mode: 0o700 },
      );
      expect(resolveGnuTimeout(root)).toBeUndefined();
    });
    it("bounds every request, uses strict updates and keeps the pinned bootstrap/HTTPS sequence", () => {
      const f = fixture(),
        result = f.run();
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      const trace = readFileSync(f.trace, "utf8");
      const commands = trace
        .split("\n")
        .filter((line) => line.startsWith("-o "));
      expect(commands).toHaveLength(6);
      for (const command of commands) {
        expect(command).toContain("Acquire::http::Timeout=30");
        expect(command).toContain("Acquire::https::Timeout=30");
        expect(command).toContain("Acquire::Retries=3");
        expect(command).toContain("Acquire::http::Pipeline-Depth=0");
        expect(command).toContain("Acquire::Languages=none");
      }
      expect(commands[0]).toContain("update --error-on=any");
      expect(commands[1]).toContain(
        "install -y --download-only --no-install-recommends ca-certificates",
      );
      expect(commands[2]).toContain(
        "install -y --no-download --no-install-recommends ca-certificates",
      );
      expect(commands[3]).toContain("update --error-on=any");
      expect(commands[4]).toContain(
        "install -y --download-only --no-install-recommends curl fontconfig",
      );
      expect(commands[5]).toContain(
        "install -y --no-download --no-install-recommends curl fontconfig",
      );
      expect(trace.match(/http:\/\/snapshot\.debian\.org/g)).toHaveLength(3);
      expect(trace.match(/https:\/\/snapshot\.debian\.org/g)).toHaveLength(3);
      expect(trace).not.toContain("deb.debian.org");
      expect(
        readFileSync(join(f.root, "opt/renderer/debian-packages.txt"), "utf8"),
      ).toBe("a-package\t1\nz-package\t2\n");
      expect(
        existsSync(join(f.root, "opt/renderer/debian-packages.unsorted")),
      ).toBe(false);
      for (const phase of [
        "bootstrap-update",
        "bootstrap-ca-download",
        "bootstrap-ca",
        "https-update",
        "packages-download",
        "packages",
      ])
        expect(result.stdout).toMatch(
          new RegExp(`DEBIAN_APT_STAGE phase=${phase} seconds=\\d+ exit=0`),
        );
    });
    it.each([1, 2, 3, 4, 5, 6])(
      "never continues past failed APT call %s",
      (stage) => {
        const f = fixture(),
          result = f.run({ TEST_FAIL: String(stage) });
        expect(result.error, result.stderr).toBeUndefined();
        expect(result.status, result.stderr).toBe(42);
        expect(readFileSync(join(f.root, "count"), "utf8").trim()).toBe(
          String(stage),
        );
        expect(result.stdout).toMatch(
          /DEBIAN_APT_STAGE phase=\S+ seconds=\d+ exit=42/,
        );
        expect(readFileSync(f.trace, "utf8")).not.toContain("dpkg-query");
      },
    );
    it.each([1, 2, 4, 5])(
      "retries transient acquisition %s on the other same-date endpoint",
      (stage) => {
        const f = fixture(),
          result = f.run({
            TEST_FAIL: String(stage),
            TEST_STATUS: "100",
            TEST_ERROR: "503 No healthy backends",
          });
        expect(result.error, result.stderr).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        const trace = readFileSync(f.trace, "utf8");
        expect(trace).toContain(
          "snapshot-cloudflare.debian.org/archive/debian/20261224T235959Z/",
        );
        expect(trace).not.toContain("deb.debian.org");
        expect(result.stdout.match(/DEBIAN_APT_RETRY/g)).toHaveLength(1);
        const commands = trace
          .split("\n")
          .filter((line) => line.startsWith("-o "));
        if ([2, 5].includes(stage))
          expect(commands[stage]).toContain("update --error-on=any");
      },
    );
    it.each([
      "NO_PUBKEY test",
      "BADSIG test",
      "Hash Sum mismatch",
      "Certificate verification failed",
      "No space left on device",
    ])("does not retry a trust or local-state failure: %s", (error) => {
      const f = fixture(),
        result = f.run({
          TEST_FAIL: "1",
          TEST_STATUS: "100",
          TEST_ERROR: error + "; 503 elsewhere",
        });
      expect(result.status).toBe(100);
      expect(readFileSync(f.root + "/count", "utf8").trim()).toBe("1");
      expect(result.stdout).not.toContain("DEBIAN_APT_RETRY");
    });
    it("never retries a failed dpkg installation even when its output mentions a network failure", () => {
      const f = fixture(),
        result = f.run({
          TEST_FAIL: "3",
          TEST_STATUS: "100",
          TEST_ERROR: "503 while running a package trigger",
        });
      expect(result.status).toBe(100);
      expect(readFileSync(f.root + "/count", "utf8").trim()).toBe("3");
      expect(result.stdout).not.toContain("DEBIAN_APT_RETRY");
    });
    it("bounds retries when both endpoints fail", () => {
      const f = fixture(),
        result = f.run({
          TEST_FAIL_ALL: "true",
          TEST_STATUS: "100",
          TEST_ERROR: "429 Too Many Requests",
        });
      expect(result.status).toBe(100);
      expect(readFileSync(f.root + "/count", "utf8").trim()).toBe("2");
      expect(result.stdout.match(/DEBIAN_APT_RETRY/g)).toHaveLength(1);
    });
    it("stops if the replacement endpoint's signed indexes fail verification", () => {
      const f = fixture(),
        result = f.run({
          TEST_FAIL: "2",
          TEST_STATUS: "100",
          TEST_ERROR: "503 No healthy backends",
          TEST_SECOND_FAIL: "3",
          TEST_SECOND_ERROR: "BADSIG test",
        });
      expect(result.status).toBe(100);
      expect(readFileSync(f.root + "/count", "utf8").trim()).toBe("3");
      expect(result.stdout).not.toContain(
        "DEBIAN_INSTALL_PHASE=bootstrap-ca\n",
      );
    });
    it("switches endpoint after a per-acquisition deadline without waiting for the whole build limit", () => {
      const f = fixture(),
        result = f.run({
          TEST_HANG: "1",
          DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS: "1",
          DEBIAN_INSTALL_TIMEOUT_SECONDS: "10",
        });
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("exit=124");
      expect(result.stdout).toContain("DEBIAN_APT_RETRY");
    });
    it("does not hide failed inventory collection behind a successful sort", () => {
      const f = fixture(),
        result = f.run({ TEST_DPKG_FAIL: "true" });
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.status).toBe(42);
      expect(existsSync(join(f.root, "opt/renderer/debian-packages.txt"))).toBe(
        false,
      );
    });
    it("enforces the whole-phase deadline with real GNU timeout, not just inactivity options", () => {
      const f = fixture(),
        result = f.run({ TEST_HANG: "1", DEBIAN_INSTALL_TIMEOUT_SECONDS: "1" });
      expect(
        result.error,
        result.stderr + readFileSync(f.trace, "utf8"),
      ).toBeUndefined();
      expect(result.status, result.stderr).toBe(124);
      expect(readFileSync(join(f.root, "count"), "utf8").trim()).toBe("1");
      expect(result.stdout).not.toContain("DEBIAN_INSTALL_PHASE=bootstrap-ca");
    });
    it("kills a request that ignores TERM after the grace period", () => {
      const f = fixture();
      // Keep this test small; production's force-kill grace remains 15 seconds.
      expect(source).toContain("--kill-after=15s");
      writeFileSync(
        f.script,
        f.body.replace("--kill-after=15s", "--kill-after=0.2s"),
      );
      const result = f.run({
        TEST_HANG: "1",
        TEST_IGNORE_TERM: "true",
        DEBIAN_INSTALL_TIMEOUT_SECONDS: "1",
      });
      expect(
        result.error,
        result.stderr + readFileSync(f.trace, "utf8"),
      ).toBeUndefined();
      expect(
        result.signal === "SIGKILL" || result.status === 137,
        result.stderr,
      ).toBe(true);
      expect(readFileSync(join(f.root, "count"), "utf8").trim()).toBe("1");
    });
    it.each([
      { DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS: "0" },
      { DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS: "601" },
      { DEBIAN_INSTALL_TIMEOUT_SECONDS: "0" },
      { DEBIAN_INSTALL_TIMEOUT_SECONDS: "3601" },
      { DEBIAN_ACQUIRE_TIMEOUT_SECONDS: "0" },
      { DEBIAN_ACQUIRE_TIMEOUT_SECONDS: "121" },
      { DEBIAN_ACQUIRE_RETRIES: "6" },
      { DEBIAN_ACQUIRE_RETRIES: "-1" },
      { DEBIAN_ACQUIRE_RETRIES: "1; echo unsafe" },
      { DEBIAN_INSTALL_TIMEOUT_SECONDS: "99999999999999999999999" },
    ])(
      "rejects malformed/out-of-range configuration %j before acquisition",
      (env) => {
        const f = fixture(),
          result = f.run(env);
        expect(result.status).toBe(64);
        expect(readFileSync(f.trace, "utf8")).toBe("");
      },
    );
    it("rejects snapshot path injection before writes or acquisition", () => {
      const f = fixture(),
        result = f.run({}, "../../outside");
      expect(result.status).toBe(64);
      expect(readFileSync(f.trace, "utf8")).toBe("");
    });
  },
);

it("both Dockerfiles use the same bounded helper without weakening archive/TLS verification", () => {
  for (const name of ["Dockerfile", "Dockerfile.base"]) {
    const dockerfile = readFileSync(`renderer/${name}`, "utf8");
    expect(dockerfile).toContain(
      "source=install-debian-packages.sh,target=/tmp/install-debian-packages.sh",
    );
    expect(dockerfile).toContain(
      'sh /tmp/install-debian-packages.sh "${DEBIAN_SNAPSHOT}"',
    );
    expect(dockerfile).toContain("ARG DEBIAN_INSTALL_TIMEOUT_SECONDS=1200");
    expect(dockerfile).toContain("ARG DEBIAN_ACQUIRE_TIMEOUT_SECONDS=30");
    expect(dockerfile).toContain("ARG DEBIAN_ACQUIRE_RETRIES=3");
    expect(dockerfile).toContain(" libwoff1 ");
    expect(dockerfile).not.toContain("apt-get");
  }
  for (const forbidden of [
    "trusted=yes",
    "--allow-unauthenticated",
    "Verify-Peer=false",
    "AllowInsecureRepositories",
    "Check-Date=false",
  ])
    expect(source).not.toContain(forbidden);
});
