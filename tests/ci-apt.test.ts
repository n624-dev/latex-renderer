import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { installCiPackages } from "../deploy/ci/docker-repository.mjs";

const read = (path: string) => readFileSync(path, "utf8");
const installer = read("deploy/scripts/install-host.sh");
const aptBody = installer
  .split("corepack-check >/dev/null\n")[1]
  ?.split("\ninstall -d")[0];
const helper = "deploy/ci/prepare-apt.sh";

describe.skipIf(process.platform !== "linux")(
  "host package preparation",
  () => {
    it("bounds stalled transfers on both normal installer commands", () => {
      const result = spawnSync(
        "bash",
        [
          "-euc",
          `
      source_root=/nonexistent
      apt-get() { echo "$*"; }
      ${aptBody}
    `,
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      const commands = result.stdout.trim().split("\n");
      expect(commands).toHaveLength(2);
      for (const command of commands) {
        expect(command).toContain("Acquire::Retries=3");
        expect(command).toContain("Acquire::http::Timeout=30");
        expect(command).toContain("Acquire::https::Timeout=30");
        expect(command).not.toContain("--no-download");
      }
    });

    it.each([false, true])(
      "isolates an 11-minute fetch from setup (signature failure %s)",
      (fail) => {
        const root = mkdtempSync(join(tmpdir(), "ci-apt-"));
        try {
          for (const directory of [
            "sources.list.d",
            "apt.conf.d",
            "deploy/scripts",
          ])
            mkdirSync(join(root, directory), { recursive: true });
          for (const name of [
            "microsoft-prod.list",
            "microsoft-prod.sources",
            "vendor.list",
            "ubuntu.sources",
          ])
            writeFileSync(join(root, "sources.list.d", name), name);
          writeFileSync(
            join(root, "deploy/scripts/install-host.sh"),
            installer,
          );
          // As written by the hosted runner image, priorities included.
          writeFileSync(
            join(root, "apt-mirrors.txt"),
            "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n",
          );
          const prepare = read(helper).replaceAll("/etc/apt", root);
          const result = spawnSync(
            "bash",
            [
              "-euc",
              `
        source_root=$PWD
        budget=1800
        apt-get() {
          echo "$*" >> trace
          [[ ! -f sources.list.d/microsoft-prod.list && ! -f sources.list.d/microsoft-prod.sources && ! -f sources.list.d/vendor.list ]] || return 100
          [[ -f sources.list.d/ubuntu.sources ]] || return 101
          if [[ $1 == update ]]; then return ${fail ? 100 : 0}; fi
          if [[ "$*" == *--download-only* ]]; then
            ((budget >= 660)) || return 124
            touch cached
          else
            [[ -f cached && "$*" == *--no-download* ]] || return 124
          fi
        }
        sudo() { return 99; }
        (
          set -- host "$source_root"
          ${prepare.replaceAll("(( EUID != 0 ))", "false")}
        )
        budget=600
        set --
        ${aptBody}
      `,
            ],
            {
              cwd: root,
              encoding: "utf8",
              env: {
                ...process.env,
                GITHUB_ACTIONS: "true",
                RUNNER_ENVIRONMENT: "github-hosted",
              },
            },
          );
          expect(result.status, result.stderr).toBe(fail ? 100 : 0);
          const trace = read(join(root, "trace")).trim().split("\n");
          expect(trace).toHaveLength(fail ? 1 : 3);
          if (!fail) {
            expect(trace[1]?.split(" acl ")[1]).toBe(
              trace[2]?.split(" acl ")[1]?.split(" --no-download")[0],
            );
            expect(trace[1]).toContain("libarchive-tools unzip");
          }
          const config = read(join(root, "apt.conf.d/99-ci-downloads"));
          expect(config).toContain('Acquire::Retries "3"');
          expect(config).toContain('Acquire::http::Timeout "30"');
          expect(config).not.toMatch(
            /AllowUnauthenticated|Check-Valid-Until|trusted=yes/,
          );
          expect(read(join(root, "apt-mirrors.txt"))).toBe(
            "https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://azure.archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n",
          );
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    );
  },
);

it("restricts workflow sources before APT and prepares both hosts outside the setup timeout", () => {
  for (const name of readdirSync(".github/workflows")) {
    const workflow = read(join(".github/workflows", name));
    expect(workflow, name).not.toMatch(/apt-get update/);
    if (workflow.includes("sudo apt-get install"))
      expect(workflow, name).toContain("bash " + helper);
  }
  for (const name of ["fresh-setup-preflight", "provision-update-host"]) {
    const script = read(`deploy/ci/${name}.mjs`);
    expect(script).toMatch(
      /prepare-apt\.sh[^]*?"host", sealed[^]*?1_800_000[^]*?install-host\.sh/,
    );
    expect(script).toMatch(/timeout: 600_?000/);
  }
});

it.each([
  ["ci", "webkit-touch", 20],
  ["ci", "validate", 25],
  ["release-browser-validation", "webkit-touch", 20],
] as const)(
  "reserves test time after a slow browser install in %s %s",
  (file, id, budget) => {
    type Step = { run?: string; "timeout-minutes"?: number };
    const workflow = parse(read(`.github/workflows/${file}.yml`)) as {
      jobs: Record<string, { steps: Step[]; "timeout-minutes": number }>;
    };
    const job = workflow.jobs[id];
    if (!job) throw new Error("Missing browser job");
    const install = job.steps.find((step) =>
      step.run?.includes("playwright install"),
    );
    const test = job.steps.find((step) =>
      step.run?.includes("test:browser:built"),
    );
    const time = install?.["timeout-minutes"] ?? 0;
    const build = job.steps.find((step) =>
      step.run?.includes(
        id === "validate"
          ? "pnpm build:workspaces"
          : "pnpm --filter @latex-renderer/web",
      ),
    );
    let remaining = job["timeout-minutes"];
    for (const [step, elapsed] of [
      [build, 10],
      [install, 30],
      [test, budget],
    ] as const) {
      if (!step) throw new Error("Missing browser build, installation or test");
      expect(
        Math.min(remaining, step["timeout-minutes"] ?? remaining),
      ).toBeGreaterThanOrEqual(elapsed);
      remaining -= elapsed;
    }
    // Checkout and tool setup, plus validation's regression and packaging steps.
    const overhead = id === "validate" ? 30 : 5;
    expect(remaining).toBeGreaterThanOrEqual(overhead);
    expect(time).toBeGreaterThan(19);
    expect(job["timeout-minutes"]).toBeGreaterThanOrEqual(
      time + budget + (build?.["timeout-minutes"] ?? 10) + overhead,
    );
    expect(test?.["timeout-minutes"]).toBe(budget);
    expect(test?.run).not.toMatch(/retry|playwright install/);
  },
);

it.each([
  ["fresh-setup-preflight", "", ["nginx", "docker-ce-rootless-extras"]],
  ["provision-update-host", "", ["nginx", "docker-ce-rootless-extras"]],
  [
    "provision-update-host",
    "docker",
    [
      "nginx",
      "docker-ce",
      "docker-ce-cli",
      "docker-buildx-plugin",
      "docker-ce-rootless-extras",
    ],
  ],
  [
    "compact-engine-comparison",
    "",
    ["podman", "catatonit", "uidmap", "dbus-user-session", "fuse-overlayfs"],
  ],
] as const)(
  "isolates an 11-minute download for %s (%s)",
  (name, container, packages) => {
    const source = read(`deploy/ci/${name}.mjs`);
    const update =
      name === "compact-engine-comparison"
        ? '"update"]);'
        : "await configureDockerRepository(run);";
    expect(source).toContain(update);
    const start = source.indexOf(update) + update.length;
    const install = source.slice(start, source.indexOf(";", start) + 1);
    const calls: string[][] = [];
    const run = (
      program: string,
      args: string[],
      { timeout = 600_000 } = {},
    ) => {
      expect(program).toBe("/usr/bin/apt-get");
      calls.push(args);
      if (!args.includes("--no-download") && timeout < 660_000)
        throw new Error("Transfer interrupted");
      if (args.includes("--no-download")) expect(timeout).toBe(600_000);
    };
    runInNewContext(install, {
      run,
      installCiPackages,
      process: { env: { container } },
    });
    const base = ["install", "--no-install-recommends", "-y", ...packages];
    expect(calls).toEqual([
      [...base, "--download-only"],
      [...base, "--no-download"],
    ]);
  },
);

it("stops before package configuration on a hash mismatch", () => {
  let attempts = 0;
  expect(() =>
    installCiPackages(() => {
      attempts++;
      throw new Error("hash mismatch");
    }, ["nginx"]),
  ).toThrow("hash mismatch");
  expect(attempts).toBe(1);
});

type Step = {
  run?: string;
  if?: string;
  env?: Record<string, string>;
  "timeout-minutes"?: number | string;
};
type Job = {
  steps: Step[];
  "timeout-minutes": number;
  strategy: { matrix: { baseline: string } };
};
function hosts(file: string) {
  const { jobs } = parse(read(`.github/workflows/${file}.yml`)) as {
    jobs: { verify: Job; "update-e2e": Job };
  };
  const job = jobs["update-e2e"];
  const provision = job.steps.find((step) =>
    step.run?.includes("provision-update-host.mjs"),
  );
  const update = job.steps.find((step) =>
    step.run?.includes("deploy/ci/update-e2e.mjs"),
  );
  if (!provision?.run || !update?.run)
    throw new Error("Missing update host steps");
  const budget = (idle: boolean, elapsed: number) => {
    if (typeof update["timeout-minutes"] === "number")
      return update["timeout-minutes"];
    expect(update["timeout-minutes"]).toBe(
      "${{ fromJSON(steps.provision.outputs.update_minutes) }}",
    );
    expect(update.env?.UPDATE_MINUTES).toBe(
      "${{ steps.provision.outputs.update_minutes }}",
    );
    expect(provision.env?.MEASURE_IDLE).toBe(
      "${{ matrix.baseline == 'idle' }}",
    );
    const script = provision.run?.match(
      /minutes=\d+\nif .*; fi\necho "update_minutes=\$minutes"/,
    )?.[0];
    if (!script) throw new Error("Missing idle host budget");
    const output = execFileSync(
      "bash",
      [
        "-euc",
        `
      unset SECONDS
      MEASURE_IDLE=${String(idle)} SECONDS=${elapsed * 60}
      ${script}
    `,
      ],
      { encoding: "utf8" },
    );
    return Number(output.split("=")[1]);
  };
  return {
    job,
    provision: Number(provision["timeout-minutes"]),
    update,
    budget,
    verify: jobs.verify,
  };
}

it.each(["server-release", "server-update-validation"])(
  "shares the remaining time across four predecessor Applies in %s",
  async (file) => {
    const { job, provision, update, budget, verify } = hosts(file);
    const setup = verify.steps.find((step) =>
      step.run?.includes("fresh-setup-preflight.mjs"),
    );
    const setupMinutes = Number(setup?.["timeout-minutes"]);
    for (const limit of [setupMinutes, provision])
      expect(limit).toBeGreaterThan(2 * 30 + 4 * 10);
    expect(verify["timeout-minutes"]).toBeGreaterThan(
      setupMinutes + (file === "server-release" ? 100 : 30),
    );
    expect(verify["timeout-minutes"]).toBeLessThanOrEqual(360);
    const minutes = budget(false, provision);
    expect(minutes).toBe(220);
    expect(job["timeout-minutes"]).toBeGreaterThan(provision + minutes);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(360);

    const { requireAppliedOperation } =
      await import("../deploy/ci/installed-update-apply.mjs");
    const { performance } = await import("node:perf_hooks");
    const seconds = update.run?.match(
      /TRANSITION_PHASE_SECONDS="([^"]+)"/,
    )?.[1];
    const limit =
      typeof update["timeout-minutes"] === "number"
        ? Number(update.env?.UPDATE_MINUTES)
        : minutes;
    const remaining =
      seconds &&
      execFileSync(
        "bash",
        [
          "-euc",
          `unset SECONDS; UPDATE_MINUTES=${limit} SECONDS=60; echo "${seconds}"`,
        ],
        { encoding: "utf8" },
      ).trim();
    const root = mkdtempSync(join(tmpdir(), "ci-hops-"));
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubEnv("TRANSITION_PHASE_SECONDS", remaining);
    try {
      for (const version of ["1.7.2", "1.7.3", "1.7.4", "candidate"]) {
        const id = "updop_" + version.replaceAll(".", "_");
        const operation = { id, type: "apply", requestedVersion: version };
        const save = (status: string) =>
          writeFileSync(
            join(root, id + ".json"),
            JSON.stringify({
              ...operation,
              status,
              error: null,
              finishedAt: new Date(0).toISOString(),
            }),
          );
        save("running");
        const started = now;
        const hop = requireAppliedOperation({
          release: { version, tag: "v" + version },
          operationsRoot: root,
          call: () =>
            Promise.resolve({ id, activeOperationId: null, lastError: null }),
          wait: () => {
            now += 60_000;
            if (now - started === 55 * 60_000) save("succeeded");
            return Promise.resolve();
          },
        });
        if (version === "candidate")
          await expect(hop).rejects.toThrow(/updop_candidate.*running/);
        else await hop;
      }
      expect(now).toBe((minutes - 1 - 5) * 60_000);
    } finally {
      clock.mockRestore();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("reserves three quiet hours on a separate opt-in installed host after slow provisioning", () => {
  const { job, provision, update, budget } = hosts("server-update-validation");
  const observation = job.steps.find((step) =>
    step.run?.includes("compact-idle-benchmark.py"),
  );
  for (const elapsed of [10, provision]) {
    const minutes = budget(true, elapsed);
    expect(minutes).toBeGreaterThan(0);
    const remaining = job["timeout-minutes"] - elapsed - minutes;
    expect(remaining).toBeGreaterThan(3 * 60);
    expect(Number(observation?.["timeout-minutes"])).toBeGreaterThan(3 * 60);
    expect(remaining).toBeGreaterThan(Number(observation?.["timeout-minutes"]));
  }
  expect(observation?.if).toBe("matrix.baseline == 'idle'");
  expect(job.strategy.matrix.baseline).toContain(
    `inputs.measure_idle && ',"idle"' || ''`,
  );
  expect(update.env?.CI_UPDATE_BASELINE).toContain(
    "matrix.baseline == 'idle' && 'installed'",
  );
});
