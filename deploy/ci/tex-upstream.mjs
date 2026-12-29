import { URL } from "node:url";
import {
  isTexRevision,
  texPlatform,
  validateBaseTexInventory,
} from "./base-tex-inventory.mjs";

// Repository review must establish the exact package and revision independently
// of the signed database. See docs/renderer-image-ci.md before adding a row.
export function reviewedTexFixes() {
  return [];
}

export function validTexFix(fix) {
  if (
    !isTexRevision(fix?.revision) ||
    typeof fix.issue !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(fix.issue) ||
    typeof fix.reference !== "string" ||
    !/^https:\/\/[!-~]{1,248}$/.test(fix.reference)
  )
    return false;
  const url = URL.parse(fix.reference);
  return !!url && !url.username && !url.password && url.href === fix.reference;
}

// Reviewed command, resolved target, platform package stem and banner product.
// See docs/renderer-image-ci.md for the evidence and review procedure.
const mappings = [
  ["lualatex", "luahbtex", "luatex", "LuaHBTeX"],
  ["lualatex", "luahbtex", "luahbtex", "LuaHBTeX"],
  ["lualatex", "luatex", "luatex", "LuaTeX"],
  ["pdflatex", "pdftex", "pdftex", "pdfTeX"],
  ["xelatex", "xetex", "xetex", "XeTeX"],
  ["uplatex", "euptex", "uptex", "e-upTeX"],
  ["uplatex", "euptex", "euptex", "e-upTeX"],
  ["platex", "euptex", "uptex", "e-upTeX"],
  ["platex", "euptex", "euptex", "e-upTeX"],
  ["platex", "eptex", "ptex", "e-pTeX"],
  ["platex", "eptex", "eptex", "e-pTeX"],
];

function mapEngine(engine, engines, platform) {
  const { command, binary, owners, owner, version } = engine;
  const row = mappings.find(
    ([alias, target, stem]) =>
      alias === command && target === binary && owner === stem + "." + platform,
  );
  const mapping = !binary
    ? "missing-binary"
    : owners.length > 1
      ? "ambiguous-owner"
      : !owner
        ? "missing-owner"
        : row
          ? "mapped"
          : "unmapped";
  // Never fill a missing version from another alias.
  const versionStatus = !engine.banner
    ? "missing"
    : !version
      ? "unknown"
      : engines.some(
            (other) =>
              other.binary === binary &&
              other.version &&
              other.version !== version,
          )
        ? "ambiguous"
        : "known";
  return {
    ...engine,
    owners: [...owners],
    mapping,
    product: row?.[3] ?? null,
    versionStatus,
  };
}

function comparePackage({ name, revision }, index) {
  const candidate = index.get(name);
  const upstreamRevision = isTexRevision(candidate?.revision)
    ? candidate.revision
    : null;
  let comparison;
  if (candidate === undefined) comparison = "missing";
  else if (candidate === null) comparison = "ambiguous";
  else if (!revision || !upstreamRevision) comparison = "unknown";
  else if (revision === upstreamRevision) comparison = "same";
  else
    comparison =
      BigInt(upstreamRevision) > BigInt(revision) ? "newer" : "older";

  // Fix statements describe only the exact upstream package revision.
  const fixes = [];
  for (const fix of candidate?.fixes ?? []) {
    if (
      upstreamRevision &&
      fix.revision === upstreamRevision &&
      typeof fix.issue === "string" &&
      fix.issue.trim() &&
      typeof fix.reference === "string" &&
      fix.reference.trim()
    ) {
      fixes.push({
        issue: fix.issue,
        revision: fix.revision,
        reference: fix.reference,
      });
    }
  }
  const fixEvidence = fixes.length
    ? "explicit"
    : candidate?.fixes == null
      ? "missing"
      : "unconfirmed";
  return { name, revision, upstreamRevision, comparison, fixEvidence, fixes };
}

// The caller supplies an independently selected receipt and already verified
// TeX metadata. A missing snapshot is distinct from an empty package list.
export function compareTexUpstream(receipt, inventory, upstream) {
  const { packages, engines, ...identity } = validateBaseTexInventory(
    inventory,
    receipt,
  );
  const platform = texPlatform(identity.architecture);
  const index = new Map();
  if (upstream) {
    if (upstream.architecture !== identity.architecture)
      throw new Error("TeX upstream architecture mismatch");
    for (const pkg of upstream.packages)
      index.set(pkg.name, index.has(pkg.name) ? null : pkg);
  }
  return {
    ...identity,
    upstreamAvailable: upstream !== null,
    engines: engines.map((engine) => mapEngine(engine, engines, platform)),
    packages: packages?.map((pkg) => comparePackage(pkg, index)) ?? null,
  };
}
