import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import {
  assertServerSetupSockets,
  ingressListenerChanged,
} from "../deploy/scripts/server-setup-network.mjs";
import { installationIngressNeedsRepair } from "../deploy/scripts/server-setup-initial-host.mjs";
import { validateServerIngressReview } from "../packages/server-setup-core/src/index.mjs";
const ingress = validateServerIngressReview({
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost",
  accessScope: "local",
  listenAddress: "127.0.0.1",
  tlsProvider: "custom",
});
const row = (address: string, port: number) =>
  `LISTEN 0 512 ${address}:${port} 0.0.0.0:*`;
const automatic = validateServerIngressReview({
  ...ingress,
  accessScope: "lan",
  listenAddress: "192.168.1.50",
  allowedNetworks: ["192.168.1.0/24"],
  publicOrigin: "https://192-168-1-50.lan.example.test",
  tlsProvider: "automatic",
  lanHttps: {
    format: 1,
    issuerId: "zerossl",
    termsAccepted: true,
    provider: {
      format: 1,
      provider: "akebi-local-acme",
      serverOrigin: "https://akebi.example.test",
      lanDomain: "lan.example.test",
      address: "192.168.1.50",
      keylessFallback: false,
    },
  },
});
describe("read-only prepared-host network boundary", () => {
  it("checks a new LAN backend as free rather than requiring it to exist", () => {
    const sockets = [3100, 3101, 3102, 3103, 3104, 3105, 3110]
      .map((port) => row("127.0.0.1", port))
      .join("\n");
    expect(() =>
      assertServerSetupSockets(sockets, automatic, {
        requireInternal: true,
        lanBackend: { allowMissing: true },
      }),
    ).not.toThrow();
    expect(() =>
      assertServerSetupSockets(
        sockets + "\n" + row("127.0.0.1", 3180),
        automatic,
        { requireInternal: true, lanBackend: { allowMissing: true } },
      ),
    ).toThrow("3180 is occupied");
    expect(() =>
      assertServerSetupSockets(sockets, automatic, { requireInternal: true }),
    ).toThrow("unavailable");
    expect(() =>
      assertServerSetupSockets(
        sockets + "\n" + row("127.0.0.1", 3180),
        automatic,
        { requireInternal: true },
      ),
    ).not.toThrow();
  });
  it("permits a missing LAN backend during repair and requires the managed IPv4 listener after publication", async () => {
    const sockets = [3100, 3101, 3102, 3103, 3104, 3105, 3110]
      .map((port) => row("127.0.0.1", port))
      .join("\n");
    const ingressUnit = "latex-renderer-ingress.service";
    const lanUnit = "latex-renderer-lan-https.service";
    const managedCgroup = `/system.slice/${ingressUnit}`;
    const source = await readFile(
      new URL(
        "../deploy/scripts/server-setup-initial-host.mjs",
        import.meta.url,
      ),
      "utf8",
    );
    const section = (start: string, end: string, from = 0) => {
      const first = source.indexOf(start, from);
      const last = source.indexOf(end, first);
      if (first < 0 || last <= first)
        throw new Error("Missing host socket check");
      return source.slice(first, last);
    };
    // Run the actual host policy with a controlled ss inventory and cgroups.
    const context = {
      assertServerSetupSockets,
      ingressListenerChanged,
      installationIngressNeedsRepair,
      importServerSetupReview: () => ({ deployment: { ingress: automatic } }),
      review: { deployment: { ingress: automatic } },
      ingressUnit,
      lanUnit,
      kind: "ingress",
      env: "current automatic LAN deployment",
      before: { nginx: "malformed {" },
      after: { nginx: "validated managed backend configuration" },
      serviceCgroup: (unit: string) => `/system.slice/${unit}`,
      command: (path: string, args: string[]) => {
        expect(path).toBe("/usr/bin/ss");
        expect(args).toEqual(["-H", "-ltne"]);
        return inventory;
      },
    };
    const repair = new Script(
      section(
        "      const previous =",
        "      const lanUnits =",
        source.indexOf("    async preflight(review, before, after)"),
      ) +
        section(
          "      const ingressRepair =",
          "      if (review.deployment.ingress.mode",
        ),
    );
    const health = new Script(
      section(
        "      const automatic =",
        "\n    },",
        source.indexOf("    async health(files)"),
      ),
    );
    const backend = sockets + "\n" + row("127.0.0.1", 3180);
    const managed = backend + ` cgroup:${managedCgroup}`;
    const foreign = backend + " cgroup:/system.slice/other.service";
    let inventory = sockets;
    const run = (script: Script, value: string) => {
      inventory = value;
      script.runInNewContext({ ...context });
    };
    expect(() => run(repair, sockets)).not.toThrow();
    expect(() => run(repair, managed)).not.toThrow();
    expect(() => run(repair, foreign)).toThrow("3180 is occupied");
    expect(() => run(health, sockets)).toThrow(
      "backend listener is unavailable",
    );
    expect(() => run(health, foreign)).toThrow("3180 is occupied");
    expect(() => run(health, managed)).not.toThrow();
  });
  it("accepts empty fresh ports and ignores unrelated co-hosted listeners", () => {
    expect(() =>
      assertServerSetupSockets(row("127.0.0.1", 19999), ingress, {
        fresh: true,
        checkIngressPort: true,
      }),
    ).not.toThrow();
  });
  it.each(["0.0.0.0", "[::]", "*", "192.168.1.10"])(
    "rejects an exposed backend on %s",
    (address) => {
      expect(() =>
        assertServerSetupSockets(row(address, 3102), ingress),
      ).toThrow("publicly exposed");
    },
  );
  it("refuses occupied internal or HTTPS ports before initial mutation", () => {
    expect(() =>
      assertServerSetupSockets(row("127.0.0.1", 3102), ingress, {
        fresh: true,
      }),
    ).toThrow("occupied");
    for (const address of ["0.0.0.0", "[::]", "127.0.0.1"])
      expect(() =>
        assertServerSetupSockets(row(address, 443), ingress, {
          checkIngressPort: true,
        }),
      ).toThrow("HTTPS");
    expect(() =>
      assertServerSetupSockets(row("192.168.1.10", 443), ingress, {
        checkIngressPort: true,
      }),
    ).not.toThrow();
  });
  it("exempts the previous managed socket on a same-port move and catches a separate IPv4-mapped socket", () => {
    const cgroup = "/system.slice/latex-renderer-ingress.service";
    const wildcard = row("0.0.0.0", 443) + ` cgroup:${cgroup}`;
    const candidate = { ...ingress, listenAddress: "127.0.0.2" };
    const options = { checkIngressPort: true, stoppingIngressCgroup: cgroup };
    expect(() =>
      assertServerSetupSockets(wildcard, candidate, options),
    ).not.toThrow();
    const foreign =
      row("[::ffff:127.0.0.2]", 443) + " cgroup:/system.slice/foreign.service";
    expect(() =>
      assertServerSetupSockets(wildcard + "\n" + foreign, candidate, options),
    ).toThrow("HTTPS listener is already occupied");
  });
  it("allows renewal on managed IPv6 loopback alongside an IPv4 wildcard", () => {
    const cgroup = "/system.slice/latex-renderer-ingress.service";
    const managed = row("[::1]", 443) + ` cgroup:${cgroup}`;
    const candidate = { ...ingress, listenAddress: "::1" };
    const options = { checkIngressPort: true, stoppingIngressCgroup: cgroup };
    expect(() =>
      assertServerSetupSockets(
        managed + "\n" + row("0.0.0.0", 443),
        candidate,
        options,
      ),
    ).not.toThrow();
    expect(() =>
      assertServerSetupSockets(
        managed + "\n" + row("[::]", 443) + " v6only:1",
        candidate,
        options,
      ),
    ).toThrow("HTTPS listener is already occupied");
  });
  it("uses the socket's IPv6-only flag for wildcard conflicts with IPv4", () => {
    const options = { checkIngressPort: true };
    expect(() =>
      assertServerSetupSockets(
        row("[::]", 443) + " v6only:1",
        ingress,
        options,
      ),
    ).not.toThrow();
    for (const wildcard of ["[::]", "*"])
      expect(() =>
        assertServerSetupSockets(
          row(wildcard, 443) + " v6only:0",
          ingress,
          options,
        ),
      ).toThrow("HTTPS listener is already occupied");
    const ipv6Wildcard = validateServerIngressReview({
      ...ingress,
      accessScope: "internet",
      listenAddress: "::",
    });
    expect(() =>
      assertServerSetupSockets(row("0.0.0.0", 443), ipv6Wildcard, options),
    ).not.toThrow();
  });
  it("requires all selected private backends before declaring setup healthy", () => {
    const ports = [3100, 3101, 3102, 3103, 3104, 3105, 3110];
    const sockets = ports.map((port) => row("127.0.0.1", port)).join("\n");
    expect(() =>
      assertServerSetupSockets(sockets, ingress, { requireInternal: true }),
    ).not.toThrow();
    expect(() =>
      assertServerSetupSockets(
        sockets.replace(row("127.0.0.1", 3103), ""),
        ingress,
        { requireInternal: true },
      ),
    ).toThrow("unavailable");
  });
  it.each([
    ["malformed", "not ss output"],
    ["invalid port", "LISTEN 0 512 127.0.0.1:99999 *:*"],
    ["oversized", "x".repeat(256 * 1024 + 1)],
  ])("fails closed on %s inventories", (_label, output) => {
    expect(() => assertServerSetupSockets(output, ingress)).toThrow(
      "Cannot verify",
    );
  });
});
