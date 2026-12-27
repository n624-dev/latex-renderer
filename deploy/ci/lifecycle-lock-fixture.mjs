import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { setInterval } from "node:timers";
import { acquireInheritedMutationLockForPath } from "../scripts/inherited-mutation-lock.mjs";

// Fixed executable source; fixture paths are argv data, never JavaScript.
const [mode, lockPath, ready] = process.argv.slice(2);
if (mode === "child" && process.argv.length === 3) {
  setInterval(() => {}, 1000);
  process.send("ready");
} else if (mode === "hold" && process.argv.length === 5) {
  const lock = await acquireInheritedMutationLockForPath(lockPath);
  const child = spawn(process.execPath, [process.argv[1], "child"], {
    stdio: ["ignore", "ignore", "ignore", lock.fd, "ipc"],
  });
  try {
    const [message] = await Promise.race([
      once(child, "message"),
      once(child, "exit"),
    ]);
    if (message !== "ready") throw new Error("Lock holder did not start");
    await writeFile(ready, "ready");
    process.send?.("ready");
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  setInterval(() => {}, 1000);
} else throw new Error("Invalid lifecycle lock fixture arguments");
