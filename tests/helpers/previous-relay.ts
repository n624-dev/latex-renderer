import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { onTestFinished } from "vitest";

export const hasPreviousRelay =
  spawnSync("git", ["cat-file", "-e", "v1.7.8^{commit}"], {
    stdio: "ignore",
  }).status === 0;

// Use the released challenge, proof, validation and RPC code with the installed dependencies.
export async function previousRelay<T>(app: string, entry: string): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "previous-relay-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const files = execFileSync("git", [
    "archive",
    "v1.7.8",
    `apps/${app}/src`,
    "packages/contracts/src",
    "packages/shared/src/relay-rpc.ts",
  ]);
  execFileSync("tar", ["-x", "-C", root], { input: files });
  const appRoot = join(root, "apps", app);
  await symlink(
    resolve("packages/contracts/node_modules"),
    join(root, "node_modules"),
    "junction",
  );
  await symlink(
    resolve("apps", app, "node_modules"),
    join(appRoot, "node_modules"),
    "junction",
  );
  const outfile = join(appRoot, "relay.cjs");
  await build({
    absWorkingDir: root,
    tsconfig: resolve("tsconfig.json"),
    entryPoints: [`apps/${app}/src/${entry}.ts`],
    outfile,
    bundle: true,
    platform: "node",
    packages: "external",
    alias: {
      "@latex-renderer/contracts": "./packages/contracts/src",
      "@latex-renderer/shared/relay-rpc": "./packages/shared/src/relay-rpc.ts",
    },
  });
  return createRequire(import.meta.url)(outfile) as T;
}
