import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const scripts = (path: string) =>
  (JSON.parse(read(path)) as { scripts: Record<string, string> }).scripts;

function workflowStepRun(workflow: string, name: string): string {
  const step = workflow
    .split(/^ {6}- /m)
    .find((candidate) => candidate.startsWith(`name: ${name}\n`));
  const block = step?.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)?.[1];
  if (block === undefined) throw new Error(`Missing workflow step: ${name}`);
  return block
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
}

describe("MCPB required check", () => {
  const workflow = read(".github/workflows/mcpb.yml");

  it("runs the gate on every PR, merge group, and main push", () => {
    expect(workflow.split("\npermissions:")[0]).toBe(
      "name: mcpb\n\non:\n  pull_request:\n  merge_group:\n    types: [checks_requested]\n  push:\n    branches: [main]\n",
    );
    expect(workflow).toContain(
      "\n  mcpb-gate:\n    name: mcpb-gate\n    if: always()\n    needs: [path-check, clean-install]\n",
    );
    expect(workflow).toContain(
      "PATH_RESULT: ${{ needs.path-check.result }}\n" +
        "          REQUIRED: ${{ needs.path-check.outputs.required }}\n" +
        "          INSTALL_RESULT: ${{ needs.clean-install.result }}",
    );
    expect(workflow).toContain(
      "\n  clean-install:\n    needs: path-check\n" +
        "    if: ${{ !cancelled() && (github.event_name == 'push' || " +
        "(needs.path-check.result == 'success' && needs.path-check.outputs.required == 'true')) }}\n",
    );
    expect(workflow).toContain("required: ${{ steps.paths.outputs.required }}");
    expect(workflow).toContain("github.event.pull_request.base.sha");
    expect(workflow).toContain("github.event.pull_request.head.sha");
    for (const action of workflow.matchAll(/^\s+- uses: (\S+)/gm)) {
      expect(action[1]).toMatch(/^(?:\.\/|[^@]+@[a-f0-9]{40}$)/);
    }
  });

  it
    .skipIf(process.platform === "win32")
    .each(["pull_request", "merge_group", "push"])(
    "accepts only determinate passing job results on %s",
    (event) => {
      const script = workflowStepRun(workflow, "Verify MCPB results");
      const results = [
        "success",
        "failure",
        "cancelled",
        "timed_out",
        "skipped",
        "unknown",
        "",
      ];
      const combinations = results.flatMap((pathResult) =>
        results.flatMap((installResult) =>
          ["true", "false", "unknown", ""].map((required) => ({
            pathResult,
            installResult,
            required,
          })),
        ),
      );
      const result = spawnSync(
        "bash",
        [
          "-c",
          `while IFS=: read -r PATH_RESULT INSTALL_RESULT REQUIRED; do
            (
              ${script}
            ) >/dev/null
            printf '%s\\n' "$?"
          done`,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_NAME: event },
          input:
            combinations
              .map(({ pathResult, installResult, required }) =>
                [pathResult, installResult, required].join(":"),
              )
              .join("\n") + "\n",
        },
      );
      expect(result.status, result.stderr).toBe(0);
      const exitCodes = result.stdout.trim().split("\n");
      expect(exitCodes).toHaveLength(combinations.length);
      combinations.forEach((combination, index) => {
        const { pathResult, installResult, required } = combination;
        const passes =
          pathResult === "success" &&
          ((installResult === "success" &&
            (required === "true" || required === "false")) ||
            (event !== "push" &&
              installResult === "skipped" &&
              required === "false"));
        expect(exitCodes[index], JSON.stringify(combination)).toBe(
          passes ? "0" : "1",
        );
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "uses the event commits and fails closed when a diff cannot be computed",
    () => {
      const script = workflowStepRun(workflow, "Check MCPB paths");
      const root = mkdtempSync(join(tmpdir(), "ci-mcpb-paths-"));
      const output = join(root, "output");
      const gitEnv = {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      };
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, {
          cwd: root,
          encoding: "utf8",
          env: gitEnv,
        });
        expect(result.status, result.stderr).toBe(0);
        return result.stdout.trim();
      };
      const check = (base: string, head: string, event = "pull_request") => {
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-c", script], {
          cwd: root,
          env: {
            ...gitEnv,
            BASE_SHA: base,
            HEAD_SHA: head,
            GITHUB_EVENT_NAME: event,
            GITHUB_OUTPUT: output,
          },
        });
        return [result.status, readFileSync(output, "utf8").trim()];
      };
      try {
        git("init", "-b", "main");
        git("config", "user.name", "CI fixture");
        git("config", "user.email", "ci@example.com");
        git("commit", "--allow-empty", "-m", "Common ancestor");
        git("checkout", "-b", "pr");
        mkdirSync(join(root, "client", "nested"), { recursive: true });
        mkdirSync(join(root, "pnpm-lock.yaml"));
        writeFileSync(
          join(root, "client", "nested", "foo-mcpb.mjs"),
          "fixture",
        );
        writeFileSync(join(root, "pnpm-lock.yaml", "fixture"), "fixture");
        git("add", "client", "pnpm-lock.yaml");
        git("commit", "-m", "Unrelated nested files");
        const unrelated = git("rev-parse", "HEAD");
        git("mv", "client/nested/foo-mcpb.mjs", "client/foo-mcpb.mjs");
        git("commit", "-m", "Move into a covered path");
        const related = git("rev-parse", "HEAD");
        git("mv", "client/foo-mcpb.mjs", "foo.mjs");
        git("commit", "-m", "Move out of a covered path");
        const renamed = git("rev-parse", "HEAD");
        git("checkout", "main");
        writeFileSync(join(root, "package.json"), "{}");
        git("add", "package.json");
        git("commit", "-m", "Base-only change to a covered file");
        const base = git("rev-parse", "HEAD");
        expect(check(base, unrelated)).toEqual([0, "required=false"]);
        expect(check(base, related)).toEqual([0, "required=true"]);
        expect(check(related, renamed)).toEqual([0, "required=true"]);
        expect(check("", renamed)).toEqual([1, ""]);
        expect(check(base, "0".repeat(40))).toEqual([128, ""]);
        expect(check("", "", "push")).toEqual([0, "required=true"]);

        git("checkout", "--orphan", "unrelated");
        git("commit", "--allow-empty", "-m", "No merge base");
        expect(check(base, git("rev-parse", "HEAD"))).toEqual([1, ""]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe("cache-free CI validation", () => {
  it("exercises metadata-only registry cleanup on both native Linux CI runners", () => {
    const workflow = read(".github/workflows/ci.yml");
    expect(
      workflow.match(/run: node deploy\/ci\/check-base-index\.mjs/g),
    ).toHaveLength(2);
    expect(workflow.match(/CI_BASE_INDEX_PROBE: "1"/g)).toHaveLength(2);
  });
  it.skipIf(process.platform === "win32")(
    "rejects branches, malformed versions and shell text before release checkout",
    () => {
      const workflow = read(".github/workflows/release-browser-validation.yml");
      const script = workflowStepRun(
        workflow,
        "Validate requested release tag",
      );
      for (const tag of ["v1.5.2", "v1.5.2-rc.3"])
        expect(
          spawnSync("bash", ["-c", script], {
            env: { ...process.env, TARGET_TAG: tag },
          }).status,
          tag,
        ).toBe(0);
      for (const tag of [
        "main",
        "",
        "v01.5.2",
        "v1.5.2-rc.0",
        "v1.5.2-beta.1",
        "v1.5.2;exit 0",
        "$(exit 0)",
      ])
        expect(
          spawnSync("bash", ["-c", script], {
            env: { ...process.env, TARGET_TAG: tag },
          }).status,
          tag,
        ).not.toBe(0);
    },
  );

  it("binds supplemental WebKit acceptance to the requested release code, not the workflow branch", () => {
    const workflow = read(".github/workflows/release-browser-validation.yml");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("ref: ${{ inputs.version }}");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("ci.release_browser_source");
    expect(workflow).toContain('"rev-parse","HEAD"');
    expect(workflow).toContain("version,tag.slice(1)");
    expect(workflow).toContain('TEST_BROWSER_TOUCH: "1"');
    expect(workflow).toContain("pnpm test:browser:built");
    expect(workflow).toContain("--frozen-lockfile");
    const buildStep = "Install and build Web test dependencies without a cache";
    expect(workflowStepRun(workflow, buildStep)).toBe(
      workflowStepRun(read(".github/workflows/ci.yml"), buildStep),
    );
    expect(workflowStepRun(workflow, buildStep)).toContain(
      "--filter '@latex-renderer/admin-api^...'",
    );
    expect(workflowStepRun(workflow, buildStep)).toContain(
      "--filter '@latex-renderer/remote-mcp^...' build",
    );
    expect(workflow).not.toContain("continue-on-error");
    expect(workflow).not.toContain("actions/cache");
    expect(workflow).not.toContain("contents: write");
  });

  it.skipIf(process.platform === "win32")(
    "uses the same signed Ubuntu archive route in both WebKit workflows",
    () => {
      const commands = ["ci", "release-browser-validation"].map((name) => {
        const workflow = read(`.github/workflows/${name}.yml`);
        return workflowStepRun(
          workflow,
          "Install WebKit and its disposable-runner prerequisites",
        );
      });
      expect(commands[0]).toBe(commands[1]);
      const command = commands[0];
      if (command === undefined)
        throw new Error("Missing Ubuntu mirror command");
      const root = mkdtempSync(join(tmpdir(), "ci-ubuntu-mirror-"));
      try {
        const file = join(root, "mirrors.txt");
        writeFileSync(
          file,
          "http://azure.archive.ubuntu.com/ubuntu/\nhttps://azure.archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\n",
        );
        const script = command
          .replaceAll("/etc/apt/apt-mirrors.txt", file)
          .replace("sudo sed", "sed")
          .replace("pnpm exec playwright install --with-deps webkit", "");
        expect(spawnSync("sh", ["-eu", "-c", script]).status).toBe(0);
        expect(readFileSync(file, "utf8")).toBe(
          "https://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\n",
        );
        for (const unsafe of [
          "trusted=yes",
          "AllowUnauthenticated",
          "Check-Valid-Until",
          "--allow-unauthenticated",
        ])
          expect(script).not.toContain(unsafe);
        rmSync(file);
        expect(spawnSync("sh", ["-eu", "-c", script]).status).not.toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("builds fresh once and retains every pnpm check phase and distribution verification", () => {
    const workflow = read(".github/workflows/ci.yml");
    const commands = [
      "pnpm typecheck",
      "pnpm build:workspaces",
      "pnpm check:docs",
      "pnpm test",
      "pnpm lint",
      "pnpm test:browser:built",
      "pnpm verify:mcpb",
    ];
    let previous = -1;
    for (const command of commands) {
      const index = workflow.indexOf(`-- ${command}\n`);
      expect(index, command).toBeGreaterThan(previous);
      previous = index;
    }
    expect(workflow.match(/-- pnpm build:workspaces\n/g)).toHaveLength(1);
    expect(workflow).not.toContain("run: pnpm build\n");
    expect(workflow).not.toContain(
      "--filter @latex-renderer/gateway-worker build",
    );
    expect(workflow).not.toContain("actions/cache");
    expect(workflow).not.toContain("cache-from:");
    expect(workflow).toContain("--with-deps --only-shell chromium");
    expect(workflow).toContain("Scan repository history for secrets");
  });

  it.each(["ci", "security"])("isolates each %s merge-queue run", (name) => {
    const workflow = read(`.github/workflows/${name}.yml`);
    expect(workflow).toContain("  merge_group:\n    types: [checks_requested]");
    expect(workflow).toContain(
      "github.event_name == 'merge_group' && format('merge-group-{0}', github.run_id) || github.ref",
    );
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.event_name != 'merge_group' }}",
    );
  });

  it("recursive build still creates both Worker bundles and signed client assets", () => {
    const root = scripts("package.json");
    expect(root["build:workspaces"]).toBe("pnpm -r build");
    const publicWeb = scripts("apps/public-web/package.json");
    expect(publicWeb.build).toContain("pnpm build:assets");
    expect(publicWeb.build).toContain("wrangler deploy --dry-run");
    expect(publicWeb.build).toContain("pnpm check:preview");
    expect(publicWeb["build:assets"]).toContain(
      "pnpm --dir ../.. build:client",
    );
    expect(root["build:client"]).toContain(
      "node client/build-client.mjs && node client/build-mcpb.mjs",
    );
    expect(scripts("apps/gateway-worker/package.json").build).toContain(
      "--dry-run",
    );
    expect(root["test:browser:built"]).toBe(
      "vitest run --config vitest.browser.config.ts",
    );
    expect(root["test:browser"]).toContain(
      "pnpm --filter @latex-renderer/web build &&",
    );
  });

  it.each(["server-release", "server-update-validation"])(
    "%s checks fresh distributions without regenerating the same signed assets",
    (name) => {
      const workflow = read(`.github/workflows/${name}.yml`);
      expect(scripts("package.json").check).toContain("pnpm build:workspaces");
      expect(workflow.match(/^\s+pnpm check$/gm)).toHaveLength(1);
      expect(workflow).not.toMatch(/^\s+pnpm build:client$/m);
      const check = workflow.indexOf("          pnpm check\n");
      const verify = workflow.indexOf("          pnpm verify:mcpb\n");
      const bundle = workflow.indexOf(
        "          sh deploy/scripts/build-server-release-assets.sh",
      );
      expect(verify).toBeGreaterThan(check);
      expect(bundle).toBeGreaterThan(verify);
      expect(workflow).toContain("--frozen-lockfile");
      expect(workflow).toContain("actions/attest-build-provenance");
      expect(workflow).not.toContain("actions/cache");
    },
  );

  it("disables implicit Trivy Actions caches without skipping scanners", () => {
    for (const path of ["security", "renderer-image"]) {
      const workflow = read(`.github/workflows/${path}.yml`);
      const trivy = workflow.slice(
        workflow.indexOf("uses: aquasecurity/trivy-action"),
      );
      expect(trivy).toMatch(/with:\n\s+cache: false/);
      expect(trivy).toContain("skip-setup-trivy: true");
      expect(workflow).toContain("sha256sum --strict --check -");
      expect(workflow).toContain("--retry 3 --retry-all-errors");
      expect(trivy).toContain("scanners: vuln,misconfig,secret");
      expect(trivy).toContain("severity: HIGH,CRITICAL");
    }
  });

  it("retains daily and manual cache cleanup, not one job per completed workflow", () => {
    const cleanup = read(".github/workflows/actions-cache-cleanup.yml");
    expect(cleanup).toContain("schedule:");
    expect(cleanup).toContain("workflow_dispatch:");
    expect(cleanup).not.toContain("workflow_run:");
    expect(cleanup).toContain("gh cache delete --all --succeed-on-no-caches");
    expect(cleanup).not.toContain("actions/checkout");
    expect(cleanup).not.toContain("gh api");
  });
});
