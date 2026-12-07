import { lstat, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readHostFile, readUpdaterSettings } from "./updater-host-settings.mjs";

const proxyNames = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
];
const caName = "NODE_EXTRA_CA_CERTS";
const unitPattern = /^lr-build-[a-f0-9]{22}$/;

export async function writeBuildCredentials(
  directory,
  managed,
  { readSettings = readUpdaterSettings, readCertificate = readHostFile } = {},
) {
  const configured = await readSettings([...proxyNames, caName], managed);
  const proxy = {};
  for (const name of proxyNames) {
    const value = configured[name];
    if (!value) continue;
    let valid =
      value.length <= 4096 &&
      !/\s/.test(value) &&
      [...value].every((character) => {
        const code = character.charCodeAt(0);
        return code > 0x20 && code !== 0x7f;
      });
    if (!name.toLowerCase().startsWith("no_")) {
      const url = globalThis.URL.parse(value);
      valid &&= Boolean(
        url?.hostname &&
        ["http:", "https:"].includes(url.protocol) &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash,
      );
    }
    if (!valid) throw new Error(`Invalid release build setting: ${name}`);
    proxy[name] = value;
  }
  const credentials = [];
  async function add(name, bytes) {
    const path = join(directory, name);
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    credentials.push(`--property=LoadCredential=${name}:${path}`);
  }
  if (Object.keys(proxy).length)
    await add("build-proxy.json", JSON.stringify(proxy));
  if (configured[caName]) {
    const certificate = await readCertificate(configured[caName]).catch(
      (cause) => {
        throw new Error("Invalid release build setting: NODE_EXTRA_CA_CERTS", {
          cause,
        });
      },
    );
    await add("build-extra-ca.pem", certificate);
  }
  return credentials;
}

// The caller holds the release build lock for collection and output import.
export async function collectBuildWorkspaces({
  stateRoot = "/var/lib",
  uid = 0,
  run,
  units,
}) {
  const privateRoot = join(stateRoot, "private");
  const root = await inspect(privateRoot);
  if (!root) return;
  if (!root.isDirectory() || root.uid !== uid || root.mode & 0o022)
    throw new Error("Invalid private release build state directory");

  for (const unit of units ?? (await readdir(privateRoot))) {
    if (!unitPattern.test(unit)) continue;
    const privateState = join(privateRoot, unit);
    const state = await inspect(privateState);
    if (!state?.isDirectory() || state.dev !== root.dev) continue;
    const service = `${unit}.service`;
    const stopped = await buildUnitStopped(run, service).catch(() => false);
    if (!stopped) continue;
    const publicState = join(stateRoot, unit);
    const link = await inspect(publicState);
    if (link) {
      if (
        !link.isSymbolicLink() ||
        link.uid !== uid ||
        resolve(stateRoot, await readlink(publicState)) !== privateState
      )
        continue;
      await rm(publicState);
    }
    await rm(privateState, { recursive: true, force: true });
  }
}

async function buildUnitStopped(run, service) {
  const jobs = await run("list-jobs", "--no-legend", "--no-pager", service);
  if (jobs.trim()) return false;
  const units = await run(
    "list-units",
    "--all",
    "--no-legend",
    "--no-pager",
    "--plain",
    service,
  );
  if (!units.trim()) return true; // A collected transient unit is no longer loaded.
  const [name, , active] = units.trim().split(/\s+/);
  return name === service && ["inactive", "failed"].includes(active);
}

async function inspect(path) {
  return lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}
