// Only the banner product and resolved executable spellings from the
// reviewed table in docs/renderer-image-ci.md. No format or package aliases.
const products = new Map([
  ["LuaHBTeX", "luahbtex"],
  ["LuaTeX", "luatex"],
  ["pdfTeX", "pdftex"],
  ["XeTeX", "xetex"],
  ["e-upTeX", "euptex"],
  ["e-pTeX", "eptex"],
]);

const binaries = new Set(products.values());
export function isTexEngineProduct(product) {
  return products.has(product) || binaries.has(product);
}

function compareVersions(aliases, versions = []) {
  const exactRows = [];
  if (aliases.some((alias) => alias.versionStatus === "ambiguous"))
    return { evidence: "ambiguous", exactRows };
  // Only known aliases can support a match. compareTexUpstream flags
  // conflicting banners for the same target before this step.
  const known = aliases.filter((alias) => alias.versionStatus === "known");
  if (!known.length) return { evidence: "unknown-version", exactRows };
  const statuses = new Set();
  for (const [index, row] of versions.entries()) {
    if (
      row.version === known[0].version &&
      row.lessThan === undefined &&
      row.lessThanOrEqual === undefined &&
      !row.changes?.length
    ) {
      exactRows.push(index);
      statuses.add(row.status);
    }
  }
  const evidence =
    statuses.size > 1
      ? "ambiguous"
      : exactRows.length
        ? "explicit"
        : "product-only";
  return { evidence, exactRows };
}

// One native comparison and one projected collector batch. Row indexes
// refer to the retained CNA arrays, including any uncomparable evidence.
export function matchTexEngineCves(comparison, batch) {
  const { architecture, imageId, manifestDigest, engines } = comparison;
  const targets = new Map();
  const unresolved = [];
  for (const engine of engines) {
    const { product, binary } = engine;
    if (engine.mapping !== "mapped" || products.get(product) !== binary) {
      unresolved.push(engine);
      continue;
    }
    if (!targets.has(binary))
      targets.set(binary, { binary, aliases: [], findings: [] });
    targets.get(binary).aliases.push(engine);
  }

  const unmatched = [];
  for (const candidate of Object.values(batch.records)) {
    if (candidate.status !== "ok") continue;
    const { id, record } = candidate;
    for (const [
      productIndex,
      row,
    ] of record.containers.cna.affected.entries()) {
      const binary = products.get(row.product) ?? row.product;
      const target = targets.get(binary);
      const reference = { id, productIndex };
      if (!target) {
        unmatched.push(reference);
        continue;
      }
      target.findings.push({
        ...reference,
        ...compareVersions(target.aliases, row.versions),
      });
    }
  }
  return {
    architecture,
    imageId,
    manifestDigest,
    batch,
    binaries: [...targets.values()],
    unresolved,
    unmatched,
  };
}
