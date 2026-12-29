import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  checkMembers,
  helperAccess,
  onlineAccess,
} from "../deploy/ci/test-hosts/ingress-access.mjs";
import { rehearsalJournal } from "../deploy/ci/test-hosts/ingress-fixture.mjs";
import { validateIngressReloadJournal } from "../deploy/scripts/ingress-reload.mjs";
import { standaloneEnvironment } from "../deploy/ci/standalone-fixture.mjs";

it("seeds a recognized historical pair without including fixture secrets", () => {
  const original = standaloneEnvironment(readFileSync(".env.example", "utf8"));
  const { journal, environment } = rehearsalJournal(
    original,
    901,
    "fixture-certificate",
    "fixture-key",
  );
  expect(validateIngressReloadJournal(journal)).toEqual(journal);
  expect(journal.phase).toBe("committed");
  expect(journal.before.nginx).not.toBe(journal.after.nginx);
  expect(journal.after.nginx).toContain("127.0.0.1:8443");
  expect(environment).toContain(
    "PUBLIC_ORIGIN=https://latex-renderer-ci.test:8443",
  );
  expect(JSON.stringify(journal)).not.toMatch(
    /fixture-certificate|fixture-key|BEGIN |DATABASE_PATH/,
  );
  expect(() =>
    rehearsalJournal(environment, 901, "certificate", "key"),
  ).toThrow();
});

it("requires exact two-way service membership and readable cross-user procfs", () => {
  const group = "/system.slice/latex-renderer-ingress.service";
  const files = new Map([
    ["/sys/fs/cgroup" + group + "/cgroup.procs", "42\n41\n"],
    ["/proc/41/cgroup", "0::" + group + "\n"],
    ["/proc/42/cgroup", "0::" + group + "\n"],
  ]);
  const directory = {
    dev: 1n,
    ino: 2n,
    uid: 0n,
    mode: 0o755n,
    isDirectory: () => true,
  };
  const inspect = () => {
    checkMembers(
      {
        lstatSync: () => directory,
        readFileSync: (path: string) => {
          if (!files.has(path)) throw new Error("unreadable");
          return files.get(path);
        },
      },
      41,
      42,
    );
  };
  expect(inspect).not.toThrow();
  directory.mode = 0o775n;
  expect(inspect).toThrow();
  directory.mode = 0o755n;
  for (const [path, contents] of [...files]) {
    files.delete(path);
    expect(inspect).toThrow();
    files.set(path, contents + "43\n");
    expect(inspect).toThrow();
    files.set(path, contents);
  }
  files.set("/proc/42/cgroup", "0::/other.service\n");
  expect(inspect).toThrow();
});

it("keeps fixture execution out of source checkouts and release dispatch", async () => {
  await expect(helperAccess()).rejects.toThrow();
  await expect(onlineAccess()).rejects.toThrow();
  const workflow = (name: string) =>
    readFileSync(".github/workflows/" + name + ".yml", "utf8");
  expect(workflow("server-release")).not.toContain("ingress_rehearsal");
  expect(workflow("installed-transition")).toMatch(
    /ingress_rehearsal:\s+type: boolean\s+default: false/,
  );
  expect(workflow("server-update-validation")).toContain(
    "inputs.ingress_rehearsal && inputs.baseline == 'transition'",
  );
});

it("requires two restarts and the separate expiry check on branch validation only", () => {
  const driver = (workflow: string, refuse = false) =>
    spawnSync(
      "bash",
      [
        "-euc",
        `
      name=fixture mode=compact label=ubuntu CI_ARCHITECTURE=amd64 RUNNER_TEMP=unused
      RELEASE_TAG=v1 SOURCE_COMMIT=fake fixture_dir=. INGRESS_REHEARSAL=true
      GITHUB_WORKFLOW_REF=$1 GITHUB_REF=refs/heads/branch
      wait_for_boot() { echo boot; }
      guest() { if [[ $1 == dpkg ]]; then echo amd64; fi; }
      restart_host() { echo restart; }
      copy_evidence() { :; }
      jq() { echo "$*"; }
      run_docker() {
        if [[ $* == *--workdir* ]]; then echo "$stage"
        elif [[ $* == *"ingress_evidence.py expired" ]]; then echo expired; return "$failure"
        fi
      }
      failure=$2
      source deploy/ci/test-hosts/transition-container.sh
    `,
        "fixture",
        workflow,
        refuse ? "1" : "0",
      ],
      { encoding: "utf8", timeout: 5000 },
    );
  const branch =
    "repo/.github/workflows/server-update-validation.yml@refs/heads/branch";
  const success = driver(branch);
  expect(success.status, success.stderr).toBe(0);
  expect(success.stdout.split("\n").slice(0, 6)).toEqual([
    "provision",
    "pause",
    "restart",
    "apply",
    "restart",
    "expired",
  ]);
  expect(success.stdout).toContain("ingress-evidence.jq");
  expect(success.stdout).not.toContain("recovered");
  for (const result of [driver("release"), driver(branch, true)]) {
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("evidence.jq");
  }
});

it.skipIf(!process.env.CI || process.platform !== "linux")(
  "checks the disposable host evidence contracts without starting a guest",
  () => {
    for (const pattern of ["test_ingress_evidence.py", "test_transition.py"]) {
      const result = spawnSync(
        "python3",
        [
          "-I",
          "-B",
          "-S",
          "-m",
          "unittest",
          "discover",
          "-s",
          "deploy/ci/test-hosts",
          "-p",
          pattern,
        ],
        {
          encoding: "utf8",
          timeout: 10000,
          env: { ...process.env, TMPDIR: process.env.RUNNER_TEMP ?? tmpdir() },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toMatch(/Ran [1-9]\d* tests? in /);
    }
  },
);
