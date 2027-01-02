import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { validateBaseReceipt } from "../scripts/ghcr-base-publication.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";

const directories = new Map([
  ["amd64", "x86_64-linux"],
  ["arm64", "aarch64-linux"],
]);
const commands = ["lualatex", "pdflatex", "xelatex", "uplatex", "platex"];
const banners = {
  luahbtex: "LuaHBTeX, Version",
  luatex: "LuaTeX, Version",
  pdftex: "pdfTeX",
  xetex: "XeTeX",
  euptex: "e-upTeX",
  eptex: "e-pTeX",
};

const packageName = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
const printableBanner = /^[ -~]{1,256}$/;
const revisionNumber = /^[1-9][0-9]{0,15}$/;

export function isTexPackageName(value) {
  return typeof value === "string" && packageName.test(value);
}

export function isTexRevision(value) {
  return typeof value === "string" && revisionNumber.test(value);
}

export function texPlatform(architecture) {
  return directories.get(architecture);
}

function requireData(condition) {
  if (!condition)
    throw new Error("Invalid Base TeX inventory or native identity");
}

// stageBase verifies the config digest against the native manifest. Never
// substitute the multi-platform index digest or resolve a mutable tag here.
export function baseTexIdentity(receipt) {
  validateBaseReceipt(receipt, {});
  const { architecture, imageId, manifest } = receipt;
  const platform = manifest?.platform;
  requireData(
    directories.has(architecture) &&
      typeof imageId === "string" &&
      typeof manifest.digest === "string" &&
      imageId !== manifest.digest &&
      (platform === undefined ||
        (platform?.os === "linux" && platform.architecture === architecture)),
  );
  return { schema: 1, architecture, imageId, manifestDigest: manifest.digest };
}

// NUL separates the architecture, resolved targets and first banner lines
// from the single installed database. A failed read must discard partial data.
const probe = String.raw`
export LC_ALL=C
printf '%s\000' "$(dpkg --print-architecture)"
root=$(kpsewhich -var-value=SELFAUTOPARENT)
dir="$root/bin/$1"
shift
for command do
  target=
  banner=
  if [ -n "$root" ] && [ -x "$dir/$command" ]; then
    target=$(readlink -e "$dir/$command") || target=
    case "$target" in
      "$dir/"*)
        binary=$(basename "$target")
        [ "$target" = "$dir/$binary" ] || exit 1
        target=$binary
        output=$(timeout 10 "$dir/$command" --version) && banner=$(printf '%s\n' "$output" | head -n 1)
        ;;
      *) target= ;;
    esac
  fi
  printf '%s\000%s\000' "$target" "$banner"
done
if [ -n "$root" ] && [ -r "$root/tlpkg/texlive.tlpdb" ]; then
  cat "$root/tlpkg/texlive.tlpdb" || exit 1
fi
`;

export function collectBaseTexInventory(receipt, run = execFileSync) {
  const { architecture, imageId } = baseTexIdentity(receipt);
  let output;
  try {
    output = run(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=64",
        "--memory=1g",
        "--entrypoint=/bin/sh",
        imageId,
        "-c",
        probe,
        "inventory",
        directories.get(architecture),
        ...commands,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 90000,
        maxBuffer: 64 * 1024 ** 2,
      },
    );
  } catch {
    output = null;
  }
  return parseBaseTexInventory(receipt, output);
}

// Only the installed binfiles section for the resolved binary establishes
// ownership. Aliases may be owned by a different (format) package.
function installed(database, directory, targets) {
  const prefix = ` bin/${directory}/`;
  const packages = new Map();
  const owners = new Map();
  for (const stanza of database.split(/\n\n+/)) {
    if (!stanza.trim()) continue;
    const [first, ...lines] = stanza.split("\n");
    const name = first.match(/^name (\S+)$/)?.[1];
    if (!isTexPackageName(name) || packages.has(name)) return null;
    if (name.startsWith("00texlive.")) continue;
    let revision;
    let binaries = false;
    for (const line of lines) {
      if (line.startsWith(" ")) {
        if (binaries && line.startsWith(prefix)) {
          const binary = line.slice(prefix.length);
          if (!targets.has(binary)) continue;
          if (!owners.has(binary)) owners.set(binary, new Set());
          owners.get(binary).add(name);
        }
        continue;
      }
      if (line.startsWith("name ")) return null;
      if (line.startsWith("revision ")) {
        if (revision !== undefined) return null;
        revision = line.slice(9);
      }
      binaries =
        line.startsWith("binfiles ") &&
        line.split(" ").includes("arch=" + directory);
    }
    packages.set(name, isTexRevision(revision) ? revision : null);
  }
  if (!packages.size) return null;
  return {
    packages: [...packages.keys()]
      .sort()
      .map((name) => ({ name, revision: packages.get(name) })),
    owners,
  };
}

function versionOf(binary, banner) {
  banner = banner?.replace(/^This is /, "");
  if (
    !Object.hasOwn(banners, binary) ||
    !banner?.startsWith(banners[binary] + " ")
  )
    return null;
  // Keep the entire compound version, including pTeX/upTeX components.
  return (
    banner
      .slice(banners[binary].length + 1)
      .match(
        /^(\d+(?:\.\d+)+(?:-[a-zA-Z]*\d+(?:\.\d+)*)*)(?: \([a-z0-9.]+\))?(?: \(TeX Live [^()]+\))?$/,
      )?.[1] ?? null
  );
}

function engineRecord(command, binary, banner, owners) {
  return {
    command,
    binary,
    banner,
    version: versionOf(binary, banner),
    owners,
    owner: owners.length === 1 ? owners[0] : null,
  };
}

export function parseBaseTexInventory(receipt, output) {
  const id = baseTexIdentity(receipt);
  const fields = output?.split("\0") ?? [];
  const architecture = fields.shift();
  if (architecture) requireData(architecture === id.architecture);
  const available = !!architecture && fields.length === commands.length * 2 + 1;
  const targets = new Set(commands.map((_, i) => fields[2 * i]));
  const db = available
    ? installed(fields.pop(), directories.get(architecture), targets)
    : null;
  const engines = commands.map((command, i) => {
    const target = available && fields[2 * i];
    const binary = target && packageName.test(target) ? target : null;
    const line = binary && fields[2 * i + 1];
    const banner = line && printableBanner.test(line) ? line : null;
    const owners = [...(db?.owners.get(binary) ?? [])].sort();
    return engineRecord(command, binary, banner, owners);
  });
  return { ...id, packages: db?.packages ?? null, engines };
}

// Validate persisted evidence against an independently selected receipt.
// Null means unknown. Multiple candidates never confer a unique owner.
export function validateBaseTexInventory(value, receipt) {
  const id = baseTexIdentity(receipt);
  const { packages, engines } = value;
  const names = new Set();
  if (packages !== null) {
    requireData(Array.isArray(packages) && packages.length > 0);
    let previous = "";
    for (const item of packages) {
      const { name, revision } = item;
      requireData(
        isTexPackageName(name) &&
          !name.startsWith("00texlive.") &&
          name > previous &&
          (revision === null || isTexRevision(revision)) &&
          isDeepStrictEqual(item, { name, revision }),
      );
      names.add(name);
      previous = name;
    }
  }
  requireData(Array.isArray(engines) && engines.length === commands.length);
  const byBinary = new Map();
  const expected = commands.map((command, i) => {
    const { binary, banner, owners } = engines[i];
    requireData(
      (binary === null ||
        (typeof binary === "string" && packageName.test(binary))) &&
        (banner === null ||
          (binary &&
            typeof banner === "string" &&
            printableBanner.test(banner))) &&
        Array.isArray(owners) &&
        owners.every(
          (name, j) =>
            binary && names.has(name) && (!j || name > owners[j - 1]),
        ),
    );
    if (byBinary.has(binary))
      requireData(isDeepStrictEqual(byBinary.get(binary), owners));
    byBinary.set(binary, owners);
    return engineRecord(command, binary, banner, owners);
  });
  requireData(isDeepStrictEqual(value, { ...id, packages, engines: expected }));
  return value;
}

if (isMainModule(import.meta.url)) {
  const receipt = JSON.parse(await readFile(process.argv[2], "utf8"));
  const inventory = collectBaseTexInventory(receipt);
  process.stdout.write(
    JSON.stringify(validateBaseTexInventory(inventory, receipt)) + "\n",
  );
}
