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
  if (!(age < maxDatabaseAgeMs))
    throw new Error("The vulnerability database is missing or out of date");
  return updatedAt;
}

export function formatSummary({
  scannedAt,
  databaseUpdatedAt,
  groups,
  notScanned,
}) {
  const lines = [
    "## TeX Base vulnerability scan",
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
function trivy(kind, target) {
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
      ignoreFile,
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
  for (const { digest, tags, architecture, layers } of retained) {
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
    group.platforms.push({ digest, tags, architecture });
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

async function main([mode, output, image, name]) {
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.RUNNER_ENVIRONMENT !== "github-hosted"
  )
    throw new Error("The Base scan requires a disposable hosted runner");
  if (!output || (mode !== "published" && !(mode === "image" && image && name)))
    throw new Error(
      "usage: scan-base-vulnerabilities.mjs published OUTPUT | image OUTPUT IMAGE NAME",
    );
  const work = await mkdtemp(join(process.env.RUNNER_TEMP, "base-scan-"));
  try {
    const result =
      mode === "published"
        ? await scanPublished(work)
        : {
            groups: [
              { images: [name], ...summarizeReport(trivy("image", image)) },
            ],
          };
    await recordScan(result, {
      databaseUpdatedAt: requireCurrentDatabase(
        JSON.parse(run("trivy", ["version", "--format", "json"])),
      ),
      output,
      summary: process.env.GITHUB_STEP_SUMMARY,
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url))
  await main(process.argv.slice(2)).catch((error) => {
    console.error(`The TeX Base vulnerability scan failed: ${error.message}`);
    process.exitCode = 1;
  });
