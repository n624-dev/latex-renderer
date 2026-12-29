import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(".github/workflows/renderer-image-notice.yml", "utf8"),
) as {
  jobs: { notify: { steps: [{ run: string }] } };
};
const script = workflow.jobs.notify.steps[0].run;
const scan = "renderer-image-scan";
const digest = "ab12".repeat(16);
const marker = "Base notice v1 " + digest;
const step = (name: string, conclusion = "success") => ({ name, conclusion });
const findings = step("Review Base findings");
const daily = step("Review Base daily evidence");
const found = "Review reported findings, including those without a fix";
const investigate =
  "Investigate optional daily evidence. It does not establish impact";
const ack = " <!-- base-notice-v1 run=42 attempt=3 sha256=" + digest + " -->";
const repo = "n624-dev/latex-renderer";
const link = `[Run 42/3](https://github.com/${repo}/actions/runs/42/attempts/3)`;

// Both the delivery shell and the isolated proof process use this fake.
let bin: string;
const fake = String.raw`#!/bin/bash
set -eu
gh() {
  [[ "$1" == api ]] || return 70
  case "$2" in
    --paginate)
      if [[ "$3" == "repos/$GITHUB_REPOSITORY/actions/runs/42/attempts/$ATTEMPT/jobs?per_page=100" ]]; then
        [[ "$RESULT" == success ]] || return 71
        printf '%s\n' "$PAGES"
      elif [[ "$3" == "repos/$GITHUB_REPOSITORY/issues?"* && "$4" == --jq ]]; then
        jq -r "$5" <<< "$ISSUES"
      else
        return 72
      fi ;;
    --silent)
      [[ "$3" == -X ]] || return 73
      shift 3
      printf '%s\n' "$@" ;;
    repos/*) jq -ce --arg path "$2" '.[$path] // error("lookup failed")' <<< "$HISTORY" ;;
    *) return 74 ;;
  esac
}
gh "$@"
`;
function deliver(
  pages: ReturnType<typeof step>[][],
  workflowName = scan,
  result: string | null = "success",
  create = false,
  history?: Record<string, unknown>,
) {
  const issue = {
    number: 7,
    user: { login: "github-actions[bot]" },
    body: "<!-- renderer-image-notice-v1 -->",
  };
  return execFileSync("bash", ["-c", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: bin + ":/usr/bin:/bin",
      GITHUB_REPOSITORY: repo,
      WORKFLOW: workflowName,
      RESULT: result ?? undefined,
      RUN_ID: "42",
      ATTEMPT: history ? "1" : "3",
      WORKFLOW_ID: "123",
      RUN_NUMBER: "4",
      HISTORY: JSON.stringify(history ?? {}),
      PAGES: pages
        .map((steps) =>
          JSON.stringify({ jobs: [{ name: "published", steps }] }),
        )
        .join("\n"),
      ISSUES: JSON.stringify(
        create ? [] : [history?.[`repos/${repo}/issues/7`] ?? issue],
      ),
    },
  });
}

function repeatFixture() {
  const base = `repos/${repo}`;
  const at = (id: number, hour: number) =>
    `2026-03-0${id - 38}T0${hour}:00:00Z`;
  const runs = [42, 41, 40, 39].map((id) => ({
    id,
    run_number: id - 38,
    workflow_id: 123,
    run_attempt: 1,
    event: "schedule",
    head_branch: "main",
    head_repository: { full_name: repo },
    name: scan,
    path: ".github/workflows/renderer-image-scan.yml",
    created_at: at(id, 1),
    run_started_at: at(id, 1),
    updated_at: at(id, 2),
    status: "completed",
    conclusion: "success",
  }));
  const jobs = runs.map((r) => ({
    name: "published",
    run_id: r.id,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    steps: [
      step("Scan the Debian packages of every retained Base"),
      step(findings.name, "skipped"),
      step(daily.name),
      step(marker),
    ],
  }));
  const bot = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const delivery = {
    user: { ...bot },
    created_at: at(40, 3),
    updated_at: at(40, 3),
    body: `- ${scan} ${investigate} [Run 40/1](https://github.com/${repo}/actions/runs/40/attempts/1) <!-- base-notice-v1 run=40 attempt=1 sha256=${digest} -->`,
  };
  const issue = {
    number: 7,
    state: "open",
    user: bot,
    comments: 1,
    created_at: at(39, 3),
    updated_at: at(40, 3),
    body: "<!-- renderer-image-notice-v1 -->\nReview the linked run summaries. Use the private security reporting channel for undisclosed issues.\n\nEarlier notice",
  };
  const history: Record<string, unknown> = {
    [base + "/issues/7"]: issue,
    [base + "/issues/7/comments?per_page=100&page=1"]: [delivery],
    [base + "/actions/workflows/123/runs?per_page=100"]: {
      total_count: 4,
      workflow_runs: runs,
    },
  };
  for (const job of jobs)
    history[`${base}/actions/runs/${job.run_id}/attempts/1/jobs?per_page=100`] =
      { total_count: 1, jobs: [job] };
  const run = () =>
    deliver([[daily, step(marker)]], scan, "success", false, history);
  return { run, issue, delivery, history, runs, jobs };
}
function comment(status: string, suffix = "", name = scan) {
  const issue = `repos/${repo}/issues/7`;
  return [
    "POST",
    issue + "/comments",
    "-f",
    `body=- ${name} ${status} ${link}${suffix}`,
    "PATCH",
    issue,
    "-f",
    "state=open",
    "",
  ].join("\n");
}

describe.skipIf(!process.env.CI || process.platform !== "linux")(
  "offline review delivery",
  () => {
    beforeAll(() => {
      bin = mkdtempSync(join(tmpdir(), "notice-gh-"));
      writeFileSync(join(bin, "gh"), fake, { mode: 0o700 });
    });
    afterAll(() => {
      if (bin) rmSync(bin, { recursive: true, force: true });
    });
    const retry = comment(investigate, ack)
      .replaceAll("42/3", "42/1")
      .replace("attempts/3", "attempts/1")
      .replace("attempt=3", "attempt=1");
    it("proves multi-day repeats from an exact comment or original issue body", () => {
      const f = repeatFixture();
      expect(f.run()).toBe("");
      f.issue.comments = 0;
      f.issue.created_at = f.delivery.created_at;
      f.issue.body = f.issue.body.replace("Earlier notice", f.delivery.body);
      expect(f.run()).toBe("");
      f.issue.body += " extra";
      expect(f.run()).toBe(retry);
    });
    it("requires the same combined review and skips only ineligible intervening runs", () => {
      const { history, delivery, jobs, runs } = repeatFixture();
      const intervening = runs[1];
      if (!intervening) throw new Error("Missing intervening run");
      intervening.event = "pull_request";
      intervening.conclusion = "failure";
      for (const job of jobs) job.steps[1] = findings;
      const run = () =>
        deliver(
          [[findings, daily, step(marker)]],
          scan,
          "success",
          false,
          history,
        );
      expect(run()).toContain("POST");
      delivery.body = delivery.body.replace(
        investigate,
        found + ". Also investigate optional daily evidence",
      );
      expect(run()).toBe("");
      intervening.event = "workflow_dispatch";
      expect(run()).toContain("POST");
    });
    it.each([
      "clean",
      "changed",
      "failure",
      "skipped",
      "rerun",
      "older rerun",
      "overlap",
      "gap",
      "unexpanded",
      "duplicate",
      "failed lookup",
      "wrong job",
      "wrong repo",
    ])("delivers across a history break (%s)", (reason) => {
      const f = repeatFixture();
      const [current, prior, , older] = f.runs;
      const job = f.jobs[1];
      if (!current || !prior || !older || !job)
        throw new Error("Incomplete run fixture");
      switch (reason) {
        case "clean":
          job.steps[2] = step(daily.name, "skipped");
          break;
        case "changed":
          job.steps[3] = step("Base notice v1 " + "a".repeat(64));
          break;
        case "failure":
        case "skipped":
          prior.conclusion = reason;
          break;
        case "rerun":
          prior.run_attempt = 2;
          break;
        case "older rerun":
          older.run_attempt = 2;
          older.updated_at = prior.updated_at;
          break;
        case "overlap":
          prior.updated_at = current.created_at;
          break;
        case "gap":
          f.runs.splice(1, 1);
          break;
        case "unexpanded":
          job.steps[3] = step(
            "Base notice v1 ${{ steps.scan.outputs.notice_sha256 }}",
          );
          break;
        case "duplicate":
          job.steps.push(step(marker));
          break;
        case "failed lookup":
          f.history[
            `repos/${repo}/actions/runs/41/attempts/1/jobs?per_page=100`
          ] = undefined;
          break;
        case "wrong job":
          job.run_id = 40;
          break;
        case "wrong repo":
          prior.head_repository.full_name = "other/repo";
          break;
      }
      expect(f.run()).toBe(retry);
    });
    it.each([
      "closed",
      "undelivered",
      "edited",
      "author",
      "link",
      "status",
      "attempt",
      "run",
      "digest",
      "extra",
    ])(
      "keeps delivery without an exact open issue acknowledgment (%s)",
      (reason) => {
        const { issue, delivery, run } = repeatFixture();
        switch (reason) {
          case "closed":
            issue.state = "closed";
            break;
          case "undelivered":
            issue.comments = 0;
            break;
          case "edited":
            delivery.updated_at = "2026-03-03T00:00:00Z";
            break;
          case "author":
            delivery.user.id = 1;
            break;
          case "link":
            delivery.body = delivery.body.replace("runs/40", "runs/41");
            break;
          case "status":
            delivery.body = delivery.body.replace(investigate, found);
            break;
          case "attempt":
            delivery.body = delivery.body.replace("attempt=1", "attempt=2");
            break;
          case "run":
            delivery.body = delivery.body.replace("run=40", "run=41");
            break;
          case "digest":
            delivery.body = delivery.body.replace(digest, "b".repeat(64));
            break;
          case "extra":
            delivery.body += "\n::warning::private";
            break;
        }
        expect(run()).toBe(retry);
      },
    );
    it("combines both signals once per delivery and acknowledges even across pages", () => {
      const pages = [
        [daily, step("::warning::private")],
        [findings, daily, step(marker)],
      ];
      for (let i = 0; i < 2; i++)
        expect(deliver(pages)).toBe(
          comment(found + ". Also investigate optional daily evidence", ack),
        );
      expect(deliver([[findings, step(marker)]])).toBe(comment(found, ack));
      expect(deliver([[daily, step(marker)]], scan, "success", true)).toBe(
        [
          "POST",
          `repos/${repo}/issues`,
          "-f",
          "title=TeX Base security and publication review",
          "-f",
          "body=<!-- renderer-image-notice-v1 -->",
          "Review the linked run summaries. Use the private security reporting channel for undisclosed issues.",
          "",
          `- ${scan} ${investigate} ${link}${ack}`,
          "",
        ].join("\n"),
      );
    });
    it("delivers without acknowledgment on missing, malformed or ambiguous markers", () => {
      for (const markers of [
        [],
        [step(marker, "skipped")],
        [step(marker + "\n")],
        [step(marker + "0")],
        [step(marker.slice(0, -1))],
        [step("Base notice v1 " + digest.toUpperCase())],
        [step(marker + "\n::warning::private")],
        [step(marker), step(marker)],
        [step(marker), step("Base notice v1 " + "c".repeat(64))],
        [step(marker), step("Base notice v2 " + digest)],
      ])
        expect(deliver([[daily], ...markers.map((m) => [m])])).toBe(
          comment(investigate),
        );
    });
    it.each([scan, "renderer-image-daily", "renderer-security-advisories"])(
      "never creates, comments on or reopens an issue for a skipped %s run",
      (name) => {
        expect(deliver([], name, "skipped", true)).toBe("");
        expect(deliver([], name, "skipped")).toBe("");
      },
    );
    it.each(["failure", "cancelled", "unknown", "", null])(
      "reports advisory runs with conclusion %j",
      (result) => {
        const name = "renderer-security-advisories";
        expect(deliver([], name, result)).toBe(
          comment("Run did not succeed", "", name),
        );
      },
    );
    it("ignores identity alone and keeps other workflows and failures independent", () => {
      expect(
        deliver([
          [
            step(marker),
            step(daily.name, "skipped"),
            step(findings.name, "failure"),
            step(daily.name + " "),
          ],
        ]),
      ).toBe("");
      for (const name of [
        "renderer-image-daily",
        "renderer-security-advisories",
      ]) {
        expect(deliver([[daily, step(marker)]], name)).toBe("");
        expect(deliver([[daily, findings, step(marker)]], name)).toBe(
          comment(found, "", name),
        );
      }
      expect(deliver([[daily, step(marker)]], scan, "failure")).toBe(
        comment("Run did not succeed"),
      );
    });
  },
);
