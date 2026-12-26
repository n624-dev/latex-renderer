import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (path: string) => readFileSync(path, "utf8");
const helper = "deploy/ci/retry-download.mjs";
const release = read(".github/workflows/server-release.yml");
const daily = read(".github/workflows/renderer-image-daily.yml");

describe.skipIf(process.platform === "win32")("download boundaries", () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function fixture(name: string, body: string, preload = "") {
    root = mkdtempSync(join(tmpdir(), "download-"));
    writeFileSync(
      join(root, name),
      `#!/bin/sh
set -eu
echo "$*" >> "$TRACE"
${body}
`,
      { mode: 0o755 },
    );
    const trace = join(root, "trace");
    writeFileSync(trace, "");
    const clock = join(root, "clock.mjs");
    writeFileSync(
      clock,
      `
      import timers from "node:timers/promises";
      import { syncBuiltinESMExports } from "node:module";
      timers.setTimeout = async () => {};
      ${preload}
      syncBuiltinESMExports();
    `,
    );
    return (...args: string[]) => {
      const result = spawnSync(process.execPath, ["--import", clock, ...args], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, PATH: root, TMPDIR: root, TRACE: trace },
      });
      return {
        ...result,
        calls: read(trace).trim().split("\n").filter(Boolean),
      };
    };
  }

  it.each([92, 18, 60, 22, 23, 0])(
    "handles curl exit %i before hashing the archive",
    (code) => {
      const run = fixture(
        "curl",
        `
      while [ "$1" != --output ]; do shift; done
      if [ ! -f "$TRACE.first" ]; then
        echo partial > "$2"
        echo first > "$TRACE.first"
        exit ${code}
      fi
      test ! -e "$2"
      echo complete > "$2"
    `,
        `
      import fs from "node:fs";
      import { createHash } from "node:crypto";
      const open = fs.createReadStream;
      fs.createReadStream = (path) => {
        fs.appendFileSync(process.env.TRACE + ".checks", "check");
        return open(path);
      };
      if (${code} === 92) {
        const read = fs.promises.readFile;
        fs.promises.readFile = async (path, ...args) => {
          const data = await read(path, ...args);
          if (!String(path).endsWith("/node-runtime.json")) return data;
          const pin = JSON.parse(data);
          pin.sha256.amd64 = createHash("sha256").update("complete\\n").digest("hex");
          return JSON.stringify(pin);
        };
      }
    `,
      );
      writeFileSync(join(root, "trace.checks"), "");
      writeFileSync(
        join(root, "tar"),
        "#!/bin/sh\necho extracting >&2\nexit 1\n",
        { mode: 0o755 },
      );
      const result = run("deploy/apt/build-package.mjs", "amd64", root);
      expect(result.status).toBe(1);
      expect(result.calls).toHaveLength([92, 18].includes(code) ? 2 : 1);
      expect(read(join(root, "trace.checks"))).toBe(
        [92, 18, 0].includes(code) ? "check" : "",
      );
      if (code === 92) expect(result.stderr).toContain("extracting");
      if ([18, 0].includes(code))
        expect(result.stderr).toContain("pinned SHA-256");
      else expect(result.stderr).not.toContain("pinned SHA-256");
    },
  );

  it("discards a partial release asset before publishing the completed download", () => {
    const run = fixture(
      "gh",
      `
      while [ "$1" != --dir ]; do shift; done
      test ! -e "$2/client.zip"
      if [ ! -f "$TRACE.first" ]; then
        echo first > "$TRACE.first"
        echo partial > "$2/client.zip"
        echo 'unexpected EOF' >&2
        exit 1
      fi
      echo complete > "$2/client.zip"
    `,
    );
    const result = run(
      helper,
      "gh",
      "release",
      "download",
      "v1",
      "--pattern",
      "client.zip",
      "--dir",
      root,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toHaveLength(2);
    expect(read(join(root, "client.zip"))).toBe("complete\n");
  });

  it.each([
    ["", 0, 2],
    ["digest mismatch", 1, 1],
  ] as const)(
    "repeats a stalled download unless it reported %j",
    (message, status, attempts) => {
      const run = fixture(
        "docker",
        `
      if [ -f "$TRACE.first" ]; then exit 0; fi
      echo first > "$TRACE.first"
      if [ -n '${message}' ]; then echo '${message}' >&2; fi
      while :; do :; done
    `,
        `
      import child from "node:child_process";
      const spawn = child.spawnSync;
      child.spawnSync = (program, args, options) => spawn(program, args, { ...options, timeout: 200 });
    `,
      );
      const result = run(helper, "docker", "pull", "fixture");
      expect(result.calls).toHaveLength(attempts);
      expect(result.status).toBe(status);
      expect(result.stderr).toContain("docker pull timed out");
    },
  );

  it.each([
    ["gh api", "gh: Bad Gateway (HTTP 502)", 3],
    ["gh api", "HTTP 429: Too Many Requests", 3],
    ["gh api", "gh: Bad Gateway (HTTP 502)\npermission denied", 1],
    ["gh api", "gh: Forbidden (HTTP 403)", 1],
    ["gh api", "HTTP 404: Not Found", 1],
    ["gh api", "HTTP 404: unexpected EOF", 1],
    ["gh api", "HTTP 403\nunexpected EOF", 1],
    [
      "gh api",
      "Get https://api.github.com: dial tcp 192.0.2.1:443: connect: connection refused",
      3,
    ],
    ["gh api", "gh: HTTP 502: hash verification error", 1],
    ["gh api", "x509: certificate has expired", 1],
    ["gh api", "HTTP 502: signature mismatch", 1],
    [
      "gh attestation verify",
      'Get "https://api.github.com/": read: connection reset by peer',
      3,
    ],
    ["gh attestation verify", "verification failed: unexpected EOF", 1],
    ["gh attestation verify", "no matching attestations", 1],
    [
      "gh attestation verify",
      'attestation mismatch: Get "https://api.github.com/": EOF',
      1,
    ],
    ["gh attestation verify", "HTTP 503: Service Unavailable", 1],
    ["gh attestation verify", "invalid certificate: i/o timeout", 1],
    ["docker pull", "Error response from daemon: EOF", 3],
    [
      "docker pull",
      "unexpected status from HEAD request: 503 Service Unavailable",
      3,
    ],
    [
      "docker pull",
      "failed to copy: httpReadSeeker: failed open: unexpected status code from GET request to https://ghcr.io/v2/blob: 502 Bad Gateway",
      3,
    ],
    [
      "docker pull",
      "failed to copy: httpReadSeeker: failed open: unexpected status code from GET request to https://ghcr.io/v2/blob: 403 Forbidden",
      1,
    ],
    ["docker pull", "permission denied: EOF", 1],
    [
      "docker pull",
      "Error response from daemon: failed to verify digest: EOF",
      1,
    ],
    [
      "docker pull",
      "Error response from daemon: failed to register layer: unexpected EOF",
      1,
    ],
    ["docker pull", "digest mismatch: unexpected EOF", 1],
    ["docker pull", "manifest unknown", 1],
  ] as const)("limits %s on %s", (command, message, attempts) => {
    const run = fixture(
      command.split(" ")[0] ?? "",
      `echo '${message}' >&2; exit 1`,
    );
    const result = run(helper, ...command.split(" "), "fixture");
    expect(result.calls).toHaveLength(attempts);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it.each(["docker", "gh"])(
    "fits all %s download attempts and subsequent checks in the workflow",
    (program) => {
      const run = fixture(
        program,
        "",
        `
      import child from "node:child_process";
      import fs from "node:fs";
      const record = (ms) => fs.appendFileSync(process.env.TRACE, ms + "\\n");
      timers.setTimeout = async (ms) => record(ms);
      let attempts = 0;
      child.spawnSync = (_, args, { timeout }) => {
        record(timeout);
        return ++attempts < 3 ? {status: 1, stderr: "unexpected EOF"} : {status: 0, stderr: "", stdout: ""};
      };
    `,
      );
      const pull = program === "docker";
      const result = run(helper, program, pull ? "pull" : "api", "fixture");
      expect(result.status, result.stderr).toBe(0);
      expect(result.calls).toHaveLength(5);
      const minutes =
        result.calls.reduce((sum, time) => sum + Number(time), 0) / 60_000;
      type Step = { run?: string; "timeout-minutes"?: number };
      const { jobs } = parse(pull ? daily : release) as {
        jobs: Record<string, { steps: Step[]; "timeout-minutes": number }>;
      };
      // Each release verification loop covers eight archives. Draft upload also reads the release list.
      const calls = pull
        ? { "verify-public": 1, "build-base": 1 }
        : {
            build: 4,
            verify: 8,
            "client-migration": 4,
            winget: 4,
            homebrew: 4,
            "upload-draft": 9,
          };
      for (const [name, count] of Object.entries(calls)) {
        const job = jobs[name];
        if (!job) throw new Error("Missing download job " + name);
        const steps = job.steps.filter((step) => step.run?.includes(helper));
        expect(steps.length).toBeGreaterThan(0);
        const budget = count * minutes + (pull ? 10 : 15);
        const stepLimit = steps[0]?.["timeout-minutes"];
        if (stepLimit) expect(stepLimit, name).toBeGreaterThan(budget);
        expect(job["timeout-minutes"], name).toBeGreaterThanOrEqual(
          (stepLimit ?? budget) + 5,
        );
      }
    },
  );

  it("recovers from a cut Docker pull before inspection", () => {
    const run = fixture(
      "docker",
      `
      if [ ! -f "$TRACE.first" ]; then
        echo first > "$TRACE.first"
        echo 'Error response from daemon: EOF' >&2
        exit 1
      fi
    `,
    );
    const result = run(helper, "docker", "pull", "fixture");
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(["pull fixture", "pull fixture"]);
  });

  it("keeps partial paginated API output out of the next attempt", () => {
    const run = fixture(
      "gh",
      `
      if [ ! -f "$TRACE.first" ]; then
        echo first > "$TRACE.first"
        echo partial
        echo 'gh: Service Unavailable (HTTP 503)' >&2
        exit 1
      fi
      echo complete
    `,
    );
    const result = run(
      helper,
      "gh",
      "api",
      "--paginate",
      "repos/test/releases",
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("complete\n");
  });
});

it.skipIf(process.platform === "win32")(
  "does not create a draft on a failed lookup",
  () => {
    const lookup = release.match(
      /^ +(?:draft_id=|if ! gh api --paginate)[\s\S]+?^ +fi$/m,
    )?.[0];
    if (!lookup) throw new Error("Missing draft lookup");
    const result = spawnSync(
      "bash",
      [
        "-euc",
        `
    set -o pipefail
    RELEASE_TAG=v1.2.3
    rollout_note=fixture
    node() { return 1; }
    gh() { if [[ $1 == api ]]; then return 1; else echo created; fi; }
    ${lookup}
  `,
      ],
      { encoding: "utf8" },
    );
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  },
);

it("wraps only release reads and pulls", () => {
  for (const line of (release + daily).split("\n")) {
    if (
      /\b(gh (api|release download|attestation verify)|docker pull)\b/.test(
        line,
      )
    )
      expect(line).toContain(helper);
    if (/gh release (create|upload|edit)/.test(line))
      expect(line).not.toContain(helper);
  }
});
