// Private control builds only. The sole trust anchor is the branch archive
// already verified by update-e2e. Never issue a release or build receipt.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { URL } from "node:url";
import { ingressModules } from "../../apt/server-files.mjs";
import { packageUpdaterTools } from "../../package-updater.mjs";
import { buildTreeDigest } from "../../scripts/release-build-digest.mjs";
import { parseReleaseVersion } from "../../scripts/release-version.mjs";
import {
  captureReleaseRetention,
  collectReleases,
  validateLedger,
} from "../../scripts/release-retention.mjs";
import { updaterEnvelope, UpdaterSlots } from "../../scripts/updater-slots.mjs";
import {
  decodeIngressManagementRecord,
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../../../packages/server-setup-core/src/ingress-management.mjs";
import { renderLegacyIngressNginx } from "../../../packages/server-setup-core/src/ingress-nginx.mjs";

const manifest = ".latex-renderer-release.json";
const envelope = ".latex-renderer-updater.json";
const bundle = "deploy/scripts/host-tools.mjs";
const toolNames = ["privileged-runtime.py", "install-github-cli.py"];
const encode = (value) => Buffer.from(JSON.stringify(value) + "\n");
export const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));

/** @param {string} frozen */
export function reviewedPair(ingress, frozen) {
  const custom = ingress.tlsProvider === "custom";
  assert.equal(
    sha256(frozen),
    custom
      ? "016a4ffaadc58f2a2f1049102a574ef0ded83db777c3c0044b01fa986b3ed761"
      : "f383eee376ce94a26f4211246158baf0856b8500bc0b68eec3b5ca351eac473c",
  );
  // The four host directives are the only difference from the frozen custom fixture.
  const nginx = custom
    ? frozen.replaceAll("localhost", "latex-renderer-ci.test")
    : frozen;
  assert(nginx === renderLegacyIngressNginx(ingress));
  const ingressManagement = matchingIngressRecord(ingress, nginx);
  assert(ingressManagement);
  const older = decodeIngressManagementRecord(ingressManagement);
  const after = generateManagedIngressFiles(ingress);
  const next = decodeIngressManagementRecord(after.ingressManagement);
  assert.equal(older.templateVersion, "1.11.0-rc.2");
  assert.equal(next.templateVersion, "1.13.0");
  assert.equal(older.inputSha256, next.inputSha256);
  assert.notEqual(older.configSha256, next.configSha256);
  return { before: { nginx, ingressManagement }, after };
}

export function checkPair(expected, installed) {
  assert(
    installed.nginx === expected.before.nginx &&
      installed.ingressManagement === expected.before.ingressManagement,
  );
}

// Pin each input independently of the directories, ledger and slots under test.
// Use the original commit for both. Only the second private RC label advances.
export async function controlPins({ source, version, tag, commit, digest }) {
  const { candidate } = parseReleaseVersion(version);
  assert(candidate && Number.isSafeInteger(candidate + 1));
  assert.equal(tag, "v" + version);
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  const release = await json(join(source, manifest));
  assert(
    release.validationOnly === true &&
      release.schemaVersion === 1 &&
      release.repository === "n624-dev/latex-renderer" &&
      release.provenance === "github-artifact-attestation" &&
      release.version === version &&
      release.tag === tag &&
      release.commit === commit,
  );
  const signed = await updaterEnvelope(source, { version, commit });
  assert((await readFile(join(source, envelope))).equals(encode(signed)));
  const paths = new Set([
    ...ingressModules,
    ...Object.keys(signed.files),
    "deploy/updater-files.json",
    "packages/server-setup-core/src/ingress-tls.mjs",
    ...[
      ...toolNames,
      "refresh-host-runtime.mjs",
      "configure-authentication.mjs",
      "server-setup-initial-host.mjs",
      "server-setup-recovery.mjs",
      "image-manager-recovery.mjs",
      "host-runtime-generation.mjs",
      "ingress-reload-entry.mjs",
      "ingress-reload-observer.mjs",
      "ingress-worker-evidence.mjs",
      "ingress-legacy-reload.mjs",
    ].map((name) => "deploy/scripts/" + name),
    ...[
      "ingress.service",
      "ingress-completion.service",
      "ingress-completion.timer",
    ].map((name) => "deploy/systemd/latex-renderer-" + name),
  ]);
  const files = new Map();
  for (const path of paths) {
    const file = join(source, path);
    const info = await lstat(file);
    assert(info.isFile() && info.nlink === 1 && info.size <= 4 * 1024 * 1024);
    files.set(path, await readFile(file));
  }
  const pkg = JSON.parse(files.get("package.json"));
  assert.equal(pkg.version, version);
  const next = version.split("-rc.")[0] + "-rc." + (candidate + 1);
  return [version, next].map((label) => {
    const contents = new Map(files);
    const metadata = encode({
      validationOnly: true,
      provenance: "disposable-https-controls",
      version: label,
      tag: "v" + label,
      commit,
      sourceDigest: digest,
    });
    contents.set(manifest, metadata);
    // Derive the expected candidate slot from the signed inventory, never
    // from the output of stage(). All script entries must remain identical.
    const expected = globalThis.structuredClone(signed);
    if (label !== version) {
      const bytes = encode({ ...pkg, version: label });
      contents.set("package.json", bytes);
      expected.version = label;
      expected.files["package.json"] = {
        sha256: sha256(bytes),
        bytes: bytes.length,
      };
    }
    contents.set(envelope, encode(expected));
    return {
      id: "v" + label + "-" + commit.slice(0, 12),
      version: label,
      commit,
      contents,
      slot: sha256(encode(expected)),
    };
  });
}

async function checkFiles(root, expected) {
  assert.equal(await realpath(root), root);
  const pending = new Set(expected.keys());
  for (const name of expected.keys())
    for (let parent = dirname(name); parent !== "."; parent = dirname(parent))
      pending.add(parent);
  for (const name of await readdir(root, { recursive: true })) {
    const path = join(root, name);
    const info = await lstat(path);
    assert(
      info.uid === process.getuid() &&
        !(info.mode & 0o022) &&
        pending.delete(name),
    );
    if (!expected.has(name)) {
      assert(info.isDirectory());
      continue;
    }
    assert(info.isFile() && info.nlink === 1);
    const bytes = expected.get(name);
    assert(info.size === bytes.length && (await readFile(path)).equals(bytes));
  }
  assert.equal(pending.size, 0);
}

function layout(root) {
  return {
    releasesRoot: join(root, "releases"),
    currentLink: join(root, "current"),
    statePath: join(root, "update-staging/release-retention.json"),
  };
}

// Only inspect the exact bytes matched by checkFiles after slots.verify.
// JSON.parse alone would hide duplicate keys. Reconstruct the two entries
// in packageUpdaterTools order and require the complete wire format.
export function verifyPackedTools(bytes, descriptor, sources) {
  assert(
    descriptor &&
      bytes?.length === descriptor.bytes &&
      sha256(bytes) === descriptor.sha256,
    "Unverified host tool bundle",
  );
  const prefix = "export default ";
  const suffix = ";\n";
  const invalid = "Invalid packed host tools";
  let embedded;
  try {
    embedded = JSON.parse(
      bytes.toString("utf8").slice(prefix.length, -suffix.length),
    );
  } catch {
    throw new Error(invalid);
  }
  const tools = {};
  for (const name of toolNames) {
    const source = sources.get("deploy/scripts/" + name);
    const value = embedded?.[name];
    assert(
      source?.length &&
        typeof value === "string" &&
        sha256(value) === sha256(source) &&
        source.equals(Buffer.from(value)),
      invalid,
    );
    tools[name] = value;
  }
  assert(
    bytes.equals(Buffer.from(prefix + JSON.stringify(tools) + suffix)),
    invalid,
  );
}

/** @returns {Promise<{id:string,tree:string,slot:string}>} */
async function verifyBuild(root, pin, slots) {
  const directory = join(root, "releases", pin.id);
  await checkFiles(directory, pin.contents);
  const installed = await slots.verify(pin.slot);
  const inventory = new Map([["envelope.json", pin.contents.get(envelope)]]);
  for (const name of Object.keys(installed.envelope.files))
    inventory.set(name, pin.contents.get(name));
  await checkFiles(installed.root, inventory);
  assert.equal(installed.envelope.commit, pin.commit);
  verifyPackedTools(
    inventory.get(bundle),
    installed.envelope.files[bundle],
    pin.contents,
  );
  return { id: pin.id, tree: await buildTreeDigest(directory), slot: pin.slot };
}

/** @param {Awaited<ReturnType<typeof controlPins>>} pins */
export async function verifyControls(root, pins) {
  assert.equal(pins.length, 2);
  const [previous, selected] = pins;
  assert(previous && selected);
  const { currentLink, statePath } = layout(root);
  const state = await lstat(statePath);
  assert(
    state.isFile() &&
      state.nlink === 1 &&
      state.uid === process.getuid() &&
      state.gid === process.getgid() &&
      (state.mode & 0o7777) === 0o600 &&
      state.size <= 65536,
  );
  const ledger = validateLedger(await json(statePath));
  assert.deepEqual(
    ledger.successful.map((entry) => entry.id),
    [selected.id, previous.id],
  );
  assert.equal(ledger.previous, previous.id);
  assert.equal(ledger.deleting.length, 0);
  assert.equal(await readlink(currentLink), "releases/" + selected.id);
  const slots = new UpdaterSlots(join(root, "updater"));
  assert.deepEqual(await slots.state(), {
    schemaVersion: 1,
    current: previous.slot,
    previous: null,
    candidate: selected.slot,
    pending: null,
  });
  const retained = await verifyBuild(root, previous, slots);
  const application = await verifyBuild(root, selected, slots);
  assert(
    retained.tree !== application.tree && retained.slot !== application.slot,
  );
  return { retained, application };
}

export async function provisionControls(root, pins, installed, source) {
  const layoutPaths = layout(root);
  const { releasesRoot, currentLink } = layoutPaths;
  await mkdir(releasesRoot, { mode: 0o755 });
  await mkdir(dirname(layoutPaths.statePath), { mode: 0o700 });
  const slots = new UpdaterSlots(join(root, "updater"));
  await mkdir(slots.root);
  for (const pin of pins) {
    const first = pin === pins[0];
    const directory = join(releasesRoot, pin.id);
    await mkdir(directory, { mode: 0o755 });
    for (const [name, expected] of pin.contents) {
      if (name === envelope) continue;
      if (!first && name === bundle) continue;
      let bytes = expected;
      if (name !== manifest && (first || name !== "package.json")) {
        bytes = await readFile(join(first ? installed : source, name));
        assert(bytes.equals(expected));
      }
      if (!first && name === "deploy/updater-files.json")
        bytes = await readFile(
          new URL("../../updater-files.json", import.meta.url),
        );
      const path = join(directory, name);
      await mkdir(dirname(path), { recursive: true, mode: 0o755 });
      await writeFile(path, bytes, { flag: "wx", mode: 0o644 });
    }
    if (!first) await packageUpdaterTools(directory);
    const built = await updaterEnvelope(directory, pin);
    assert(encode(built).equals(pin.contents.get(envelope)));
    await writeFile(join(directory, envelope), encode(built), {
      flag: "wx",
      mode: 0o644,
    });
    assert.equal(await slots.stage(directory, built), pin.slot);
    await verifyBuild(root, pin, slots);
    await slots.nominate(pin.slot);
    await symlink("releases/" + pin.id, currentLink + ".next");
    await rename(currentLink + ".next", currentLink);
    if (first) await captureReleaseRetention(layoutPaths);
    else {
      const { removed } = await collectReleases({
        ...layoutPaths,
        releaseId: pin.id,
      });
      assert.equal(removed, 0);
    }
  }
  return verifyControls(root, pins);
}
