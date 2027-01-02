import { afterEach, describe, expect, it } from "vitest";
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLanHttpsCertificateAgent } from "../deploy/lan-https/certificate-agent.mjs";
import {
  LanHttpsClientState,
  withLanHttpsClientLock,
} from "../deploy/lan-https/client-state.mjs";
import { LanHttpsOrderJournal } from "../deploy/lan-https/order-journal.mjs";
import { lanHttpsPublicIdentity } from "../deploy/lan-https/proof.mjs";
import { lanCertificateFixture } from "./fixtures/lan-https.js";
import type { LanHttpsAuthorityClient } from "../deploy/lan-https/authority-client.mjs";
import type { Order } from "acme-client";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});
async function fixture() {
  const identityKey = generateKeyPairSync("ed25519").privateKey.export({
    format: "pem",
    type: "pkcs8",
  });
  const key = createPublicKey(identityKey).export({ format: "jwk" });
  const { installationId } = lanHttpsPublicIdentity({
    kty: "OKP",
    crv: "Ed25519",
    x: key.x ?? "",
  });
  const f = await lanCertificateFixture({ installationId });
  cleanups.push(f.cleanup);
  const root = mkdtempSync(join(tmpdir(), "lan-certificate-agent-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const state = new LanHttpsClientState(root);
  for (const [name, value] of Object.entries({
    "identity.pem": identityKey,
    "account.pem": f.accountKey,
    "tls-key.pem": f.tlsKey,
  }))
    writeFileSync(join(root, name), value, { mode: 0o600 });
  let clock = Date.now(),
    factoryCalls = 0;
  const directoryUrl = "https://acme.example.test/directory";
  const authority: LanHttpsAuthorityClient = {
    ...f.authority,
    publicKey: { kty: "OKP", crv: "Ed25519", x: key.x ?? "" },
    metadata: () =>
      Promise.resolve({
        format: 1,
        serverOrigin: f.provider.serverOrigin,
        lanDomain: f.provider.lanDomain,
        registration: "open",
        proofAlgorithm: "Ed25519",
        issuers: [
          {
            id: "zerossl",
            directoryUrl,
            newAccountUrl: "https://acme.example.test/newAccount",
          },
        ],
      }),
    enroll: () => Promise.resolve({ installationId, created: true }),
  };
  const options = {
    root,
    provider: f.provider,
    issuerId: "zerossl",
    termsAccepted: true,
    trustedCertificates: [f.root.certificate.toString()],
    now: () => clock,
    authorityFactory: () => {
      factoryCalls++;
      return authority;
    },
    clientFactory: () => Promise.resolve(f.client),
    renewalPlanner: () =>
      Promise.resolve({
        ari: false,
        renewAt: clock + 3600000,
        certificateId: null,
      }),
  };
  const forceDue = () => {
    const record = JSON.parse(
      readFileSync(join(root, "renewal.json"), "utf8"),
    ) as Record<string, unknown>;
    state.saveProtocolRecord("renewal.json", {
      ...record,
      renewAt: clock,
      nextAttemptAt: null,
    });
  };
  return {
    ...f,
    root,
    state,
    directoryUrl,
    authority,
    options,
    forceDue,
    factoryCalls: () => factoryCalls,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

describe("installation certificate timer transaction", () => {
  it("requires terms before making requests or changing persisted state", async () => {
    const f = await fixture();
    await expect(
      runLanHttpsCertificateAgent({ ...f.options, termsAccepted: false }),
    ).rejects.toThrow(/terms/);
    expect(f.factoryCalls()).toBe(0);
    expect(f.state.read("renewal.json")).toBeNull();
  });
  it("enrolls, issues, verifies real TLS, publishes and persists the next renewal without exposing keys", async () => {
    const f = await fixture(),
      before = f.state.ensureKeys();
    const result = await runLanHttpsCertificateAgent(f.options);
    expect(result).toMatchObject({
      status: "issued",
      certificateAvailable: true,
      cleanupPending: 0,
    });
    expect(f.state.ensureKeys()).toEqual(before);
    expect(f.state.readAccounts().zerossl?.directoryUrl).toBe(f.directoryUrl);
    expect(f.state.read("bundle.pem")?.toString()).toContain(
      "BEGIN CERTIFICATE",
    );
    expect(JSON.stringify(result)).not.toMatch(
      /BEGIN|accountKey|identityKey|tlsKey/,
    );
    const hash = createHash("sha256")
      .update(f.state.read("bundle.pem") ?? "")
      .digest("hex");
    const calls = f.factoryCalls();
    const second = await runLanHttpsCertificateAgent(f.options);
    expect(second).toMatchObject({
      status: "deferred",
      reason: "scheduled",
      certificateAvailable: true,
    });
    expect(f.factoryCalls()).toBe(calls);
    expect(
      createHash("sha256")
        .update(f.state.read("bundle.pem") ?? "")
        .digest("hex"),
    ).toBe(hash);
    expect(f.events.filter((e) => e === "order")).toHaveLength(1);
  });
  it("retains retry timing across restarts and makes no requests while backoff is active", async () => {
    const f = await fixture();
    f.authority.metadata = () =>
      Promise.reject(new Error("private provider diagnostic"));
    const failed = await runLanHttpsCertificateAgent(f.options);
    expect(failed).toMatchObject({
      status: "deferred",
      reason: "retry_scheduled",
      certificateAvailable: false,
    });
    expect(failed.nextAttemptAt).toBeGreaterThan(f.now());
    const calls = f.factoryCalls();
    expect(await runLanHttpsCertificateAgent(f.options)).toMatchObject({
      reason: "scheduled",
    });
    expect(f.factoryCalls()).toBe(calls);
    f.advance(180001);
    await runLanHttpsCertificateAgent(f.options);
    expect(f.factoryCalls()).toBe(calls + 1);
    expect(f.state.read("bundle.pem")).toBeNull();
    expect(f.state.read("renewal.json")?.toString()).not.toContain(
      "private provider diagnostic",
    );
  });
  it("keeps the previously working certificate after renewal failure", async () => {
    const f = await fixture();
    await runLanHttpsCertificateAgent(f.options);
    const previous = f.state.read("bundle.pem");
    f.forceDue();
    f.client.getCertificate = () => Promise.reject(new Error("CA unavailable"));
    const result = await runLanHttpsCertificateAgent(f.options);
    expect(result).toMatchObject({
      reason: "retry_scheduled",
      certificateAvailable: true,
    });
    expect(f.state.read("bundle.pem")).toEqual(previous);
    expect(f.state.read("order.json")?.toString()).toContain("processing");
  });
  it("rejects corrupt schedules, unsafe state and a live publisher before network activity", async () => {
    const f = await fixture();
    await withLanHttpsClientLock(f.root, async () => {
      await expect(runLanHttpsCertificateAgent(f.options)).rejects.toThrow(
        /publisher is busy/,
      );
    });
    expect(f.factoryCalls()).toBe(0);
    writeFileSync(join(f.root, "renewal.json"), "broken", { mode: 0o600 });
    await expect(runLanHttpsCertificateAgent(f.options)).rejects.toThrow(
      /state was retained/,
    );
    expect(f.factoryCalls()).toBe(0);
    expect(readFileSync(join(f.root, "renewal.json"), "utf8")).toBe("broken");
  });
  it("resumes an order left after publication even when the certificate is not yet due", async () => {
    const f = await fixture();
    await runLanHttpsCertificateAgent(f.options);
    const account = f.state.readAccounts().zerossl;
    if (!account) throw new Error("Missing fixture account");
    const journal = new LanHttpsOrderJournal({
      state: f.state,
      provider: f.provider,
      installationId: f.id,
      issuerId: "zerossl",
      ...account,
      accountKey: f.accountKey,
      tlsKey: f.tlsKey,
    });
    const order: Order = {
      status: "processing",
      url: "https://acme.example.test/order",
      finalize: "https://acme.example.test/finalize",
      authorizations: [],
      identifiers: f.request.hostnames.map((value) => ({ type: "dns", value })),
    };
    journal.save(order, f.request.csr);
    f.client.getOrder = () => Promise.resolve(order);
    expect(await runLanHttpsCertificateAgent(f.options)).toMatchObject({
      status: "issued",
    });
    expect(f.events.filter((e) => e === "order")).toHaveLength(1);
    expect(f.events.filter((e) => e === "finalize")).toHaveLength(1);
    expect(journal.load()).toBeNull();
  });
  it("refuses a silently changed issuer endpoint and keeps the active bundle", async () => {
    const f = await fixture();
    await runLanHttpsCertificateAgent(f.options);
    const previous = f.state.read("bundle.pem");
    f.forceDue();
    const original = f.authority.metadata.bind(f.authority);
    f.authority.metadata = async () => ({
      ...(await original()),
      issuers: [
        {
          id: "zerossl",
          directoryUrl: "https://other.test/directory",
          newAccountUrl: "https://other.test/newAccount",
        },
      ],
    });
    expect(await runLanHttpsCertificateAgent(f.options)).toMatchObject({
      reason: "retry_scheduled",
      certificateAvailable: true,
    });
    expect(f.state.read("bundle.pem")).toEqual(previous);
    expect(f.events.filter((e) => e === "order")).toHaveLength(1);
  });
});

// Stop an order after it was saved: before its challenge completes, or after
// finalize while the certificate cannot be downloaded.
async function interruptedOrderFixture(
  options: { finalized?: boolean; expires?: boolean } = {},
) {
  const f = await fixture();
  const order = (id: number, hours: number): Order => ({
    status: "pending",
    url: `https://acme.example.test/order/${String(id)}`,
    finalize: `https://acme.example.test/finalize/${String(id)}`,
    authorizations: [],
    identifiers: f.request.hostnames.map((value) => ({ type: "dns", value })),
    ...(options.expires === false
      ? {}
      : { expires: new Date(f.now() + hours * 3_600_000).toISOString() }),
  });
  const first = order(1, 12);
  const second = order(2, 240);
  const created: string[] = [];
  f.client.createOrder = () => {
    const next = created.length ? second : first;
    created.push(next.url);
    return Promise.resolve(next);
  };
  f.client.getOrder = (value) => Promise.resolve({ ...value, status: "ready" });
  // The response after finalize does not repeat the expiry.
  f.client.finalizeOrder = (value) => {
    const finalized: Order = { ...value, status: "processing" };
    delete finalized.expires;
    return Promise.resolve(finalized);
  };
  const presentChallenge = f.authority.presentChallenge.bind(f.authority);
  const getCertificate = f.client.getCertificate.bind(f.client);
  if (options.finalized)
    f.client.getCertificate = () => Promise.reject(new Error("unavailable"));
  else
    f.authority.presentChallenge = () =>
      Promise.reject(new Error("unavailable"));
  expect(await runLanHttpsCertificateAgent(f.options)).toMatchObject({
    reason: "retry_scheduled",
  });
  expect(f.state.read("order.json")?.toString()).toContain(
    options.finalized ? "processing" : "pending",
  );
  f.authority.presentChallenge = presentChallenge;
  f.client.getCertificate = getCertificate;
  // Fail only the lookup of the first order.
  const failLookup = (error: Error) => {
    f.client.getOrder = (value) =>
      value.url === first.url
        ? Promise.reject(error)
        : Promise.resolve({ ...value, status: "ready" });
  };
  const attempt = async (hours: number) => {
    f.advance(hours * 3_600_000);
    return (await runLanHttpsCertificateAgent(f.options)).status;
  };
  return { ...f, first, second, created, failLookup, attempt };
}

describe("a saved order that can no longer be completed", () => {
  it.each([false, true])(
    "orders once more after the expiry when the lookup fails (finalized: %s)",
    async (finalized) => {
      const f = await interruptedOrderFixture({ finalized });
      f.failLookup(new Error("connection failed"));
      expect(await f.attempt(1)).toBe("deferred");
      expect(await f.attempt(1)).toBe("deferred");
      expect(f.state.read("order.json")?.toString()).toContain(f.first.url);
      expect(await f.attempt(11)).toBe("deferred");
      expect(f.created).toEqual([f.first.url]);
      // The release itself also waits for the saved backoff.
      expect(await f.attempt(0)).toBe("deferred");
      expect(f.created).toEqual([f.first.url]);
      expect(await f.attempt(1)).toBe("issued");
      expect(f.created).toEqual([f.first.url, f.second.url]);
    },
  );
  it("orders again when the CA still returns the expired order", async () => {
    const f = await interruptedOrderFixture();
    f.client.getOrder = (value) =>
      Promise.resolve({
        ...value,
        status: value.url === f.first.url ? "invalid" : "ready",
      });
    expect(await f.attempt(13)).toBe("deferred");
    expect(await f.attempt(1)).toBe("issued");
    expect(f.created).toEqual([f.first.url, f.second.url]);
  });
  it("uses a finalized order that the CA still returns after its expiry", async () => {
    const f = await interruptedOrderFixture({ finalized: true });
    f.client.getOrder = (value) =>
      Promise.resolve({ ...value, status: "valid" });
    expect(await f.attempt(13)).toBe("issued");
    expect(f.created).toEqual([f.first.url]);
  });
  it.each([false, true])(
    "keeps an order without an expiry until the CA says it is gone (finalized: %s)",
    async (finalized) => {
      const f = await interruptedOrderFixture({ finalized, expires: false });
      f.failLookup(new Error("connection failed"));
      expect(await f.attempt(4)).toBe("deferred");
      expect(f.state.read("order.json")?.toString()).toContain(f.first.url);
      f.failLookup(
        Object.assign(new Error("not found"), { code: "ACME_NOT_FOUND" }),
      );
      expect(await f.attempt(4)).toBe("deferred");
      expect(await f.attempt(1)).toBe("issued");
      expect(f.created).toEqual([f.first.url, f.second.url]);
    },
  );
});
