import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import * as imagePolicy from "../deploy/scripts/image-update-policy.mjs";
import {
  assembleBuildArtifacts,
  assertSealedControlTree,
  assertTrustedBuild,
  recordTrustedBuild,
  requiredProductionBuildOutputs,
} from "../deploy/scripts/release-assembly.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../deploy/scripts/release-build-digest.mjs";

const helper = readFileSync("deploy/scripts/update-manager-helper.mjs", "utf8");
const buildFunction = helper
  .slice(
    helper.indexOf("export async function buildBootstrapRelease"),
    helper.indexOf("async function sealControlTree"),
  )
  .replace(/^export /, "");

it.each([
  ["", "weekly", "true"],
  [
    '\nIMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE="monthly"',
    "monthly",
    "true",
  ],
  [
    "\nIMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED=false",
    "weekly",
    "false",
  ],
  [
    "\nIMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE=manual\nIMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED=false",
    "manual",
    "false",
  ],
])(
  "initializes the published-host environment before deployment (%j)",
  async (overrides, normal, security) => {
    const template = readFileSync(".env.example", "utf8").trimEnd();
    const before = template + overrides;
    let contents = before;
    let writes = 0;
    const entry = helper
      .slice(
        helper.indexOf("async function initializePublishedHostImagePolicy("),
        helper.indexOf("async function installedRelease("),
      )
      .replace("export async function", "async function");
    const deployed = runInNewContext(
      `${entry}; deploySealedAssembly("assembly", "stage", {version: "1.2.3"}, {commit: "a".repeat(40)}, true)`,
      {
        ...imagePolicy,
        parseEnv,
        join,
        privilegedStagingRoot: "/staging",
        assertSealedControlTree: () => {},
        assertTrustedBuild: (_assembly: string, releaseId: string) => {
          expect(releaseId).toBe("v1.2.3-aaaaaaaaaaaa");
        },
        acquireMutationLockForPath: () => ({ release: () => {} }),
        prepareDeploymentTrees: () => ({}),
        applicationDatabaseIdentity: () => ({ uid: 101, gid: 102 }),
        prepareInitialDeploymentDatabase: () => {},
        ServerInstallStore: class {
          read(slot: { path: string; gid: number; mode: number }) {
            expect(slot).toMatchObject({
              path: "/etc/latex-renderer/renderer.env",
              gid: 102,
              mode: 0o640,
            });
            return contents;
          }
          write(_slot: unknown, next: string) {
            writes++;
            contents = next;
          }
        },
        deployFromAssembly: () => {
          expect(contents.startsWith(before)).toBe(true);
          expect(
            imagePolicy.installedImageUpdatePolicy(parseEnv(contents)),
          ).toEqual({
            normalAutoUpdateMode: normal,
            securityAutoUpdateEnabled: security === "true",
          });
          expect(parseEnv(contents)).toMatchObject(parseEnv(before));
          expect(writes).toBe(normal === "manual" ? 0 : 1);
        },
      },
    ) as Promise<string>;
    await expect(deployed).resolves.toBe("v1.2.3-aaaaaaaaaaaa");
  },
);

function build(root: string, requiresSigner = false) {
  const service = join(root, "service");
  let lockHeld = false;
  const invoke = runInNewContext(`${buildFunction}; buildBootstrapRelease`, {
    ...fs,
    join: (base: string, ...rest: string[]) =>
      base === "/var/lib/private" || base === "/var/lib"
        ? join(service, base === "/var/lib/private" ? "private" : "public")
        : join(base, ...rest),
    helperRoot: process.cwd(),
    process: { env: {} },
    runCapture: (command: string, args: string[]) => {
      expect(command).toBe("/usr/bin/python3");
      expect(args).toEqual(["-I", "-B", "-S", "/usr/local/libexec/privileged-runtime.py", "deployment-tools"]);
      return Promise.resolve("/host/bin/node:/host/corepack/dist/entry.cjs");
    },
    privilegedStagingRoot: join(root, "stage"),
    acquireInheritedMutationLockForPath: () => {
      lockHeld = true;
      return { fd: 3, release: () => { lockHeld = false; } };
    },
    collectBuildWorkspaces: () => expect(lockHeld).toBe(true),
    writeBuildCredentials: () => [],
    randomUUID: () => "12345678-1234-5678-1234-123456789000",
    assertDeploymentIdentity: () => {},
    configuredMcpbSigner: (required: boolean) => {
      if (required) throw new Error("Configured MCPB signer is unavailable");
      return null;
    },
    validReleaseVersion: (version: string) => version,
    buildFileDigest,
    buildTreeDigest,
    assembleBuildArtifacts,
    runLogged: async (command: string, args: string[]) => {
      if (command === "/usr/bin/systemd-run") {
        expect(args).toContain("--wait");
        expect(args).toContain("--setenv=LATEX_RENDERER_COREPACK=/host/corepack/dist/entry.cjs");
        expect(args.at(-5)).toBe("/host/bin/node");
        expect(args).toContain("--property=DynamicUser=yes");
        expect(args).toContain("--property=StateDirectoryMode=0700");
        // Only the unit's own private state directory may run package binaries.
        expect(args.filter((arg) => arg.startsWith("--property=ExecPaths="))).toEqual([
          `--property=ExecPaths=${join(service, "private")}`,
        ]);
        expect(args.at(-1)).toBe(
          await buildFileDigest(join(root, "source.tar.gz")),
        );
      } else execFileSync(command, args);
    },
    sealControlTree: (path: string) => {
      execFileSync("chmod", ["-R", "u=rwX,g=rX,o=", path]);
      return assertSealedControlTree(path, process.getuid?.());
    },
    recordTrustedBuild,
  }) as (
    stage: string,
    verified: string,
    manager: string,
    identity: object,
    lock: undefined,
    options: object,
  ) => Promise<string>;
  return invoke(
    join(root, "stage"),
    join(root, "verified"),
    "pnpm@11.24.0",
    {},
    undefined,
    {
      artifact: join(root, "source.tar.gz"),
      requiresMcpbSigner: requiresSigner,
    },
  );
}

it.each([false, true])(
  "assembles verified control files independently of the service digest (asset symlink %s)",
  async (withAssetLink) => {
    const root = await fs.mkdtemp(join(tmpdir(), "bootstrap-assembly-"));
    const source = join(root, "verified");
    const state = join(root, "service", "private");
    const output = join(state, "build");
    const manifest = ".latex-renderer-release.json";
    const control = "deploy/scripts/prepare-host.sh";
    const bundledAsset = "client-dist/bundled.json";
    const commit = "a".repeat(40);
    const write = async (base: string, path: string, bytes: string) => {
      await fs.mkdir(dirname(join(base, path)), { recursive: true });
      await fs.writeFile(join(base, path), bytes);
    };
    try {
      await fs.mkdir(join(root, "stage"));
      await fs.writeFile(join(root, "source.tar.gz"), "fixture archive");
      await write(source, control, "verified control\n");
      await write(source, bundledAsset, "verified asset\n");
      await write(
        source,
        manifest,
        JSON.stringify({
          version: "9.1.0",
          tag: "v9.1.0",
          commit,
          packageManager: "pnpm@11.24.0",
        }),
      );
      await fs.cp(source, output, { recursive: true });
      await write(output, control, "different control\n");
      await write(output, bundledAsset, "different asset\n");
      for (const path of requiredProductionBuildOutputs)
        await write(output, path, "compiled output\n");
      if (withAssetLink)
        await fs.symlink(
          "../" + control,
          join(output, "client-dist/mcpb.json"),
        );
      await fs.cp(output, join(state, "assembly"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      const outputTreeSha256 = await buildTreeDigest(output);
      await write(
        state,
        "build-result.json",
        JSON.stringify({
          archiveSha256: await buildFileDigest(join(root, "source.tar.gz")),
          outputTreeSha256,
        }),
      );

      const result = build(root);
      if (withAssetLink) {
        await expect(result).rejects.toThrow(
          "Unexpected symlink outside runtime dependencies",
        );
      } else {
        const assembly = await result;
        expect(await fs.readFile(join(assembly, control), "utf8")).toBe(
          "verified control\n",
        );
        expect(await fs.readFile(join(assembly, bundledAsset), "utf8")).toBe(
          "verified asset\n",
        );
        expect(
          await fs.readFile(
            join(assembly, "client-dist/manifest.json"),
            "utf8",
          ),
        ).toBe("compiled output\n");
        const proof = await assertTrustedBuild(
          assembly,
          `v9.1.0-${commit.slice(0, 12)}`,
        );
        expect(proof.buildOutputTreeSha256).toBe(
          await buildTreeDigest(assembly),
        );
        expect(proof.buildOutputTreeSha256).not.toBe(outputTreeSha256);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it("stops before building when the configured signer is unavailable", async () => {
  await expect(build("/unused", true)).rejects.toThrow(
    "Configured MCPB signer is unavailable",
  );
});

it.each([
  ["standalone", "client-dist/manifest.json", "client-dist/mcpb.json"],
  ["cloudflare", "client-dist/manifest.json", "client-dist/mcpb.json"],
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
        source_root: "/sealed build",
        published_root: "/verified publication",
      },
      encoding: "utf8",
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    `${mode === "standalone" ? "/verified publication" : "/sealed build"}/${client}`,
    `${mode === "standalone" ? "/verified publication" : "/sealed build"}/${mcpb}`,
  ]);
  expect(driver).toContain('"$mcpb_base" "$local_mcpb_manifest_path"');
  expect(driver).toContain(
    '"$mcpb_verify_root/latex-renderer-local.mcpb" \\\n  "$mcpb_verify_root/mcpb.json"',
  );
});
