import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

const source = readFileSync(
  ".github/workflows/renderer-image-scan.yml",
  "utf8",
);
const workflow = parse(source) as {
  on: { schedule: unknown[]; pull_request: { paths: string[] } };
  permissions: unknown;
  jobs: {
    published: {
      steps: { name?: string; run?: string; id?: string; uses?: string }[];
    };
  };
};
const { steps } = workflow.jobs.published;

it("adds daily evidence only to the single trusted main scan and keeps the scanner exit status", () => {
  expect(workflow.on.schedule).toEqual([{ cron: "23 2 * * *" }]);
  expect(workflow.on).toHaveProperty("workflow_dispatch");
  expect(workflow.on.pull_request.paths).toContain(
    "deploy/ci/scan-base-vulnerabilities.mjs",
  );
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(Object.keys(workflow.jobs)).toEqual(["published"]);
  expect(workflow.jobs.published).toMatchObject({
    "runs-on": "ubuntu-24.04",
    "timeout-minutes": 60,
  });
  expect(source).not.toMatch(
    /continue-on-error|actions\/cache|--notice-checkpoint|secrets\.|issues:|pull_request_target|actions\/download-artifact/,
  );
  const scans = steps.filter((step) =>
    step.run?.includes("scan-base-vulnerabilities.mjs"),
  );
  expect(scans).toHaveLength(1);
  expect(scans[0]).toMatchObject({ id: "scan", shell: "bash" });
  expect(scans[0]).not.toHaveProperty("if");
  expect(scans[0]?.run?.trim().replace(/\s+/g, " ")).toBe(
    [
      "options=()",
      'if [[ "$GITHUB_REPOSITORY" == n624-dev/latex-renderer &&',
      '"$GITHUB_REF" == refs/heads/main &&',
      '( "$GITHUB_EVENT_NAME" == schedule || "$GITHUB_EVENT_NAME" == workflow_dispatch ) ]]; then',
      "options+=(--daily-review)",
      "echo 'daily_review=true' >> \"$GITHUB_OUTPUT\"",
      "fi",
      'node deploy/ci/scan-base-vulnerabilities.mjs published "$RUNNER_TEMP/base-scan.json" "${options[@]}"',
    ].join(" "),
  );
  expect(
    steps.find((step) => step.run?.includes("debian-base-pair.mjs")),
  ).toHaveProperty("if", "${{ !cancelled() }}");
  expect(
    steps.find((step) => step.uses?.startsWith("actions/upload-artifact@")),
  ).toMatchObject({
    if: "${{ !cancelled() }}",
    with: {
      name: "renderer-base-scan",
      path: "${{ runner.temp }}/base-scan.json",
      "retention-days": 30,
      "if-no-files-found": "error",
    },
  });
});

it("keeps the existing signal and emits independent successful review and identity steps", () => {
  const markers = steps.filter(
    (step) =>
      step.name?.startsWith("Review Base") ||
      step.name?.startsWith("Base notice"),
  );
  expect(markers).toEqual([
    {
      name: "Review Base findings",
      if: "steps.scan.outputs.findings == 'true'",
      run: "echo 'See the Base scan summary and report.'",
    },
    {
      name: "Review Base daily evidence",
      if: "steps.scan.outputs.daily_review == 'true' && (steps.scan.outputs.review != 'false' || steps.scan.outputs.notice_sha256 == '')",
      run: "echo 'See the daily Base review summary.'",
    },
    {
      name: "Base notice v1 ${{ steps.scan.outputs.notice_sha256 }}",
      if: "steps.scan.outputs.daily_review == 'true' && steps.scan.outputs.notice_sha256 != ''",
      run: "echo 'Daily Base comparison identity prepared.'",
    },
  ]);
  expect(steps.filter((step) => step.name?.includes("${{"))).toEqual([
    markers[2],
  ]);
  for (const step of steps) expect(step.run ?? "").not.toContain("${{");
  const notifier = readFileSync(
    ".github/workflows/renderer-image-notice.yml",
    "utf8",
  );
  expect(notifier).toContain(
    '.name=="Review Base findings" and .conclusion=="success"',
  );
  // The producer-only ban ended when delivery started consuming these two
  // markers. Only scans may use them. Suppression also needs delivery proof.
  expect(notifier).toContain('($workflow == "renderer-image-scan") as $scan');
  expect(notifier).toContain(
    '($scan and any($steps[]; .name=="Review Base daily evidence" and .conclusion=="success"))',
  );
  expect(notifier).toContain('select($scan and .conclusion=="success")');
  expect(notifier).toContain("($markers | length)==1");
  expect(notifier).toContain('test("^Base notice v1 [0-9a-f]{64}\\\\z")');
  expect(notifier).toContain(
    "<!-- base-notice-v1 run=$RUN_ID attempt=$ATTEMPT sha256=$digest -->",
  );
  expect(notifier).toContain(
    '"$ATTEMPT" == 1 && -n "$ack" && "$SECONDS" -lt 150',
  );
  expect(notifier).toContain("timeout -k 2s 25s python3 -I -");
  expect(notifier).toContain("stdin=subprocess.DEVNULL, timeout=4");
  expect(notifier).toContain("eligible[1:8]");
  expect(notifier).toContain(
    "get(runs_path) == history and get(issue_path) == issue",
  );
  expect(notifier).not.toMatch(
    /uses:|download-artifact|\/logs|\/artifacts|secrets\.|pull_request_target/,
  );
  const delivery = parse(notifier) as {
    on: unknown;
    permissions: unknown;
    jobs: { notify: { permissions: unknown; if: string } };
  };
  expect(delivery.on).toEqual({
    workflow_run: {
      workflows: [
        "renderer-image-daily",
        "renderer-image-scan",
        "renderer-security-advisories",
      ],
      types: ["completed"],
      branches: ["main"],
    },
  });
  expect(delivery.permissions).toEqual({});
  expect(delivery.jobs.notify).toHaveProperty(
    "steps.0.env.RESULT",
    "${{ github.event.workflow_run.conclusion }}",
  );
  expect(delivery.jobs.notify.permissions).toEqual({
    actions: "read",
    issues: "write",
  });
  expect(delivery.jobs.notify.if).toBe(
    [
      "github.repository == 'n624-dev/latex-renderer'",
      "github.event.workflow_run.head_repository.full_name == github.repository",
      "github.event.workflow_run.head_branch == 'main'",
      "(github.event.workflow_run.event == 'schedule' || github.event.workflow_run.event == 'workflow_dispatch')",
    ].join(" && "),
  );
});
