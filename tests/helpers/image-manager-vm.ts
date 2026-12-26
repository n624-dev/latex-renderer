import { readFileSync } from "node:fs";

export const imageManagerSource = readFileSync(
  "deploy/scripts/image-manager.mjs",
  "utf8",
);

// These fixtures use the default worker builder. Keep the actual proof check
// in the VM so a manager-built Runtime cannot silently skip verification.
const verifyWorkerCopy = /async function verifyWorkerCopy\([\s\S]*?\n\}/.exec(
  imageManagerSource,
)?.[0];
if (!verifyWorkerCopy)
  throw new Error("Missing Manager declaration verifyWorkerCopy");
export const workerBuildDeclarations = `const managerBuild = false;\n${verifyWorkerCopy}`;
