import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { verifyPublishedRelease } from "../../scripts/release-publication.mjs";
import { stage } from "./transition-stage.mjs";

const pair = ["font-inspector", "font-structure"];
export function canDiagnose(enabled, cell, access, original, first) {
  return (
    enabled === "true" &&
    cell === "debian-amd64-classic" &&
    access.daemonMapping === "matched" &&
    access.rootless &&
    access.seccomp &&
    access.apparmor === false &&
    access.mounts.node.executable &&
    access.mounts.node.readable &&
    pair.every((name) => {
      const file = access.mounts[name];
      return (
        file.uid === 0 &&
        file.gid === access.group &&
        file.mode === "0640" &&
        file.readable === false &&
        file.errno === 13
      );
    }) &&
    first.status === 503 &&
    first.error === "FONT_UNAVAILABLE" &&
    first.worker === access.worker &&
    first.original === original &&
    /^[a-f0-9]{64}$/.test(first.request)
  );
}

// The guardian never executes a supplied command. Its pipe is held open
// only for one read-only request and closed even if the observer fails.
export async function diagnose({
  args,
  access,
  first,
  target,
  attempt,
  record,
}) {
  await stage("stable-font-diagnostic");
  const release = target.tag + "-" + target.commit.slice(0, 12);
  const verify = () =>
    verifyPublishedRelease("/opt/latex-renderer/releases/" + release, release);
  await verify();
  const evidence = {
    production: false,
    mappedUid: access.mappedUid,
    mappedGid: access.mappedGid,
    before: first,
    restored: false,
    resolved503: null,
  };
  const guard = spawn(
    "/usr/bin/python3",
    [
      ...args,
      "guard",
      release,
      String(access.mappedUid),
      String(access.mappedGid),
    ],
    { stdio: ["pipe", "pipe", "ignore"], env: {} },
  );
  const done = new Promise((resolve) => {
    guard.once("error", () => resolve(false));
    guard.once("close", (code) => resolve(code === 0));
  });
  const lines = createInterface({ input: guard.stdout })[
    Symbol.asyncIterator
  ]();
  try {
    const { value } = await lines.next();
    if (value) {
      const ready = JSON.parse(value);
      if ("restored" in ready) Object.assign(evidence, ready);
      else {
        assert.deepEqual(ready.readable, pair);
        Object.assign(evidence, ready);
        const retry = await attempt();
        evidence.retry = retry;
        assert.notEqual(retry.request, first.request);
        assert.equal(retry.original, first.original);
        assert.equal(retry.worker, access.worker);
        if (retry.status === 200 && retry.output === first.original)
          evidence.resolved503 = true;
        else if (retry.status === 503 && retry.error === "FONT_UNAVAILABLE")
          evidence.resolved503 = false;
      }
    }
  } finally {
    guard.stdin.end();
    for await (const line of lines) Object.assign(evidence, JSON.parse(line));
    const clean = await done;
    evidence.publicationVerified = await verify().then(
      () => true,
      () => false,
    );
    if (
      !clean ||
      !evidence.restored ||
      !evidence.publicationVerified ||
      evidence.step !== "closed"
    )
      evidence.resolved503 = null;
    await record("stable-font-diagnostic", { ...evidence, clean });
    assert(
      clean && evidence.restored,
      "Reader ACL rollback or diagnostic guard failed",
    );
    assert(
      evidence.publicationVerified,
      "Published release changed during inspection",
    );
    assert.equal(evidence.step, "closed");
    assert.deepEqual(evidence.granted, pair);
    await stage("stable-font-worker");
  }
}

// Classify only an intact sequence from the initial Axis inspection,
// fetched inspection and first activation. A truncated tail is ambiguous.
export function readerEvidence(events) {
  const axis =
    "create,start,die 0,destroy,create,start,die 0,destroy,create,start,die 70,destroy";
  return {
    events: events.slice(-12),
    ...(events.length === 12 &&
      events.join(",") === axis && { readerFailure: "axis-load-exit70" }),
  };
}

// Verification branch only. Follow this boot across the weekly Worker restart.
// Never forward journal text, including diagnostics from journalctl itself.
const stages = new Set(
  `
  input engine record create exchange cleanup
  clear verify deadline challenge warm-abort warm-io
  warm-signal warm-launch warm-kill warm-timeout warm-reader warm-invalid
  warm-short warm-exit lease workspace pending claim
  running request transfer dispatch probe-lease runtime
  probe-check load ready-check warming ready wait
  receipt recheck publish inspect-exit70 probe-exit70
  ready-source ready-generation ready-claims ready-preview ready-pdf
  ready-document ready-abort ready-lease ready-image ready-worker ready-storage
  ready-intake ready-runtime ready-schema ready-schema-runtime
  ready-runtime-env-replaced ready-runtime-env-ctime ready-runtime-env-stat
  ready-runtime-state-replaced ready-runtime-state-ctime ready-runtime-state-stat
  ready-runtime-journal-present ready-runtime-journal-stat
  ready-schema-worker ready-schema-lease ready-schema-expiry ready-schema-cache
`
    .trim()
    .split(/\s+/),
);

function journal(args) {
  return execFileSync(
    "/usr/bin/journalctl",
    ["-b", "--no-pager", "-o", "json", ...args],
    {
      encoding: "utf8",
      stdio: "pipe",
      timeout: 3000,
      maxBuffer: 256 * 1024,
    },
  );
}

export function workerFailures(read = journal) {
  let cursor;
  try {
    cursor = JSON.parse(read(["-n", "1", "--output-fields=PRIORITY"])).__CURSOR;
  } catch {
    // No trustworthy boundary. Never fall back to earlier entries.
  }
  return () => {
    if (typeof cursor !== "string" || !cursor) return ["no-cursor"];
    try {
      const rows = read([
        "--after-cursor=" + cursor,
        "--output-fields=MESSAGE",
        "_SYSTEMD_UNIT=latex-renderer-worker.service",
        ...Array.from(stages, (code) => "MESSAGE=font-ci " + code),
      ]);
      const codes = [];
      for (const row of rows.split("\n")) {
        if (!row) continue;
        const { MESSAGE, __CURSOR } = JSON.parse(row);
        if (typeof __CURSOR !== "string" || !__CURSOR) return ["no-cursor"];
        cursor = __CURSOR;
        if (typeof MESSAGE !== "string" || !MESSAGE.startsWith("font-ci "))
          continue;
        const code = MESSAGE.slice(8);
        if (stages.has(code)) codes.push(code);
      }
      return codes.length > 24
        ? ["truncated", ...codes.slice(-24)]
        : codes.length
          ? codes
          : ["empty"];
    } catch {
      return ["unavailable"];
    }
  };
}
