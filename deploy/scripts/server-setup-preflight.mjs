import { dirname } from "node:path";
import { lstat, realpath, readFile, statfs } from "node:fs/promises";
export async function optional(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
export async function controlled(file) {
  const path = await realpath(file);
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
    throw new Error(`Untrusted system file: ${file}`);
  for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) {
    const info = await lstat(parent);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw new Error(`Untrusted system directory: ${parent}`);
  }
  return path;
}
export async function inspectFreshHost({
  optional: exists = optional,
  controlled: verify = controlled,
  print,
  report,
  read = readFile,
  space = statfs,
  arch = process.arch,
} = {}) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  const show = (label, ok) => print?.(label + " · " + (ok ? "✓" : "×"));

  const os = await read("/etc/os-release", "utf8");
  const id = /^ID="?([a-z]+)"?$/m.exec(os)?.[1];
  const version = /^VERSION_ID="?([0-9.]+)"?$/m.exec(os)?.[1];
  const unsupported =
    !(id === "debian" && ["12", "13"].includes(version)) &&
    !(id === "ubuntu" && ["24.04", "26.04"].includes(version));
  show("Debian 12/13 · Ubuntu 24.04/26.04", !unsupported);
  if (unsupported)
    throw new Error(
      "Server setup supports Debian 12/13 and Ubuntu 24.04/26.04",
    );
  const supportedArch = ["x64", "arm64"].includes(arch);
  const systemd = supportedArch && Boolean(await exists("/run/systemd/system"));
  show("amd64 / arm64", supportedArch);
  show("systemd", systemd);
  if (!supportedArch || !systemd)
    throw new Error("Server setup requires systemd on amd64 or arm64");
  if (report)
    Object.assign(report, {
      os: id + " " + version + " (" + arch + ")",
      systemd: true,
    });
  let insufficient;
  for (const path of ["/opt", "/var/lib"]) {
    const { bsize, bavail } = await space(path, { bigint: true });
    const bytes = bsize * bavail;
    if (report) report[path] = Number(bytes);
    const enough = bytes >= 5n * 1024n ** 3n;
    show(
      `${path} · ${Number((bytes * 100n) / 1024n ** 3n) / 100} GiB / 5 GiB`,
      enough,
    );
    if (!enough) {
      insufficient ??= path;
      if (!print) break;
    }
  }
  if (insufficient)
    throw new Error(
      `Server setup requires at least 5 GiB free on ${insufficient}`,
    );
  const missing = [];
  for (const [name, paths] of [
    [
      "Docker Engine with rootless extras",
      ["/usr/bin/docker", "/usr/bin/dockerd-rootless-setuptool.sh"],
    ],
    ["Nginx", ["/usr/sbin/nginx"]],
  ]) {
    for (const path of paths) {
      if (!(await exists(path))) {
        missing.push(name);
        break;
      }
      await verify(path);
    }
    show(name, !missing.includes(name));
  }
  if (report) {
    report.Docker = !missing.some((name) => name.startsWith("Docker"));
    report.Nginx = !missing.includes("Nginx");
  }
  return missing;
}

export function freshPreflight(report) {
  return inspectFreshHost({ report });
}
