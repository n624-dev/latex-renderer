import { readFileSync } from "node:fs";
import { observeInstallation } from "./ingress-status-host.mjs";

try {
  const report = await observeInstallation(JSON.parse(readFileSync(0, "utf8")));
  if (!report || Buffer.byteLength(report) > 512) process.exitCode = 1;
  else process.stdout.write(report);
} catch {
  process.exitCode = 1;
}
