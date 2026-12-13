import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { parseEnv } from "node:util";
import { RENDERER_RUNTIME_FILES } from "./runtime-image-identity.mjs";

// The restore shell must not give Node an environment file at startup.
// Read only application settings here, after the recovery preload. Explicit
// service settings (particularly the selected runtime mode) take precedence.
export async function loadRestoreSettings() {
  const path = process.env.RENDERER_ENV_FILE ?? "/etc/latex-renderer/renderer.env";
  const settings = parseEnv(await readFile(path, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  }));
  for (const key of [
    "RENDERER_RUNTIME_MODE", "HTTP_IDLE_ENABLED", "WORKER_IDLE_ENABLED",
    "MANAGER_IDLE_TIMEOUT_SECONDS", "ALLOW_ROOTFUL_DOCKER", "DATABASE_PATH",
    "IMAGE_CLEANUP_INTERVAL_HOURS", "IMAGE_CLEANUP_RETENTION_HOURS", "IMAGE_BUILD_CACHE_MAX_GIB",
    "IMAGE_MANAGER_FETCH_TIMEOUT_MS", "IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS",
    "IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS", "IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES",
    "TEXLIVE_IMAGE_REPOSITORY", "TEXLIVE_ARCHIVE_ROOT", "TEXLIVE_SNAPSHOT_LOOKBACK_DAYS",
    "TEXLIVE_CURL_CONNECT_TIMEOUT_SECONDS", "TEXLIVE_CURL_MAX_TIME_SECONDS",
    "TEXLIVE_PROFILE_CURL_MAX_TIME_SECONDS", "RUNTIME_FORMAT_JOBS",
  ]) {
    if (Object.hasOwn(settings, key)) process.env[key] ??= settings[key];
  }
}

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
    ? ["Dockerfile.base", "install-debian-packages.sh", "TeXLivePrefetch.pm", "TeXLiveDatabaseBatch.pm"]
    : RENDERER_RUNTIME_FILES;
  await mkdir(target);
  for (const file of files)
    await writeFile(join(target, file), guarded.source(join(renderer, file)), { flag: "wx" });
}
