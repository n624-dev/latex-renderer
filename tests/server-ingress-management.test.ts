import { immutableLocation } from "../packages/server-setup-core/src/public-static-nginx.mjs";
import {
  inspectOnlineIngress,
  ingressPolicy,
} from "../deploy/scripts/ingress-management-host.mjs";
import {
  ServerInstallStore,
  type InstallationSlot,
} from "../deploy/scripts/server-install-store.mjs";
import {
  custom,
  lan,
  snapshot,
  online,
  execution,
  unit,
  fragment,
  environment,
  client,
  nginx,
} from "./fixtures/online-ingress.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  classifyIngressManagement as classify,
  decodeIngressManagementRecord as decode,
  encodeIngressManagementRecord as encode,
  generateManagedIngressFiles,
} from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  renderIngressCandidate,
  renderLegacyIngressNginx,
} from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { validateServerIngressReview } from "../packages/server-setup-core/src/ingress-review.mjs";
import {
  renderGatewayRateZones,
  renderPublicLocations,
} from "../packages/server-setup-core/src/public-routing-nginx.mjs";

// The checked-in operator fixture matches v1.7.2. Reproduce only its shared
// locations, with the exact joins from that tag's ingress-nginx.mjs:
// no gap before MCP, both health and static literals start and end with LF.
const example = readFileSync(
  new URL("./fixtures/nginx-v1.7.2.conf", import.meta.url),
  "utf8",
);
const lines = example.split("\n");
const oldLocations = [
  ...lines.slice(39, 44),
  ...lines.slice(45, 66),
  "",
  ...lines.slice(66, 87),
  "",
  lines[87],
].join("\n");
// Frozen wrapped bytes from the last unversioned standalone template.
// Earlier versions differ only in the gateway block and public locations.
function frozen(ingress: typeof custom | typeof lan) {
  return readFileSync(
    new URL(
      `./fixtures/ingress-v1.11.0-rc.2-${ingress.tlsProvider}.conf`,
      import.meta.url,
    ),
    "utf8",
  );
}
const previous = frozen(custom);
const unversionedLocations = previous.slice(
  previous.indexOf("  location = /api/v1/render-tickets"),
  previous.lastIndexOf("\n}\n\n}\n"),
);
const beforeFonts = unversionedLocations
  .split("\n")
  .filter((line: string) => !line.includes("/api/v1/fonts"))
  .join("\n");
const beforeCompression =
  beforeFonts.slice(0, beforeFonts.indexOf("  gzip off;")) +
  oldLocations.slice(oldLocations.indexOf("  location @latex_renderer_web"));

describe.each([custom, lan])("$tlsProvider ingress management", (ingress) => {
  const host = snapshot(ingress);
  const { config, record } = host;
  const peer = ingress === custom ? "$realip_remote_addr" : "$remote_addr";
  const legacyConfig = frozen(ingress);
  const gateway = legacyConfig.slice(
    legacyConfig.indexOf("map $http_authorization"),
    legacyConfig.indexOf("\n\nserver {"),
  );
  const oldest = legacyConfig
    .replace(
      gateway,
      `limit_req_zone ${peer} zone=latex_renderer_api:10m rate=120r/m;`,
    )
    .replace(unversionedLocations, oldLocations);

  it("adds only versioned zones, immutable assets, private OIDC locations and the local challenge to frozen standalone bytes", () => {
    expect(renderGatewayRateZones(peer)).toBe(gateway);
    expect(renderPublicLocations()).toBe(unversionedLocations);
    expect(renderLegacyIngressNginx(ingress)).toBe(legacyConfig);
    const oidc = ["start", "callback"].map(
      (endpoint) => `  location = /auth/oidc/${endpoint} {
    access_log off;
    error_log /dev/null emerg;
    client_max_body_size 256;
    client_body_buffer_size 1k;
    client_body_in_file_only off;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_cache off;
    proxy_buffering off;
    proxy_max_temp_file_size 0;
    proxy_buffer_size 32k;
    proxy_buffers 4 32k;
    proxy_pass http://127.0.0.1:3102;
  }`,
    );
    const production = legacyConfig
      .replaceAll(
        " @latex_renderer_web;\n    add_header Strict-Transport-Security",
        " @latex_renderer_web;\n    error_page 416 = @latex_renderer_static_range_error;\n    add_header Strict-Transport-Security",
      )
      .replace(
        "\n  location / { proxy_pass",
        immutableLocation + "\n  location / { proxy_pass",
      )
      .replace(
        /latex_renderer_(connections|login|api_client|api_probe)(?=[: ])/g,
        "$&_v1_13_0",
      )
      .replace("  location ~ ^/auth(", oidc.join("\n") + "\n$&");
    const marker = createHash("sha256").update(production).digest("hex");
    const hostname = new URL(ingress.publicOrigin).hostname;
    expect(config.contents).toBe(
      production
        .replace(
          "\nserver {",
          `
geo ${peer} $latex_renderer_local_probe {
  default 0;
  ${ingress.listenAddress} 1;
}
map "$latex_renderer_local_probe:$http_x_latex_renderer_template" $latex_renderer_nonce {
  default "";
  "~^1:${marker}:([0-9a-f]{32})$" $1;
}
server {`,
        )
        .replace(
          "  if ($latex_renderer_ingress_allowed",
          '  set $latex_renderer_proof "";\n  if ($latex_renderer_ingress_allowed',
        )
        .replace(
          `  if ($host != ${hostname}) { return 421; }`,
          `  if ($host != ${hostname}) {
    set $latex_renderer_proof $latex_renderer_nonce;
    return 421;
  }
  add_header X-Latex-Renderer-Template $latex_renderer_proof always;
  proxy_set_header X-Latex-Renderer-Template "";
  proxy_hide_header X-Latex-Renderer-Template;`,
        ),
    );
  });

  it("binds the exact wrapped output and only stores version and digests", () => {
    const decoded = decode(record.contents);
    expect(decoded.inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(decoded).toStrictEqual({
      format: 1,
      templateVersion: "1.13.0",
      configSha256: createHash("sha256").update(config.contents).digest("hex"),
      inputSha256: createHash("sha256")
        .update(JSON.stringify(validateServerIngressReview(ingress)))
        .digest("hex"),
    });
    expect(classify(host).status).toBe("managed");
  });

  it.each([
    ["1.7.2", oldest],
    ["1.8.0", legacyConfig.replace(unversionedLocations, beforeCompression)],
    ["1.10.1", legacyConfig.replace(unversionedLocations, beforeFonts)],
    ["1.11.0-rc.2", legacyConfig],
    ["1.13.0", config.contents],
  ])(
    "requires first confirmation for exact %s bytes",
    (templateVersion, contents) => {
      const legacy = { ...host, config: { ...config, contents }, record: null };
      expect(classify(legacy)).toEqual({
        status: "confirmation-required",
        templateVersion,
      });
      const original = {
        format: 1,
        templateVersion,
        configSha256: createHash("sha256").update(contents).digest("hex"),
        // Pin the canonical input digests independently of today's validator.
        inputSha256:
          ingress === custom
            ? "9bbb7250e86f03eabb32c6c2b5398b192a99b1970b813ae94510f5812467be1b"
            : "0b39915bf65b92154f638bae5838ab1cbeedcf959dbc251e8c1f92b2c7388832",
      };
      for (const disabledId of [undefined, "a".repeat(64)]) {
        const saved = JSON.stringify({ ...original, disabledId }) + "\n";
        expect(
          classify({ ...legacy, record: { ...record, contents: saved } }),
        ).toEqual({
          status: disabledId ? "disabled" : "managed",
          templateVersion,
        });
      }
      if (contents !== config.contents)
        expect(classify({ ...legacy, record }).status).toBe("unmanaged");
      for (const edited of [
        "\uFEFF" + contents,
        contents.slice(0, -1),
        contents.replace("return 404;", "return 403;"),
        contents + "# manual\n",
      ]) {
        for (const saved of [record, null])
          expect(
            classify({
              ...host,
              config: { ...config, contents: edited },
              record: saved,
            }).status,
          ).toBe("unmanaged");
      }
    },
  );

  it("rejects operator, mixed-generation and other-provider bytes", () => {
    for (const contents of [
      example,
      legacyConfig.replace(unversionedLocations, oldLocations),
      config.contents.replace("_v1_13_0", ""),
      legacyConfig.replace("connections:", "connections_v1_13_0:"),
      snapshot(ingress === custom ? lan : custom).config.contents,
    ])
      expect(
        classify({ ...host, config: { ...config, contents }, record: null })
          .status,
      ).toBe("unmanaged");
  });
});

const customLan = {
  ...custom,
  publicOrigin: "https://latex.example:54443",
  accessScope: "lan",
  listenAddress: lan.listenAddress,
  allowedNetworks: lan.allowedNetworks,
};

const customLan6 = {
  ...customLan,
  listenAddress: "fd12:3456::2",
  allowedNetworks: ["fd12:3456::/64"],
};
const automaticLan6 = {
  ...lan,
  listenAddress: customLan6.listenAddress,
  allowedNetworks: customLan6.allowedNetworks,
  publicOrigin: "https://fd12-3456-0000-0000-0000-0000-0000-0002.lan.example",
  lanHttps: {
    ...lan.lanHttps,
    provider: { ...lan.lanHttps.provider, address: customLan6.listenAddress },
  },
};

describe.each([
  { ingress: custom, loopback: "127.0.0.1" },
  { ingress: customLan, loopback: "127.0.0.1" },
  { ingress: { ...custom, listenAddress: "::1" }, loopback: "127.0.0.1" },
  { ingress: customLan6, loopback: "[::1]" },
  { ingress: lan, loopback: "127.0.0.1" },
  { ingress: automaticLan6, loopback: "127.0.0.1" },
])(
  "$ingress.tlsProvider candidate for $ingress.listenAddress",
  ({ ingress, loopback }) => {
    const { nginx } = generateManagedIngressFiles(ingress);
    const evidence = snapshot(ingress);
    it.each([49152, 65535])(
      "changes only the endpoint and private paths on port %i",
      (port) => {
        const root = `/run/latex-renderer-ingress-candidate-${port}`;
        const expected = nginx
          .replace(
            /^ {2}listen \S+?(?= ssl http2;|;)/m,
            `  listen ${loopback}:${port}`,
          )
          .replace("/run/latex-renderer-ingress/nginx.pid", `${root}/nginx.pid`)
          .replace("/var/lib/latex-renderer/ingress/client", `${root}/client`)
          .replace(
            "/var/lib/latex-renderer/ingress/proxy;",
            `${root}/proxy;
fastcgi_temp_path ${root}/fastcgi;
uwsgi_temp_path ${root}/uwsgi;
scgi_temp_path ${root}/scgi;`,
          );
        const candidate = renderIngressCandidate(ingress, port);
        expect(candidate).toBe(expected);
        expect(candidate.match(/^ {2}listen .*;$/gm)).toEqual([
          `  listen ${loopback}:${port}${ingress.tlsProvider === "automatic" ? "" : " ssl http2"};`,
        ]);
        expect(
          classify({
            ...evidence,
            config: { ...evidence.config, contents: candidate },
            record: null,
          }).status,
        ).toBe("unmanaged");
      },
    );

    it("defines and uses exactly four versioned zones", () => {
      const zones = ["connections", "login", "api_client", "api_probe"].map(
        (name) => `latex_renderer_${name}_v1_13_0`,
      );
      const definitions = Array.from(
        nginx.matchAll(/^limit_(?:conn|req)_zone \S+ zone=(\w+):/gm),
        (m) => m[1],
      );
      const references = Array.from(
        nginx.matchAll(/limit_(?:conn |req zone=)(\w+) /g),
        (m) => m[1],
      );
      expect(definitions).toEqual(zones);
      expect(new Set(references)).toEqual(new Set(zones));
    });
  },
);

it.each([
  { ingress: customLan, network: "10.0.0.0/24" },
  { ingress: customLan6, network: "fd12:3456::/64" },
])(
  "keeps custom LAN restricted to the reviewed socket peers on $network",
  ({ ingress, network }) => {
    const candidate = renderIngressCandidate(ingress, 50000);
    expect(candidate).toContain(
      `geo $realip_remote_addr $latex_renderer_ingress_allowed {\n  default 0;\n  ${network} 1;\n}`,
    );
    expect(candidate).toContain(
      "if ($latex_renderer_ingress_allowed = 0) { return 403; }",
    );
    expect(candidate).not.toMatch(/set_real_ip_from|real_ip_header/);
  },
);

it("keeps the IPv6 LAN bridge handoff on IPv4 loopback", () => {
  const candidate = renderIngressCandidate(automaticLan6, 50000);
  expect(candidate).toContain(
    "geo $remote_addr $latex_renderer_ingress_allowed {\n  default 0;\n  fd12:3456::/64 1;\n}",
  );
  expect(candidate).toContain(
    "  set_real_ip_from 127.0.0.1;\n  real_ip_header X-Latex-Renderer-Lan-Peer;\n  real_ip_recursive off;",
  );
});

it("rejects unsafe candidate ports and unreviewed settings", () => {
  for (const port of [
    0,
    443,
    3180,
    49151,
    65536,
    50000.5,
    NaN,
    Infinity,
    "50000",
    "50000;\ninclude x",
    { port: 50000, path: "/tmp/x" },
    null,
    undefined,
  ])
    expect(() => renderIngressCandidate(custom, port)).toThrow();
  expect(() => renderIngressCandidate(customLan, 54443)).toThrow();
  for (const input of [
    { ...custom, pid: "/other" },
    { ...custom, directives: "include x;" },
    { ...custom, listenAddress: "127.0.0.1;\nlisten 80" },
    { ...customLan, allowedNetworks: ["127.0.0.0/8"] },
    { ...customLan6, allowedNetworks: ["fd12:3457::/64"] },
    { ...customLan6, allowedNetworks: ["fd12:3456::/64", "::1/128"] },
    { ...lan, listenAddress: "10.0.0.3" },
    { ...lan, lanHttps: { ...lan.lanHttps, termsAccepted: false } },
    {
      format: 1,
      mode: "cloudflare",
      accessScope: "internet",
      tlsProvider: "cloudflare",
      publicOrigin: "https://example.com",
    },
  ])
    expect(() => renderIngressCandidate(input, 50000)).toThrow();
});

const host = snapshot(custom);
const saved = host.record.contents;
it("canonicalizes input order and origins and rejects unreviewed fields", () => {
  const reversed = Object.fromEntries(Object.entries(custom).reverse());
  expect(decode(saved).inputSha256).toBe(
    createHash("sha256").update(JSON.stringify(custom)).digest("hex"),
  );
  expect(encode({ ...reversed, publicOrigin: "https://LOCALHOST:8443/" })).toBe(
    saved,
  );
  expect(() => encode({ ...custom, privateKey: "secret" })).toThrow();
});

it("rejects invalid deployment, provider mismatch and same-output input drift", () => {
  const automatic = snapshot(lan);
  const changed = { ...lan, lanHttps: { ...lan.lanHttps, issuerId: "other" } };
  expect(snapshot(changed).config.contents).toBe(automatic.config.contents);
  expect(classify({ ...automatic, ingress: changed }).status).toBe("unmanaged");
  for (const ingress of [
    { ...lan, listenAddress: "10.0.0.3" },
    { ...custom, mode: "external" },
    {
      format: 1,
      mode: "cloudflare",
      accessScope: "internet",
      tlsProvider: "cloudflare",
      publicOrigin: "https://example.com",
    },
    { ...custom, publicOrigin: "https://localhost" },
  ])
    expect(classify({ ...host, ingress, record: null }).status).toBe(
      "unmanaged",
    );
});

it("never falls back to legacy on missing evidence, malformed or stale records", () => {
  const parsed = decode(saved);
  for (const contents of [
    "",
    "{",
    "null",
    "[]",
    saved.repeat(30),
    saved.replace("{", '{"format":1,'),
    ...[
      { format: 2 },
      { templateVersion: "future" },
      { extra: true },
      { inputSha256: null },
      { configSha256: "x" },
    ].map((change) => JSON.stringify({ ...parsed, ...change }) + "\n"),
  ]) {
    expect(() => decode(contents)).toThrow();
    expect(
      classify({ ...host, record: { ...host.record, contents } }).status,
    ).toBe("unmanaged");
  }
  for (const key of ["configSha256", "inputSha256"]) {
    const contents =
      JSON.stringify({ ...parsed, [key]: "0".repeat(64) }) + "\n";
    expect(
      classify({ ...host, record: { ...host.record, contents } }).status,
    ).toBe("unmanaged");
  }
  expect(classify({ ...host, record: undefined }).status).toBe("unmanaged");
});

it("checks both files and the dedicated service even for exact matches", () => {
  for (const change of [
    { uid: 1 },
    { gid: 902 },
    { mode: 0o644 },
    { mode: 0o4640 },
    { path: "/elsewhere" },
    { parentsVerified: false },
    { type: "symlink" },
    { type: "directory" },
    { nlink: 2 },
  ]) {
    expect(
      classify({ ...host, record: { ...host.record, ...change } }).status,
    ).toBe("unmanaged");
    for (const record of [host.record, null])
      expect(
        classify({ ...host, record, config: { ...host.config, ...change } })
          .status,
      ).toBe("unmanaged");
  }
  for (const record of [host.record, null]) {
    for (const change of [
      { manualOverride: true },
      { manualOverride: undefined },
      { rendererGid: 0 },
      { service: undefined },
      ...[
        { unit: "nginx.service" },
        { configPath: "/etc/nginx/nginx.conf" },
        { active: false },
        { verified: false },
      ].map((value) => ({ service: { ...host.service, ...value } })),
    ])
      expect(classify({ ...host, record, ...change }).status).toBe("unmanaged");
  }
});

describe("online ingress evidence", () => {
  it.each([custom, lan])(
    "derives $tlsProvider from fixed settings and distinguishes absence from failure",
    async (ingress) => {
      const { io, slots, files } = online(ingress);
      expect((await inspectOnlineIngress(false, io)).status).toBe("managed");
      expect(slots.map(({ path, gid, mode }) => [path, gid, mode])).toEqual([
        [environment, 901, 0o640],
        [client, 901, 0o640],
        [fragment, 0, 0o644],
        [host.config.path, 901, 0o640],
        [host.record.path, 0, 0o600],
      ]);
      files.set(host.record.path, null);
      expect((await inspectOnlineIngress(false, io)).status).toBe(
        "confirmation-required",
      );
      files.delete(host.record.path);
      expect(await inspectOnlineIngress(false, io)).toEqual({
        status: "unmanaged",
      });
    },
  );

  it("rejects ambiguous settings, LAN drift, manual policy and changed files", async () => {
    const { io, files, env } = online(lan);
    for (const override of [true, undefined])
      expect(await inspectOnlineIngress(override, io)).toEqual({
        status: "unmanaged",
      });
    for (const [path, value] of [
      [fragment, "edited"],
      [environment, env + "AUTH_MODE=password\n"],
      [environment, env.replace("10.0.0.0/24", "10.0.0.0/16")],
      [client, null],
      [host.config.path, null],
      [host.record.path, "{}"],
    ] as const) {
      const fixture = online(lan);
      fixture.files.set(path, value);
      expect(await inspectOnlineIngress(false, fixture.io)).toEqual({
        status: "unmanaged",
      });
    }
    files.set(host.record.path, null);
    expect(
      await inspectOnlineIngress(false, {
        ...io,
        run: () => "latex-renderer:x:901:\nother:x:3:\n",
      }),
    ).toEqual({ status: "unmanaged" });
  });

  it("rejects a unit that becomes stale during inspection", async () => {
    const { io, properties } = online();
    const run = (path: string, args: string[]) => {
      const response = io.run(path, args);
      if (args.at(-1) === "ExecStartEx") properties.NeedDaemonReload = true;
      return response;
    };
    expect(await inspectOnlineIngress(false, { ...io, run })).toEqual({
      status: "unmanaged",
    });
  });

  it.each([
    { Id: "nginx.service" },
    { FragmentPath: "/run/systemd/system/" + unit },
    { ActiveState: "inactive" },
    { LoadState: "masked" },
    { SubState: "exited" },
    { DropInPaths: ["override.conf"] },
    { NeedDaemonReload: true },
    { Transient: true },
    { User: "root" },
    { Group: undefined },
    { MainPID: 124 },
    { ExecStartEx: execution(nginx, "-c", "/etc/nginx/nginx.conf") },
    { ExecStartPreEx: [] },
    { ExecReloadEx: execution("/bin/true") },
  ])("rejects unexpected effective state %j", async (change) => {
    const { properties, io } = online();
    Object.assign(properties, change);
    expect(await inspectOnlineIngress(false, io)).toEqual({
      status: "unmanaged",
    });
  });
});

function policyFixture(
  ingress: typeof custom | typeof lan = custom,
  check?: () => Promise<unknown>,
) {
  const fixture = online(ingress);
  const { files, io } = fixture;
  let locked = false;
  const writes: string[] = [];
  const state = {
    beforeRename: (): void | Promise<void> => {},
    busy: false,
    machineId: "fixture-host",
  };
  const audits: unknown[] = [];
  const policy = ingressPolicy({
    audit(entry: unknown) {
      audits.push(entry);
      return Promise.resolve("recorded" as const);
    },
    ...io,
    async lock<T>(operation: () => Promise<T>) {
      expect(locked).toBe(false);
      locked = true;
      try {
        return await operation();
      } finally {
        locked = false;
      }
    },
    async idle() {
      if (state.busy) throw new Error("recovery pending");
      await check?.();
    },
    key: () => Promise.resolve(Buffer.alloc(32, 42)),
    release: () => Promise.resolve("fixture-release"),
    machine: () => Promise.resolve(state.machineId),
    async write(
      _store: unknown,
      slot: InstallationSlot,
      value: string,
      verify: () => Promise<void>,
    ) {
      expect(locked).toBe(true);
      expect(slot).toMatchObject({
        path: host.record.path,
        mode: 0o600,
        gid: 0,
      });
      await state.beforeRename();
      await verify();
      writes.push(slot.path);
      files.set(slot.path, value);
    },
  });
  return { ...fixture, policy, writes, state, audits };
}

describe("administrator ingress policy", () => {
  it.each(["adopt", "disable", "enable"] as const)(
    "preserves the policy on a late journal conflict during %s",
    async (action) => {
      const root = await mkdtemp(join(tmpdir(), "policy-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const guard = new ServerInstallStore(root, {}, process.getuid?.() ?? 0);
      vi.spyOn(guard, "parents").mockResolvedValue(undefined);
      vi.spyOn(guard, "journalSlot").mockReturnValue({
        ...guard.journalSlot(),
        gid: process.getgid?.() ?? 0,
      });
      const { policy, files, writes, state, audits } = policyFixture(
        custom,
        () => guard.checkSetupJournals(),
      );
      if (action === "adopt") files.set(host.record.path, null);
      if (action === "enable") {
        const { approval } = await policy.preview("disable");
        await policy.apply("disable", approval);
        writes.length = audits.length = 0;
      }
      const { approval } = await policy.preview(action);
      const before = [...files];
      for (const name of [
        "journal.json",
        "journal.json.server-setup-tmp",
        "ingress-reload.json",
        "ingress-reload.json.server-setup-tmp",
      ]) {
        const path = join(root, name);
        state.beforeRename = () =>
          writeFile(path, "interrupted", { mode: 0o600 });
        await expect(policy.apply(action, approval)).rejects.toMatchObject({
          code: "RECOVERY_REQUIRED",
        });
        expect(await readFile(path, "utf8")).toBe("interrupted");
        expect([...files]).toEqual(before);
        expect(writes).toEqual([]);
        expect(audits).toEqual([]);
        await rm(path);
      }
      state.beforeRename = () => {};
      await policy.apply(action, approval);
      expect(writes).toEqual([host.record.path]);
    },
  );
  it.each([custom, lan])(
    "adopts the exact older $tlsProvider generation only once",
    async (ingress) => {
      const { policy, files, writes, audits } = policyFixture(ingress);
      const older = frozen(ingress).replace(unversionedLocations, beforeFonts);
      files.set(host.record.path, null);
      files.set(host.config.path, older);
      const preview = await policy.preview("adopt");
      expect(preview).toMatchObject({
        status: "confirmation-required",
        templateVersion: "1.10.1",
      });
      expect(writes).toEqual([]);
      await expect(policy.apply("adopt", "")).rejects.toThrow();
      await expect(policy.apply("disable", preview.approval)).rejects.toThrow();
      expect(writes).toEqual([]);
      await policy.apply("adopt", preview.approval);
      expect(decode(files.get(host.record.path) ?? "")).toEqual({
        ...decode(encode(ingress)),
        templateVersion: "1.10.1",
        configSha256: createHash("sha256").update(older).digest("hex"),
      });
      expect(await policy.status()).toEqual({
        status: "managed",
        templateVersion: "1.10.1",
      });
      await expect(policy.apply("adopt", preview.approval)).rejects.toThrow();
      expect(audits).toMatchObject([
        {
          action: "server.settings.applied",
          result: "success",
          metadata: {
            scope: "ingress",
            policyAction: "adopt",
            changes: [
              {
                name: "ingress.management",
                before: "confirmation-required",
                after: "managed",
              },
            ],
          },
        },
      ]);
      expect(JSON.stringify(audits)).not.toContain(preview.approval);
      expect(writes).toEqual([host.record.path]);
      expect(files.get(host.config.path)).toBe(older);
    },
  );

  it("requires a new approval to undo each opt-out", async () => {
    const { policy, files, io } = policyFixture();
    const disable = () =>
      policy
        .preview("disable")
        .then(({ approval }) => policy.apply("disable", approval));
    await disable();
    expect((await inspectOnlineIngress(false, io)).status).toBe("disabled");
    await expect(policy.preview("adopt")).rejects.toThrow();
    const { approval } = await policy.preview("enable");
    await policy.apply("enable", approval);
    expect(files.get(host.record.path)).toBe(saved);
    await disable();
    await expect(policy.apply("enable", approval)).rejects.toThrow();
    expect((await inspectOnlineIngress(false, io)).status).toBe("disabled");
  });

  it("rejects changed inputs even with identical bytes, another eligible generation and late service drift", async () => {
    const { policy, files, env, properties, writes, state } =
      policyFixture(lan);
    files.set(host.record.path, null);
    const { approval } = await policy.preview("adopt");
    const apply = () => policy.apply("adopt", approval);
    state.busy = true;
    await expect(apply()).rejects.toThrow("recovery pending");
    state.busy = false;
    const clientFile = files.get(client) ?? "";
    files.set(
      environment,
      env.replace("INGRESS_LAN_ISSUER=local", "INGRESS_LAN_ISSUER=other"),
    );
    files.set(
      client,
      clientFile.replace('"issuerId":"local"', '"issuerId":"other"'),
    );
    await expect(apply()).rejects.toThrow();
    files.set(environment, env);
    files.set(client, clientFile);
    const config = snapshot(lan).config.contents;
    files.set(
      host.config.path,
      frozen(lan).replace(unversionedLocations, beforeFonts),
    );
    await expect(apply()).rejects.toThrow();
    files.set(host.config.path, config);
    files.set(host.record.path, "{}");
    await expect(apply()).rejects.toThrow();
    files.set(host.record.path, null);
    state.beforeRename = () => {
      properties.NeedDaemonReload = true;
    };
    await expect(apply()).rejects.toThrow();
    expect(properties.NeedDaemonReload).toBe(true);
    expect(writes).toEqual([]);
  });
});
