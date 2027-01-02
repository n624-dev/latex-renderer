import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMIN_API_PREFIX } from "@latex-renderer/shared";
import { desiredLatexRoutes } from "../deploy/scripts/sync-cloudflare-tunnel-config.mjs";
import { desiredPublicWorkerPatterns } from "../deploy/scripts/sync-public-worker-routes.mjs";
import { renderServerIngressNginx } from "../packages/server-setup-core/src/index.mjs";

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function registeredTools(path: string): string[] {
  return [...read(path).matchAll(/server\.registerTool\(\s*"([^"]+)"/g)].map(
    (match) => match[1] as string,
  );
}

function gatewayWorkerPatterns(): string[] {
  return Array.from(
    read("apps/gateway-worker/wrangler.example.jsonc").matchAll(
      /"pattern":\s*"([^"]+)"/g,
    ),
    (match) => match[1] as string,
  );
}

describe("documentation implementation contracts", () => {
  it.each(["outputs", "sources"])(
    "shows separate plan and apply commands for %s retention",
    (kind) => {
      const contract = read("docs/admin-cli-contract.md");
      const selection = `${kind} --user "$USER_ID"`;
      for (const command of [
        `plan-retention ${selection} --json`,
        `apply-retention ${selection} --plan-hash "$PLAN_HASH" --reason "$REASON" --yes`,
      ]) {
        expect(contract).toContain(
          ["```sh", `n624-latex admin system ${command}`, "```"].join("\n"),
        );
      }
    },
  );

  it("documents the latest database migration", () => {
    const versions = readdirSync(
      new URL("../deploy/migrations/", import.meta.url),
    ).flatMap((filename) => {
      const match = /^(\d{3})_.*\.sql$/.exec(filename);
      return match?.[1] === undefined ? [] : [Number(match[1])];
    });
    expect(versions.length).toBeGreaterThan(0);

    const latest = String(Math.max(...versions)).padStart(3, "0");
    expect(read("MIGRATIONS.md")).toContain(`## Migration ${latest}:`);
    expect(read("DEPLOYMENT.md")).toContain(`Migration ${latest}`);
  });

  it("links the numbered font retention migration and its recovery policy", () => {
    const name = readdirSync(
      new URL("../deploy/migrations/", import.meta.url),
    ).find((file) => file.endsWith("_font_generation_retention.sql"));
    if (!name) throw new Error("Missing font retention migration");
    const number = name.slice(0, 3);
    expect(read("MIGRATIONS.md")).toContain(
      `## Migration ${number}: Font generation retention`,
    );
    for (const path of ["DEPLOYMENT.md", "deploy/migrations/README.md"])
      expect(read(path)).toContain(
        `MIGRATIONS.md#migration-${number}-font-generation-retention`,
      );
    for (const path of ["MIGRATIONS.md", "BACKUP_RESTORE.md"])
      expect(read(path)).toContain(
        "docs/font-supply-contract.md#b19-final-reference-accounting",
      );
    expect(read("docs/font-supply-contract.md")).toContain(
      "30 continuous days",
    );
    expect(read("BACKUP_RESTORE.md")).toContain(
      "Daily backups leave the 30-day clock running",
    );
  });

  it("separates host requirements from font defaults and offline checks", () => {
    const deployment = read("DEPLOYMENT.md");
    for (const anchor of [
      "host-setup",
      "update-authorization",
      "retirement-and-rollback",
    ])
      expect(deployment).toContain("docs/font-fetch.md#" + anchor);
    expect(deployment).toContain("30 continuous days without references");
    const host = read("docs/font-fetch.md");
    expect(host).toContain("`enabled` and `normalUpdates`");
    expect(host).toContain(
      "30 continuous days without references on both clocks",
    );
    expect(host).not.toMatch(/(?:update|retry|coverage|finished)\.json/);
    const api = read("openapi/admin.openapi.yaml");
    const retirement = api
      .split("    FontUpdateView:")[1]
      ?.split("historyTruncated:")[0];
    expect(retirement).toContain("30 continuous days without references");
    expect(retirement).toContain("finish reading fonts");
    expect(retirement).toContain("The same archive must pass verification.");
    expect(retirement).toContain(
      "Retirement does not wait for external upload.",
    );
    expect(retirement).toContain(
      "Upload failures still trigger notifications.",
    );
    const changes = read("CHANGELOG.md").split(/^## [0-9]/m)[0] ?? "";
    for (const doc of [changes, deployment]) {
      expect(doc).toContain(
        "matching backup creation and verification records",
      );
      expect(doc).toContain("archive creation, inspection and publication");
      expect(doc).toContain("the end of font reads");
      expect(doc).toContain(
        "An ongoing or failed upload does not block retirement.",
      );
      expect(doc).toContain("Upload failures still trigger notifications.");
      expect(doc).toMatch(/owner (?:enables|to enable)(?: both)? the\s+target/);
      expect(doc).toContain(
        "successful scheduled check less than 24 hours old",
      );
    }
    for (const doc of [
      deployment,
      changes,
      read("MIGRATIONS.md"),
      read("BACKUP_RESTORE.md"),
      read("ADMIN_GUIDE.md"),
      read("CLI_GUIDE.md"),
      host,
      read("docs/admin-cli-contract.md"),
      api,
    ]) {
      expect(doc).not.toMatch(
        /all backup processes|any child process may still be running|shared lock from creation through upload/i,
      );
      expect(doc).not.toMatch(
        /requires? separate authorization|independent backup (?:evidence|observer|verification)|no issuer for weekly|do not issue weekly font|separate issuer of update permissions/i,
      );
      expect(doc).not.toMatch(
        /(?:External (?:font )?acquisition|Production (?:retirement|updates)|Collection|Automatic font updates) remains? disabled|External downloads stay off|Fontsource acquisition is disabled/i,
      );
    }
  });

  it("documents every canonical Gateway Worker route", () => {
    const routes = gatewayWorkerPatterns().filter((pattern) =>
      pattern.startsWith("latex.example.com/api/v1/"),
    );
    expect(routes.length).toBeGreaterThan(0);

    const accessDocs = read("CLOUDFLARE_ACCESS.md");
    for (const route of routes) expect(accessDocs).toContain(route);
  });

  it("documents the Admin API paths exposed by Standalone and Cloudflare", () => {
    const hostname = "latex.example.com";
    const admin = "http://127.0.0.1:3102";
    const web = "http://127.0.0.1:3101";
    const alias = "/admin/v1";
    const nginx = renderServerIngressNginx({
      format: 1,
      mode: "standalone",
      publicOrigin: `https://${hostname}`,
      accessScope: "local",
      tlsProvider: "custom",
      listenAddress: "127.0.0.1",
    });
    const locations = [
      ...nginx.matchAll(/^\s*location\s+(=|\^~|~\*?)\s+(\S+)\s+\{([^}]*)\}/gm),
    ];
    const tunnel = desiredLatexRoutes(hostname);
    const workers = [
      ...gatewayWorkerPatterns(),
      ...desiredPublicWorkerPatterns(hostname),
    ].map((pattern) => {
      const glob = pattern
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
      return new RegExp(
        `^${pattern.includes("://") ? "" : "https://"}${glob}$`,
      );
    });

    const deployment = read("DEPLOYMENT.md");
    for (const [prefix, cloudflareUpstream, service] of [
      [ADMIN_API_PREFIX, admin, "Admin API"],
      [alias, web, "Web"],
    ] as const) {
      const row = deployment
        .split("\n")
        .find((line) => line.startsWith(`| \`${prefix}\` `));
      expect(
        row
          ?.split("|")
          .slice(1, -1)
          .map((cell) => cell.trim()),
      ).toEqual([`\`${prefix}\``, "Admin API", service]);

      for (const path of [prefix, `${prefix}/`, `${prefix}/me`]) {
        // An exact location or a ^~ prefix can prevent Nginx from checking regexes.
        expect(
          locations.some(
            ([, mode, pattern = ""]) =>
              (mode === "=" && path === pattern) ||
              (mode === "^~" && path.startsWith(pattern)),
          ),
          path,
        ).toBe(false);
        const location = locations.find(
          ([, mode, pattern]) =>
            mode?.startsWith("~") &&
            new RegExp(pattern ?? "", mode === "~*" ? "i" : "").test(path),
        );
        expect(location?.[3], path).toContain(`proxy_pass ${admin};`);

        const url = `https://${hostname}${path}`;
        expect(
          workers.some((route) => route.test(url)),
          url,
        ).toBe(false);
        const route = tunnel.find(
          ({ hostname: host, path: pattern }) =>
            (host === undefined || host === hostname) &&
            (pattern === undefined || new RegExp(pattern).test(path)),
        );
        expect(route?.service, url).toBe(cloudflareUpstream);
      }
    }

    const openapi = read("openapi/admin.openapi.yaml");
    expect(openapi).toContain(
      `servers:\n  - url: ${ADMIN_API_PREFIX}\n    x-deprecated-aliases:\n      - ${alias}\nsecurity:`,
    );
    expect(openapi).toContain(
      `Cloudflare routes \`${alias}\` requests to the Web service`,
    );
    for (const doc of [openapi, deployment, read("CLOUDFLARE_ACCESS.md")]) {
      expect(doc).toContain(`\`${alias}\` as a deprecated compatibility alias`);
      expect(doc).toContain("`Deprecation` response header");
    }
  });

  it("documents the protected App surface and mirrors unified Tunnel order", () => {
    const tunnel = read("deploy/cloudflared/config.example.yml"),
      accessDocs = read("CLOUDFLARE_ACCESS.md"),
      tunnelDocs = accessDocs.slice(accessDocs.indexOf("## Tunnel order")),
      expected = [
        [
          "path: ^/mcp/relay/local-(operation|revoke|download)(/|$)",
          "Loopback-only MCP relay paths",
        ],
        [
          "path: ^/\\.well-known/oauth-(authorization-server|protected-resource)(/.*)?$",
          "OAuth discovery metadata",
        ],
        ["path: ^/(oauth|mcp)(/|$)", "`/oauth/*` and `/mcp`"],
        ["path: ^/auth(/.*)?$", "`/auth/*`"],
        ["path: ^/admin/api(/.*)?$", "`/admin/api/*`"],
        ["path: ^/admin(/.*)?$", "`/admin/*`"],
        ["path: ^/app/api(/.*)?$", "`/app/api/*`"],
        ["path: ^/app(/.*)?$", "`/app/*`"],
        ["path: ^/api(/.*)?$", "`/api/*`"],
      ] as const;
    let tunnelOffset = -1,
      docsOffset = -1;
    for (const [configMarker, docsMarker] of expected) {
      const nextTunnelOffset = tunnel.indexOf(configMarker),
        nextDocsOffset = tunnelDocs.indexOf(docsMarker);
      expect(nextTunnelOffset).toBeGreaterThan(tunnelOffset);
      expect(nextDocsOffset).toBeGreaterThan(docsOffset);
      tunnelOffset = nextTunnelOffset;
      docsOffset = nextDocsOffset;
    }

    expect(accessDocs).toContain("latex.example.com/app");
    expect(read("ARCHITECTURE.md")).toContain("/app/api/v1/");
    expect(read("DEPLOYMENT.md")).toContain("`/app/` and `/admin/`");
  });

  it("documents the compile and whole-job timeout defaults", () => {
    const compileMatch = /^[ \t]*run_latex (\d+) "" >> "\$renderer_log"/m.exec(
      read("renderer/compile.sh"),
    );
    const jobMatch = /^RENDERER_JOB_TIMEOUT_SECONDS=(\d+)$/m.exec(
      read(".env.example"),
    );
    if (compileMatch?.[1] === undefined || jobMatch?.[1] === undefined)
      throw new Error("Renderer timeout defaults could not be located");

    expect(read("RESOURCE_LIMITS.md")).toContain(
      `${compileMatch[1]} s / ${jobMatch[1]} s`,
    );
  });

  it("documents the App Web limits for ZIPs generated from grouped files", () => {
    const row = read("RESOURCE_LIMITS.md")
      .split("\n")
      .find((line) =>
        line.startsWith("| App Web, grouped files and delegated conversions"),
      );
    const transportLimits = row?.split("|")[3];

    expect(transportLimits).toContain(
      "Deflate-compressed ZIP with one entry per file.",
    );
    expect(transportLimits).toContain(
      "The count must fit `maxFileCount`, `maxZipEntries`, and the browser ceiling of 65,534 entries.",
    );
    expect(transportLimits).toContain(
      "Uncompressed bytes are capped at `maxUploadBytes` per file and `maxExtractedBytes` in total.",
    );
    expect(transportLimits).toContain(
      "The generated archive, including ZIP headers, must fit `maxUploadBytes` and the browser ceiling of 4,294,967,294 bytes.",
    );
  });

  it("keeps the operations service list aligned with deployment", () => {
    const deployment = read("DEPLOYMENT.md");
    const blockStart = deployment.indexOf("sudo systemctl enable --now");
    const blockEnd = deployment.indexOf("```", blockStart);
    if (blockStart < 0 || blockEnd < 0)
      throw new Error("Deployment systemd enable block could not be located");

    const services = [
      ...new Set(
        [
          ...deployment
            .slice(blockStart, blockEnd)
            .matchAll(/latex-renderer-[a-z-]+\.service/g),
        ].map((match) => match[0]),
      ),
    ];
    expect(services.length).toBeGreaterThan(0);

    const operations = read("OPERATIONS.md");
    for (const service of services)
      expect(operations).toContain(`\`${service}\``);
  });

  it("documents host runtime activation, retries, and rollback diagnostics", () => {
    const refresh = "latex-renderer-host-runtime-refresh";
    const timer = read(`deploy/systemd/${refresh}.timer`);
    const service = read(`deploy/systemd/${refresh}.service`);
    const schedule = /^OnCalendar=(\w+)$/m.exec(timer)?.[1];
    const recovery = /^Requires=(\S+\.service)$/m.exec(service)?.[1];
    if (!schedule || !recovery)
      throw new Error("Host runtime retry or recovery unit setting is missing");

    const section = read("OPERATIONS.md")
      .split(/^## /m)
      .find((part) => part.startsWith("Server Node.js and Corepack updates\n"));
    expect(section).toBeDefined();
    for (const marker of [
      "sudo apt install --only-upgrade n624-latex",
      `\`${refresh}.path\``,
      `\`${refresh}.service\``,
      `\`${refresh}.timer\``,
      `${schedule} retry`,
      `\`${recovery}\``,
      "admission lock",
      "n624-latex admin update status --json",
      "`toolchain.apt.status`",
      "`toolchain.update.status`",
      "`toolchain.update.checkedAt`",
      "`applied`",
      "`rolled-back`",
      `journalctl -u ${refresh}.service -u ${recovery}`,
    ]) {
      expect(section).toContain(marker);
    }
  });

  it("documents every Local and Remote MCP tool in the canonical MCP guide", () => {
    const tools = [
      ...registeredTools("apps/mcp-server/src/server.ts"),
      ...registeredTools("apps/remote-mcp/src/mcp.ts"),
    ];
    expect(tools.length).toBeGreaterThan(0);

    const mcpDocs = read("docs/public/mcp.md");
    for (const tool of tools) expect(mcpDocs).toContain(`\`${tool}\``);
  });

  it("keeps root integration guides delegated to canonical documentation", () => {
    expect(read("CLI_GUIDE.md")).toContain("docs/public/cli.md");
    expect(read("MCP_GUIDE.md")).toContain("docs/public/mcp.md");
    expect(read("SKILL_GUIDE.md")).toContain(
      "integrations/latex-renderer/skills/latex-renderer/SKILL.md",
    );
  });

  it("documents the private Internal API VPC boundary and Source auth flow", () => {
    expect(read("ARCHITECTURE.md")).toContain(
      "`INTERNAL_API` Workers VPC Service binding",
    );
    expect(read("API_AUTHENTICATION.md")).toContain(
      "`POST /api/v1/source-tickets`",
    );
    expect(read("API_AUTHENTICATION.md")).toContain(
      "`PUT /api/v1/sources/:sourceId/content`",
    );
  });
});
