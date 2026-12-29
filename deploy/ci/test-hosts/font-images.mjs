import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { pinnedPair } from "../debian-base-pair.mjs";
import { isMainModule } from "../../scripts/is-main-module.mjs";
import { workerEngineCommand } from "../../scripts/on-demand-engine.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (path) => readFileSync(path, "utf8");
const snapshot = "20261224T235959Z";
const baseline = "aba5c286ef32f7d002f2b83c7ef514e5ec1012a1";
const id = /^sha256:[a-f0-9]{64}$/;
const digest = /^[a-f0-9]{64}$/;
const proof = "/var/lib/font-proof/";
const tree = "/opt/font-test/";
const write = (name, data) => writeFileSync(proof + name, data, { flag: "wx" });
const docker = (args, timeout = 30000) =>
  workerEngineCommand("/usr/bin/docker", args, { timeout });

// Checkout is shallow. Reconstruct only the pre-TeX baseline and require
// both files to match the bytes at the documented revision.
export function recipes(base, installer, atomic) {
  const parts = base.split("COPY texlive.profile ");
  assert.equal(parts.length, 2);
  const original = parts[0].replace(" libwoff1 ", " ");
  const oldInstaller = installer.replace(
    /case " \$\* " in\n {2}\*" libwoff1 "[\s\S]*?\nesac\n/,
    "",
  );
  assert.equal(
    hash(original),
    "aed861a3d05b3c1a545654c29a5dec4b749604e0da3cc10abdfc348dda2ba79b",
  );
  assert.equal(
    hash(oldInstaller),
    "f2d056e68c8d76b0cdf06eeda9b83d77740548f17737479a1ab90dc5af7e127b",
  );
  assert.notEqual(original, parts[0]);
  const candidate = atomic
    ? parts[0].replace(" libwoff1 ", " libwoff1 libatomic1 ")
    : parts[0];
  const hook = read("deploy/ci/test-hosts/font-indexes.sh");
  const script = installer
    .replace(
      "libbrotli-dev g++; do",
      atomic ? "libbrotli-dev g++ libatomic1; do" : "libbrotli-dev g++; do",
    )
    .replace(
      "rm -rf /var/lib/apt/lists/*",
      () => hook + "\nrm -rf /var/lib/apt/lists/*",
    );
  assert(script.includes(hook));
  // Use the built-in frontend. No floating syntax image or TeX stage.
  const context = (prefix, script) => ({
    Dockerfile:
      prefix.slice(prefix.indexOf("FROM debian:")) +
      "USER 10000:10000\nWORKDIR /work\n",
    "install-debian-packages.sh": script,
  });
  return {
    before: context(original, oldInstaller),
    candidate: context(candidate, script),
  };
}

function inventory(text) {
  const rows = text.trimEnd().split("\n");
  assert.deepEqual(rows, [...new Set(rows)].sort());
  const map = new Map();
  for (const row of rows) {
    const [key, version] = row.split("\t");
    assert.match(row, /^[a-z0-9][a-z0-9.+:-]*\t[0-9][a-zA-Z0-9.+:~-]*$/);
    assert(!map.has(key));
    map.set(key, version);
  }
  return map;
}

export function verifyPackages(arch, atomic, files) {
  assert(["amd64", "arm64"].includes(arch));
  const before = inventory(files["before.txt"]);
  const after = inventory(files["candidate.txt"]);
  const build = inventory(files["woff2-build-packages.txt"]);
  for (const [key, version] of before) assert.equal(after.get(key), version);
  for (const key of build.keys()) assert(!after.has(key));
  const added = [...after].filter(([key]) => !before.has(key));
  const versions = {};
  const expected = [
    "libwoff1",
    "libbrotli1",
    "libwoff-dev",
    "libbrotli-dev",
    "g++",
    ...(atomic ? ["libatomic1"] : []),
  ];
  const rows = files["woff2-packages.tsv"].trimEnd().split("\n");
  assert.equal(rows.length, expected.length);
  for (const row of rows) {
    const [date, cpu, name, version, sha, ...extra] = row.split("\t");
    assert(
      date === snapshot &&
        cpu === arch &&
        expected.includes(name) &&
        !Object.hasOwn(versions, name) &&
        !extra.length,
    );
    assert.match(sha, digest);
    const packages = name.endsWith("-dev") || name === "g++" ? build : after;
    assert.equal(
      packages.get(name + ":" + arch) ?? packages.get(name),
      version,
    );
    versions[name] = version;
  }
  assert.equal(versions["libwoff-dev"], versions.libwoff1);
  assert.equal(versions["libbrotli-dev"], versions.libbrotli1);
  assert.match(
    files["woff2-indexes.tsv"],
    /^bookworm\t[a-f0-9]{64}\t[a-f0-9]{64}\nbookworm-security\t[a-f0-9]{64}\t[a-f0-9]{64}\n$/,
  );
  const sha256 = files["adapter.sha256"].split(" ")[0];
  assert.match(sha256, digest);
  const { libwoff1, libbrotli1 } = versions;
  assert.equal(
    files["woff2-reader.pin"],
    [snapshot, libwoff1, libbrotli1, sha256].join(" ") + "\n",
  );
  const sbom = JSON.parse(files["woff2-reader.cdx.json"]);
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  assert.deepEqual(
    sbom.components.map((c) => [
      c.type,
      c["bom-ref"],
      c.name,
      c.version,
      c.licenses,
    ]),
    [
      [
        "application",
        "reader",
        "woff2-reader",
        "1",
        [{ license: { id: "Apache-2.0" } }],
      ],
      ["library", "woff", "libwoff1", libwoff1, [{ license: { id: "MIT" } }]],
      [
        "library",
        "brotli",
        "libbrotli1",
        libbrotli1,
        [{ license: { id: "MIT" } }],
      ],
    ],
  );
  assert.deepEqual(sbom.components[0].hashes, [
    { alg: "SHA-256", content: sha256 },
  ]);
  assert.deepEqual(sbom.dependencies, [
    { ref: "reader", dependsOn: ["woff"] },
    { ref: "woff", dependsOn: ["brotli"] },
  ]);
  for (const name of ["libwoff1", "libbrotli1"])
    assert.match(
      files[name + ".copyright"],
      /permission\s+is\s+hereby\s+granted/i,
    );
  return {
    added,
    decoder: {
      name: "woff2-reader",
      version: "1",
      snapshot,
      libwoff1,
      libbrotli1,
      sha256,
    },
  };
}

function inspect(image, arch) {
  assert.match(image, id);
  const [info] = JSON.parse(docker(["image", "inspect", image]));
  assert.equal(info.Id, image);
  assert.equal(info.Os, "linux");
  assert.equal(info.Architecture, arch);
  assert.equal(
    info.Config.Labels["jp.n624.latex-renderer.debian.snapshot"],
    snapshot,
  );
  assert(Number.isSafeInteger(info.Size) && info.Size > 0);
  return { image, bytes: info.Size };
}

function build(arch, archive, packageSha256) {
  assert.match(packageSha256, digest);
  const sources = ["renderer/Dockerfile.base", "renderer/Dockerfile"].map(read);
  const pair = pinnedPair(sources);
  assert.equal(pair.snapshot, snapshot);
  const link = execFileSync("/usr/bin/ldd", [process.execPath], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert(!link.includes("not found"));
  const atomic = link.includes("libatomic.so.1");
  const inputs = recipes(
    sources[0],
    read("renderer/install-debian-packages.sh"),
    atomic,
  );
  const files = {};
  const images = {};
  for (const [kind, context] of Object.entries(inputs)) {
    const path = "/opt/font-" + kind;
    mkdirSync(path);
    for (const [name, content] of Object.entries(context))
      writeFileSync(path + "/" + name, content, { flag: "wx" });
    // BuildKit may print a config digest while the engine indexes manifests.
    // Resolve our fresh local build once, then use only the native engine ID.
    const tag = "font-ci:" + randomUUID();
    docker(
      [
        "build",
        "--load",
        "--no-cache",
        "--quiet",
        "--provenance=false",
        "--tag",
        tag,
        path,
      ],
      1260000,
    );
    const image = docker([
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      tag,
    ]).trim();
    images[kind] = inspect(image, arch);
    const command = (...args) =>
      docker([
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=16",
        "--memory=128m",
        image,
        ...args,
      ]);
    const file = (name) => command("cat", "/opt/renderer/" + name);
    const installed = command(
      "dpkg-query",
      "-W",
      "-f=${binary:Package}\\t${Version}\\n",
    );
    files[kind + ".txt"] = file("debian-packages.txt");
    assert.equal(
      installed.trimEnd().split("\n").sort().join("\n") + "\n",
      files[kind + ".txt"],
    );
    if (kind === "before") continue;
    for (const name of [
      "woff2-packages.tsv",
      "woff2-indexes.tsv",
      "woff2-build-packages.txt",
      "woff2-reader.pin",
      "woff2-reader.cdx.json",
    ])
      files[name] = file(name);
    files["adapter.sha256"] = command(
      "sha256sum",
      "/opt/renderer/woff2-reader",
    );
    for (const name of [
      "libwoff1",
      "libbrotli1",
      ...(atomic ? ["libatomic1"] : []),
    ])
      files[name + ".copyright"] = command(
        "cat",
        "/usr/share/doc/" + name + "/copyright",
      );
  }
  const { before, candidate } = images;
  assert.notEqual(before.image, candidate.image);
  const evidence = verifyPackages(arch, atomic, files);
  files["adapter.LICENSE"] = read("LICENSE");
  for (const [name, content] of Object.entries(files)) {
    assert(content.trim());
    write(name, content);
  }
  const hashes = Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name, hash(content)]),
  );
  write(
    "images.json",
    JSON.stringify(
      {
        scope: "Dockerfile.base through Debian installation",
        commit: process.env.SOURCE_COMMIT,
        archive,
        packageSha256,
        run: process.env.GITHUB_RUN_ID,
        attempt: process.env.GITHUB_RUN_ATTEMPT,
        arch,
        baseline,
        pair,
        before,
        candidate,
        deltaBytes: candidate.bytes - before.bytes,
        atomic,
        ...evidence,
        hashes,
        node: process.versions.node,
        nodeSha256: hash(readFileSync(process.execPath)),
        workerSha256: hash(
          readFileSync(tree + "apps/renderer-worker/dist/font-inspection.js"),
        ),
        readerSha256: hash(
          readFileSync(tree + "packages/renderer-core/dist/font-inspector.js"),
        ),
        parserSha256: hash(
          readFileSync(tree + "packages/renderer-core/dist/font-structure.js"),
        ),
        seccompSha256: hash(
          readFileSync(tree + "deploy/security/seccomp.json"),
        ),
      },
      null,
      2,
    ),
  );
  write("candidate.id", candidate.image + "\n");
}

export function passedTests(report) {
  assert.equal(report.testResults.length, 1);
  const tests = report.testResults.flatMap((suite) => suite.assertionResults);
  assert(
    report.success === true &&
      report.numTotalTests === tests.length &&
      report.numPassedTests === tests.length,
  );
  assert(tests.length >= 18 && tests.every((test) => test.status === "passed"));
  const titles = tests.map((test) => test.title);
  assert.equal(new Set(titles).size, titles.length);
  for (const title of [
    "measures the packaged Node under the reader limits",
    "rejects transformed stream bombs, invalid directories, substreams and restricted output",
    "repeats transformed WOFF2 inspection with identical evidence for outlines",
    "repeats transformed WOFF2 inspection with identical evidence for both",
  ])
    assert(titles.includes(title));
  return titles;
}

function finish(arch, api, worker, gid) {
  const images = JSON.parse(read(proof + "images.json"));
  const image = read(proof + "candidate.id").trim();
  assert.deepEqual(inspect(image, arch), images.candidate);
  const result = (name) => {
    const path = "/var/lib/font-test/results/" + name + ".json";
    const stat = lstatSync(path);
    assert(
      stat.isFile() &&
        stat.uid === worker &&
        stat.nlink === 1 &&
        stat.size <= 131072,
    );
    return JSON.parse(read(path));
  };
  const tests = passedTests(result("tests"));
  const limits = result("limits");
  assert.equal(limits.node, images.node);
  const transforms = ["outlines", "both"].map((mode) => {
    const receipt = result(mode);
    assert.equal(receipt.image, image);
    assert.equal(
      receipt.options.transforms,
      mode === "both" ? "glyf+loca+hmtx" : "glyf+loca",
    );
    assert.deepEqual(receipt.options.decoder, images.decoder);
    return receipt;
  });
  assert.equal(
    docker([
      "ps",
      "-aq",
      "--filter",
      "name=^/latex-render-font-inspection-g0$",
    ]).trim(),
    "",
  );
  write(
    "result.json",
    JSON.stringify(
      {
        imagesSha256: hash(readFileSync(proof + "images.json")),
        image,
        arch,
        tests,
        limits,
        transforms,
        api,
        worker,
        gid,
        handoff: "Axis.ttf",
        removed: true,
      },
      null,
      2,
    ),
  );
}

if (isMainModule(import.meta.url)) {
  const {
    GITHUB_ACTIONS,
    RUNNER_ENVIRONMENT,
    CI_ARCHITECTURE: arch,
    SOURCE_COMMIT,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
  } = process.env;
  assert(
    process.getuid() === 0 &&
      GITHUB_ACTIONS === "true" &&
      RUNNER_ENVIRONMENT === "github-hosted",
  );
  assert.equal(process.cwd(), "/home/runner/work/transition");
  assert.match(SOURCE_COMMIT, /^[0-9a-f]{40}$/);
  assert.match(GITHUB_RUN_ID, /^\d+$/);
  assert.match(GITHUB_RUN_ATTEMPT, /^\d+$/);
  assert(["amd64", "arm64"].includes(arch));
  assert.equal(arch, { x64: "amd64", arm64: "arm64" }[process.arch]);
  assert(
    JSON.parse(
      docker(["info", "--format", "{{json .SecurityOptions}}"]),
    ).includes("name=rootless"),
  );
  if (process.argv[2] === "finish")
    finish(arch, ...process.argv.slice(3).map(Number));
  else {
    assert.match(process.argv[2], id);
    build(arch, process.argv[2], process.argv[3]);
  }
}
