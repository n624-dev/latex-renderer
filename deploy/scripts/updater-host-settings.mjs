import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { parseEnv } from "node:util";

export async function readHostFile(path, privateFile = false) {
  if (typeof path !== "string" || !isAbsolute(path))
    throw new Error("Expected an absolute host file path");
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.mode & (privateFile ? 0o077 : 0o022) ||
      info.size > 256 * 1024
    )
      throw new Error("Expected a sealed root-owned host file");
    return file.readFile();
  } finally {
    await file.close();
  }
}

export async function readUpdaterSettings(names, serviceConfigured) {
  const settings = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  );
  const serviceProperty = (name) =>
    JSON.parse(
      execFileSync(
        "/usr/bin/busctl",
        [
          "--system",
          "--json=short",
          "get-property",
          "org.freedesktop.systemd1",
          "/org/freedesktop/systemd1/unit/latex_2drenderer_2dupdate_2dmanager_2eservice",
          "org.freedesktop.systemd1.Service",
          name,
        ],
        {
          encoding: "utf8",
          timeout: 10_000,
          maxBuffer: 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
    ).data;
  const files = serviceConfigured
    ? serviceProperty("EnvironmentFiles")
    : [
        ["/etc/latex-renderer/update-manager.env", true],
        ["/etc/latex-renderer/renderer.env", true],
      ];
  if (serviceConfigured) {
    for (const entry of serviceProperty("Environment")) {
      const delimiter = entry.indexOf("=");
      const name = entry.slice(0, delimiter);
      if (names.includes(name)) settings[name] = entry.slice(delimiter + 1);
    }
  }
  for (const [path, optional] of files) {
    try {
      const values = parseEnv((await readHostFile(path)).toString("utf8"));
      for (const name of names)
        if (Object.hasOwn(values, name)) settings[name] = values[name];
    } catch (error) {
      if (!optional || error.code !== "ENOENT") throw error;
    }
  }
  if (serviceConfigured) {
    for (const entry of serviceProperty("UnsetEnvironment"))
      for (const name of names)
        if (entry === name || entry === `${name}=${settings[name]}`)
          delete settings[name];
  }
  return settings;
}
