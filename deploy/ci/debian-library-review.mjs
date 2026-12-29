// Exact dpkg source -> product and reviewed binary names. A row only
// applies when the extracted inventory actually contains that pair.
const products = new Map([
  ["poppler", ["Poppler", "poppler-utils", "libpoppler126"]],
  ["poppler-data", ["Poppler data", "poppler-data"]],
  ["qpdf", ["qpdf", "qpdf", "libqpdf29"]],
  [
    "imagemagick",
    [
      "ImageMagick",
      "imagemagick",
      "imagemagick-6-common",
      "imagemagick-6.q16",
      "libmagickcore-6.q16-6",
      "libmagickwand-6.q16-6",
    ],
  ],
  [
    "fontconfig",
    ["Fontconfig", "fontconfig", "fontconfig-config", "libfontconfig1"],
  ],
  ["freetype", ["FreeType", "libfreetype6"]],
  ["harfbuzz", ["HarfBuzz", "libharfbuzz0b"]],
  ["libjpeg-turbo", ["libjpeg-turbo", "libjpeg62-turbo"]],
  ["libpng1.6", ["libpng", "libpng16-16"]],
  ["openjpeg2", ["OpenJPEG", "libopenjp2-7"]],
  ["tiff", ["LibTIFF", "libtiff6"]],
  ["libwebp", ["libwebp", "libwebp7"]],
]);

// Both adapters validate names and codenames without slashes.
const key = ({ sourcePackage, release }) => sourcePackage + "/" + release;

export function trackerLookup(tracker) {
  const evidence = new Map();
  if (tracker?.status === "ok" || tracker?.status === "partial") {
    for (const [index, group] of (tracker.groups ?? []).entries()) {
      const pair = key(group);
      evidence.set(pair, evidence.has(pair) ? null : index);
    }
  }
  return (pkg) => {
    const index = evidence.get(key(pkg));
    const group = index == null ? null : tracker.groups[index];
    return {
      trackerGroup: index ?? null,
      coverage: index === null ? "ambiguous" : (group?.coverage ?? "missing"),
      issues: group?.issues ?? null,
    };
  };
}

export function reviewDebianLibraries(
  platform,
  inventory,
  tracker,
  lookup = trackerLookup(tracker),
) {
  const { architecture, manifestDigest } = platform;
  if (
    !["amd64", "arm64"].includes(architecture) ||
    typeof manifestDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(manifestDigest)
  )
    throw new Error("Expected a native Base platform manifest");

  // A tracker batch can cover many roots. Keep its provenance but only
  // attach the groups for this platform's reviewed packages.
  const metadata = { ...tracker };
  delete metadata.groups;
  const libraries = new Map();
  const unmapped = [];
  for (const pkg of inventory.status === "ok" ? inventory.installed : []) {
    const { sourcePackage, release, binary, binaryVersion, sourceVersion } =
      pkg;
    const [product, ...binaries] = products.get(sourcePackage) ?? [];
    if (!binaries.includes(binary)) {
      unmapped.push(pkg);
      continue;
    }
    const pair = key(pkg);
    if (!libraries.has(pair)) {
      const { coverage, issues } = lookup(pkg);
      libraries.set(pair, {
        product,
        sourcePackage,
        release,
        binaries: [],
        coverage,
        issues,
      });
    }
    libraries.get(pair).binaries.push({ binary, binaryVersion, sourceVersion });
  }
  return {
    architecture,
    manifestDigest,
    inventoryStatus: inventory.status,
    tracker: tracker ? metadata : null,
    bundledTexLibraries: "unassessed",
    libraries: [...libraries.values()],
    unmapped,
  };
}

// Review must establish the public coordinate and exact installed public
// release for each native build. No current product entry proves either.
export function reviewedPublicReleases() {
  return [];
}
