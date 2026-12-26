import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { signedIngressTlsFixture } from "./fixtures/server-ingress.js";

const exec = promisify(execFile);
const helper = resolve("deploy/scripts/deployment-checks.sh");
const script = await readFile(
  "deploy/scripts/deploy-production-release.sh",
  "utf8",
);

it("uses OS CA trust for the deployment driver's first public asset check", async () => {
  const tls = signedIngressTlsFixture();
  const version = "1.7.3";
  const archive = `latex-renderer-client-${version}.zip`;
  const body = Buffer.from("fixture release archive");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const manifest = JSON.stringify({
    archive,
    version,
    sha256,
    size: body.length,
  });
  const server = createHttpsServer(
    { cert: tls.certificate, key: tls.key },
    (req, res) => {
      if (req.url?.startsWith("/manifest.json?")) res.end(manifest);
      else if (req.url?.startsWith(`/${archive}?`)) res.end(body);
      else res.writeHead(404).end();
    },
  );
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing HTTPS fixture port");
    const localManifest = join(tls.root, "manifest.json");
    const archiveOutput = join(tls.root, archive);
    await writeFile(localManifest, manifest);
    const prelude = script.slice(
      script.indexOf("release_id=$1\n"),
      script.indexOf("source_root="),
    );
    const verify =
      /^actual_hash=\$\([^\n]*verify-public-client-assets\.mjs[^\n]*\n[^\n]*\)$/m.exec(
        script,
      )?.[0];
    if (!verify)
      throw new Error("Missing deployment asset verification command");
    const run = (setup: string) =>
      exec(
        "/bin/sh",
        [
          "-eu",
          "-c",
          `
        ${setup}
        ${verify.replace('"$LATEX_RENDERER_DEPLOY_NODE"', '"$node_binary"')}
        printf '%s' "$actual_hash"
      `,
          "fixture",
          version,
        ],
        {
          env: {
            PATH: "/usr/bin:/bin",
            SSL_CERT_FILE: tls.caPath,
            NODE_USE_SYSTEM_CA: "0",
            LATEX_RENDER_CLIENT_ASSET_ATTEMPTS: "1",
            source_root: process.cwd(),
            node_binary: process.execPath,
            client_base: `https://127.0.0.1:${address.port}`,
            local_manifest_path: localManifest,
            archive_path: archiveOutput,
          },
          timeout: 5000,
        },
      );
    await expect(run("release_id=$1")).rejects.toThrow("fetch failed");
    await expect(run(prelude)).resolves.toMatchObject({ stdout: sha256 });
    await expect(readFile(archiveOutput)).resolves.toEqual(body);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    tls.cleanup();
  }
});

it.each([
  ["complete", 0, ""],
  ["missing", 1, "expected-content-missing"],
  ["redirect", 1, "http_status=302"],
  ["unavailable", 1, "http_status=503"],
  ["partial", 1, "curl_exit=18"],
  ["oversized", 1, "curl_exit=63"],
])(
  "checks real HTTP transfers with dash: %s",
  async (kind, exitCode, diagnostic) => {
    const root = await mkdtemp(join(tmpdir(), "deployment-http-test-"));
    const server = createServer((_request, response) => {
      const body =
        kind === "missing"
          ? "private-response-value"
          : "literal.[marker] private-response-value";
      response.statusCode =
        kind === "redirect" ? 302 : kind === "unavailable" ? 503 : 200;
      if (kind === "redirect")
        response.setHeader("Location", "/private-location");
      if (kind === "partial" || kind === "oversized") {
        response.setHeader(
          "Content-Length",
          kind === "partial" ? body.length + 100 : 4194305,
        );
        response.setHeader("Connection", "close");
      }
      response.end(body);
    });
    try {
      // Quotes, spaces and shell metacharacters must remain literal path data.
      const copiedHelper = join(root, "helper ' ; $() ` literal.sh");
      await copyFile(helper, copiedHelper);
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("no fixture address");
      const result = await exec("/bin/sh", [
        "tests/fixtures/deployment-http-check.sh",
        copiedHelper,
        root,
        `http://127.0.0.1:${address.port}/?secret=private-query-value`,
      ]).then(
        (value) => ({ ...value, code: 0 }),
        (error: unknown) => {
          if (
            !(error instanceof Error) ||
            !("code" in error) ||
            typeof error.code !== "number" ||
            !("stdout" in error) ||
            typeof error.stdout !== "string" ||
            !("stderr" in error) ||
            typeof error.stderr !== "string"
          )
            throw error;
          return {
            code: error.code,
            stdout: error.stdout,
            stderr: error.stderr,
          };
        },
      );
      expect(result.code).toBe(exitCode);
      expect(result.stderr).toContain("Deployment check: fixture-http");
      if (diagnostic) {
        expect(result.stderr).toContain(diagnostic);
        expect(result.stderr).toContain(
          "Deployment failed: step=fixture-http exit=1",
        );
      }
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toMatch(/private-|127\.0\.0\.1|secret=/);
      if (kind === "partial") {
        // Reproduce the old false-positive behavior, not the unexplained RC1
        // failure: dash reports grep's success despite curl's truncated transfer.
        await expect(
          exec("/bin/sh", [
            "-c",
            'curl --fail --silent --max-time 2 "$1" | grep -Fq "literal.[marker]"',
            "fixture",
            `http://127.0.0.1:${address.port}/`,
          ]),
        ).resolves.toMatchObject({ stdout: "" });
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("keeps bounded requests, literal matching and the signed helper in the updater envelope", async () => {
  const source = await readFile(helper, "utf8");
  expect(source).toContain('--connect-timeout 10 --max-time "${3:-30}"');
  expect(source).toContain("--max-filesize 4194304");
  expect(source).toContain("grep -F --");
  expect(script).not.toMatch(/curl[^\n]*\|\s*grep/);
  expect(
    JSON.parse(await readFile("deploy/updater-files.json", "utf8")),
  ).toContain("deploy/scripts/deployment-checks.sh");
});

it.each([
  ["exit 7", 7],
  ["kill -TERM $$", 143],
  ["kill -INT $$", 130],
  ["kill -HUP $$", 129],
  ["rm() { return 9; }; exit 7", 7],
])(
  "preserves failure status and restores services: %s",
  (command, expected) => {
    // Run the production cleanup and traps, but replace destructive/privileged
    // commands with shell functions. No root, service or production path access.
    const cleanup = script.slice(
      script.indexOf("cleanup() {"),
      script.indexOf("\nenvironment_file="),
    );
    const result = spawnSync("/bin/sh", ["-s"], {
      env: { ...process.env, DEPLOYMENT_TEST_HELPER: helper },
      input: `
    set -eu
    . "$DEPLOYMENT_TEST_HELPER"
    temporary_root=fixture
    gateway_runtime_config=
    admin_local_root=
    client_smoke_root=
    mcpb_verify_root=
    deployment_quiesced=true
    deployment_finished=false
    direct_mutation_lock=false
    rm() { :; }
    restore_services_after_failure() { echo fixture-services-restored; }
    ${cleanup}
    deployment_checkpoint client-doctor
    ${command}
    echo should-not-run
  `,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(expected);
    expect(result.stderr).toContain(
      `Deployment failed: step=client-doctor exit=${expected}`,
    );
    expect(result.stdout.trim()).toBe("fixture-services-restored");
  },
);

it("labels each previously silent post-MCPB check before executing it", () => {
  for (const [label, command] of [
    [
      "public-installer-content",
      'deployment_public_asset deployment_expect_body "$client_base/install.mjs',
    ],
    [
      "public-downloads-content",
      'deployment_public_asset deployment_expect_body "$public_origin/downloads/',
    ],
    ["client-install", 'deployment_json "$temporary_root/client-setup.json"'],
    ["client-doctor", 'deployment_json "$temporary_root/client-doctor.json"'],
    ["client-installed-release", '"$LATEX_RENDERER_DEPLOY_NODE" -e \''],
    [
      "client-uninstall",
      'deployment_json "$temporary_root/client-remove.json"',
    ],
    ["client-uninstall-json", '"$LATEX_RENDERER_DEPLOY_NODE" -e \''],
    ["client-uninstall-directory", 'test ! -e "$client_smoke_root/client"'],
    ["local-home", "deployment_expect_body http://127.0.0.1:3101/ "],
    ["local-admin", "deployment_expect_body http://127.0.0.1:3101/admin/ "],
    [
      "local-tex",
      "deployment_expect_body http://127.0.0.1:3101/admin/tex-environment/ ",
    ],
    ["local-health", "deployment_expect_body http://127.0.0.1:3104/health "],
  ])
    expect(script).toContain(`deployment_checkpoint ${label}\n${command}`);
});

it.each([
  ["cloudflare", "recover", 2, 0],
  ["cloudflare", "persistent", 24, 1],
  ["standalone", "persistent", 1, 1],
] as const)(
  "checks public assets in %s mode (%s)",
  (mode, scenario, count, status) => {
    const result = spawnSync(
      "/bin/sh",
      ["-eu", "-s", "--", helper, mode, scenario],
      {
        encoding: "utf8",
        input: `
      . "$1"
      deployment_mode=$2
      scenario=$3
      deployment_checkpoint client-installer-download
      sleep() { test "$1" = 5; }
      curl() {
        for url do :; done
        echo "$url" >&3
        if [ "$scenario" = recover ] && [ "\${url##*=}" = 2 ]; then
          printf 200
        else
          printf 404
          return 22
        fi
      }
      deployment_public_asset deployment_fetch 'https://private/?release=fixture' /dev/null 3>&1
    `,
      },
    );
    expect(result.status).toBe(status);
    expect(new Set(result.stdout.trim().split("\n")).size).toBe(count);
    expect(result.stderr.match(/Retrying:/g) ?? []).toHaveLength(count - 1);
    expect(result.stderr).toContain("curl_exit=22 http_status=404");
    expect(result.stderr).not.toContain("private");
  },
);

it.each([
  [22, "403", 0, false],
  [0, "302", 0, false],
  [60, "000", 0, false],
  [23, "200", 0, false],
  [63, "200", 0, false],
  [23, "503", 0, false],
  [0, "200", 2, false],
  [0, "200", 1, true],
  [22, "429", 0, true],
  [22, "503", 0, true],
  [6, "000", 0, true],
  [7, "000", 0, true],
  [18, "200", 0, true],
  [28, "000", 0, true],
  [52, "000", 0, true],
  [56, "200", 0, true],
] as const)(
  "limits public retries for curl %i HTTP %s grep %i",
  (curl, http, grep, retry) => {
    const result = spawnSync("/bin/sh", ["-eu", "-s", "--", helper], {
      encoding: "utf8",
      input: `
      . "$1"
      deployment_mode=cloudflare deployment_step=fixture temporary_root=fixture
      sleep() { :; }
      curl() {
        echo "$attempt" >&3
        if [ "$attempt" = 1 ]; then printf %s ${http}; return ${curl}; fi
        printf 200
      }
      grep() { if [ "$attempt" = 1 ]; then return ${grep}; fi; }
      deployment_public_asset deployment_expect_body 'https://private/?release=fixture' marker 3>&1
    `,
    });
    expect(result.status, result.stderr).toBe(retry ? 0 : 1);
    expect(result.stdout).toBe(retry ? "1\n2\n" : "1\n");
  },
);

it("hands off the smoke directory only after downloading and chowning both scripts", () => {
  const result = spawnSync("/bin/sh", ["-eu"], {
    encoding: "utf8",
    input: `
      sync_user=test sync_group=test client_base=fixture cache_buster=test
      mktemp() { echo smoke; }
      deployment_checkpoint() { :; }
      chmod() { :; }
      deployment_public_asset() { echo "fetch $3"; }
      chown() { shift; echo "chown $*"; }
      ${script.slice(
        script.indexOf("deployment_checkpoint client-smoke-directory"),
        script.indexOf("deployment_checkpoint client-install\n"),
      )}
    `,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    "fetch smoke/client-install.mjs",
    "fetch smoke/client-uninstall.mjs",
    "chown smoke/client-install.mjs smoke/client-uninstall.mjs",
    "chown smoke",
  ]);
});

it("rejects a successful install of another release before doctor", async () => {
  const root = await mkdtemp(join(tmpdir(), "deployment-release-"));
  const manifest = join(root, "manifest.json");
  const hash = "a".repeat(64);
  const check = script.slice(
    script.indexOf("deployment_checkpoint client-installed-release"),
    script.indexOf("deployment_checkpoint client-doctor"),
  );
  try {
    await writeFile(manifest, JSON.stringify({ version: "1.2.3" }));
    for (const [version, archiveSha256, status] of [
      ["1.2.3", hash, 0],
      ["1.2.2", hash, 1],
      ["1.2.3", "b".repeat(64), 1],
      ["1.2.3", undefined, 1],
    ] as const) {
      await writeFile(
        join(root, "client-setup.json"),
        JSON.stringify({
          success: true,
          result: { version, status: { state: { archiveSha256 } } },
        }),
      );
      const result = spawnSync(
        "/bin/sh",
        ["-eu", "-c", `deployment_checkpoint() { :; }\n${check}`],
        {
          encoding: "utf8",
          env: {
            temporary_root: root,
            LATEX_RENDERER_DEPLOY_NODE: process.execPath,
            local_manifest_path: manifest,
            actual_hash: hash,
          },
        },
      );
      expect(result.status, result.stderr).toBe(status);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
