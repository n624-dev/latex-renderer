import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  appendFile,
  lstat,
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
  maxReceiptBytes,
  publicationPinReaders,
  readReceipt,
  registryClient,
  releasedAdvisoryDigest,
} from "../scripts/ghcr-base-publication.mjs";
import { periodTagExpiry } from "../scripts/ghcr-period-tags.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";
import {
  baseTexIdentity,
  collectBaseTexInventory,
  parseBaseTexInventory,
  validateBaseTexInventory,
} from "./base-tex-inventory.mjs";
import { activeExceptions } from "./scan-exceptions.mjs";
import { noticeCheckpoint } from "./notice-checkpoint.mjs";
import {
  dailyCoverage,
  formatDailySummary,
  decideDailyNotice,
  noticeFingerprint,
} from "./daily-notice.mjs";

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

export { activeExceptions };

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

function hasReview(report) {
  return !!(
    report.priorityReview ||
    report.debianReview ||
    report.texReview ||
    report.libraryReview ||
    report.ctanReview
  );
}

export function formatSummary(report) {
  if (hasReview(report)) return formatDailySummary(report);
  const { scannedAt, databaseUpdatedAt, groups, notScanned } = report;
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
export async function retainedPlatforms(
  registry,
  { includeConfig = false } = {},
) {
  return enumeratePlatforms(registry, includeConfig);
}

async function enumeratePlatforms(registry, includeConfig, indexes) {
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
    if (indexes && indexTypes.includes(root.manifest?.mediaType)) {
      indexes.retain(root, tag);
      // Keep only the fields needed for the required platform walk.
      const { schemaVersion, mediaType, manifests } = root.manifest;
      root = {
        manifest: { schemaVersion, mediaType, manifests },
        digest: root.digest,
      };
    }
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
        const configDigest = image.manifest.config?.digest;
        const config = await registry.config(configDigest);
        if (config.architecture !== architecture)
          throw new Error("Published Base architecture mismatch");
        if (indexes && descriptor.digest !== digest)
          indexes.checkChild(digest, descriptor, image);
        platforms.push({
          digest,
          tags,
          architecture,
          manifestDigest: descriptor.digest,
          ...(includeConfig ? { configDigest } : {}),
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
  return (await extractPackageFiles(registry, layers, target, work)).key;
}

async function extractPackageFiles(registry, layers, target, work) {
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
  const key = createHash("sha256")
    .update(
      contents
        .map((bytes) => createHash("sha256").update(bytes).digest("hex"))
        .join("\n"),
    )
    .digest("hex");
  const [, osRelease, status] = contents;
  return { key, osRelease, status };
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
  options = {},
) {
  const transport = options.texReview;
  const indexes =
    transport?.indexPins !== undefined &&
    transport.read === undefined &&
    transport.loadBundle === undefined
      ? await import("./pinned-tex-index.mjs")
          .then(({ pinnedTexIndexes }) => pinnedTexIndexes(transport.indexPins))
          .catch(() => null)
      : null;
  const { platforms: retained, notScanned } = await enumeratePlatforms(
    registry,
    Boolean(transport),
    indexes,
  );
  // Keep feed dependencies out of publication and ordinary scans.
  const includeDebian = options.debianReview || options.dailyReview;
  const review = includeDebian
    ? await import("./daily-debian-review.mjs").catch(() => null)
    : null;
  const packageSets = new Map();
  for (const {
    digest,
    tags,
    architecture,
    manifestDigest,
    layers,
  } of retained) {
    const target = await mkdtemp(join(work, "packages-"));
    let files;
    try {
      files = await extractPackageFiles(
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
    const { key } = files;
    const group = packageSets.get(key) ?? {
      target: join(target, "root"),
      inventory: review?.readInventory(files),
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
  const result = { groups, notScanned };
  if (includeDebian) {
    try {
      result.debianReview = await review.reviewPackageSets(
        packageSets,
        options,
      );
    } catch {
      result.debianReview = { status: "unavailable" };
    }
  }
  let tex = options.texReview;
  if (options.dailyReview) {
    try {
      const { prepareDailyReview } =
        await import("./daily-priority-review.mjs");
      const daily = await prepareDailyReview(
        result,
        options.dailyReview,
        tex?.cves,
      );
      result.priorityReview = daily.priorityReview;
      if (tex?.cves) {
        result.cveSelection = daily.selection;
        const delta = daily.selection?.delta;
        if (daily.ids || delta)
          tex = {
            ...tex,
            cves: {
              ...tex.cves,
              ids: daily.ids ?? tex.cves.ids,
              ...(delta && {
                discovery: delta.status === "partial" ? "partial" : "missing",
                delta,
              }),
              urgent: daily.urgent,
              now: options.dailyReview.now ?? tex.cves.now,
            },
          };
      }
    } catch {
      result.priorityReview = { status: "unavailable" };
      if (tex?.cves) result.cveSelection = { status: "unavailable" };
    }
  }
  if (tex) {
    try {
      const { reviewPublishedTex } = await import("./daily-tex-review.mjs");
      // Only the registry selects identities. Never fall back between transports.
      let { read } = tex;
      if (tex.indexPins !== undefined) read = indexes?.reader(retained);
      else if (tex.loadBundle !== undefined && read === undefined) {
        const { texBundleReader } = await import("./tex-inventory-bundle.mjs");
        read = texBundleReader(retained, tex.loadBundle);
      } else if (tex.loadBundle !== undefined) read = undefined;
      if (typeof read !== "function") {
        read = () => Promise.reject(new Error("No unique trusted TeX reader"));
      }
      result.texReview = await reviewPublishedTex(retained, { ...tex, read });
      if (Object.hasOwn(result.texReview, "queueState"))
        Object.defineProperty(result, "queueState", {
          value: result.texReview.queueState,
        });
      const selection = result.cveSelection;
      if (
        result.texReview.status === "ok" &&
        selection &&
        (selection.status === "unavailable" ||
          selection.deferred ||
          selection.invalid)
      )
        result.texReview.status = "partial";
    } catch {
      result.texReview = { status: "unavailable" };
    }
  }
  if (options.dailyReview) {
    try {
      const { reviewLibraries } = await import("./daily-library-review.mjs");
      result.libraryReview = await reviewLibraries(
        result.debianReview,
        options.dailyReview.libraries,
      );
    } catch {
      result.libraryReview = { status: "unavailable" };
    }
    // Announcements are shared and independent of platform receipt availability.
    try {
      const { reviewCtanAnnouncements } =
        await import("./ctan-announcements.mjs");
      result.ctanReview = await reviewCtanAnnouncements(
        options.dailyReview.ctan,
      );
    } catch {
      result.ctanReview = {
        status: "unavailable",
        coverage: "incomplete",
        leads: [],
      };
    }
    try {
      const { state, ...notice } = decideDailyNotice(result, {
        previous: options.dailyReview.previousNotice,
        now: options.dailyReview.now ?? Date.now(),
      });
      result.notice = notice;
      Object.defineProperty(result, "noticeState", { value: state });
    } catch {
      result.notice = { notify: true, status: "unavailable" };
    }
  }
  return result;
}

// Write the results first, then fail if any image is missing from them.
export async function recordScan(
  {
    groups,
    notScanned = [],
    debianReview,
    priorityReview,
    cveSelection,
    texReview,
    libraryReview,
    ctanReview,
    notice,
  },
  { databaseUpdatedAt, output, summary },
) {
  const report = {
    schema: 1,
    scannedAt: new Date().toISOString(),
    databaseUpdatedAt,
    coverage: hasReview({
      debianReview,
      priorityReview,
      texReview,
      libraryReview,
      ctanReview,
    })
      ? dailyCoverage
      : "Debian packages; application dependencies and TeX Live packages are not covered",
    groups,
    notScanned,
    debianReview,
    priorityReview,
    cveSelection,
    texReview,
    libraryReview,
    ctanReview,
    notice,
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

function checkScanProof(receipt, now) {
  const proof = receipt?.scan;
  if (
    !proof ||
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
}

export function checkScanReceipts(receipts, now = Date.now()) {
  if (receipts.length !== 2)
    throw new Error("Missing or mismatched native scan receipt");
  const dates = ["amd64", "arm64"].map((arch) =>
    checkScanProof(
      receipts.find((item) => item.architecture === arch),
      now,
    ),
  );
  return new Date(
    Math.min(...dates.map((date) => Date.parse(date))),
  ).toISOString();
}

export const maxInventoryBytes = 1024 ** 2;
const sha256 = (bytes) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");
export const inventoryPath = (directory, arch) =>
  join(directory, arch + ".tex-inventory.json");

async function nativeReceipt(directory, arch) {
  const receipt = await readReceipt(directory, arch);
  if (receipt.architecture !== arch)
    throw new Error("Wrong native receipt architecture");
  return receipt;
}

function inventorySummary({ architecture, packages, engines }, digest) {
  const unknown = packages?.filter((item) => item.revision === null).length;
  const partial = engines.filter(
    (item) => !item.binary || !item.version || !item.owner,
  );
  const status =
    !packages && engines.every((item) => !item.binary)
      ? "unavailable"
      : !packages || unknown || partial.length
        ? "incomplete"
        : "complete";
  const revisions = packages
    ? `packages ${packages.length}, unknown revisions ${unknown}`
    : "package database unavailable";
  const missing = partial.length
    ? ", incomplete engines " + partial.map((item) => item.command).join(", ")
    : "";
  return `- ${architecture} TeX inventory ${status} (${revisions}${missing}). TeX vulnerabilities were not assessed. Inventory digest ${digest}\n`;
}

function unusableInventory(architecture, reason) {
  // Only fixed messages and a validated CPU may enter workflow annotations.
  const message = `${architecture} TeX inventory unusable. ${reason}. Do not reuse this evidence.`;
  console.warn("::warning::" + message);
  return "- " + message + "\n";
}

function receiptBytes(receipt) {
  const bytes = JSON.stringify(receipt) + "\n";
  if (Buffer.byteLength(bytes) > maxReceiptBytes)
    throw new Error("Native scan receipt exceeds its transfer limit");
  return bytes;
}

async function bindInventory(directory, receipt) {
  let inventory = validateBaseTexInventory(
    collectBaseTexInventory(receipt),
    receipt,
  );
  let bytes = Buffer.from(JSON.stringify(inventory) + "\n");
  if (bytes.length > maxInventoryBytes) {
    // Never truncate a package list and present it as complete.
    inventory = parseBaseTexInventory(receipt, null);
    bytes = Buffer.from(JSON.stringify(inventory) + "\n");
    console.warn("::warning::TeX inventory exceeded the 1 MiB transfer limit");
  }
  const texInventoryDigest = sha256(bytes);
  const bound = receiptBytes({
    ...receipt,
    scan: { ...receipt.scan, texInventoryDigest },
  });
  await writeFile(inventoryPath(directory, receipt.architecture), bytes, {
    flag: "wx",
  });
  return {
    bytes: bound,
    summary: inventorySummary(inventory, texInventoryDigest),
  };
}

function inventoryDigest({ scan }) {
  if (
    typeof scan.texInventoryDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(scan.texInventoryDigest)
  )
    throw new Error("Invalid native TeX inventory digest");
  return scan.texInventoryDigest;
}

function verifiedInventory(receipt, bytes, digest) {
  if (sha256(bytes) !== digest)
    throw new Error("Mismatched native TeX inventory digest");
  return validateBaseTexInventory(JSON.parse(bytes.toString("utf8")), receipt);
}

// Require the original bytes from a trusted publisher. The registry config
// digest is selected independently of both files and the parent index.
export function verifyPublishedInventory(platform, evidence) {
  if (evidence == null) return null;
  const { receipt: raw, inventory } = evidence;
  if (
    !(raw instanceof Uint8Array) ||
    raw.byteLength > maxReceiptBytes ||
    !isUtf8(raw)
  )
    throw new Error("Invalid published receipt");
  const receipt = JSON.parse(Buffer.from(raw).toString("utf8"));
  const { architecture, manifestDigest, imageId } = baseTexIdentity(receipt);
  if (
    architecture !== platform.architecture ||
    manifestDigest !== platform.manifestDigest ||
    imageId !== platform.configDigest
  )
    throw new Error("Mismatched published identity");
  if (!receipt.scan || !Object.hasOwn(receipt.scan, "texInventoryDigest"))
    return null;
  const digest = inventoryDigest(receipt);
  // A retained image can outlive its original Trivy database.
  const scannedAt = Date.parse(receipt.scan.scannedAt);
  if (
    typeof receipt.scan.scannedAt !== "string" ||
    typeof receipt.scan.sbomDigest !== "string" ||
    typeof receipt.scan.reportDigest !== "string" ||
    !(scannedAt <= Date.now())
  )
    throw new Error("Invalid published scan proof");
  checkScanProof(receipt, scannedAt);
  if (inventory == null) return null;
  if (
    !(inventory instanceof Uint8Array) ||
    inventory.byteLength > maxInventoryBytes ||
    !isUtf8(inventory)
  )
    throw new Error("Invalid published TeX inventory file");
  const bytes = Buffer.from(inventory);
  return {
    receipt,
    inventory: verifiedInventory(receipt, bytes, digest),
    digest,
  };
}

export async function checkInventory(directory, receipt) {
  baseTexIdentity(receipt);
  const { architecture } = receipt;
  const digest = inventoryDigest(receipt);
  const path = inventoryPath(directory, architecture);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxInventoryBytes)
    throw new Error("Invalid native TeX inventory file");
  const bytes = await readFile(path);
  if (bytes.length !== info.size)
    throw new Error("Mismatched native TeX inventory digest");
  return inventorySummary(verifiedInventory(receipt, bytes, digest), digest);
}

async function inventoryReport(directory, receipt) {
  // Native identity is required even on a retry with no inventory.
  baseTexIdentity(receipt);
  if (!Object.hasOwn(receipt.scan, "texInventoryDigest"))
    return `- ${receipt.architecture} TeX inventory unavailable (no bound inventory).\n`;
  try {
    return await checkInventory(directory, receipt);
  } catch {
    return unusableInventory(
      receipt.architecture,
      "The claimed file is missing or failed verification",
    );
  }
}

export function scanPublishedCommand(
  work,
  registry,
  scan,
  {
    flag,
    exceptions,
    now,
    fetchImpl,
    tracker,
    kev,
    ctan,
    libraries,
    upstream,
    records,
    delta,
    previousNotice,
  },
) {
  if (flag !== "--daily-review") return scanPublished(work, registry, scan);
  return scanPublished(work, registry, scan, {
    collect: tracker,
    dailyReview: {
      exceptions,
      now,
      previousNotice,
      collect: kev,
      ctan,
      libraries,
      delta:
        delta ??
        (async ({ forSelection }) => {
          const { collectCveDeltaLog } = await import("./cve-delta-log.mjs");
          // The policy clock predates the database download and mandatory scans.
          return collectCveDeltaLog({ forSelection });
        }),
    },
    texReview: {
      indexPins: publicationPinReaders({ fetchImpl }),
      collect: upstream,
      // Daily selection adds scan and tracker leads before report truncation.
      cves: { ids: [], discovery: "missing", collect: records },
    },
  });
}

export function scanOutputs(result, { dailyReview = false } = {}) {
  const findings = result.groups.some((group) => group.findings.length);
  let outputs = findings ? "findings=true\n" : "findings=false\n";
  if (dailyReview) {
    let fingerprint;
    try {
      if (
        result.groups.length &&
        !result.notScanned.length &&
        typeof result.notice?.notify === "boolean" &&
        !result.notice.status
      )
        fingerprint = noticeFingerprint(result.noticeState);
    } catch {
      // Optional evidence must never turn a completed Trivy scan into a failure.
    }
    if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint))
      return outputs + "review=true\n";
    outputs += "notice_sha256=" + fingerprint + "\n";
  }
  if (result.notice)
    outputs +=
      result.notice.notify === false ? "review=false\n" : "review=true\n";
  return outputs;
}

async function main(args) {
  const [mode, output, image, name, option] = args;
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
      ["amd64", "arm64"].map((arch) => nativeReceipt(output, arch)),
    );
    const oldest = checkScanReceipts(receipts);
    const inventories = await Promise.all(
      receipts.map((receipt) => inventoryReport(output, receipt)),
    );
    await appendFile(process.env.GITHUB_OUTPUT, "database=" + oldest + "\n");
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      receipts
        .map(
          ({ architecture, manifest, scan }, i) =>
            `- ${architecture} ${manifest.digest} scan ${scan.scannedAt} report ${scan.reportDigest} SBOM ${scan.sbomDigest}\n` +
            inventories[i],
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
    const receipt = await nativeReceipt(image, process.env.CI_ARCHITECTURE);
    const path = join(image, receipt.architecture + ".json");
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
      sbomDigest: sha256(sbom),
      reportDigest: sha256(contents),
    };
    let bytes = receiptBytes(receipt);
    if (option === "--tex-inventory") {
      baseTexIdentity(receipt);
      let summary;
      try {
        ({ bytes, summary } = await bindInventory(image, receipt));
      } catch {
        summary = unusableInventory(
          architecture,
          "Collection or binding failed",
        );
      }
      try {
        await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
      } catch {
        console.warn(
          `::warning::${architecture} TeX inventory summary could not be written`,
        );
      }
    }
    await writeFile(path, bytes);
    return;
  }
  if (mode === "runtime" && !local)
    throw new Error("A local Runtime Docker ID and report path are required");
  if (
    !local &&
    (!output || (mode !== "published" && !(mode === "image" && image && name)))
  )
    throw new Error("Expected published or native Base scan");
  let checkpoint;
  if (
    mode === "published" &&
    (image === "--notice-checkpoint" || name !== undefined)
  ) {
    if (
      image !== "--daily-review" ||
      name !== "--notice-checkpoint" ||
      args.length !== 4
    )
      throw new Error("Expected --daily-review --notice-checkpoint");
    checkpoint = await noticeCheckpoint(process.env.RUNNER_TEMP, output);
  }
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
    const policy = local
      ? null
      : JSON.parse(await readFile(ignoreFile, "utf8"));
    const reviewedAt = Date.now();
    const vulnerabilities = local
      ? []
      : activeExceptions(policy, reviewedAt).filter(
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
      result = await scanPublishedCommand(work, registryClient(), scan, {
        flag: image,
        previousNotice: checkpoint?.previousNotice,
        exceptions: policy,
        now: reviewedAt,
      });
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
    if (!local)
      await appendFile(
        process.env.GITHUB_OUTPUT,
        scanOutputs(result, {
          dailyReview: mode === "published" && image === "--daily-review",
        }),
      );
    phase = "remediation";
    if (requested) verifyRemediation(result.groups[0], requested);
    if (checkpoint) {
      phase = "notice-checkpoint";
      await checkpoint.prepare(result);
    }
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
