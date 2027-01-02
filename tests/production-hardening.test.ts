import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("production hardening", () => {
  it("allows a full 300 seconds for LaTeX compilation", () => {
    expect(read("renderer/compile.sh")).toContain(
      'run_latex 300 "" >> "$renderer_log"',
    );
  });
  it("keeps the worker deadline above the compiler deadline", () => {
    expect(read(".env.example")).toContain("RENDERER_JOB_TIMEOUT_SECONDS=420");
    expect(read("deploy/scripts/prepare-host.sh")).toContain(
      "RENDERER_JOB_TIMEOUT_SECONDS=420",
    );
  });
  it("stores backups below the traversable application state directory", () => {
    for (const path of [
      "deploy/scripts/install-host.sh",
      "deploy/scripts/prepare-host.sh",
      "deploy/systemd/latex-renderer-backup.service",
      "deploy/systemd/latex-renderer-audit-export.service",
    ])
      expect(read(path)).toContain("/var/lib/latex-renderer/backups");
  });
  it("keeps backup and audit exporters inside narrow filesystem boundaries", () => {
    const backup = read("deploy/systemd/latex-renderer-backup.service"),
      audit = read("deploy/systemd/latex-renderer-audit-export.service");
    expect(backup).not.toMatch(
      /^(?:AmbientCapabilities|CapabilityBoundingSet)=.+/m,
    );
    expect(backup).toContain(
      "ReadOnlyPaths=/var/lib/latex-renderer/renderer.sqlite3 /var/lib/latex-renderer/storage",
    );
    expect(backup).toContain("ReadWritePaths=/var/lib/latex-renderer/backups");
    expect(audit).toContain(
      "ReadOnlyPaths=/var/lib/latex-renderer/renderer.sqlite3",
    );
    expect(audit).toContain(
      "ReadWritePaths=/var/lib/latex-renderer/backups /var/lib/latex-renderer/audit",
    );
    expect(backup).not.toContain("ReadWritePaths=/var/lib/latex-renderer ");
    expect(audit).not.toContain("ReadWritePaths=/var/lib/latex-renderer ");
  });
  it("coordinates restricted SQLite readers only while a job needs them", () => {
    const name = "latex-renderer-sqlite-wal-reader.service";
    const reader = read("deploy/systemd/" + name);
    expect(reader).toContain("StopWhenUnneeded=yes");
    expect(reader).toContain("Type=notify");
    expect(reader).toContain("User=latex-renderer\nGroup=latex-renderer\n");
    expect(reader).toContain("ExecStart=/usr/bin/python3 -I -B -S -c ");
    expect(reader).not.toContain("/opt/latex-renderer/current");
    for (const unit of [
      reader,
      read("deploy/systemd/latex-renderer-backup-control@.service"),
    ])
      expect(unit.split("[Service]")[0]).toMatch(/^StartLimitIntervalSec=0$/m);
    expect(reader).toContain(
      "ReadOnlyPaths=/var/lib/latex-renderer/renderer.sqlite3",
    );
    const setup = read("deploy/scripts/server-setup-prepare.mjs");
    expect(setup).toContain(name);
    for (const job of [
      "backup",
      "backup-control@",
      "audit-export",
      "host-runtime-refresh",
    ]) {
      const unit = read(`deploy/systemd/latex-renderer-${job}.service`);
      if (job !== "host-runtime-refresh")
        expect(setup.indexOf(`latex-renderer-${job}.service`)).toBeGreaterThan(
          setup.indexOf(name),
        );
      const dependency = job === "backup-control@" ? "Wants" : "Requires";
      expect(unit).toContain(`${dependency}=${name}\nAfter=${name}`);
      expect(unit).toContain("ProtectSystem=strict");
      expect(unit).not.toMatch(
        /^ReadWritePaths=(?:.* )?-?\/var\/lib\/latex-renderer(?:\s|$)/m,
      );
    }
  });
  it("keeps watching for Node.js updates through a burst of package changes", () => {
    const name = "deploy/systemd/latex-renderer-host-runtime-refresh";
    const service = read(`${name}.service`);
    expect(service.split("[Service]")[0]).toMatch(/^StartLimitIntervalSec=0$/m);
    // Without a start limit, the service must be unable to trigger itself.
    expect(service).toContain("ProtectSystem=strict");
    expect(service).not.toMatch(/^Restart=/m);
    const writable = [...service.matchAll(/^ReadWritePaths=(.*)$/gm)]
      .flatMap((match) => match[1]?.split(" ") ?? [])
      .map((path) => path.replace(/^-/, ""));
    const watched = [...read(`${name}.path`).matchAll(/^Path\w+=(.*)$/gm)].map(
      (match) => match[1] ?? "",
    );
    expect(watched).toContain("/var/lib/dpkg/status");
    for (const path of watched)
      expect(
        writable.filter((root) => path === root || path.startsWith(`${root}/`)),
      ).toEqual([]);
  });
  it("allows update admission to finish through the CLI and Caddy", () => {
    const cli = read("apps/admin-cli/src/index.ts");
    const proxy = read("deploy/reverse-proxy/Caddyfile.example");
    expect(cli).toContain("UPDATE_START_TIMEOUT_MS = 100_000");
    expect(cli.replace(/\s+/g, "")).toContain(
      'method==="POST"&&["/updates/apply","/updates/rollback","/updates/refresh"].includes(path)?UPDATE_START_TIMEOUT_MS:REQUEST_TIMEOUT_MS',
    );
    const start = proxy.slice(
      proxy.indexOf("@updateStart {"),
      proxy.indexOf("@admin path"),
    );
    expect(start).toContain("method POST");
    for (const base of ["/admin/v1", "/admin/api/v1"])
      for (const verb of ["apply", "rollback", "refresh"])
        expect(start).toContain(`${base}/updates/${verb}`);
    expect(start).toContain("response_header_timeout 100s");
    expect(proxy).toMatch(
      /reverse_proxy @admin [^}]*response_header_timeout 60s/,
    );
  });
  it("lets backup controls finish a complete check before their callers give up", () => {
    const seconds = (path: string, pattern: RegExp) => {
      const value = pattern.exec(read(path))?.[1];
      expect(value, path).toBeDefined();
      return (
        Number(value?.replaceAll("_", "")) / (path.endsWith(".ts") ? 1000 : 1)
      );
    };
    const unit = "deploy/systemd/latex-renderer-backup-control@.service";
    const limit = seconds(unit, /^RuntimeMaxSec=(\d+)s$/m);
    const reader = seconds(
      "deploy/systemd/latex-renderer-sqlite-wal-reader.service",
      /uri=True, timeout=(\d+)\)/,
    );
    const api = seconds(
      "apps/admin-api/src/routes/backups.ts",
      /controlTimeoutMs = ([\d_]+);/,
    );
    const wait = seconds(
      "apps/admin-api/src/routes/backups.ts",
      /changeWaitMs = ([\d_]+);/,
    );
    const cli = seconds(
      "apps/admin-cli/src/index.ts",
      /BACKUP_TIMEOUT_MS = ([\d_]+);/,
    );
    const caddy = seconds(
      "deploy/reverse-proxy/Caddyfile.example",
      /reverse_proxy @backups [^}]*response_header_timeout (\d+)s/,
    );
    expect(limit).toBeGreaterThanOrEqual(60);
    // The reader starts before the limit of the control applies.
    expect(api).toBeGreaterThan(reader + limit);
    // Confirming retention limits calls the controls twice.
    expect(cli).toBeGreaterThan(2 * (wait + api));
    expect(caddy).toBeGreaterThan(2 * (wait + api));
    expect(read(unit).split("[Service]")[0]).toMatch(
      /^CollectMode=inactive-or-failed$/m,
    );
    expect(read(unit)).toMatch(/^StandardError=journal$/m);
  });
  it("keeps manager roots scoped below a root-owned group-writable state parent", () => {
    const install = read("deploy/scripts/install-host.sh"),
      prepare = read("deploy/scripts/prepare-host.sh");
    for (const script of [install, prepare]) {
      expect(script).toContain(
        "install -d -o root -g latex-renderer -m 2770 /var/lib/latex-renderer",
      );
      expect(script).toContain(
        "install -d -o latex-renderer -g latex-renderer -m 2770 /var/lib/latex-renderer/storage",
      );
      expect(script).not.toContain(
        "-o latex-renderer -g latex-renderer -m 2770 /var/lib/latex-renderer /var/lib/latex-renderer/storage",
      );
    }
    const tmpfiles = read(
        "deploy/tmpfiles.d/latex-renderer-image-manager.conf",
      ),
      parent = "d /var/lib/latex-renderer 2770 root latex-renderer -",
      imageManager =
        "d /var/lib/latex-renderer-image-manager 2750 root latex-renderer -",
      updateManager =
        "d /var/lib/latex-renderer/update-manager 0750 latex-renderer-update latex-renderer -";
    expect(tmpfiles.indexOf(parent)).toBeLessThan(
      tmpfiles.indexOf(imageManager),
    );
    expect(tmpfiles.indexOf(imageManager)).toBeLessThan(
      tmpfiles.indexOf("/var/lib/latex-renderer-image-manager/tmp"),
    );
    expect(tmpfiles.indexOf(updateManager)).toBeLessThan(
      tmpfiles.indexOf("/var/lib/latex-renderer/update-manager/operations"),
    );
    expect(tmpfiles).toContain(
      "d /var/lib/latex-renderer/update-manager/staging 0700 latex-renderer-update latex-renderer -",
    );
    expect(install).toContain(
      "install -d -o root -g root -m 0711 /opt/latex-renderer/update-staging",
    );
  });
  it("does not enable unsupported AppArmor in the rootless production environment", () => {
    expect(read(".env.example")).not.toMatch(/^RENDERER_APPARMOR_PROFILE=/m);
    expect(read("deploy/scripts/prepare-host.sh")).toContain(
      "sed -i '/^RENDERER_APPARMOR_PROFILE=/d'",
    );
  });
  it("uses canonical cross-platform client download routes during deployment", () => {
    const script = read("deploy/scripts/deploy-production-release.sh");
    expect(script).toContain("/downloads/client");
    expect(script).toContain("/downloads/windows/install.ps1");
    expect(script).not.toContain("latex.example.com/client/manifest.json");
  });
  it("checks stable content on both unified local Web surfaces", () => {
    const script = read("deploy/scripts/deploy-production-release.sh");
    expect(script).toContain('data-public-page="home"');
    expect(script).toContain('data-page="dashboard"');
    expect(script).toContain('href="/downloads/client/latest.zip"');
    expect(script).toContain('data-rendering-status="online"');
    expect(script).not.toContain("grep -q 'クライアント登録'");
  });
  it("preflights local or remotely managed Tunnels and reconciles routes without restarting the connector", () => {
    const prepare = read("deploy/scripts/prepare-host.sh"),
      deploy = read("deploy/scripts/deploy-production-release.sh"),
      sync = read("deploy/scripts/sync-cloudflare-tunnel-config.mjs");
    expect(read("deploy/cloudflared/config.example.yml")).toContain(
      "REPLACE_WITH_TUNNEL_ID",
    );
    expect(prepare).toContain("CLOUDFLARED_CONFIG_FILE");
    expect(prepare).not.toContain("source_owner_home");
    expect(prepare).toContain("using the active remotely managed connector");
    expect(prepare).toContain("systemctl is-active --quiet cloudflared");
    expect(prepare).toContain("cloudflare)");
    expect(prepare.indexOf("deployment_mode=")).toBeLessThan(
      prepare.indexOf("cloudflared_config=${CLOUDFLARED_CONFIG_FILE"),
    );
    expect(sync).toContain('before.source !== "cloudflare"');
    expect(deploy).toContain("sync-cloudflare-tunnel-config.mjs");
    expect(deploy).not.toContain("systemctl restart cloudflared");
    expect(deploy).toContain("systemctl is-active --quiet cloudflared");
  });
  it("retrieves Wrangler credentials through the deployment user's pinned pnpm", () => {
    const script = read("deploy/scripts/sync-cloudflare-tunnel-config.mjs");
    expect(script).toMatch(/execFileSync\(\s*"pnpm",\s*\["exec", "wrangler"/);
    expect(script).not.toContain('execFileSync("corepack"');
  });
  it("deploys the production Gateway explicitly and smoke-tests its health route with each release", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      smoke = read("deploy/scripts/smoke-test-unified-origin.sh");
    expect(deploy).toContain(
      "@latex-renderer/gateway-worker exec wrangler deploy",
    );
    expect(smoke).toContain("/api/v1/health");
  });
  it("keeps production Gateway configuration outside the Git worktree", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      ignored = read(".gitignore");
    expect(deploy).toContain(
      "/etc/latex-renderer/gateway-worker.wrangler.jsonc",
    );
    expect(deploy).toContain(
      "Gateway Worker production configuration must be stored outside the Git worktree",
    );
    expect(deploy).toContain("root with mode 0600");
    expect(deploy).toContain(".wrangler.production.XXXXXX.jsonc");
    expect(ignored).toContain(
      "apps/gateway-worker/.wrangler.production.*.jsonc",
    );
  });
  it("preflights root-only Cloudflare deployment identifiers outside Git", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      example = read("deploy/deployment.env.example");
    expect(deploy).toContain("/etc/latex-renderer/deployment.env");
    expect(deploy).toContain(
      "Production deployment environment must be stored outside the Git worktree",
    );
    expect(deploy).toContain(
      "Production deployment environment must be owned by root with mode 0600",
    );
    expect(
      deploy.indexOf("deployment environment file not found"),
    ).toBeLessThan(deploy.indexOf("build:production-services"));
    expect(example).toContain("CLOUDFLARE_ACCOUNT_ID=REPLACE_WITH_ACCOUNT_ID");
    expect(example).toContain("CLOUDFLARE_TUNNEL_ID=REPLACE_WITH_TUNNEL_ID");
    expect(example).not.toContain("n624");
  });
  it("validates authentication profiles and secret permissions before builds or service quiescing", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      validator = read("deploy/scripts/validate-production-profile.mjs"),
      core = read("packages/server-setup-core/src/production-profile.mjs"),
      validation = "validate-production-profile.mjs";
    expect(deploy.indexOf(validation)).toBeLessThan(
      deploy.indexOf("build:production-services"),
    );
    expect(deploy.indexOf(validation)).toBeLessThan(
      deploy.indexOf("quiesce-image-manager.sh"),
    );
    expect(core).toContain(
      "AUTH_MODE=cloudflare-access requires DEPLOYMENT_MODE=cloudflare",
    );
    expect(core).toContain(
      "OIDC_ALLOWED_ALGORITHMS must be a unique asymmetric allowlist",
    );
    expect(validator).toContain("packages/server-setup-core/src/index.mjs");
    expect(validator).toContain("password authentication pepper");
    expect(validator).toContain("OIDC client secret");
    expect(validator).not.toContain("process.stdout.write(readFileSync");
    expect(deploy.indexOf("--profile-plan")).toBeLessThan(
      deploy.indexOf("auth-password-pepper"),
    );
    expect(deploy.indexOf("auth-password-pepper")).toBeLessThan(
      deploy.indexOf('"$environment_file" --plan)'),
    );
    expect(deploy).toContain('profile_plan" != "$verified_plan');
  });
  it("exercises secret-free structured CLI output in the production render smoke test", () => {
    const smoke = read("deploy/scripts/smoke-test-production.sh");
    expect(smoke).toContain('render "$temporary_root/project" --json');
    expect(smoke).toContain('value.command!=="render"');
    expect(smoke).toContain("/apiKey|uploadTicket|jobTicket/i");
    expect(smoke).toContain("smoke_user=latex-renderer");
    expect(smoke.match(/runuser -u "\$smoke_user"/g)).toHaveLength(2);
    expect(smoke).toContain('LATEX_RENDERER_ADMIN_GID="$smoke_gid"');
    for (const command of ["create", "revoke", "cleanup-jobs"])
      expect(smoke).toContain(`run_smoke_admin ${command}`);
    expect(smoke).toContain('API_KEY_PEPPER_FILE="$smoke_pepper"');
    expect(smoke).not.toContain('API_KEY_PEPPER_FILE="$pepper"');
    expect(smoke).toContain(
      'install -o "$smoke_user" -g "$smoke_group" -m 0400',
    );
    expect(smoke).toContain(
      '"$temporary_root/main.tex" "$temporary_root/project/main.tex"',
    );
    expect(smoke).not.toContain('> "$temporary_root/project/main.tex"');
    expect(smoke).toContain("Production smoke credential revocation failed");
  });
  it("binds the smoke credential to the same origin used for render and cleanup", () => {
    const smoke = read("deploy/scripts/smoke-test-production.sh");
    const render = smoke.split("run_smoke_render() {")[1]?.split("\n}")[0];
    expect(render).toContain('LATEX_RENDER_BASE_URL="$public_origin"');
    expect(render).toContain('XDG_CONFIG_HOME="$temporary_root/config"');
    expect(render).toContain("-u LATEX_RENDER_API_KEY -u LATEX_RENDER_PROFILE");
    expect(smoke).toContain("run_smoke_render auth login --api-key-stdin");
    expect(smoke).toContain(
      'run_smoke_render render "$temporary_root/project"',
    );
    expect(smoke).toContain('run_smoke_render jobs delete "$job_id"');
  });
  it("exercises the published cross-platform setup lifecycle in an isolated temporary root", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh");
    expect(deploy).toContain("client-install.mjs");
    expect(deploy).toContain("--skill-target none");
    expect(deploy).toContain("--mcp-target none");
    expect(deploy).toContain('latex-render" doctor --json');
    expect(deploy).toContain('value.command!=="setup.remove"');
    expect(deploy).toContain("/apiKey|uploadTicket|jobTicket|lrk_/i");
  });
  it("runs dependency-backed MCPB validation without root privileges", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh");
    expect(deploy).toContain(
      'runuser -u "$sync_user" -- "$LATEX_RENDERER_USER_NODE" \\\n  "$source_root/client/verify-mcpb.mjs"',
    );
    expect(deploy).not.toContain(
      '\n"$LATEX_RENDERER_DEPLOY_NODE" "$source_root/client/verify-mcpb.mjs"',
    );
  });
  it("proves the VPC-bound Gateway before removing configured legacy routes", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      gateway = read("apps/gateway-worker/wrangler.example.jsonc"),
      tunnel = read("deploy/scripts/sync-cloudflare-tunnel-config.mjs"),
      smoke = read("deploy/scripts/smoke-test-production.sh"),
      prepare = 'deploy/scripts/prepare-host.sh" "$release_id',
      gatewayDeploy = "gateway-worker exec wrangler deploy",
      renderSmoke = "smoke-test-production.sh",
      removeLegacy = "sync-cloudflare-tunnel-config.mjs";
    expect(gateway).toContain('"binding": "INTERNAL_API"');
    expect(gateway).toContain("00000000-0000-0000-0000-000000000000");
    expect(tunnel).toContain("CLOUDFLARE_LEGACY_HOSTNAMES");
    expect(tunnel).not.toContain("n624.jp");
    expect(deploy.indexOf(prepare)).toBeLessThan(deploy.indexOf(gatewayDeploy));
    expect(deploy.indexOf(gatewayDeploy)).toBeLessThan(
      deploy.indexOf(renderSmoke),
    );
    expect(deploy.indexOf(renderSmoke)).toBeLessThan(
      deploy.lastIndexOf(removeLegacy),
    );
    expect(smoke).toContain("PUBLIC_ORIGIN");
    expect(smoke).not.toContain("latex.example.com");
    expect(smoke).not.toContain("LATEX_RENDER_GATEWAY_URL");
  });
  it("keeps the VPC Internal API loopback-only without legacy Access configuration", () => {
    const server = read("apps/internal-api/src/server.ts"),
      app = read("apps/internal-api/src/app.ts"),
      configure = read("deploy/scripts/configure-host-access.sh");
    expect(server).toContain('hostname: "127.0.0.1"');
    expect(server).not.toContain("CLOUDFLARE_INTERNAL_");
    expect(app).not.toContain("Cf-Access-Jwt-Assertion");
    expect(configure).toContain("/^CLOUDFLARE_INTERNAL_AUDIENCE=/d");
  });
  it("deploys verified public Web assets with the deployment user's pnpm without rebuilding the client", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh");
    expect(deploy).toContain(
      "--filter @latex-renderer/public-web exec wrangler deploy",
    );
    expect(deploy).toContain(
      '--assets "$public_asset_root/apps/public-web/dist"',
    );
    expect(deploy).not.toContain(
      "--filter @latex-renderer/public-web run deploy",
    );
    const verify = deploy.indexOf("run_deployment_pnpm verify:mcpb");
    const prepare = deploy.indexOf(
      'run_deployment_pnpm exec node "$build_root/apps/public-web/build.mjs"',
    );
    const quiesce = deploy.indexOf(
      'sh "$source_root/deploy/scripts/quiesce-image-manager.sh"',
    );
    expect(verify).toBeGreaterThan(0);
    expect(prepare).toBeGreaterThan(verify);
    expect(quiesce).toBeGreaterThan(prepare);
    expect(deploy).toContain(
      'sync_pnpm_bin="$build_root/.deployment-tooling/bin"',
    );
    const guard = read("deploy/scripts/privileged-runtime.py");
    expect(guard).toContain(
      '"/usr/sbin/runuser", "-u", user, "--", "/usr/bin/env"',
    );
    expect(guard).toContain(
      'run(node, corepack, "prepare", manager, "--activate")',
    );
    expect(deploy).toContain('if [ ! -x "$sync_pnpm_bin/pnpm" ]');
    expect(deploy).toContain(
      'deployment-run "$sync_user" "$build_root" "$source_root" "$@"',
    );
    expect(guard).toContain(
      'run("/bin/sh", source + "/deploy/scripts/deployment-pnpm.sh"',
    );
    expect(deploy).toContain("run_deployment_pnpm install --frozen-lockfile");
    expect(deploy.indexOf("run_deployment_pnpm install")).toBeLessThan(
      deploy.indexOf(
        'sh "$source_root/deploy/scripts/quiesce-image-manager.sh"',
      ),
    );
    expect(deploy).not.toContain("/usr/local/bin/corepack pnpm");
  });
  it("builds production services and the client distribution before copying the immutable release", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      root = JSON.parse(read("package.json")) as {
        scripts: Record<string, string>;
      },
      build = "build:production-services",
      clientBuild = "build:client",
      prepare = 'prepare-host.sh" "$release_id';
    expect(root.scripts[build]).toContain("@latex-renderer/remote-mcp...");
    expect(root.scripts[build]).toContain("@latex-renderer/renderer-api...");
    expect(deploy).toContain(build);
    expect(deploy.indexOf(build)).toBeLessThan(deploy.indexOf(prepare));
    expect(deploy).toContain(clientBuild);
    expect(deploy.indexOf(build)).toBeLessThan(deploy.indexOf(clientBuild));
    expect(deploy.indexOf(clientBuild)).toBeLessThan(deploy.indexOf(prepare));
    expect(deploy).toContain('[ -f "$build_root/client-dist/manifest.json" ]');
  });
  it("waits for the privileged Update Manager socket without restarting its caller", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      wait = read("deploy/scripts/wait-update-manager-socket.sh");
    expect(deploy.match(/wait-update-manager-socket\.sh/g)).toHaveLength(2);
    expect(deploy).not.toContain(
      "systemctl restart latex-renderer-update-manager",
    );
    expect(wait).toContain("UPDATE_MANAGER_READY_ATTEMPTS");
    expect(wait).toContain("systemctl is-active --quiet");
    expect(wait).toContain('[ -S "$socket_path" ]');
    expect(wait).toContain('sleep "$retry_delay"');
  });
  it("defers rebuilding the configured Runtime for both updater and direct deployments", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      managerReady = "http_control ready latex-renderer-image-manager.service",
      consumers = "http_control restart latex-renderer-api.service";
    expect(deploy).not.toContain(
      'docker build --tag latex-renderer:texlive-2026 "$source_root/renderer"',
    );
    const ready = deploy.indexOf(managerReady);
    expect(ready).toBeGreaterThanOrEqual(0);
    const restore =
      'LATEX_RENDERER_RESTORE_LOCK_HELD=1 sh "$source_root/deploy/scripts/restore-managed-runtime.sh" --deployment-node "$LATEX_RENDERER_DEPLOY_NODE" "$@"';
    const lock = deploy.indexOf("\n  acquire_direct_mutation_lock\n");
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(deploy.indexOf("quiesce-image-manager.sh"));
    expect(deploy.indexOf("set -- --cold --defer-rebuild")).toBeGreaterThan(
      lock,
    );
    expect(
      deploy.indexOf("set -- --cold --bootstrap-initial-runtime"),
    ).toBeLessThan(deploy.indexOf(restore));
    expect(deploy.indexOf(restore)).toBeLessThan(ready);
    expect(deploy).not.toContain("reconcile-managed-runtime.mjs");
    expect(
      deploy.indexOf(
        "latex-renderer-image-refresh.timer",
        deploy.indexOf(consumers, ready),
      ),
    ).toBeGreaterThan(
      deploy.indexOf(
        "http_control restart latex-renderer-worker.service",
        ready,
      ),
    );
    expect(deploy).toContain("${UPDATE_MANAGER_STATE_ROOT:-}");
    expect(deploy).toContain("/var/lib/latex-renderer/update-manager");
    expect(deploy).toContain("${UPDATE_MANAGER_SOCKET:-}");
  });
  it("restores local services when deployment fails after Image Manager quiesce", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh");
    expect(deploy).toContain("deployment_quiesced=true");
    expect(deploy).toContain("restore_services_after_failure");
    expect(deploy).toContain(
      "Deployment did not finish; restoring local services",
    );
    expect(deploy).toContain("latex-renderer-admin-api.service");
    expect(deploy).toContain("latex-renderer-worker.service");
    expect(deploy).toContain("deployment_finished=true");
  });
  it("enables Remote MCP so it returns after a production host reboot", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh");
    const enable = deploy.slice(
      deploy.indexOf("http_control enable"),
      deploy.indexOf(
        "systemctl restart latex-renderer-worker.service",
        deploy.indexOf("http_control enable"),
      ),
    );
    expect(enable).toContain("latex-renderer-remote-mcp.service");
    const lifecycle = read("deploy/scripts/http-services.mjs");
    expect(lifecycle).toContain('run("enable", socket)');
    expect(read("deploy/systemd/latex-renderer-remote-mcp.socket")).toContain(
      "WantedBy=sockets.target",
    );
  });
  it("clears inherited setgid bits before rootless Docker reads temporary build trees", () => {
    for (const path of [
      "deploy/scripts/build-language-runtime.sh",
      "deploy/scripts/smoke-test-renderer-basic.sh",
      "deploy/scripts/smoke-test-renderer-svg.sh",
    ]) {
      expect(read(path)).toContain('chmod 00755 "$');
      expect(read(path)).not.toContain('chmod 0755 "$');
    }
    expect(
      read("deploy/systemd/latex-renderer-image-manager.service"),
    ).toContain("RestrictSUIDSGID=true");
  });
  it("allows public Worker Routes to converge before judging the production boundary", () => {
    const smoke = read("deploy/scripts/smoke-test-public-worker-boundary.sh");
    expect(smoke).toContain("LATEX_RENDER_BOUNDARY_ATTEMPTS");
    expect(smoke).toContain('sleep "$boundary_retry_delay"');
    expect(smoke).toContain("assert_worker legacy-client");
  });
  it("separates Cloudflare Access redirects from local OAuth browser authentication", () => {
    const smoke = read("deploy/scripts/smoke-test-public-worker-boundary.sh");
    expect(smoke).toContain("LATEX_RENDER_REMOTE_MCP_LOCAL_ORIGIN");
    expect(smoke).toContain("302|401|403)");
    expect(smoke).toContain('if [ "$public_status" = "401" ]; then');
    expect(smoke).toContain('"$remote_mcp_local_origin/oauth/authorize"');
    expect(smoke).toContain("A browser login is required");
    expect(smoke).toContain("Origin is not allowed");
    expect(smoke).toContain(
      "cross-origin rejection is covered by the Remote MCP integration tests",
    );
  });
  it("waits for the published client manifest and archive to converge to the local release", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      verify = read("deploy/scripts/verify-public-client-assets.mjs");
    expect(deploy).toContain("verify-public-client-assets.mjs");
    expect(deploy).toContain(
      'local_manifest_path="$source_root/client-dist/manifest.json"',
    );
    expect(verify).toContain(
      "published manifest does not match the local release manifest",
    );
    expect(verify).toContain("LATEX_RENDER_CLIENT_ASSET_ATTEMPTS");
  });
  it("keeps TeX image selection in rootless Image Manager instead of root Docker", () => {
    const prepare = read("deploy/scripts/prepare-host.sh"),
      manager = read("deploy/scripts/image-manager.mjs");
    expect(prepare).not.toContain("docker build");
    expect(prepare).toContain("saved Image Manager settings");
    expect(prepare).toContain("image-manager/docker-config");
    expect(prepare).toContain('-o "$worker_user" -g latex-renderer -m 0700');
    expect(manager).toContain("pullOrRebuildBase");
    expect(manager).toContain("reconcileDesired");
  });
  it("documents equivalent Web and CLI TeX update workflows", () => {
    const deployment = read("DEPLOYMENT.md");
    expect(deployment).toContain("/admin/tex-environment/");
    expect(deployment).toContain("n624-latex admin tex apply");
    expect(deployment).toContain("--image latest");
    expect(deployment).toContain("--image 2026-08-26");
    expect(deployment).toContain("--rebuild-if-missing on");
    expect(deployment).toContain("deploy-production-release.sh");
    expect(deployment).toContain("remain outside Git");
  });
  it("prunes old releases and dangling rootless images only after production verification", () => {
    const deploy = read("deploy/scripts/deploy-production-release.sh"),
      prune = read("deploy/scripts/prune-production-artifacts.sh"),
      smoke = "smoke-test-public-worker-boundary.sh",
      cleanup = "prune-production-artifacts.sh";
    expect(deploy.indexOf(smoke)).toBeLessThan(deploy.indexOf(cleanup));
    expect(prune).toContain("release-retention.mjs");
    expect(read("deploy/scripts/release-retention.mjs")).toMatch(
      /\.slice\(0,\s*3\)/,
    );
    expect(prune).toContain('active_release" != "$expected_release');
    expect(prune).toContain('tagged_image" != "$configured_image');
    expect(prune).toContain('docker "$@"');
    expect(prune).toContain("image prune --force");
    expect(prune).not.toContain("system prune");
  });
  it("keeps job trees removable by the cleanup service", () => {
    const prepare = read("deploy/scripts/prepare-host.sh"),
      compile = read("renderer/compile.sh");
    expect(prepare).toContain("-path '*/work*' -exec chmod g+rwx");
    expect(prepare).toContain("configure-renderer-storage-acl.sh");
    expect(prepare).not.toContain("chmod a+rwx");
    expect(compile).toContain("umask 0007");
    expect(compile).not.toContain("ensure_cleanup_access");
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      "setfacl -m",
    );
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      "subuid_base + container_uid - 1",
    );
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      "subgid_base + container_gid - 1",
    );
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      '"$container_uid" -gt "$subuid_count"',
    );
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      "o::---",
    );
    expect(read("deploy/scripts/configure-renderer-storage-acl.sh")).toContain(
      "d:o::---",
    );
    expect(read("deploy/scripts/install-host.sh")).toContain(
      "apt-get install -y acl",
    );
    expect(read("packages/zip-validation/src/index.ts")).toContain(
      "chmod(destination, 0o775)",
    );
    expect(read("apps/renderer-worker/src/job-processor.ts")).toContain(
      "chmod(work, 0o770)",
    );
  });
  it("uses a default-deny seccomp allowlist", () => {
    const profile = JSON.parse(read("deploy/security/seccomp.json")) as {
      defaultAction: string;
      syscalls: Array<{ action: string; names: string[] }>;
    };
    expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
    expect(
      profile.syscalls.some(
        (rule) =>
          rule.action === "SCMP_ACT_ALLOW" && rule.names.includes("execve"),
      ),
    ).toBe(true);
  });
  it("pins and verifies TeX Live build inputs", () => {
    const dockerfile = read("renderer/Dockerfile");
    expect(dockerfile).toContain("tlnet-archive/2026/08/12/tlnet");
    expect(dockerfile).toContain("sha512sum --check --strict");
    expect(dockerfile).toContain("gpgv --keyring");
    expect(dockerfile).toContain("build-provenance.json");
    expect(dockerfile).not.toContain(
      "mirror.ctan.org/systems/texlive/tlnet/install-tl-unx",
    );
  });
});

describe("production deployment of service limits", () => {
  const driver = read("deploy/scripts/deploy-production-release.sh");
  const section = (from: string, to: string) => {
    const start = driver.indexOf(from);
    const end = driver.indexOf(to, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return driver.slice(start, end);
  };

  it.skipIf(process.platform === "win32").each([
    { enabled: true, state: "active", socket: true, web: "web" },
    { enabled: true, state: "inactive", socket: true, web: "admin-web" },
    { enabled: true, state: "inactive", socket: false, web: "web" },
    { enabled: true, state: "failed", socket: true, web: "web" },
    { enabled: true, state: "activating", socket: true, web: "web" },
    { enabled: false, state: "active", socket: true, web: "web" },
    { enabled: false, state: "inactive", socket: true, web: "web" },
  ])(
    "refreshes limits with $web and agent enabled=$enabled state=$state socket=$socket",
    ({ enabled, state, socket, web }) => {
      const stoppedByHand = enabled && state === "inactive" && socket;
      const guard = section(
        "agent_unit=latex-renderer-",
        'sh "$source_root/deploy/scripts/quiesce-image-manager.sh"',
      );
      const restart = section(
        "http_control enable latex-renderer-api.service",
        "systemctl enable --now \\",
      );
      const cleanup = section(
        '  if [ -n "${agent_guard:-}" ]; then',
        '  if [ "$direct_mutation_lock"',
      );
      const result = execFileSync(
        "/bin/sh",
        [
          "-ec",
          `
      source_root=$PWD
      deployment_mode=standalone
      web_service=latex-renderer-${web}.service
      agent_guard=
      systemctl() {
        case "$1" in
          is-enabled) [ "$3" = latex-renderer-public-mcp-agent.service ] && ${enabled} ;;
          is-active)
            case "$3" in
              latex-renderer-public-mcp-agent.service) [ ${state} = active ] ;;
              latex-renderer-remote-mcp.socket) ${socket} ;;
            esac ;;
          show) echo ${state} ;;
          *) echo "$*" ;;
        esac
      }
      http_control() { echo "$*"; }
      mkdir() { :; }
      rm() { echo "cleanup $*"; }
      ${guard.replace('> "$agent_guard"', "")}
      ${restart}
      ${cleanup}
    `,
        ],
        { encoding: "utf8" },
      );
      expect(result).toContain(
        `restart latex-renderer-api.service latex-renderer-internal-api.service latex-renderer-admin-api.service latex-renderer-${web}.service latex-renderer-remote-mcp.service`,
      );
      expect(result).toContain(
        "\nrestart latex-renderer-standalone-gateway.service",
      );
      expect(result).toContain(
        "try-restart latex-renderer-public-mcp-gateway.service",
      );
      expect(
        result
          .split("\n")
          .filter((line) => line.endsWith("public-mcp-agent.service")),
      ).toEqual(
        enabled && !stoppedByHand
          ? ["try-restart latex-renderer-public-mcp-agent.service"]
          : [],
      );
      expect(result.includes("ConditionPathExists=")).toBe(stoppedByHand);
      if (stoppedByHand) {
        expect(result).toMatch(
          /ConditionPathExists=!\/proc\/\d+\ndaemon-reload\n/,
        );
        expect(result).toMatch(/cleanup .*\.conf\ndaemon-reload\n$/);
      }
    },
  );
});
