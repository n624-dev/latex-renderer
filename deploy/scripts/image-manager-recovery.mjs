import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { RENDERER_RUNTIME_FILES } from "./runtime-image-identity.mjs";

export function deploymentScript(name) {
  return fileURLToPath(new URL(`./${name}`, import.meta.url));
}

export function shellArgs(args) {
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  return guarded ? guarded.shellArgs(args) : args;
}

// Only copy checked bytes into the private Docker context. The base profile
// is generated separately by generate-texlive-profile.sh.
export async function stageRenderer(root, target, base) {
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  const renderer = join(root, "renderer");
  if (!guarded) return cp(renderer, target, { recursive: true });
  const files = base
    ? [
        "Dockerfile.base",
        "install-debian-packages.sh",
        "TeXLivePrefetch.pm",
        "TeXLiveDatabaseBatch.pm",
      ]
    : RENDERER_RUNTIME_FILES;
  await mkdir(target);
  for (const file of files)
    await writeFile(join(target, file), guarded.source(join(renderer, file)), {
      flag: "wx",
    });
}
