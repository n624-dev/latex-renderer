import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  advisoryKeepTagPattern,
  basePlatforms,
  isBaseRevisionTag,
  registryClient,
  releasedAdvisoryDigest,
} from "../scripts/ghcr-base-publication.mjs";
import { periodTagExpiry } from "../scripts/ghcr-period-tags.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";

const severities = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"];
const maxDatabaseAgeMs = 72 * 3_600_000;
const maxLayerBytes = 1024 ** 3;
const ignoreFile = "deploy/security/renderer-base.trivyignore.yaml";
const indexTypes = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const run = (program, args) =>
  execFileSync(program, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 ** 2,
    timeout: 2_400_000,
  });

// A report without a recognized OS package database was not scanned. Never
// count it as an image without findings.
export function summarizeReport(report) {
  const packages =
    report?.Results?.filter((result) => result.Class === "os-pkgs") ?? [];
  if (report?.Metadata?.OS?.Family !== "debian" || packages.length !== 1)
    throw new Error(
      "The vulnerability scan did not recognize the Debian package database",
    );
  const findings = report.Results.flatMap((result) =>
    (result.Vulnerabilities ?? []).map((item) => ({
      id: item.VulnerabilityID,
      package: item.PkgName,
      installed: item.InstalledVersion,
      fixed: item.FixedVersion || null,
      status: item.Status ?? "unknown",
      severity: severities.includes(item.Severity) ? item.Severity : "UNKNOWN",
    })),
  );
  const excluded = report.Results.flatMap(
    (result) => result.ExperimentalModifiedFindings ?? [],
  ).map((item) => ({
    id: item.Finding?.VulnerabilityID,
    package: item.Finding?.PkgName,
    statement: item.Statement,
  }));
  const counts = Object.fromEntries(
    severities.map((severity) => {
      const matching = findings.filter((item) => item.severity === severity);
      return [
        severity,
        {
          total: matching.length,
          fixable: matching.filter((item) => item.fixed).length,
        },
      ];
    }),
  );
  return { counts, findings, excluded };
}

// Trivy keeps using a cached database if an update fails, so check its age.
export function requireCurrentDatabase(version, now = Date.now()) {
  const updatedAt = version?.VulnerabilityDB?.UpdatedAt;
  const age = now - Date.parse(updatedAt ?? "");
  if (typeof updatedAt !== "string" || !(age >= 0 && age < maxDatabaseAgeMs))
    throw new Error("The vulnerability database is missing or out of date");
  return updatedAt;
}

// The checked-in file uses the JSON subset of YAML so disposable runners
// need no package installation. Pass only active reviews to Trivy.
export function activeExceptions({ vulnerabilities }, now = Date.now()) {
  if (!Array.isArray(vulnerabilities))
    throw new Error("Invalid exception list");
  return vulnerabilities.flatMap(
    ({ id, statement, reviewed_at, expired_at }) => {
      const start = Date.parse(reviewed_at);
      const end = Date.parse(expired_at);
      if (
        typeof id !== "string" ||
        !/^(CVE|GHSA|DSA|TEMP)-[a-zA-Z0-9-]+$/.test(id) ||
        typeof statement !== "string" ||
        statement.trim().length <= 20 ||
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        new Date(start).toISOString().slice(0, 10) !== reviewed_at ||
        new Date(end).toISOString().slice(0, 10) !== expired_at ||
        start > now ||
        end <= start ||
        end - start > 90 * 86_400_000
      )
        throw new Error("Invalid review, reason or 90-day exception lifetime");
      return end > now ? [{ id, statement, expired_at }] : [];
    },
  );
}

export function verifyRemediation(summary, requested) {
  if (!requested) return;
  const ids = requested.split(",").map((id) => id.trim());
  if (ids.length > 100 || ids.some((id) => !/^CVE-\d{4}-\d{4,}$/.test(id)))
    throw new Error("Expected comma-separated CVE identifiers");
  if (
    [...summary.findings, ...summary.excluded].some((item) =>
      ids.includes(item.id),
    )
  )
    throw new Error(
      "A requested remediation is still reported, including suppressed findings",
    );
}

export function formatSummary({
  scannedAt,
  databaseUpdatedAt,
  groups,
  notScanned,
}) {
  const lines = [
    "## TeX image vulnerability scan",
    "",
    `Scanned at ${scannedAt} with the vulnerability database of ${databaseUpdatedAt}.`,
    "Counts are total findings, with those that have a fixed Debian package in parentheses.",
    "Only Debian packages are covered. TeX Live packages and application dependencies are not reported as safe.",
    "",
    `| Images | ${severities.join(" | ")} | Excluded |`,
    `| --- |${" --- |".repeat(severities.length + 1)}`,
    ...groups.map(
      ({ images, counts, excluded }) =>
        `| ${images.join("<br>")} | ${severities.map((name) => `${counts[name].total} (${counts[name].fixable})`).join(" | ")} | ${excluded.length} |`,
    ),
  ];
  if (notScanned.length)
    lines.push(
      "",
      "### Images that were not scanned",
      "",
      "The findings of these images are unknown.",
      "",
      "| Images | Reason |",
      "| --- | --- |",
      ...notScanned.map(
        ({ digest, tags, architecture, reason }) =>
          `| ${tags.join(", ")}${architecture ? ` (${architecture})` : ""}${digest ? `<br>${digest}` : ""} | ${reason.replaceAll("|", "\\|")} |`,
      ),
    );
  const urgent = new Map();
  for (const { findings } of groups)
    for (const item of findings)
      if (["CRITICAL", "HIGH"].includes(item.severity))
        urgent.set(`${item.id}\0${item.package}\0${item.installed}`, item);
  lines.push("", "### Critical and High findings", "");
  if (urgent.size) {
    lines.push(
      "| Severity | CVE | Package | Installed | Fixed |",
      "| --- | --- | --- | --- | --- |",
      ...[...urgent.values()]
        .sort(
          (a, b) =>
            severities.indexOf(a.severity) - severities.indexOf(b.severity) ||
            Number(!a.fixed) - Number(!b.fixed) ||
            a.id.localeCompare(b.id) ||
            a.package.localeCompare(b.package),
        )
        .map(
          (item) =>
            `| ${item.severity} | ${item.id} | ${item.package} | ${item.installed} | ${item.fixed ?? `No fix (${item.status})`} |`,
        ),
    );
  } else lines.push("None reported.");
  return `${lines.join("\n")}\n`;
}

// The Debian packages come from the first two layers: the pinned Debian image
// and the pinned APT snapshot installation. TeX Live follows in later layers.
// Bases up to 2026-09-27 have the APT commands inline instead of in the script.
function isDebianInstallation(steps) {
  const script = steps.findIndex((step) =>
    step.created_by?.includes("install-debian-packages.sh"),
  );
  if (script !== -1) return script === 1;
  const [image, install, profile] = steps.map((step) => step.created_by ?? "");
  return (
    /^# debian\.sh .*'bookworm'/.test(image) &&
    /^RUN .*\bapt-get\b.* install .*> \/opt\/renderer\/debian-packages\.txt;/s.test(
      install,
    ) &&
    /^COPY texlive\.profile /.test(profile)
  );
}

export function debianLayers(manifest, config) {
  const steps = (config.history ?? []).filter((step) => !step.empty_layer);
  if (
    !Array.isArray(manifest.layers) ||
    steps.length !== manifest.layers.length ||
    !isDebianInstallation(steps)
  )
    throw new Error("Cannot identify the Debian layers of the published Base");
  return manifest.layers.slice(0, 2);
}

const reasonFor = (error) => error.message.split("\n")[0];

// Tags with the same digest need one scan. An image that cannot be read or
// recognized is listed in notScanned, so that the others are still scanned.
export async function retainedPlatforms(registry) {
  const digests = new Map();
  const notScanned = [];
  for (const tag of await registry.tags()) {
    if (
      tag !== "latest" &&
      !/^\d{4}-\d{2}-\d{2}$/.test(tag) &&
      !isBaseRevisionTag(tag) &&
      !periodTagExpiry(tag) &&
      !advisoryKeepTagPattern.test(tag)
    )
      continue;
    let root;
    try {
      root = await registry.manifest(tag);
      if (!root)
        throw new Error(`Published tag ${tag} disappeared during the scan`);
    } catch (error) {
      notScanned.push({ tags: [tag], reason: reasonFor(error) });
      continue;
    }
    if (root.digest === releasedAdvisoryDigest) continue;
    const entry = digests.get(root.digest) ?? { root, tags: [] };
    entry.tags.push(tag);
    digests.set(root.digest, entry);
  }
  if (!digests.size && !notScanned.length)
    throw new Error("No published Base was found to scan");
  const platforms = [];
  for (const [digest, { root, tags }] of digests) {
    let children;
    try {
      children = indexTypes.includes(root.manifest.mediaType)
        ? Object.entries(basePlatforms(root.manifest))
        : [["amd64", { digest }]];
    } catch (error) {
      notScanned.push({ digest, tags, reason: reasonFor(error) });
      continue;
    }
    for (const [architecture, descriptor] of children)
      try {
        const image =
          descriptor.digest === digest
            ? root
            : await registry.manifest(descriptor.digest);
        if (!image)
          throw new Error(
            `Published ${architecture} Base ${descriptor.digest} is missing`,
          );
        const config = await registry.config(image.manifest.config?.digest);
        if (config.architecture !== architecture)
          throw new Error("Published Base architecture mismatch");
        platforms.push({
          digest,
          tags,
          architecture,
          manifestDigest: descriptor.digest,
          layers: debianLayers(image.manifest, config),
        });
      } catch (error) {
        notScanned.push({
          digest,
          tags,
          architecture,
          reason: reasonFor(error),
        });
      }
  }
  return { platforms, notScanned };
}

async function saveLayer(registry, descriptor, path) {
  if (
    !Number.isSafeInteger(descriptor.size) ||
    descriptor.size < 1 ||
    descriptor.size > maxLayerBytes
  )
    throw new Error("Published Debian layer is outside the size limit");
  const hash = createHash("sha256");
  let size = 0;
  await pipeline(
    await registry.layer(descriptor.digest),
    async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.byteLength;
        if (size > descriptor.size)
          throw new Error("Published Debian layer exceeds its descriptor");
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(path, { flags: "wx" }),
  );
  if (
    size !== descriptor.size ||
    `sha256:${hash.digest("hex")}` !== descriptor.digest
  )
    throw new Error("Published Debian layer does not match its digest");
}

const packageFiles = [
  "etc/debian_version",
  "usr/lib/os-release",
  "var/lib/dpkg/status",
];

export async function extractPackages(registry, layers, target, work) {
  await mkdir(target);
  for (const [index, descriptor] of layers.entries()) {
    const archive = join(work, `layer-${index}`);
    await saveLayer(registry, descriptor, archive);
    const members = run("tar", ["-tf", archive])
      .split("\n")
      .filter((name) => packageFiles.includes(name.replace(/^\.\//, "")));
    if (members.length)
      run("tar", [
        "-xf",
        archive,
        "-C",
        target,
        "--no-same-owner",
        "--no-same-permissions",
        "--",
        ...members,
      ]);
    await rm(archive);
  }
  const contents = await Promise.all(
    packageFiles.map((name) => readFile(join(target, name))),
  );
  return createHash("sha256")
    .update(
      contents
        .map((bytes) => createHash("sha256").update(bytes).digest("hex"))
        .join("\n"),
    )
    .digest("hex");
}

// Only Debian packages: rootfs mode has nothing else, and a publication must not
// depend on the separate Java database.
function trivy(kind, target, exceptions) {
  return JSON.parse(
    run("trivy", [
      kind,
      "--scanners",
      "vuln",
      "--pkg-types",
      "os",
      "--format",
      "json",
      "--quiet",
      "--timeout",
      "30m",
      "--ignorefile",
      exceptions ?? ignoreFile,
      ...(exceptions ? ["--skip-db-update"] : []),
      ...(kind === "image" ? ["--image-src", "docker"] : []),
      "--show-suppressed",
      target,
    ]),
  );
}

export async function scanPublished(
  work,
  registry = registryClient(),
  scan = trivy,
) {
  const { platforms: retained, notScanned } = await retainedPlatforms(registry);
  const packageSets = new Map();
  for (const {
    digest,
    tags,
    architecture,
    manifestDigest,
    layers,
  } of retained) {
    const target = await mkdtemp(join(work, "packages-"));
    let key;
    try {
      key = await extractPackages(
        registry,
        layers,
        join(target, "root"),
        target,
      );
    } catch (error) {
      notScanned.push({
        digest,
        tags,
        architecture,
        reason: reasonFor(error),
      });
      continue;
    }
    const group = packageSets.get(key) ?? {
      target: join(target, "root"),
      images: [],
      platforms: [],
    };
    group.images.push(`${tags.join(", ")} (${architecture})`);
    group.platforms.push({ digest, tags, architecture, manifestDigest });
    packageSets.set(key, group);
  }
  const groups = [];
  for (const [packages, { target, images, platforms }] of packageSets)
    try {
      groups.push({
        packages,
        images,
        platforms,
        ...summarizeReport(scan("rootfs", target)),
      });
    } catch (error) {
      notScanned.push(
        ...platforms.map((item) => ({ ...item, reason: reasonFor(error) })),
      );
    }
  return { groups, notScanned };
}

// Write the results first, then fail if any image is missing from them.
export async function recordScan(
  { groups, notScanned = [] },
  { databaseUpdatedAt, output, summary },
) {
  const report = {
    schema: 1,
    scannedAt: new Date().toISOString(),
    databaseUpdatedAt,
    coverage:
      "Debian packages; application dependencies and TeX Live packages are not covered",
    groups,
    notScanned,
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  await appendFile(summary, formatSummary(report));
  const fixable = groups.reduce(
    (sum, { counts }) => sum + counts.CRITICAL.fixable + counts.HIGH.fixable,
    0,
  );
  if (fixable)
    console.log(
      `::warning::${fixable} Critical or High findings have a fixed Debian package. See the job summary.`,
    );
  if (notScanned.length)
    throw new Error(
      `${notScanned.length} published images were not scanned. See the job summary.`,
    );
}

export function checkScanReceipts(receipts, now = Date.now()) {
  const dates = ["amd64", "arm64"].map((arch) => {
    const receipt = receipts.find((item) => item.architecture === arch);
    const proof = receipt?.scan;
    if (
      !proof ||
      receipts.length !== 2 ||
      proof.imageId !== receipt.imageId ||
      ![proof.imageId, proof.sbomDigest, proof.reportDigest].every((value) =>
        /^sha256:[a-f0-9]{64}$/.test(value),
      ) ||
      !(
        Date.parse(proof.scannedAt) <= now &&
        Date.parse(proof.scannedAt) >= Date.parse(proof.databaseUpdatedAt)
      )
    )
      throw new Error("Missing or mismatched native scan receipt");
    return requireCurrentDatabase(
      { VulnerabilityDB: { UpdatedAt: proof.databaseUpdatedAt } },
      now,
    );
  });
  return new Date(
    Math.min(...dates.map((date) => Date.parse(date))),
  ).toISOString();
}

async function main([mode, output, image, name]) {
  // Operators may inspect a local Runtime by immutable Docker ID. Never
  // resolve a tag, fetch a remote image or modify the manager's state.
  const local =
    mode === "runtime" && /^sha256:[a-f0-9]{64}$/.test(image ?? "") && output;

  if (
    !local &&
    (process.env.GITHUB_ACTIONS !== "true" ||
      process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  )
    throw new Error("The Base scan requires a disposable hosted runner");
  if (mode === "check") {
    const receipts = await Promise.all(
      ["amd64", "arm64"].map(async (arch) =>
        JSON.parse(await readFile(join(output, arch + ".json"), "utf8")),
      ),
    );
    const oldest = checkScanReceipts(receipts);
    await appendFile(process.env.GITHUB_OUTPUT, "database=" + oldest + "\n");
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      receipts
        .map(
          ({ architecture, manifest, scan }) =>
            `- ${architecture} · ${manifest.digest} · scan ${scan.scannedAt} · report ${scan.reportDigest} · SBOM ${scan.sbomDigest}\n`,
        )
        .join(""),
    );
    return;
  }
  if (mode === "promote") {
    requireCurrentDatabase({ VulnerabilityDB: { UpdatedAt: output } });
    return;
  }
  if (mode === "bind") {
    const path = join(image, process.env.CI_ARCHITECTURE + ".json");
    const receipt = JSON.parse(await readFile(path, "utf8"));
    const contents = await readFile(output);
    const report = JSON.parse(contents.toString("utf8"));
    const { databaseUpdatedAt, scannedAt } = report;
    const { imageId, architecture } = report.groups[0];
    if (
      report.failure ||
      report.notScanned.length ||
      receipt.imageId !== imageId ||
      receipt.architecture !== architecture
    )
      throw new Error("The validated Base does not match its scan");
    const sbom = await readFile(name);
    if (JSON.parse(sbom).bomFormat !== "CycloneDX")
      throw new Error("Invalid Base SBOM");
    receipt.scan = {
      imageId,
      databaseUpdatedAt,
      scannedAt,
      sbomDigest: "sha256:" + createHash("sha256").update(sbom).digest("hex"),
      reportDigest:
        "sha256:" + createHash("sha256").update(contents).digest("hex"),
    };
    await writeFile(path, JSON.stringify(receipt) + "\n");
    return;
  }
  if (mode === "runtime" && !local)
    throw new Error("A local Runtime Docker ID and report path are required");
  if (
    !local &&
    (!output || (mode !== "published" && !(mode === "image" && image && name)))
  )
    throw new Error("Expected published or native Base scan");
  const work = await mkdtemp(
    join(local ? tmpdir() : process.env.RUNNER_TEMP, "base-scan-"),
  );
  const summaryPath = local ? output + ".md" : process.env.GITHUB_STEP_SUMMARY;
  let phase = "exception-review";
  let result;
  let databaseUpdatedAt;
  let recorded = false;
  try {
    const exceptions = join(work, "reviewed.yaml");
    const requested = mode === "image" ? process.env.VERIFY_CVES : undefined;
    const targets = new Set(requested?.split(",").map((id) => id.trim()));
    const vulnerabilities = local
      ? []
      : activeExceptions(JSON.parse(await readFile(ignoreFile, "utf8"))).filter(
          (item) => !targets.has(item.id),
        );
    // The review dates have been checked above. Trivy only needs the
    // active identifiers and statements for this run.
    await writeFile(
      exceptions,
      JSON.stringify({
        vulnerabilities: vulnerabilities.map(({ id, statement }) => ({
          id,
          statement,
        })),
      }),
    );
    phase = "database-download";
    run("trivy", ["image", "--download-db-only", "--quiet"]);
    phase = "database-age";
    const version = JSON.parse(run("trivy", ["version", "--format", "json"]));
    databaseUpdatedAt = version.VulnerabilityDB?.UpdatedAt;
    requireCurrentDatabase(version);
    phase = "scan";
    const scan = (kind, target) => trivy(kind, target, exceptions);
    if (mode === "published")
      result = await scanPublished(work, registryClient(), scan);
    else {
      const imageId = run("docker", [
        "image",
        "inspect",
        "--format",
        "{{.Id}}",
        image,
      ]).trim();
      if (!/^sha256:[a-f0-9]{64}$/.test(imageId))
        throw new Error("Invalid scan identity");
      if (local && imageId !== image)
        throw new Error("Runtime identity mismatch");
      const summary = summarizeReport(scan("image", imageId));
      result = {
        groups: [
          {
            images: [local ? "Runtime " + imageId : name],
            imageId,
            architecture: local
              ? run("docker", [
                  "image",
                  "inspect",
                  "--format",
                  "{{.Architecture}}",
                  imageId,
                ]).trim()
              : process.env.CI_ARCHITECTURE,
            ...summary,
          },
        ],
        notScanned: [],
      };
    }
    phase = "database-age";
    requireCurrentDatabase(version);
    phase = "scan";
    await recordScan(result, {
      databaseUpdatedAt,
      output,
      summary: summaryPath,
    });
    recorded = true;
    const findings = result.groups.some((group) => group.findings.length);
    if (!local)
      await appendFile(
        process.env.GITHUB_OUTPUT,
        "findings=" + findings + "\n",
      );
    phase = "remediation";
    if (requested) verifyRemediation(result.groups[0], requested);
  } catch (error) {
    await appendFile(
      summaryPath,
      "\n**Image check failed (" +
        phase +
        "). Coverage is incomplete or the requested fix could not be confirmed.**\n",
    );
    const partial =
      recorded || (phase === "scan" && result?.notScanned?.length)
        ? await readFile(output, "utf8")
            .then(JSON.parse)
            .catch(() => result)
        : result;
    await writeFile(
      output,
      JSON.stringify({
        schema: 1,
        ...partial,
        failedAt: new Date().toISOString(),
        databaseUpdatedAt,
        failure: phase,
        reason: reasonFor(error),
      }) + "\n",
    );
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url))
  await main(process.argv.slice(2)).catch((error) => {
    console.error(`The TeX image vulnerability scan failed: ${error.message}`);
    process.exitCode = 1;
  });
