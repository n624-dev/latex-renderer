import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  passedTests,
  recipes,
  verifyPackages,
} from "../deploy/ci/test-hosts/font-images.mjs";

const read = (path: string) => readFileSync(path, "utf8");
const dir = "deploy/ci/test-hosts/";
const branch =
  "repo/.github/workflows/server-update-validation.yml@refs/heads/topic";

it.skipIf(process.platform !== "linux")(
  "runs only after branch recovery on both native Debian classic guests and propagates failure",
  () => {
    const run = (
      arch: string,
      ref = branch,
      ingress = "false",
      baseline = "earliest",
      failure = "none",
    ) =>
      spawnSync(
        "bash",
        [
          "-euc",
          `
    name=fixture mode=classic label=debian CI_ARCHITECTURE=$1 RUNNER_TEMP=unused
    GITHUB_WORKFLOW_REF=$2 GITHUB_REF=refs/heads/topic INGRESS_REHEARSAL=$3
    TRANSITION_BASELINE=$4 failure=$5
    RELEASE_TAG=v1 SOURCE_COMMIT=fake fixture_dir=.
    wait_for_boot() { echo boot; }
    guest() { if [[ $1 == dpkg ]]; then echo "$CI_ARCHITECTURE"; fi; }
    restart_host() { :; }
    copy_evidence() { :; }
    jq() { echo "$*"; [[ $failure != restore ]]; }
    run_docker() {
      if [[ $* == *font-guest.sh* ]]; then
        echo "$1 font-$CI_ARCHITECTURE"
        [[ $failure != font ]] || return 75
      elif [[ $* == *"TRANSITION_PHASE=recovered"* ]]; then echo recovered
      elif [[ $* == *"/var/lib/font-proof"* ]]; then echo proof
      fi
    }
    test() { if [[ $1 == -s ]]; then [[ $failure != missing ]]; else builtin test "$@"; fi; }
    source deploy/ci/test-hosts/transition-container.sh
  `,
          "fixture",
          arch,
          ref,
          ingress,
          baseline,
          failure,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
    for (const arch of ["amd64", "arm64"]) {
      const result = run(arch);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(
        new RegExp(
          "recovered\\n.*transition-evidence[.]jq.*\\n3600s font-" +
            arch +
            "\\nproof",
        ),
      );
      for (const other of [
        run(arch, "release"),
        run(arch, branch, "true"),
        run(arch, branch, "false", "latest"),
      ]) {
        expect(other.status, other.stderr).toBe(0);
        expect(other.stdout).not.toContain("font-" + arch);
      }
      for (const failure of ["restore", "font", "missing"]) {
        const failed = run(arch, branch, "false", "earliest", failure);
        expect(failed.status).toBe(failure === "font" ? 75 : 1);
        if (failure === "restore")
          expect(failed.stdout).not.toContain("font-" + arch);
      }
    }
  },
);

it("ties the existing isolated suite to the locally verified candidate and separate proof", () => {
  const guest = read(dir + "font-guest.sh");
  expect(guest).toMatch(
    /image=\$\(< "\$proof\/candidate.id"\)[\s\S]*FONT_INSPECTION_REQUIRED=1[\s\S]*FONT_INSPECTION_TEST_IMAGE=\$image[\s\S]*tests\/font-inspection-restricted.test.ts/,
  );
  expect(guest).toContain("runuser -u latex-render-worker");
  expect(guest).toContain("runuser -u latex-renderer");
  expect(guest).toContain("api != worker");
  expect(guest).toContain('wait "$publisher"');
  const workflow = read(".github/workflows/installed-transition.yml");
  expect(workflow).toMatch(
    /server-update-validation\.yml@refs\/heads\/.*!inputs.ingress_rehearsal.*matrix.image == 'debian'.*matrix.mode == 'classic'.*matrix.baseline == 'earliest'/,
  );
  expect(workflow).toMatch(
    /name: font-proof-.*matrix.architecture[\s\S]*?font-proof\/[\s\S]*?if-no-files-found: error/,
  );
});

it("reuses the pinned installer and refuses drift from the historical Debian stage", () => {
  const base = read("renderer/Dockerfile.base");
  const installer = read("renderer/install-debian-packages.sh");
  const { before, candidate } = recipes(base, installer, true);
  expect(before.Dockerfile).not.toContain("libwoff1");
  expect(candidate.Dockerfile).toContain("libwoff1 libatomic1 ");
  expect(recipes(base, installer, false).candidate.Dockerfile).not.toContain(
    "libatomic1",
  );
  for (const recipe of [before, candidate]) {
    expect(recipe.Dockerfile).toMatch(
      /^FROM debian:bookworm-slim@sha256:[a-f0-9]{64}\n/,
    );
    expect(recipe.Dockerfile).not.toContain("COPY texlive.profile");
    expect(recipe["install-debian-packages.sh"]).toContain(
      "acquire https-update update --error-on=any",
    );
  }
  expect(candidate["install-debian-packages.sh"]).toContain(
    read(dir + "font-indexes.sh"),
  );
  expect(() =>
    recipes(base.replace("20261224", "20261225"), installer, true),
  ).toThrow();
  expect(() => recipes(base, installer + "\n", true)).toThrow();
});

it.skipIf(process.platform !== "linux")(
  "requires the exact SHA in the native signed binary index",
  () => {
    const hook = read(dir + "font-indexes.sh");
    const script = hook.slice(
      hook.indexOf("awk -v"),
      hook.indexOf(' "$pins" "$lists/bookworm"'),
    );
    const check = (cpu: string, version: string, sha: string) =>
      spawnSync(
        "bash",
        [
          "-euc",
          `
    arch=arm64
    ${script} <(printf '20261224T235959Z\\tarm64\\tlibwoff1\\t1.2-3\\t%s\\n' "$1") \
      <(printf 'Package: libwoff1\\nVersion: %s\\nArchitecture: %s\\nSHA256: %s\\n' "$2" "$3" "$4")
  `,
          "fixture",
          "a".repeat(64),
          version,
          cpu,
          sha,
        ],
        { timeout: 5000 },
      ).status;
    expect(check("arm64", "1.2-3", "a".repeat(64))).toBe(0);
    expect(check("amd64", "1.2-3", "a".repeat(64))).toBe(1);
    expect(check("arm64", "1.2-4", "a".repeat(64))).toBe(1);
    expect(check("arm64", "1.2-3", "b".repeat(64))).toBe(1);
  },
);

function packages(arch: string) {
  const digest = "a".repeat(64);
  const pin = (name: string) =>
    ["20261224T235959Z", arch, name, "1.2-3", digest].join("\t");
  const notice = "Permission is hereby granted";
  const before = "libbrotli1:" + arch + "\t1.2-3\n";
  const component = (ref: string, name: string) => ({
    "bom-ref": ref,
    name,
    type: ref === "reader" ? "application" : "library",
    version: ref === "reader" ? "1" : "1.2-3",
    licenses: [{ license: { id: ref === "reader" ? "Apache-2.0" : "MIT" } }],
  });
  return {
    "before.txt": before,
    "candidate.txt": before + "libwoff1:" + arch + "\t1.2-3\n",
    "woff2-build-packages.txt":
      "g++\t1.2-3\nlibbrotli-dev\t1.2-3\nlibwoff-dev\t1.2-3\n",
    "woff2-packages.tsv":
      ["libwoff1", "libbrotli1", "libwoff-dev", "libbrotli-dev", "g++"]
        .map(pin)
        .join("\n") + "\n",
    "woff2-indexes.tsv": ["bookworm", "bookworm-security"]
      .map((s) => [s, digest, digest].join("\t") + "\n")
      .join(""),
    "adapter.sha256": digest + "  /opt/renderer/woff2-reader\n",
    "woff2-reader.pin": "20261224T235959Z 1.2-3 1.2-3 " + digest + "\n",
    "libwoff1.copyright": notice,
    "libbrotli1.copyright": notice,
    "woff2-reader.cdx.json": JSON.stringify({
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      components: [
        {
          ...component("reader", "woff2-reader"),
          hashes: [{ alg: "SHA-256", content: digest }],
        },
        component("woff", "libwoff1"),
        component("brotli", "libbrotli1"),
      ],
      dependencies: [
        { ref: "reader", dependsOn: ["woff"] },
        { ref: "woff", dependsOn: ["brotli"] },
      ],
    }),
  };
}

it.each(["amd64", "arm64"])(
  "rejects incomplete or inconsistent %s decoder provenance",
  (arch) => {
    const files = packages(arch);
    expect(verifyPackages(arch, false, files).added).toEqual([
      ["libwoff1:" + arch, "1.2-3"],
    ]);
    expect(() => verifyPackages(arch, true, files)).toThrow();
    const tsv = files["woff2-packages.tsv"];
    for (const bad of [
      { "woff2-packages.tsv": tsv.replace(arch, "other") },
      { "woff2-packages.tsv": tsv.replace("20261224", "20261225") },
      { "woff2-packages.tsv": tsv.replace("libwoff-dev", "libwoff1") },
      { "woff2-packages.tsv": tsv.replace("1.2-3", "1.2-4") },
      { "woff2-packages.tsv": tsv.replace("a".repeat(64), "a".repeat(63)) },
      { "woff2-indexes.tsv": "" },
      { "candidate.txt": "g++\t1.2-3\n" + files["candidate.txt"] },
      { "adapter.sha256": "b".repeat(64) },
      { "libwoff1.copyright": "" },
      {
        "woff2-reader.cdx.json": files["woff2-reader.cdx.json"].replace(
          "MIT",
          "other",
        ),
      },
    ])
      expect(() => verifyPackages(arch, false, { ...files, ...bad })).toThrow();
  },
);

it("fails on skips, duplicates or missing hostile cases even if the reporter says success", () => {
  const assertions = [
    "measures the packaged Node under the reader limits",
    "rejects transformed stream bombs, invalid directories, substreams and restricted output",
    "repeats transformed WOFF2 inspection with identical evidence for outlines",
    "repeats transformed WOFF2 inspection with identical evidence for both",
    ...Array.from({ length: 14 }, (_, i) => String(i)),
  ].map((title) => ({ title, status: "passed" }));
  const report = {
    success: true,
    numTotalTests: 18,
    numPassedTests: 18,
    testResults: [{ assertionResults: assertions }],
  };
  expect(passedTests(report)).toHaveLength(18);
  for (const replacement of [
    { title: "other", status: "skipped" },
    { title: "1", status: "passed" },
    { title: "other", status: "passed" },
  ]) {
    assertions[1] = replacement;
    expect(() => {
      passedTests(report);
    }).toThrow();
  }
});
