import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { parseEnv } from "node:util";
import {
  hasTrustedRuntimeBuildProof,
  rendererRuntimeFingerprint,
  runtimeIdentity,
} from "../../scripts/runtime-image-identity.mjs";
import {
  activeRuntimeBuilder,
  verifyBuilderImage,
} from "../../scripts/runtime-builder-image.mjs";
import { pinnedPair } from "../debian-base-pair.mjs";
import { isMainModule } from "../../scripts/is-main-module.mjs";
import { workerEngineCommand } from "../../scripts/on-demand-engine.mjs";
import {
  packApproval,
  requireCleanJournal,
  scratch,
  verifyPackLoad,
} from "./font-load-proof.mjs";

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
  workerEngineCommand("/usr/bin/docker", args, {
    timeout,
    // The restored Worker need not have search permission on runner's home.
    run: (file, argv, options) =>
      execFileSync(file, argv, { ...options, cwd: "/opt" }),
  });

function idleDaemon() {
  for (const unit of ["worker", "image-manager"])
    assert.equal(
      execFileSync(
        "/usr/bin/systemctl",
        [
          "show",
          "--property=ActiveState",
          "--value",
          "latex-renderer-" + unit + ".service",
        ],
        { encoding: "utf8", timeout: 5000 },
      ).trim(),
      "inactive",
    );
  assert.equal(docker(["ps", "-q"]).trim(), "");
  const daemon = docker(["info", "--format", "{{.ID}}"]).trim();
  assert(daemon && daemon !== "<no value>");
  return daemon;
}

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
      "libbrotli-dev g++ xz-utils liblzma5" +
        (atomic ? " libatomic1" : "") +
        "; do",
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
    "xz-utils",
    "liblzma5",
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
  for (const name of ["xz-utils", "liblzma5"])
    assert(files[name + ".copyright"].trim());
  assert.match(files["xz.sha256"], /^[a-f0-9]{64} {2}\/usr\/bin\/xz\n$/);
  assert.match(files["xz.version"], /^xz \(XZ Utils\) \S+\nliblzma \S+\n$/);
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
    xz: {
      sha256: files["xz.sha256"].slice(0, 64),
      package: versions["xz-utils"],
      liblzma5: versions.liblzma5,
    },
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

function localImage(image, arch) {
  assert.match(image, id);
  const [info] = JSON.parse(docker(["image", "inspect", image]));
  assert.equal(info.Id, image);
  assert.equal(info.Os, "linux");
  assert.equal(info.Architecture, arch);
  assert(Number.isSafeInteger(info.Size) && info.Size > 0);
  return info;
}

function inspect(image, arch) {
  const info = localImage(image, arch);
  assert.equal(
    info.Config.Labels["jp.n624.latex-renderer.debian.snapshot"],
    snapshot,
  );
  return { image, bytes: info.Size };
}

// The installed Runtime derives from the provisioned TeX Base. Its Debian
// snapshot need not be the one used for the two disposable reader images.
export function verifyRuntime(current, configured, fingerprint, info) {
  const {
    runtimeImageId: image,
    baseImageId,
    baseDigest,
    languages,
    engineCapabilities,
  } = current;
  assert.match(image, id);
  assert.match(baseDigest, id);
  assert.equal(configured, image);
  assert.equal(current.legacy, false);
  assert.equal(current.runtimeSource, "local-build");
  assert.equal(engineCapabilities.runtimeImage, image);
  assert(
    engineCapabilities.engines.some(
      (e) => e.engine === "lualatex" && e.pdf === true,
    ),
  );
  assert.equal(current.rendererRuntimeFingerprint, fingerprint);
  const { digest: identity } = runtimeIdentity({
    baseImageId,
    languages,
    rendererFingerprint: fingerprint,
  });
  assert.equal(current.runtimeIdentity, identity);
  assert.equal(info.Id, image);
  const label = (key) => info.Config.Labels["jp.n624.latex-renderer." + key];
  assert.equal(label("runtime-kind"), "managed-local-v1");
  assert.equal(label("runtime-identity"), identity);
  assert.equal(label("renderer-runtime-fingerprint"), fingerprint);
  assert.equal(label("base-image-id"), baseImageId);
  assert.equal(label("languages"), languages.join(","));
  assert.equal(label("engine-entrypoint"), "1");
  if (current.runtimeBuildProof)
    assert(
      hasTrustedRuntimeBuildProof(current, {
        imageId: baseImageId,
        digest: baseDigest,
      }),
    );
  if (current.runtimeBuildProof?.builder === "manager") {
    assert.equal(activeRuntimeBuilder(current), "manager");
    verifyBuilderImage(info, current.runtimeBuildProof, image);
  }
  return {
    image,
    bytes: info.Size,
    baseImageId,
    baseDigest,
    languages,
    identity,
    fingerprint,
    debianSnapshot: label("debian.snapshot") ?? null,
  };
}

export async function captureRuntime(root, source) {
  // Defer failure until after ordinary recovery. Persist no environment,
  // Manager state or command diagnostics in the transition artifact.
  let check = "committed Manager state";
  try {
    assert.throws(() => lstatSync(root + "/activation-journal.json"), {
      code: "ENOENT",
    });
    const { current, pendingReconciliation } = JSON.parse(
      read(root + "/state.json"),
    );
    assert(!pendingReconciliation);
    const env = parseEnv(read("/etc/latex-renderer/renderer.env"));
    if (env.RENDERER_MANAGER_BUILDER === "true")
      assert.equal(activeRuntimeBuilder(current), "manager");
    check = "candidate archive renderer files";
    const fingerprint = await rendererRuntimeFingerprint(source + "/renderer");
    const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
    check = "native Worker image and daemon";
    const info = localImage(current.runtimeImageId, arch);
    const daemon = docker(["info", "--format", "{{.ID}}"]).trim();
    check = "candidate Runtime identity and LuaLaTeX capability";
    return {
      ...verifyRuntime(current, env.RENDERER_IMAGE, fingerprint, info),
      daemon,
    };
  } catch {
    return { unavailable: check };
  }
}

export function appliedRuntime(images, applied, fingerprint) {
  assert.equal(applied.phase, "applied");
  assert.equal(applied.commit, images.commit);
  assert.equal(applied.digest, images.archive);
  assert.equal(applied.architecture, images.arch);
  const runtime = applied.fontRuntime;
  assert(runtime, "No verified candidate TeX Runtime at Apply");
  assert(!runtime.unavailable, "Unverified at Apply: " + runtime.unavailable);
  assert.equal(runtime.daemon, images.daemon);
  assert.notEqual(runtime.image, images.candidate.image);
  assert.notEqual(runtime.image, images.before.image);
  assert.equal(runtime.fingerprint, fingerprint);
  return runtime;
}

async function restoredRuntime(images) {
  assert.equal(idleDaemon(), images.daemon);
  assert.equal(images.commit, process.env.SOURCE_COMMIT);
  assert.equal(images.run, process.env.GITHUB_RUN_ID);
  assert.equal(images.attempt, process.env.GITHUB_RUN_ATTEMPT);
  assert.equal(images.arch, process.env.CI_ARCHITECTURE);
  const runtime = appliedRuntime(
    images,
    JSON.parse(read("/var/lib/transition.jsonl").split("\n")[2]),
    await rendererRuntimeFingerprint(tree + "renderer"),
  );
  const info = localImage(runtime.image, images.arch);
  assert.equal(info.Size, runtime.bytes);
  assert.equal(
    info.Config.Labels["jp.n624.latex-renderer.runtime-identity"],
    runtime.identity,
  );
  return {
    ...runtime,
    imagesSha256: hash(readFileSync(proof + "images.json")),
    packLoadSha256: hash(
      readFileSync(tree + "apps/renderer-worker/dist/font-pack-load.js"),
    ),
    recoverySha256: hash(
      readFileSync(tree + "apps/renderer-worker/dist/font-recovery.js"),
    ),
    packCacheSha256: hash(
      readFileSync(tree + "packages/renderer-core/dist/font-pack-cache.js"),
    ),
    loadProbeSha256: hash(
      readFileSync(tree + "packages/renderer-core/dist/font-load-probe.js"),
    ),
  };
}

function build(arch, archive, packageSha256) {
  assert.match(packageSha256, digest);
  const daemon = idleDaemon();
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
    files["xz.sha256"] = command("sha256sum", "/usr/bin/xz");
    files["xz.version"] = command("/usr/bin/xz", "--version");
    for (const name of [
      "libwoff1",
      "libbrotli1",
      "xz-utils",
      "liblzma5",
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
  const mounted = {
    node: process.execPath,
    "font-inspector.mjs":
      tree + "packages/renderer-core/dist/font-inspector.js",
    "font-structure.js": tree + "packages/renderer-core/dist/font-structure.js",
    "font-archive.js": tree + "packages/renderer-core/dist/font-archive.js",
    "font-zip.js": tree + "packages/renderer-core/dist/font-zip.js",
    "font-debian.js": tree + "packages/renderer-core/dist/font-debian.js",
    "source-path.js": tree + "packages/shared/dist/source-path.js",
  };
  const mountHashes = Object.fromEntries(
    Object.entries(mounted).map(([name, path]) => [
      name,
      hash(readFileSync(path)),
    ]),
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
        daemon,
        pair,
        before,
        candidate,
        deltaBytes: candidate.bytes - before.bytes,
        atomic,
        ...evidence,
        hashes,
        node: process.versions.node,
        mounted,
        mountHashes,
        nodeSha256: mountHashes.node,
        workerSha256: hash(
          readFileSync(tree + "apps/renderer-worker/dist/font-inspection.js"),
        ),
        archiveWorkerSha256: hash(
          readFileSync(
            tree + "apps/renderer-worker/dist/font-archive-inspection.js",
          ),
        ),
        archiveVerifierSha256: hash(
          readFileSync(
            tree + "packages/database/dist/font-archive-inspection.js",
          ),
        ),
        readerSha256: mountHashes["font-inspector.mjs"],
        parserSha256: mountHashes["font-structure.js"],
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

const archiveCases = [
  "unpacks transformed WOFF2 in ZIP with the same original and output as B4",
  "inspects a mixed batch and keeps the archive, originals, options and all collection faces",
  "selects exactly the reviewed member before unpacking and repeats the output check",
  "counts directories, checks all paths and enforces 16 fonts at 64 entries",
  "rejects special files, mismatched headers, overlap, truncation, corrupt streams and false expansion sizes",
  "binds all fetched ZIP and Debian members to their validated archive",
  "skips both Debian changelogs before and after the reviewed font",
  "keeps changelogs opaque and still checks their enclosing records",
  "refuses other locations, package spellings, filenames, oversized and implausible gzip metadata",
  "refuses both changelogs in manual and reviewed ZIPs",
  "accepts a reviewed regular file, ignoring the opaque control archive with an executable postinst",
  "rejects raw TAR, cross-format inputs, ambiguous records, extensions, links and trailing data",
];

export function passedTests(report, suite = "font-inspection") {
  assert(["font-inspection", "font-archive", "font-load"].includes(suite));
  assert.equal(report.testResults.length, 1);
  const [file] = report.testResults;
  assert.equal(file.name, tree + "tests/" + suite + "-restricted.test.ts");
  assert.equal(file.status, "passed");
  const tests = file.assertionResults;
  assert(
    report.success === true &&
      report.numFailedTestSuites === 0 &&
      report.numPendingTestSuites === 0 &&
      report.numFailedTests === 0 &&
      report.numPendingTests === 0 &&
      report.numTodoTests === 0 &&
      report.numTotalTests === tests.length &&
      report.numPassedTests === tests.length,
  );
  assert(tests.every((test) => test.status === "passed"));
  const titles = tests.map((test) => test.title);
  assert.equal(new Set(titles).size, titles.length);
  if (suite === "font-load") {
    assert.deepEqual([...titles].sort(), [
      "cancels after warmup and removes the restricted reader",
      "requires a unique PostScript name for every face before warmup",
      "warms and reloads every face in Features.otf with restricted LuaLaTeX",
      "warms and reloads every face in Pair.ttc with restricted LuaLaTeX",
    ]);
    return titles;
  }
  if (suite === "font-archive") {
    for (const title of archiveCases) assert(titles.includes(title), title);
    return titles;
  }
  assert(tests.length >= 18);
  for (const title of [
    "measures the packaged Node under the reader limits",
    ...["Pair.ttc", "Features.otf", "Axis.ttf", "Colour.ttf"].map(
      (name) =>
        "reads every face of " + name + " under effective sandbox limits",
    ),
    "rejects hostile inputs inside the container and releases the slot after each failure",
    "rejects transformed stream bombs, invalid directories and substreams while preserving embedding flags",
    "repeats transformed WOFF2 inspection with identical evidence for outlines",
    "repeats transformed WOFF2 inspection with identical evidence for both",
    ...["woff", "woff2"].flatMap((format) => [
      ...["Axis.ttf", "Features.otf", "Colour.ttf"].map(
        (file) =>
          "preserves tables and subset evidence for " + file + " in " + format,
      ),
      "rejects hostile lengths, expansion and truncation while preserving embedding flags in " +
        format,
    ]),
    "keeps both CFF faces and the exact OTC original, checking later faces too",
  ])
    assert(titles.includes(title));
  return titles;
}

export function verifyArchives(image, both, axis, zip, debian) {
  for (const receipt of [zip, debian]) {
    assert.equal(receipt.image, image);
    assert.match(receipt.artifact.sha256, digest);
    assert(
      Number.isSafeInteger(receipt.artifact.size) &&
        receipt.artifact.size > 0 &&
        receipt.artifact.size <= 32 * 1024 ** 2,
    );
    assert.notEqual(receipt.artifact.sha256, receipt.original.sha256);
    assert.deepEqual(receipt.artifact, {
      size: receipt.artifact.size,
      sha256: receipt.artifact.sha256,
    });
  }
  assert.deepEqual(zip, {
    image,
    member: "fonts/Axis.woff2",
    artifact: zip.artifact,
    original: both.original,
    output: both.output,
    options: both.options,
  });
  const original = { size: axis.length, sha256: hash(axis) };
  assert.match(debian.frameSha256, digest);
  assert.deepEqual(debian, {
    image,
    member: "usr/share/fonts/truetype/Axis.ttf",
    artifact: debian.artifact,
    original,
    output: original,
    frameSha256: debian.frameSha256,
  });
  return { zip, debian };
}

export function archiveExpectation(
  format,
  { member, artifact, original, output, frameSha256 },
  direct,
) {
  const zip = format === "zip";
  const source = zip ? "github-releases" : "debian-main";
  return {
    format,
    source,
    artifact,
    memberSha256: hash(member),
    original,
    output,
    grants: ["backup", "restore", "server", "unpack"],
    faces: direct.faces,
    engines: direct.engines,
    options: zip ? direct.options : null,
    recipe: zip ? direct.recipe : null,
    receipt: zip ? direct.receipt : null,
    glyphs: zip ? direct.glyphs : null,
    responseSha256: zip ? direct.responseSha256 : frameSha256,
  };
}

// Compare again after the load suite, against the receipts actually going
// into result.json. The private inputs have already been removed.
export function verifyHandoffResult(result, proof) {
  const { web, archives, ...context } = proof;
  const { imagesSha256, image, arch, api, worker, gid, handoff } = result;
  assert.deepEqual(context, {
    imagesSha256,
    image,
    arch,
    api,
    worker,
    gid,
    handoff,
    approval: "fixture-only",
  });
  assert.deepEqual(
    web.map((item) => item.format),
    ["woff", "woff2"],
  );
  assert.deepEqual(
    archives.map((item) => item.format),
    ["zip", "debian"],
  );
  assert.equal(result.removed, true);
  assert.deepEqual(web[0].output, result.archives.debian.output);
  const direct = web[1];
  for (const key of ["original", "output", "options", "glyphs"])
    assert.deepEqual(direct[key], result.transforms[1][key]);
  for (const item of web) {
    assert.deepEqual(item.claims, [true, false]);
    assert.equal(item.replayRejected, true);
    assert.equal(item.removed, true);
  }
  for (const item of archives) {
    assert.deepEqual(item, {
      ...archiveExpectation(item.format, result.archives[item.format], direct),
      claims: [true, false],
      replayRejected: true,
      removed: true,
    });
  }
}

export function verifyLoad(image, name, bytes, receipt) {
  assert.equal(receipt.image, image);
  assert.equal(receipt.name, name);
  assert.deepEqual(receipt.original, {
    size: bytes.length,
    sha256: hash(bytes),
  });
  assert(
    Number.isSafeInteger(receipt.cacheBytes) &&
      receipt.cacheBytes > 0 &&
      receipt.cacheBytes <= 32 * 1024 ** 2,
  );
  assert.match(receipt.cacheSha256, digest);
  if (name === "cancel") assert.equal(receipt.faces, undefined);
  else {
    const names =
      name === "Pair.ttc"
        ? ["ProofTTCFirst-Regular", "ProofTTCSecond-Regular"]
        : ["ProofFeatures-Regular"];
    assert.deepEqual(
      receipt.faces,
      names.map((postScriptName, index) => ({ index, postScriptName })),
    );
  }
  return receipt;
}

export function runtimePackages(arch, image, packages) {
  assert.equal(packages.image, image);
  const installed = packages.rows.join("\n") + "\n";
  const entries = inventory(installed);
  for (const name of ["libc6", "libatomic1"])
    assert(entries.has(name + ":" + arch), "Missing native " + name);
  return installed;
}

async function finish(arch, api, worker, gid) {
  const images = JSON.parse(read(proof + "images.json"));
  const image = read(proof + "candidate.id").trim();
  const runtime = await restoredRuntime(images);
  assert.deepEqual(inspect(image, arch), images.candidate);
  assert.deepEqual(JSON.parse(read(proof + "runtime.json")), runtime);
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
  const archiveTests = passedTests(result("archives"), "font-archive");
  const loadTests = passedTests(result("load"), "font-load");
  requireCleanJournal();
  const b14 = verifyPackLoad(packApproval(images, runtime), result("b14"));
  const loads = ["Pair.ttc", "Features.otf", "cancel"].map((name) =>
    verifyLoad(
      runtime.image,
      name,
      readFileSync(
        "tests/fixtures/managed-fonts/" +
          (name === "cancel" ? "Pair.ttc" : name),
      ),
      result(name),
    ),
  );
  const installed = runtimePackages(
    arch,
    runtime.image,
    result("runtime-packages"),
  );
  write("runtime-packages.txt", installed);
  const limits = result("limits");
  assert.equal(limits.node, images.node);
  assert.equal(limits.readOnly, true);
  assert.deepEqual(limits.mountHashes, images.mountHashes);
  assert.equal(limits.xzSha256, images.xz.sha256);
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
  const archives = verifyArchives(
    image,
    transforms[1],
    readFileSync("tests/fixtures/managed-fonts/Axis.ttf"),
    result("zip"),
    result("debian"),
  );
  assert.equal(
    docker([
      "ps",
      "-aq",
      "--filter",
      "name=^/latex-render-font-inspection-g0$",
    ]).trim(),
    "",
  );
  const summary = {
    imagesSha256: hash(readFileSync(proof + "images.json")),
    image,
    arch,
    tests,
    archiveTests,
    loadTests,
    loads,
    b14,
    runtime,
    runtimePackagesSha256: hash(installed),
    archives,
    limits,
    transforms,
    api,
    worker,
    gid,
    handoff: "Axis.ttf",
    removed: true,
  };
  verifyHandoffResult(summary, JSON.parse(read(proof + "handoff.json")));
  write("result.json", JSON.stringify(summary, null, 2));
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
    await finish(arch, ...process.argv.slice(3).map(Number));
  else if (process.argv[2] === "runtime") {
    const images = JSON.parse(read(proof + "images.json"));
    const runtime = await restoredRuntime(images);
    requireCleanJournal();
    // A private fixture for the committed Runtime guard after rollback.
    for (const [name, data] of Object.entries({
      "b14.env": "RENDERER_IMAGE=" + runtime.image + "\n",
      "b14-state.json": JSON.stringify({
        current: { runtimeImageId: runtime.image },
      }),
      "b14-approval.json": JSON.stringify(packApproval(images, runtime)),
    }))
      writeFileSync(scratch + name, data, { flag: "wx" });
    write("runtime.json", JSON.stringify(runtime, null, 2));
    write("runtime.id", runtime.image + "\n");
  } else {
    assert.match(process.argv[2], id);
    build(arch, process.argv[2], process.argv[3]);
  }
}
