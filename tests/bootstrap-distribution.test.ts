import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { updateBuildEnvironment } from "../deploy/scripts/update-build-environment.mjs";
import * as imagePolicy from "../deploy/scripts/image-update-policy.mjs";

const helper = readFileSync("deploy/scripts/update-manager-helper.mjs", "utf8");
const buildFunction = helper
  .slice(
    helper.indexOf("export async function buildBootstrapRelease"),
    helper.indexOf("async function sealControlTree"),
  )
  .replace(/^export /, "");

it.each([
  ["", "weekly", "true"],
  ['\nIMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE="monthly"', "monthly", "true"],
  ["\nIMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED=false", "weekly", "false"],
  ["\nIMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE=manual\nIMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED=false", "manual", "false"],
])("initializes the published-host environment before deployment (%j)", async (
  overrides, normal, security,
) => {
  const template = readFileSync(".env.example", "utf8").trimEnd();
  const before = template + overrides;
  let contents = before;
  let writes = 0;
  const entry = helper.slice(
    helper.indexOf("async function initializePublishedHostImagePolicy("),
    helper.indexOf("async function installedRelease("),
  ).replace("export async function", "async function");
  const deployed = runInNewContext(
    `${entry}; deploySealedAssembly("assembly", "stage", {version: "1.2.3"}, {commit: "a".repeat(40)}, true)`,
    {
      ...imagePolicy,
      parseEnv,
      join,
      privilegedStagingRoot: "/staging",
      assertSealedControlTree: () => {},
      acquireMutationLockForPath: () => ({ release: () => {} }),
      prepareDeploymentTrees: () => ({}),
      applicationDatabaseIdentity: () => ({ uid: 101, gid: 102 }),
      prepareInitialDeploymentDatabase: () => {},
      ServerInstallStore: class {
        read(slot: { path: string; gid: number; mode: number }) {
          expect(slot).toMatchObject({ path: "/etc/latex-renderer/renderer.env", gid: 102, mode: 0o640 });
          return contents;
        }
        write(_slot: unknown, next: string) {
          writes++;
          contents = next;
        }
      },
      deployFromAssembly: () => {
        expect(contents.startsWith(before)).toBe(true);
        expect(imagePolicy.installedImageUpdatePolicy(parseEnv(contents))).toEqual({
          normalAutoUpdateMode: normal,
          securityAutoUpdateEnabled: security === "true",
        });
        expect(parseEnv(contents)).toMatchObject(parseEnv(before));
        expect(writes).toBe(normal === "manual" ? 0 : 1);
      },
    },
  ) as Promise<string>;
  await expect(deployed).resolves.toBe("v1.2.3-aaaaaaaaaaaa");
});

async function build(failStatic = false) {
  const calls: string[] = [];
  // Execute the real orchestration without running privileged commands.
  const result = runInNewContext(
    `${buildFunction}; buildBootstrapRelease(
    '/stage', '/verified', 'pnpm@11.24.0',
    {uid: '1001', gid: '1002', deployUser: 'builder'})`,
    {
      join,
      updateBuildEnvironment,
      mkdir: async () => {},
      chmod: async () => {},
      runCapture: () => Promise.resolve("11.24.0"),
      runLogged: (
        command: string,
        args: string[],
        options?: {
          uid: number;
          gid: number;
          cwd: string;
          env: NodeJS.ProcessEnv;
        },
      ) => {
        calls.push(`${command} ${args.join(" ")}`);
        if (args.includes("install"))
          expect(options?.env).toMatchObject({
            PNPM_MAX_WORKERS: "1",
            PNPM_CONFIG_NETWORK_CONCURRENCY: "4",
            PNPM_CONFIG_CHILD_CONCURRENCY: "1",
            NODE_OPTIONS: "--max-old-space-size=256",
          });
        if (args.at(-1) === "build:production-services") {
          expect(options?.env.PNPM_CONFIG_WORKSPACE_CONCURRENCY).toBe("1");
          expect(options?.env.NODE_OPTIONS).toBeUndefined();
        }
        if (args.some((arg) => arg.endsWith("apps/public-web/build.mjs"))) {
          expect(command).toBe("/usr/local/bin/node");
          expect(options).toMatchObject({
            uid: 1001,
            gid: 1002,
            cwd: "/stage/bootstrap-build",
          });
          if (failStatic) throw new Error("static generation failed");
        }
      },
      assembleBuildArtifacts: () => {
        calls.push("assemble");
      },
      sealControlTree: () => {
        calls.push("seal");
      },
    },
  ) as Promise<string>;
  if (failStatic)
    await expect(result).rejects.toThrow("static generation failed");
  else expect(await result).toBe("/stage/assembly");
  return calls;
}

it("generates legacy distribution paths non-root after client build and before sealing", async () => {
  const calls = await build();
  const clients = calls.findIndex((call) => call.endsWith(" build:client"));
  const assets = calls.findIndex((call) =>
    call.endsWith("/apps/public-web/build.mjs"),
  );
  expect(clients).toBeGreaterThanOrEqual(0);
  expect(assets).toBeGreaterThan(clients);
  expect(calls.indexOf("assemble")).toBeGreaterThan(assets);
  expect(calls.at(-1)).toBe("seal");
  expect(calls.filter((call) => call.endsWith(" build:client"))).toHaveLength(
    1,
  );
  expect(calls.join("\n")).not.toMatch(/wrangler|build:assets/);
});

it("does not assemble or seal incomplete legacy distribution assets", async () => {
  const calls = await build(true);
  expect(calls).not.toContain("assemble");
  expect(calls).not.toContain("seal");
});

it.each([
  ["standalone", "client-dist/manifest.json", "client-dist/mcpb.json"],
  [
    "cloudflare",
    "apps/public-web/dist/downloads/client/manifest.json",
    "apps/public-web/dist/downloads/mcpb/mcpb.json",
  ],
])("selects both verification manifests for %s", (mode, client, mcpb) => {
  const driver = readFileSync(
    "deploy/scripts/deploy-production-release.sh",
    "utf8",
  );
  const selection = driver.slice(
    driver.indexOf(
      'if [ "$deployment_mode" = standalone ]; then',
      driver.indexOf('client_base="$public_origin/downloads/client"'),
    ),
    driver.indexOf('archive_path="$temporary_root/client-archive.zip"'),
  );
  const result = spawnSync(
    "bash",
    [
      "-eu",
      "-c",
      `${selection}\nprintf '%s\\n' "$local_manifest_path" "$local_mcpb_manifest_path"`,
    ],
    {
      env: {
        ...process.env,
        deployment_mode: mode,
        build_root: "/fresh build",
        published_root: "/verified publication",
      },
      encoding: "utf8",
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    `${mode === "standalone" ? "/verified publication" : "/fresh build"}/${client}`,
    `${mode === "standalone" ? "/verified publication" : "/fresh build"}/${mcpb}`,
  ]);
  expect(driver).toContain('"$mcpb_base" "$local_mcpb_manifest_path"');
  expect(driver).toContain(
    '"$mcpb_verify_root/latex-renderer-local.mcpb" \\\n  "$mcpb_verify_root/mcpb.json"',
  );
});
