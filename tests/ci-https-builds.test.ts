import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import { selectPredecessor } from "../deploy/ci/https-builds.mjs";

const commit = "a".repeat(40);
const repository = { full_name: "n624-dev/latex-renderer" };
const current = { runId: 102, runNumber: 43 };
const run = {
  id: 101,
  run_number: 42,
  run_attempt: 2,
  repository,
  head_repository: repository,
  path: ".github/workflows/server-update-validation.yml",
  head_branch: "test/v1.13-hosts",
  head_sha: commit,
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
};
const artifact = {
  id: 765,
  name: "update-validation-101-2",
  expired: false,
  workflow_run: { id: run.id, head_sha: commit, head_branch: run.head_branch },
  digest: "sha256:" + "b".repeat(64),
};
const runs = { total_count: 1, workflow_runs: [run] };
const assets = { total_count: 1, artifacts: [artifact] };

it("looks up only the first parent's successful branch run and exact verified attempt", () => {
  const get = vi.fn().mockReturnValueOnce(runs).mockReturnValueOnce(assets);
  expect(selectPredecessor(commit, current, get)).toEqual({
    commit,
    runId: 101,
    attempt: 2,
    artifactId: 765,
    artifactDigest: artifact.digest,
  });
  expect(get.mock.calls).toEqual([
    [
      `workflows/server-update-validation.yml/runs?branch=test%2Fv1.13-hosts&event=workflow_dispatch&head_sha=${commit}&status=success&per_page=2`,
    ],
    ["runs/101/artifacts?name=update-validation-101-2&per_page=2"],
  ]);
});

it.each([
  { id: 102 },
  { run_number: 43 },
  { run_number: 44 },
  { run_attempt: 0 },
  { head_sha: "b".repeat(40) },
  { path: ".github/workflows/server-release.yml" },
  { head_branch: "main" },
  { repository: { full_name: "other/repo" } },
  { head_repository: { full_name: "fork/repo" } },
  { event: "pull_request" },
  { status: "in_progress" },
  { conclusion: "failure" },
])(
  "refuses a different or unsuccessful run before artifact lookup %j",
  (change) => {
    const get = vi
      .fn()
      .mockReturnValue({ ...runs, workflow_runs: [{ ...run, ...change }] });
    expect(() => selectPredecessor(commit, current, get)).toThrow();
    expect(get).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { id: 0 },
  { expired: true },
  { digest: null },
  { name: "unsigned-validation-101-2" },
  { name: "update-validation-101-1" },
  { workflow_run: { ...artifact.workflow_run, id: 102 } },
  { workflow_run: { ...artifact.workflow_run, head_sha: "b".repeat(40) } },
])("refuses artifacts outside the verified transfer %j", (change) => {
  const get = vi
    .fn()
    .mockReturnValueOnce(runs)
    .mockReturnValueOnce({
      ...assets,
      artifacts: [{ ...artifact, ...change }],
    });
  expect(() => selectPredecessor(commit, current, get)).toThrow();
});

it.each([0, 2])("refuses %i matching runs or artifacts", (total_count) => {
  for (const get of [
    vi
      .fn()
      .mockReturnValueOnce({ ...runs, total_count })
      .mockReturnValueOnce(assets),
    vi
      .fn()
      .mockReturnValueOnce(runs)
      .mockReturnValueOnce({ ...assets, total_count }),
  ])
    expect(() => selectPredecessor(commit, current, get)).toThrow();
});

type Step = {
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
const workflow = (name: string) =>
  readFileSync(`.github/workflows/${name}.yml`, "utf8");

it("keeps cross-run access in branch verification and transfers only to the isolated classic guest", () => {
  const branch = parse(workflow("server-update-validation")) as {
    on: { workflow_dispatch: { inputs: Record<string, unknown> } };
    jobs: {
      verify: {
        steps: Step[];
        permissions: Record<string, string>;
        outputs: Record<string, string>;
      };
      "installed-transition": Step;
    };
  };
  expect(Object.keys(branch.on.workflow_dispatch.inputs)).toEqual([
    "baseline",
    "transition_cell",
    "ingress_rehearsal",
    "diagnose_font_503",
    "measure_idle",
  ]);
  const { permissions, steps } = branch.jobs.verify;
  expect(permissions).toEqual({
    actions: "read",
    attestations: "read",
    contents: "read",
  });
  const start = steps.findIndex((step) => step.id === "predecessor");
  expect(start).toBeGreaterThan(
    steps.findIndex((step) =>
      step.run?.includes("verify-validation-artifact.mjs"),
    ),
  );
  const gate = steps[start]?.if;
  for (const check of [
    "refs/heads/test/v1.13-hosts",
    "inputs.baseline == 'transition' && inputs.ingress_rehearsal",
    "debian-amd64-classic",
    "debian-arm64-classic",
    "v1.13.0-rc.",
  ])
    expect(gate).toContain(check);
  expect(steps[start + 1]?.with).toMatchObject({
    "github-token": "${{ github.token }}",
    "run-id": "${{ steps.predecessor.outputs.run }}",
    "artifact-ids": "${{ steps.predecessor.outputs.artifact }}",
    "digest-mismatch": "error",
  });
  expect(steps[start + 2]?.run).toBe("node deploy/ci/https-builds.mjs stage");
  expect(steps[start + 2]?.id).toBe("https-builds");
  expect(branch.jobs.verify.outputs["https-builds-digest"]).toContain(
    "steps.https-builds.outputs.digest",
  );
  expect(steps[start + 3]?.with).toMatchObject({
    "retention-days": 1,
    "if-no-files-found": "error",
    path: "${{ runner.temp }}/https-predecessor/",
  });
  for (const step of steps.slice(start + 1, start + 4))
    expect(step.if).toBe("steps.predecessor.outcome == 'success'");
  expect(
    branch.jobs["installed-transition"].with?.["https-predecessor-id"],
  ).toBe("${{ needs.verify.outputs.https-predecessor-id }}");
  expect(
    branch.jobs["installed-transition"].with?.["https-builds-digest"],
  ).toBe("${{ needs.verify.outputs.https-builds-digest }}");
  const installed = parse(workflow("installed-transition")) as {
    jobs: { transition: { steps: Step[] } };
  };
  const driver = installed.jobs.transition.steps.find((step) =>
    step.run?.includes("container-restart.sh"),
  );
  expect(driver?.env).toEqual({
    HTTPS_PREDECESSOR_ID:
      "${{ matrix.hostname != true && inputs.https-predecessor-id || '' }}",
    HTTPS_BUILDS_DIGEST:
      "${{ matrix.hostname != true && inputs.https-builds-digest || '' }}",
  });
  for (const path of ["transition.jsonl", "font-proof/"]) {
    const upload = installed.jobs.transition.steps.find(
      (step) => step.with?.path === "${{ runner.temp }}/" + path,
    );
    expect(upload?.with?.["retention-days"]).toBe(
      "${{ github.workflow_ref == 'n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@refs/heads/test/v1.13-hosts' && 1 || 7 }}",
    );
  }
  const supply = installed.jobs.transition.steps.find(
    (step) => step.id === "predecessor",
  );
  expect(supply?.with).toEqual({
    "artifact-ids": "${{ inputs.https-predecessor-id }}",
    path: "${{ runner.temp }}/transition-assets/https-predecessor",
    "merge-multiple": true,
    "digest-mismatch": "error",
  });
  for (const check of [
    "inputs.ingress_rehearsal",
    "server-update-validation.yml@refs/heads/test/v1.13-hosts",
    "matrix.image == 'debian'",
    "matrix.mode == 'classic'",
    "matrix.baseline == 'earliest'",
    "!matrix.hostname",
  ])
    expect(supply?.if).toContain(check);
  expect(workflow("server-release")).not.toContain("https-predecessor");
  expect(workflow("server-release")).not.toContain("https-builds");
});

it("requires revalidation on both boots before candidate extraction or transition resume", () => {
  const shell = readFileSync(
    "deploy/ci/test-hosts/transition-container.sh",
    "utf8",
  );
  expect(shell).toMatch(
    /-e HTTPS_PREDECESSOR_ID -e HTTPS_BUILDS_DIGEST -e GITHUB_RUN_ATTEMPT -e GITHUB_SHA[\s\S]+for phase in pause apply recovered/,
  );
  const driver = readFileSync("deploy/ci/update-e2e.mjs", "utf8");
  const order = [
    "CI host marker does not match this run/boot",
    "await stageCandidateArchive(root, input, tag)",
    "process.env.HTTPS_PREDECESSOR_ID",
    "process.env.HTTPS_BUILDS_DIGEST",
    'includes("https-predecessor")',
    "await verifyTransitionBuilds(",
    'run("/usr/bin/tar", [',
    "await handoff?.(target)",
    "return resumeTransition(",
  ];
  let last = -1;
  for (const entry of order) {
    const index = driver.indexOf(entry);
    expect(index, entry).toBeGreaterThan(last);
    last = index;
  }
});
