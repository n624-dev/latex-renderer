import { pendingSetupScope } from "../deploy/scripts/n624-latex-server.mjs";
import {
  ServerInstallStore,
  type InstallationSlot,
} from "../deploy/scripts/server-install-store.mjs";
import { stageUpdaterSource } from "./fixtures/packaged-updater.js";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, symlink, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { isMainModule } from "../deploy/scripts/is-main-module.mjs";
import {
  parseEnvironmentFile,
  productionAuthenticationPlan,
} from "../packages/server-setup-core/src/index.mjs";
import { updaterEnvelope } from "../deploy/scripts/updater-slots.mjs";
import { PLATFORM_VERSION } from "../packages/shared/src/version.js";
import { rendererOutputModes } from "../packages/server-setup-core/src/output-mode.mjs";
import { tmpfsOutputWarning } from "../deploy/scripts/renderer-output-settings.mjs";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "deployment cli "));
  roots.push(root);
  const current = join(root, "current");
  await symlink(
    resolve("."),
    current,
    process.platform === "win32" ? "junction" : "dir",
  );
  return { root, current };
}
const invoke = (entry: string, args: string[] = [], flags: string[] = []) =>
  spawnSync(process.execPath, [...flags, entry, ...args], {
    encoding: "utf8",
    timeout: 10000,
  });

it.skipIf(process.platform !== "linux")(
  "describes the same output storage choices in setup and config help",
  async () => {
    const { root } = await fixture();
    const hook = join(root, "uid-fixture.mjs");
    await writeFile(hook, "process.geteuid=()=>0;\n");
    const entry = "deploy/scripts/n624-latex-server.mjs";
    const setup = invoke(entry, ["setup", "--help"]);
    const config = invoke(entry, ["config", "--help"], ["--import", hook]);
    expect(setup.status, setup.stderr).toBe(0);
    expect(config.status, config.stdout || config.stderr).toBe(0);
    const { outputModeHelp, outputModeWarning } = JSON.parse(config.stdout) as {
      outputModeHelp: string[];
      outputModeWarning: string;
    };
    const help = outputModeHelp.join("\n");
    expect(help).toContain(rendererOutputModes.join(", "));
    expect(help).toContain("runtime.outputMode");
    expect(help).toContain("server config status");
    expect(outputModeWarning).toBe(tmpfsOutputWarning);
    expect(setup.stdout).toContain(`${help}\n${outputModeWarning}`);
  },
);

it("recognizes directory aliases, relative paths and a leaf alias without recognizing imports", async () => {
  const f = await fixture(),
    physical = resolve("deploy/scripts/is-main-module.mjs"),
    alias = join(f.current, "deploy/scripts/is-main-module.mjs");
  const url = pathToFileURL(physical).href;
  expect(isMainModule(url, alias)).toBe(true);
  expect(isMainModule(url, "deploy/scripts/is-main-module.mjs")).toBe(true);
  expect(
    isMainModule(
      url,
      resolve("deploy/scripts/validate-production-profile.mjs"),
    ),
  ).toBe(false);
  expect(isMainModule(url, join(f.root, "missing"))).toBe(false);
  if (process.platform !== "win32") {
    const leaf = join(f.root, "leaf.mjs");
    await symlink(physical, leaf);
    expect(isMainModule(url, leaf)).toBe(true);
  }
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(join(f.current, "deploy/scripts/validate-production-profile.mjs")).href)});console.log('IMPORTED');`,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("IMPORTED\n");
});

it.each([{ flags: [] }, { flags: ["--preserve-symlinks-main"] }])(
  "executes the real plan-field CLI through current with Node flags %j",
  async ({ flags }) => {
    const f = await fixture(),
      hook = join(f.root, "uid-fixture.mjs");
    // Only the disposable child gets a mocked UID; this branch reads no host
    // files and receives only a synthetic, secret-free plan. No OS rights change.
    await writeFile(hook, "process.geteuid=()=>0;\n");
    for (const deployment of ["cloudflare", "standalone"]) {
      const plan = productionAuthenticationPlan(
        parseEnvironmentFile(
          `DEPLOYMENT_MODE=${deployment}\nAUTH_MODE=password\nPUBLIC_ORIGIN=https://fixture.example.test\nRENDERER_PUBLIC_URL=https://fixture.example.test\n`,
        ),
      );
      const result = invoke(
        join(f.current, "deploy/scripts/validate-production-profile.mjs"),
        ["--plan-field", "deploymentMode", JSON.stringify(plan)],
        ["--import", hook, ...flags],
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(deployment + "\n");
      const invalid = invoke(
        join(f.current, "deploy/scripts/validate-production-profile.mjs"),
        ["--plan-field", "deploymentMode", "{}"],
        ["--import", hook, ...flags],
      );
      expect(invalid.status).toBe(65);
      expect(invalid.stderr).toContain("Invalid production auth plan");
      expect(invalid.stdout).toBe("");
    }
  },
);

it.each([{ flags: [] }, { flags: ["--preserve-symlinks-main"] }])(
  "executes valid and invalid worker-version CLI through current %j",
  async ({ flags }) => {
    const f = await fixture(),
      input = join(f.root, "deployments.json"),
      entry = join(f.current, "deploy/scripts/read-active-worker-version.mjs");
    await writeFile(
      input,
      JSON.stringify([
        {
          created_on: "2026-10-08T00:00:00Z",
          versions: [{ percentage: 100, version_id: "fixture-version" }],
        },
      ]),
    );
    const result = invoke(entry, [input], flags);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("fixture-version");
    const invalid = invoke(entry, [], flags);
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain("usage:");
  },
);

it("cannot silently skip PDF/SVG reference validation through current", async () => {
  const f = await fixture(),
    log = join(f.root, "compile.log"),
    manifest = join(f.root, "manifest.json");
  const entry = join(f.current, "deploy/scripts/verify-renderer-compat.mjs");
  await writeFile(log, "invalid references\n");
  await writeFile(
    manifest,
    JSON.stringify({ schemaVersion: 2, objects: [{}, {}] }),
  );
  const result = invoke(entry, [log, manifest]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("did not resolve");
  await writeFile(
    log,
    "LR-COMPAT-REF-compile=UNRESOLVED\nLR-COMPAT-REF-compile=macro:->{1}{1}\nLR-COMPAT-REF-objects=UNRESOLVED\nLR-COMPAT-REF-objects=macro:->{1}{1}\n",
  );
  const valid = invoke(entry, [log, manifest]);
  expect(valid.status, valid.stderr).toBe(0);
});

it("includes the shared entrypoint dependency in the sealed Updater envelope", async () => {
  const source = await mkdtemp(join(tmpdir(), "deployment-entry-"));
  roots.push(source);
  await stageUpdaterSource(source);
  const envelope = await updaterEnvelope(source, {
    version: PLATFORM_VERSION,
    commit: "a".repeat(40),
  });
  const entry = envelope.files["deploy/scripts/is-main-module.mjs"];
  expect(envelope.version).toBe(PLATFORM_VERSION);
  if (!entry) throw new Error("Updater entrypoint dependency is missing");
  expect(entry.bytes).toBeGreaterThan(0);
  expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
  for (const path of [
    "deploy/scripts/update-manager-helper.mjs",
    "deploy/scripts/update-recovery-host.mjs",
    "deploy/scripts/release-assembly.mjs",
    "deploy/scripts/runtime-image-identity.mjs",
  ]) {
    expect(await readFile(join(source, path), "utf8")).toContain(
      'from "./is-main-module.mjs"',
    );
  }
});

it.skipIf(process.platform !== "linux")(
  "opens restore recovery before preparing the existing settings host",
  async () => {
    const { root } = await fixture();
    const hook = join(root, "interrupted-restore.mjs");
    await writeFile(
      hook,
      `
      import fs from "node:fs/promises";
      import readline from "node:readline/promises";
      import { syncBuiltinESMExports } from "node:module";
      process.geteuid = () => 0;
      process.env.N624_SETUP_LOCALE = "en";
      process.stdin.isTTY = process.stdout.isTTY = true;
      fs.lstat = async (path) => {
        if (path === "/var/lib/latex-renderer-restore/pending.json") return {};
        throw new Error("Unexpected host access: " + path);
      };
      readline.createInterface = () => ({
        on() {},
        close() {},
        async question(prompt) { console.log(prompt); return ""; },
      });
      syncBuiltinESMExports();
    `,
    );
    const result = invoke(
      "deploy/scripts/server-setup.mjs",
      ["--cui", "--existing"],
      ["--import", hook],
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(
      "Archive name or RECOVER after interruption",
    );
  },
);

it.skipIf(process.platform !== "linux")(
  "preserves the legacy help status while sharing AI connection commands",
  async () => {
    const { root } = await fixture();
    const hook = join(root, "uid-fixture.mjs");
    await writeFile(hook, "process.geteuid=()=>0;\n");
    const entry = "deploy/scripts/n624-latex-server.mjs";
    const relay = invoke(entry, ["ai", "https", "--help"], ["--import", hook]);
    expect(relay.status).toBe(0);
    expect(relay.stdout).toContain(
      "server ai https status|enable|disable [--approval ID] [--json]",
    );
    for (const [option, status] of [
      ["--help", 0],
      ["--skip", 0],
      ["--connect", 1],
    ] as const) {
      const run = (verb: string) =>
        invoke(entry, [verb, option], ["--import", hook]);
      const current = run("ai");
      expect(current.status, current.stderr).toBe(status);
      expect(run("chatgpt")).toMatchObject({
        status: option === "--help" ? 1 : status,
        stdout: current.stdout,
        stderr: current.stderr,
      });
      expect(current.stdout + current.stderr).toContain(
        option === "--skip" ? "AI connections" : "server ai",
      );
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "completes ticket-keys and the agent key option after an HTTPS origin in Bash",
  () => {
    const result = spawnSync("bash", ["--noprofile", "--norc", "-i"], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PATH: process.env.PATH,
        HISTFILE: "/dev/null",
        INPUTRC: "/dev/null",
      },
      input: [
        "source deploy/apt/n624-latex.bash",
        'n624-latex() { echo "$2${5:+ $5}"; }',
        "n624-latex server tick\t",
        "n624-latex server ai --connect https://gateway.example.com --rot\t",
        "n624-latex server chatgpt --connect https://gateway.example.com:8443 --rot\t",
        'n624-latex() { echo "$*"; }',
        "n624-latex server not\t",
        "n624-latex admin api-keys rot\t",
        "n624-latex admin tex oper\t",
        "n624-latex admin notifications see\t",
        "n624-latex server config backup-retention --conf\t",
        "n624-latex jobs dow\t",
        "n624-latex projects mark-f\t",
        "n624-latex source dow\t",
        "n624-latex server restore app\t",
        "n624-latex server ticket-keys rot\t",
        "n624-latex server config apply --appr\t",
        "exit",
        "",
      ].join("\n"),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "ticket-keys",
      "ai --rotate-agent-key",
      "chatgpt --rotate-agent-key",
      "server notifications",
      "admin api-keys rotate",
      "admin tex operation",
      "admin notifications seen",
      "server config backup-retention --confirm",
      "jobs download",
      "projects mark-final",
      "source download",
      "server restore apply",
      "server ticket-keys rotate",
      "server config apply --approval",
    ]);
  },
);

it("selects pending setup scope with old and current journal slots", async () => {
  let kind = "initial";
  const files: Record<string, string | null> = {
    environment: null,
    nginx: null,
  };
  // Exercise the installed store’s real journal and slot validation in memory.
  class Reader extends ServerInstallStore {
    override privateRoot() {
      return Promise.resolve();
    }
    override read(slot: InstallationSlot) {
      expect(slot.path).toBe(
        "/etc/latex-renderer/installation-transaction/journal.json",
      );
      return Promise.resolve(
        JSON.stringify({
          format: 1,
          id: "a".repeat(48),
          kind,
          phase: "pending",
          units: [],
          before: files,
          after: files,
        }),
      );
    }
  }
  class OlderLauncher extends Reader {
    constructor(root: string, slots: Record<string, InstallationSlot>) {
      expect(slots).toHaveProperty("ingressManagement", null);
      const old = { ...slots };
      delete old.ingressManagement;
      super(root, old);
    }
  }
  for (const Store of [Reader, OlderLauncher]) {
    delete files.ingressManagement;
    kind = "initial";
    await expect(pendingSetupScope(Store, "--existing", false)).resolves.toBe(
      "--initial",
    );
    files.ingressManagement = "saved record";
    await expect(pendingSetupScope(Store, "--existing", false)).resolves.toBe(
      "--initial",
    );
    await expect(pendingSetupScope(Store, "--ingress", true)).rejects.toThrow(
      "Complete initial setup recovery",
    );
    kind = "ingress";
    await expect(pendingSetupScope(Store, "--existing", false)).resolves.toBe(
      "--ingress",
    );
    files.unknownSlot = null;
    await expect(pendingSetupScope(Store, "--existing", false)).rejects.toThrow(
      "Unsupported installation file slot",
    );
    delete files.unknownSlot;
  }
});

it.skipIf(process.platform !== "linux").each(["authentication", "hostname"])(
  "loads the %s return terminal only from the current guarded server release",
  async (kind) => {
    const { root } = await fixture();
    const hook = join(root, "return-fixture.mjs");
    const entry = "deploy/scripts/n624-latex-server.mjs";
    for (const scenario of [
      "current",
      "stale",
      "prepared",
      "checkout",
      "alias",
      "untrusted",
      "ingress-staging",
    ]) {
      await writeFile(
        hook,
        `
        import assert from "node:assert/strict";
        import fs from "node:fs/promises";
        import url from "node:url";
        import { registerHooks, syncBuiltinESMExports } from "node:module";
        const scenario = ${JSON.stringify(scenario)};
        const release = "/opt/latex-renderer/releases/v1.13.0-0123456789ab";
        const terminal = release + "/deploy/scripts/${kind === "authentication" ? "authentication" : "public-address"}-return-terminal.mjs";
        const current = "/opt/latex-renderer/current";
        const settings = "/etc/latex-renderer";
        const transaction = settings + "/installation-transaction";
        const setup = transaction + "/journal.json";
        const ingress = transaction + "/ingress-reload.json";
        const staged = ingress + ".server-setup-tmp";
        const absent = new Set([
          "/opt/latex-renderer/update-staging/n624-initial-setup.json",
          setup, setup + ".server-setup-tmp", ingress, staged,
        ]);
        if (scenario === "ingress-staging") absent.delete(staged);
        const modes = new Map([
          [settings, 0o750],
          [transaction, 0o700],
          [staged, 0o600],
          [current, 0o777],
        ]);
        const inodes = new Map();
        let resolvedTerminal = false;
        process.once("exit", () => {
          if (scenario === "ingress-staging") assert.ok(inodes.has(staged));
          assert.equal(resolvedTerminal, scenario === "current");
        });
        process.geteuid = () => 0;
        process.stdin.isTTY = process.stderr.isTTY = true;
        if (scenario === "prepared")
          process.env.LATEX_RENDERER_PREPARED_RELEASE = release;
        else delete process.env.LATEX_RENDERER_PREPARED_RELEASE;
        const decode = url.fileURLToPath;
        url.fileURLToPath = value => {
          const path = decode(value);
          return path === process.cwd() + "/" && scenario !== "checkout" ? release + "/" : path;
        };
        fs.lstat = async path => {
          if (absent.has(path))
            throw Object.assign(new Error(), { code: "ENOENT", syscall: "lstat", path });
          if (!inodes.has(path)) inodes.set(path, inodes.size + 1);
          const file = path.endsWith(".mjs") || path === staged ||
            path === settings + "/renderer.env" || path === "/var/lib/latex-renderer/renderer.sqlite3";
          return {
            dev: 1, ino: inodes.get(path), ctimeMs: 1000, gid: 0,
            mode: modes.get(path) ?? (file ? 0o640 : 0o755),
            uid: path === terminal && scenario === "untrusted" ? 1000 : 0,
            nlink: 1, size: path === staged ? 8 : 0,
            isSymbolicLink: () => path === current,
            isFile: () => file, isDirectory: () => !file && path !== current,
          };
        };
        fs.realpath = async path => {
          if (path === current) return scenario === "stale" ? release.slice(0,-1) + "c" : release;
          if (path === terminal && scenario === "alias") return release + "/other.mjs";
          return path;
        };
        syncBuiltinESMExports();
        registerHooks({
          resolve(specifier, context, next) {
            if (specifier === url.pathToFileURL(terminal).href) {
              resolvedTerminal = true;
              return {shortCircuit:true, url:"data:text/javascript,export async function runAuthenticationReturnTerminal(m){return m.choice('POLICY','RETAINED').includes('RETAINED')} export async function runHostnameTerminal(action){if(action!=='return')throw Error();return {status:'returned'}}"};
            }
            return next(specifier, context);
          }
        });
      `,
      );
      const result = invoke(
        entry,
        kind === "authentication"
          ? ["auth", "return"]
          : ["config", "hostname", "return"],
        ["--import", pathToFileURL(hook).href],
      );
      expect(result.stderr, scenario).toBe("");
      if (scenario === "current") {
        expect(result.status, result.stdout).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          format: 1,
          ok: true,
          status: "returned",
        });
      } else {
        expect(result.status, scenario).toBe(4);
        expect(result.stdout).toContain("OPERATION_FAILED");
        expect(result.stdout).not.toContain("/opt/");
        expect(result.stdout).not.toContain("/etc/");
      }
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "dispatches ingress policy help through config and refuses non-root inspection",
  async () => {
    const { root, current } = await fixture();
    const entry = join(current, "deploy/scripts/n624-latex-server.mjs");
    const hook = join(root, "policy-uid.mjs");
    const flags = ["--import", pathToFileURL(hook).href];
    await writeFile(hook, "process.geteuid=()=>1000;\n");
    const denied = invoke(entry, ["config", "ingress-policy", "status"], flags);
    expect(denied.status).toBe(3);
    expect(denied.stdout).toContain("PERMISSION_DENIED");
    const wizard = join(root, "wizard-policy.mjs");
    await writeFile(
      wizard,
      `
      import assert from "node:assert/strict";
      import { setupIngressPolicy } from ${JSON.stringify(pathToFileURL(entry).href)};
      for (const args of [["status"], ["preview","adopt"], ["apply","adopt","v1." + "a".repeat(64)]])
        await assert.rejects(setupIngressPolicy(...args),
          {setupCode:"PERMISSION_DENIED"});
    `,
    );
    const refused = invoke(wizard, [], flags);
    expect(refused.status, refused.stderr).toBe(0);
    expect(refused.stdout).toBe("");
    await writeFile(hook, "process.geteuid=()=>0;\n");
    const help = invoke(entry, ["config", "ingress-policy", "--help"], flags);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("server config ingress-policy");
    expect(help.stdout).toContain("adopt|disable|enable");
  },
);

it.skipIf(process.platform !== "linux")(
  "offers only valid notification completions at each argument in Bash",
  () => {
    function complete(...args: string[]) {
      const result = spawnSync(
        "bash",
        [
          "--noprofile",
          "--norc",
          "-c",
          [
            "source deploy/apt/n624-latex.bash || exit 1",
            'COMP_WORDS=(n624-latex server notifications "$@")',
            "COMP_CWORD=$((${#COMP_WORDS[@]} - 1))",
            "COMPREPLY=()",
            "_n624_latex_server_completion || exit 1",
            'printf "%s\\n" "${COMPREPLY[@]}"',
          ].join("\n"),
          "bash",
          ...args,
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim().split("\n").filter(Boolean);
    }

    expect(complete("")).toEqual([
      "status",
      "set",
      "test",
      "disable",
      "--help",
    ]);
    for (const action of ["status", "--help", "unknown"]) {
      expect(complete(action, "")).toEqual([]);
    }
    for (const action of ["set", "test", "disable"]) {
      expect(complete(action, "")).toEqual(["webhook", "smtp"]);
      expect(complete(action, "unknown", "")).toEqual([]);
    }
    for (const channel of ["webhook", "smtp"]) {
      expect(complete("set", channel, "")).toEqual(["--stdin"]);
      expect(complete("test", channel, "")).toEqual([]);
      expect(complete("disable", channel, "")).toEqual(["--yes"]);
      expect(complete("set", channel, "--stdin", "")).toEqual([]);
      expect(complete("disable", channel, "--yes", "")).toEqual([]);
    }
  },
);
