import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  predecessorSeedTag,
  transitionBaselineTag,
  updateBaselineTag,
  usesInstalledBaselineUpdater,
} from "../deploy/ci/update-baseline.mjs";

const cells = ["debian-amd64-classic", "ubuntu-arm64-compact"];
const stable = "v" + [1, 12, 2].join(".");
const candidate = "v" + [1, 13, 0].join(".") + "-rc.901";
const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);

afterEach(() => {
  vi.unstubAllEnvs();
});

it("pins both native hosts to the published pointer independently of the historical transition", () => {
  vi.stubEnv("TRANSITION_BASELINE", "latest");
  vi.stubEnv("CI_PROMOTION_STABLE", undefined);
  expect(usesInstalledBaselineUpdater("stable-host")).toBe(true);
  expect(predecessorSeedTag("stable-host")).toBe(
    transitionBaselineTag("earliest"),
  );
  for (const arch of ["x64", "arm64"]) {
    expect(updateBaselineTag("stable-host", arch)).toBe(stable);
    expect(updateBaselineTag("transition", arch)).toBe(
      transitionBaselineTag("latest"),
    );
  }
  expect(() => updateBaselineTag("stable-host", "arm")).toThrow(/architecture/);
  expect(() => updateBaselineTag("current-stable", "arm64")).toThrow(
    /architecture/,
  );
  vi.stubEnv("CI_PROMOTION_STABLE", stable.slice(1));
  expect(() => updateBaselineTag("stable-host", "arm64")).toThrow(
    /published Stable/,
  );
});

it("adds the guest only to the two individual validation cells and keeps the historical guest", () => {
  const workflow = (name: string) =>
    readFileSync(".github/workflows/" + name + ".yml", "utf8");
  expect(workflow("server-release")).not.toContain("stable_host");
  expect(workflow("server-update-validation")).toContain(
    "stable_host: ${{ inputs.baseline == 'transition' && !inputs.ingress_rehearsal }}",
  );
  const transition = workflow("installed-transition");
  expect(transition).toContain("baseline: [earliest]");
  const gate = transition
    .split("include: >-")[1]
    ?.split("inputs.https-predecessor-id")[0];
  expect(gate).toContain("inputs.stable_host && !inputs.ingress_rehearsal");
  expect(gate).toContain(
    "server-update-validation.yml@refs/heads/test/v1.13-hosts",
  );
  expect(gate).not.toContain("inputs.cell == 'all'");
  for (const cell of cells) {
    const [image, architecture, mode] = cell.split("-");
    expect(gate).toContain("inputs.cell == '" + cell + "'");
    expect(gate).toContain(
      JSON.stringify([{ architecture, mode, image, baseline: "stable-host" }]),
    );
  }
});

function evidence(cell: string) {
  const slot = "d".repeat(64);
  const proof = {
    archive: "latex-renderer-2026-10-10T00-00-00.000Z.tar.age",
    verifiedAt: "2026-10-10T00:01:00.000Z",
    sha256: "e".repeat(64),
    digest: "f".repeat(64),
  };
  return [
    {
      phase: "stable-source",
      tag: stable,
      commit: "84f1bcb17285e93b6c914054f87de7f823bcaeb5",
      digest: "sha256:" + "0".repeat(64),
      slot: "c".repeat(64),
      timeoutSeconds: 180,
    },
    {
      phase: "stable-target",
      tag: candidate,
      commit: sha,
      digest,
      slot,
      timeoutSeconds: 180,
      recoveryPoint: "rp-1700000000000-0123456789ab",
    },
    ...(cell.startsWith("ubuntu")
      ? [
          {
            phase: "stable-cloudflare",
            result: "offline-profile-admin-url-absent",
          },
        ]
      : []),
    {
      phase: "stable-dpkg",
      changes: 10,
      initial: 0,
      burst: 10,
      followUp: 20,
      restored: 30,
    },
    {
      phase: "stable-backup",
      slot,
      ...proof,
      readersExited: true,
      directories: ["storage", "backups", "coordination", "verification"],
    },
    {
      phase: "stable-retirement",
      ...proof,
      retired_at: "2026-10-10T00:02:00.000Z",
      removed: true,
      preserved: 2,
      archiveRecovered: true,
    },
  ].map((row) => ({ ...row, cell }));
}

it.each(cells)(
  "requires a complete, ordered, matching real-host proof for %s",
  (cell) => {
    const rows = evidence(cell);
    const accepts = (records: unknown[]) => {
      const result = spawnSync(
        "jq",
        [
          "-se",
          "--arg",
          "cell",
          cell,
          "--arg",
          "sha",
          sha,
          "--arg",
          "tag",
          candidate,
          "--arg",
          "digest",
          digest,
          "-f",
          "deploy/ci/test-hosts/stable-host.jq",
        ],
        {
          input: records.map((row) => JSON.stringify(row)).join("\n"),
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(result.error).toBeUndefined();
      return result.status === 0;
    };
    expect(accepts(rows)).toBe(true);
    for (const row of rows)
      expect(accepts(rows.filter((r) => r !== row))).toBe(false);
    for (const [phase, change] of [
      ["stable-source", { tag: transitionBaselineTag("earliest") }],
      ["stable-source", { timeoutSeconds: 420 }],
      ["stable-target", { commit: "0".repeat(40) }],
      ["stable-target", { timeoutSeconds: 420 }],
      ["stable-dpkg", { followUp: 10 }],
      ["stable-backup", { readersExited: false }],
      [
        "stable-retirement",
        { archive: "latex-renderer-2026-10-11T00-00-00.000Z.tar.age" },
      ],
      ["stable-retirement", { digest: "a".repeat(64) }],
      ["stable-retirement", { removed: false }],
      ["stable-retirement", { archiveRecovered: false }],
    ] as const)
      expect(
        accepts(rows.map((r) => (r.phase === phase ? { ...r, ...change } : r))),
      ).toBe(false);
  },
);
