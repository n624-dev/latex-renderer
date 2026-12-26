import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";

// Preload for scripts that check the host load. They read an idle host, or the
// files in HOST_READINGS_DIRECTORY, instead of the load of the test machine.
const directory = process.env.HOST_READINGS_DIRECTORY;
const idle = "some avg10=0.00\nfull avg10=0.00 avg60=0.00\n";
const files = new Map([
  [
    "/proc/meminfo",
    [
      "meminfo",
      "MemTotal: 16777216 kB\nMemAvailable: 8388608 kB\nSwapTotal: 0 kB\n",
    ],
  ],
  ["/proc/pressure/memory", ["memory", idle]],
  ["/proc/pressure/io", ["io", idle]],
]);
const stamp = "/var/lib/systemd/timers/stamp-latex-renderer-backup.timer";
const missing = (path) =>
  Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });

const { readFileSync, statSync } = fs;
fs.readFileSync = (path, ...options) => {
  if (path === "/sys/fs/cgroup/cgroup.controllers") throw missing(path);
  if (!files.has(path)) return readFileSync(path, ...options);
  const [name, text] = files.get(path);
  try {
    return readFileSync(join(directory, name), "utf8");
  } catch {
    return text;
  }
};
fs.statSync = (path, ...options) => {
  if (path !== stamp) return statSync(path, ...options);
  if (!directory) throw missing(path);
  return statSync(join(directory, "timer-stamp"), ...options);
};
syncBuiltinESMExports();
