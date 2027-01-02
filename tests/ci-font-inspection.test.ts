import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { runtimeIdentity } from "../deploy/scripts/runtime-image-identity.mjs";
import {
  appliedRuntime,
  passedTests,
  recipes,
  runtimePackages,
  verifyArchives,
  verifyLoad,
  verifyPackages,
  verifyRuntime,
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
    test() {
      if [[ $1 == -s ]]; then
        [[ $failure != missing && ( $failure != handoff || $2 != */handoff.json ) ]]
      else builtin test "$@"; fi
    }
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
      for (const failure of ["restore", "font", "missing", "handoff"]) {
        const failed = run(arch, branch, "false", "earliest", failure);
        expect(failed.status).toBe(failure === "font" ? 75 : 1);
        if (failure === "restore")
          expect(failed.stdout).not.toContain("font-" + arch);
      }
    }
  },
);

it.each([undefined, "", "font-ci:latest", "sha256:bad"])(
  "refuses a missing or unverified image in required mode (%s)",
  async (image) => {
    vi.stubEnv("FONT_INSPECTION_REQUIRED", "1");
    vi.stubEnv("FONT_INSPECTION_TEST_IMAGE", image);
    try {
      vi.resetModules();
      await expect(import("./helpers/restricted-font.js")).rejects.toThrow(
        "Missing verified font inspection image",
      );
      vi.stubEnv("FONT_INSPECTION_TEST_IMAGE", undefined);
      vi.stubEnv("FONT_LOAD_TEST_IMAGE", image);
      vi.resetModules();
      await expect(import("./helpers/restricted-font.js")).rejects.toThrow(
        "Missing verified font inspection image",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("ties the isolated suites to the locally verified candidate and separate proof", () => {
  const guest = read(dir + "font-guest.sh");
  expect(guest).toMatch(
    /image=\$\(< "\$proof\/candidate.id"\)[\s\S]*FONT_INSPECTION_REQUIRED=1[\s\S]*FONT_INSPECTION_TEST_IMAGE=\$image[\s\S]*tests\/font-inspection-restricted.test.ts/,
  );
  expect(guest).toContain("runuser -u latex-render-worker");
  expect(guest).toContain("runuser -u latex-renderer");
  expect(guest).toContain("api != worker");
  expect(guest).toContain('wait "$publisher"');
  expect(guest).toMatch(
    /wait "\$publisher"[\s\S]*font-images.mjs runtime[\s\S]*tex=\$\(< "\$proof\/runtime.id"\)[\s\S]*360s "\$\{worker_env\[@\]\}" "FONT_LOAD_TEST_IMAGE=\$tex"[\s\S]*tests\/font-load-restricted.test.ts.*results\/load.json[\s\S]*font-images.mjs finish/,
  );
  expect(guest).toMatch(
    /maintenancePause\(execFileSync[\s\S]*systemctl stop latex-renderer-worker.service latex-renderer-image-manager.service[\s\S]*font-images.mjs/,
  );
  expect(guest).toContain(
    "build tar --no-same-owner -xzf - < /assets/checkout.tar.gz",
  );
  const helper = read("tests/helpers/restricted-font.ts");
  expect(helper).toContain(
    'resolve("apps/renderer-worker/dist/font-inspection.js")',
  );
  expect(helper).toContain('readFileSync(proof + "candidate.id"');
  expect(helper).toMatch(/\.toBe\(\s*expected\.daemon,?\s*\)/);
  for (const name of ["inspection", "archive", "load"]) {
    expect(read("tests/font-" + name + "-restricted.test.ts")).toContain(
      'from "./helpers/restricted-font.js"',
    );
  }
  const workflow = read(".github/workflows/installed-transition.yml");
  expect(workflow).toMatch(
    /server-update-validation\.yml@refs\/heads\/.*!inputs.ingress_rehearsal.*matrix.image == 'debian'.*matrix.mode == 'classic'.*matrix.baseline == 'earliest'/,
  );
  expect(workflow).toMatch(
    /name: font-proof-.*matrix.architecture[\s\S]*?font-proof\/[\s\S]*?if-no-files-found: error/,
  );
});

it.skipIf(process.platform !== "linux")(
  "runs the bounded suites on one Worker socket and stops on failure or a reused reader ID",
  () => {
    const guest = read(dir + "font-guest.sh");
    const commands = guest.slice(
      guest.indexOf("common=("),
      guest.indexOf("# Exercise the existing B3"),
    );
    const load = guest.slice(
      guest.indexOf("[[ $tex"),
      guest.lastIndexOf("cd /home/runner/work/transition"),
    );
    for (const fail of ["none", "inspection", "archive", "load", "reuse"]) {
      const result = spawnSync(
        "bash",
        [
          "-euc",
          `
      path=/usr/bin worker=321 scratch=/var/lib/font-test node=/usr/lib/n624-latex/runtime/bin/node
      image=$1 fail=$2 tex=$3
      if [[ $fail == reuse ]]; then tex=$image; fi
      timeout() {
        echo "$*"
        if [[ $* == *"font-$fail-restricted"* ]]; then return 124; fi
      }
      ${commands}
      ${load}
    `,
          "fixture",
          "sha256:" + "b".repeat(64),
          fail,
          "sha256:" + "c".repeat(64),
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(result.status, result.stderr).toBe(
        fail === "none" ? 0 : fail === "reuse" ? 1 : 124,
      );
      const lines = result.stdout.trim().split("\n");
      if (fail === "none" || fail === "load") {
        expect(lines).toHaveLength(3);
        const last = lines.pop();
        expect(last).toContain("360s runuser -u latex-render-worker");
        expect(last).toContain(
          "DOCKER_HOST=unix:///run/user/321/docker.sock FONT_INSPECTION_REQUIRED=1 FONT_LOAD_TEST_IMAGE=sha256:" +
            "c".repeat(64),
        );
        expect(last).not.toContain("FONT_INSPECTION_TEST_IMAGE");
        expect(last).toContain("tests/font-load-restricted.test.ts");
      }
      expect(lines).toHaveLength(fail === "inspection" ? 1 : 2);
      lines.forEach((line, i) => {
        expect(
          line.startsWith(
            "-k 10s " +
              (i ? "900s" : "600s") +
              " runuser -u latex-render-worker -- ",
          ),
        ).toBe(true);
        expect(line).toContain(
          "DOCKER_HOST=unix:///run/user/321/docker.sock FONT_INSPECTION_REQUIRED=1 FONT_INSPECTION_TEST_IMAGE=sha256:" +
            "b".repeat(64) +
            " /usr/lib/n624-latex/runtime/bin/node node_modules/vitest/vitest.mjs run tests/font-" +
            (i ? "archive" : "inspection") +
            "-restricted.test.ts",
        );
        expect(
          line.endsWith(
            "--outputFile.json=/var/lib/font-test/results/" +
              (i ? "archives" : "tests") +
              ".json",
          ),
        ).toBe(true);
      });
    }
  },
);

it.each(["amd64", "arm64"])(
  "requires native Node libraries in the Apply image on %s",
  (arch) => {
    const libc = "libc6:" + arch + "\t2.36";
    const atomic = "libatomic1:" + arch + "\t12.2";
    const packages = { image: "applied", rows: [atomic, libc] };
    expect(runtimePackages(arch, "applied", packages)).toBe(
      atomic + "\n" + libc + "\n",
    );
    expect(() => runtimePackages(arch, "reader", packages)).toThrow();
    const other = arch === "amd64" ? "arm64" : "amd64";
    for (const rows of [
      [libc],
      [atomic.replace(arch, other), libc],
      [libc, atomic],
    ])
      expect(() =>
        runtimePackages(arch, "applied", { ...packages, rows }),
      ).toThrow();
  },
);

it("reuses the pinned installer and refuses drift from the historical Debian stage", () => {
  const base = read("renderer/Dockerfile.base");
  const installer = read("renderer/install-debian-packages.sh");
  const { before, candidate } = recipes(base, installer, true);
  expect(before.Dockerfile).not.toContain("libwoff1");
  expect(candidate.Dockerfile).toContain("libwoff1 libatomic1 ");
  expect(candidate["install-debian-packages.sh"]).toContain(
    "g++ xz-utils liblzma5 libatomic1; do",
  );
  expect(
    recipes(base, installer, false).candidate["install-debian-packages.sh"],
  ).toContain("g++ xz-utils liblzma5; do");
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
  const before =
    "libbrotli1:" + arch + "\t1.2-3\nliblzma5:" + arch + "\t1.2-3\n";
  const xz = "xz-utils\t1.2-3\n";
  const component = (ref: string, name: string) => ({
    "bom-ref": ref,
    name,
    type: ref === "reader" ? "application" : "library",
    version: ref === "reader" ? "1" : "1.2-3",
    licenses: [{ license: { id: ref === "reader" ? "Apache-2.0" : "MIT" } }],
  });
  return {
    "before.txt": before + xz,
    "candidate.txt": before + "libwoff1:" + arch + "\t1.2-3\n" + xz,
    "woff2-build-packages.txt":
      "g++\t1.2-3\nlibbrotli-dev\t1.2-3\nlibwoff-dev\t1.2-3\n",
    "woff2-packages.tsv":
      [
        "libwoff1",
        "libbrotli1",
        "libwoff-dev",
        "libbrotli-dev",
        "g++",
        "xz-utils",
        "liblzma5",
      ]
        .map(pin)
        .join("\n") + "\n",
    "woff2-indexes.tsv": ["bookworm", "bookworm-security"]
      .map((s) => [s, digest, digest].join("\t") + "\n")
      .join(""),
    "adapter.sha256": digest + "  /opt/renderer/woff2-reader\n",
    "woff2-reader.pin": "20261224T235959Z 1.2-3 1.2-3 " + digest + "\n",
    "libwoff1.copyright": notice,
    "libbrotli1.copyright": notice,
    "xz-utils.copyright": notice,
    "liblzma5.copyright": notice,
    "xz.sha256": digest + "  /usr/bin/xz\n",
    "xz.version": "xz (XZ Utils) 1.2\nliblzma 1.2\n",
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
      { "xz-utils.copyright": "" },
      { "xz.version": "" },
      { "xz.sha256": "a".repeat(64) + "  /other/xz\n" },
      { "woff2-packages.tsv": tsv.replace("liblzma5", "other") },
      { "candidate.txt": files["candidate.txt"].replace("xz-utils", "xz") },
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

function passing(
  suite: string,
  assertions: { title: string; status: string }[],
) {
  return {
    success: true,
    numFailedTestSuites: 0,
    numPendingTestSuites: 0,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    numTotalTests: assertions.length,
    numPassedTests: assertions.length,
    testResults: [
      {
        name: "/opt/font-test/tests/" + suite + "-restricted.test.ts",
        status: "passed",
        assertionResults: assertions,
      },
    ],
  };
}

it("fails on skips, duplicates or missing hostile cases even if the reporter says success", () => {
  const assertions = [
    "measures the packaged Node under the reader limits",
    "rejects transformed stream bombs, invalid directories and substreams while preserving embedding flags",
    "repeats transformed WOFF2 inspection with identical evidence for outlines",
    "repeats transformed WOFF2 inspection with identical evidence for both",
    "rejects hostile inputs inside the container and releases the slot after each failure",
    "keeps both CFF faces and the exact OTC original, checking later faces too",
    "rejects hostile lengths, expansion and truncation while preserving embedding flags in woff",
    "rejects hostile lengths, expansion and truncation while preserving embedding flags in woff2",
    "reads every face of Pair.ttc under effective sandbox limits",
    ...["Axis.ttf", "Features.otf", "Colour.ttf"].flatMap((file) => [
      "reads every face of " + file + " under effective sandbox limits",
      "preserves tables and subset evidence for " + file + " in woff",
      "preserves tables and subset evidence for " + file + " in woff2",
    ]),
  ].map((title) => ({ title, status: "passed" }));
  const report = passing("font-inspection", assertions);
  expect(passedTests(report)).toHaveLength(18);
  for (const replacement of [
    { title: "other", status: "skipped" },
    {
      title: "measures the packaged Node under the reader limits",
      status: "passed",
    },
    { title: "other", status: "passed" },
  ]) {
    assertions[1] = replacement;
    expect(() => {
      passedTests(report);
    }).toThrow();
  }
});

it("requires every positive and hostile archive case from the right file", () => {
  const suite = "font-archive";
  const assertions = Array.from(
    read("tests/font-archive-restricted.test.ts").matchAll(
      /^ {2}it\("([^"]+)"/gm,
    ),
    ([, title]) => ({ title: title ?? "", status: "passed" }),
  );
  const report = passing(suite, assertions);
  expect(passedTests(report, suite)).toHaveLength(12);
  for (const test of assertions) {
    for (const replacement of [
      { ...test, status: "skipped" },
      { ...test, title: "substitute" },
    ]) {
      expect(() => {
        passedTests(
          passing(
            suite,
            assertions.map((t) => (t === test ? replacement : t)),
          ),
          suite,
        );
      }).toThrow();
    }
  }
  for (const bad of [
    passing("font-inspection", assertions),
    passing(suite, [...assertions, ...assertions]),
    { ...report, success: false },
    { ...report, numTodoTests: 1 },
    { ...report, numPendingTests: 1 },
    { ...report, numFailedTestSuites: 1 },
    { ...report, numPassedTests: 11 },
    { ...report, testResults: [] },
    { ...report, testResults: [...report.testResults, ...report.testResults] },
  ])
    expect(() => {
      passedTests(bad, suite);
    }).toThrow();
});

it("matches transformed ZIP to B4 and Debian XZ to the checkout", () => {
  const image = "sha256:" + "a".repeat(64);
  const axis = Buffer.from("fixture");
  const output = {
    size: axis.length,
    sha256: createHash("sha256").update(axis).digest("hex"),
  };
  const artifact = { size: 120, sha256: "b".repeat(64) };
  const both = {
    original: { size: 60, sha256: "c".repeat(64) },
    output,
    options: { transforms: "glyf+loca+hmtx" },
  };
  const zip = { image, member: "fonts/Axis.woff2", artifact, ...both };
  const debian = {
    image,
    member: "usr/share/fonts/truetype/Axis.ttf",
    artifact,
    original: output,
    output,
    frameSha256: "d".repeat(64),
  };
  expect(verifyArchives(image, both, axis, zip, debian)).toEqual({
    zip,
    debian,
  });
  for (const change of [
    { image: "other" },
    { member: "other" },
    { artifact: {} },
    { original: {} },
    { output: {} },
    { input: "private" },
  ]) {
    expect(() =>
      verifyArchives(image, both, axis, { ...zip, ...change }, debian),
    ).toThrow();
    expect(() =>
      verifyArchives(image, both, axis, zip, { ...debian, ...change }),
    ).toThrow();
  }
  expect(() =>
    verifyArchives(image, both, axis, { ...zip, options: {} }, debian),
  ).toThrow();
  for (const frameSha256 of [undefined, "", "other"])
    expect(() =>
      verifyArchives(image, both, axis, zip, { ...debian, frameSha256 }),
    ).toThrow();
  expect(() =>
    verifyArchives(image, both, Buffer.from("other"), zip, debian),
  ).toThrow();
});

it("requires the applied Manager Runtime with the candidate inputs and LuaLaTeX", () => {
  const image = "sha256:" + "1".repeat(64);
  const baseImageId = "sha256:" + "2".repeat(64);
  const fingerprint = "3".repeat(64);
  const languages = ["collection-langenglish", "collection-langjapanese"];
  const { digest: identity } = runtimeIdentity({
    baseImageId,
    rendererFingerprint: fingerprint,
    languages,
  });
  const current = {
    runtimeImageId: image,
    baseImageId,
    baseDigest: "sha256:" + "4".repeat(64),
    legacy: false,
    runtimeSource: "local-build",
    rendererRuntimeFingerprint: fingerprint,
    runtimeIdentity: identity,
    languages,
    engineCapabilities: {
      runtimeImage: image,
      engines: [{ engine: "lualatex", pdf: true }],
    },
  };
  const labels = {
    "jp.n624.latex-renderer.runtime-kind": "managed-local-v1",
    "jp.n624.latex-renderer.runtime-identity": identity,
    "jp.n624.latex-renderer.engine-entrypoint": "1",
    "jp.n624.latex-renderer.renderer-runtime-fingerprint": fingerprint,
    "jp.n624.latex-renderer.base-image-id": baseImageId,
    "jp.n624.latex-renderer.languages": languages.join(","),
  };
  const info = { Id: image, Size: 1234, Config: { Labels: labels } };
  const runtime = verifyRuntime(current, image, fingerprint, info);
  expect(runtime).toMatchObject({ image, bytes: 1234, identity });
  for (const change of [
    { legacy: true },
    { runtimeImageId: baseImageId },
    { languages: [] },
    { engineCapabilities: { runtimeImage: image, engines: [] } },
    { runtimeBuildProof: { builder: "manager" } },
  ])
    expect(() =>
      verifyRuntime({ ...current, ...change }, image, fingerprint, info),
    ).toThrow();
  for (const key of Object.keys(labels))
    expect(() =>
      verifyRuntime(current, image, fingerprint, {
        ...info,
        Config: { Labels: { ...labels, [key]: "old" } },
      }),
    ).toThrow();
  expect(() =>
    verifyRuntime(current, baseImageId, fingerprint, info),
  ).toThrow();
  expect(() => verifyRuntime(current, image, "0".repeat(64), info)).toThrow();
  expect(() =>
    verifyRuntime(current, image, fingerprint, { ...info, Id: baseImageId }),
  ).toThrow();

  const fontRuntime = { ...runtime, daemon: "exclusive" };
  for (const arch of ["amd64", "arm64"]) {
    const images = {
      arch,
      commit: "commit",
      archive: "archive",
      daemon: "exclusive",
      candidate: { image: baseImageId },
      before: { image: "other" },
    };
    const applied = {
      phase: "applied",
      commit: "commit",
      digest: "archive",
      architecture: arch,
      fontRuntime,
    };
    expect(appliedRuntime(images, applied, fingerprint)).toEqual(fontRuntime);
    for (const change of [
      { phase: "restored" },
      { commit: "stale" },
      { digest: "wrong" },
      { architecture: "other" },
      { fontRuntime: null },
      { fontRuntime: { unavailable: "native Worker image and daemon" } },
      { fontRuntime: { ...fontRuntime, daemon: "other" } },
      { fontRuntime: { ...fontRuntime, image: baseImageId } },
      { fontRuntime: { ...fontRuntime, fingerprint: "stale" } },
    ])
      expect(() => {
        appliedRuntime(images, { ...applied, ...change }, fingerprint);
      }).toThrow();
  }
});

it("requires both fresh loads and cancellation in the exact restricted report", () => {
  const suite = "font-load";
  const assertions = [
    "requires a unique PostScript name for every face before warmup",
    "warms and reloads every face in Pair.ttc with restricted LuaLaTeX",
    "warms and reloads every face in Features.otf with restricted LuaLaTeX",
    "cancels after warmup and removes the restricted reader",
  ].map((title) => ({ title, status: "passed" }));
  expect(passedTests(passing(suite, assertions), suite)).toHaveLength(4);
  for (const test of assertions) {
    for (const bad of [
      assertions.filter((t) => t !== test),
      assertions.map((t) => (t === test ? { ...t, status: "skipped" } : t)),
      [...assertions, test],
    ])
      expect(() => {
        passedTests(passing(suite, bad), suite);
      }).toThrow();
  }
  expect(() => {
    passedTests(passing("font-inspection", assertions), suite);
  }).toThrow();
});

it("binds both ordered collection faces and the bounded cache to the Runtime receipt", () => {
  const bytes = readFileSync("tests/fixtures/managed-fonts/Pair.ttc");
  const image = "sha256:" + "1".repeat(64);
  const receipt = {
    name: "Pair.ttc",
    image,
    cacheBytes: 5,
    cacheSha256: "a".repeat(64),
    original: {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    faces: [
      { index: 0, postScriptName: "ProofTTCFirst-Regular" },
      { index: 1, postScriptName: "ProofTTCSecond-Regular" },
    ],
  };
  expect(verifyLoad(image, receipt.name, bytes, receipt)).toEqual(receipt);
  for (const change of [
    { image: "other" },
    { original: {} },
    { name: "cancel" },
    { cacheBytes: 0 },
    { cacheBytes: 33554433 },
    { cacheSha256: "" },
    { faces: receipt.faces.slice(1) },
    { faces: receipt.faces.toReversed() },
  ])
    expect(() => {
      verifyLoad(image, receipt.name, bytes, { ...receipt, ...change });
    }).toThrow();
});
