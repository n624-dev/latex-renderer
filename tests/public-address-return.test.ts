import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodePublicAddressReturn,
  encodePublicAddressReturn,
  planPublicAddressReturn,
} from "../deploy/scripts/public-address-return.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  importServerSetupReview,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";

const machine = "a".repeat(32);
const generation = "b".repeat(48);
const previous = "https://old.example.test:8443";
const current = "https://new.example.test:8443";
const before = [
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=" + previous,
  "RENDERER_PUBLIC_URL=" + previous,
  "INGRESS_ACCESS_SCOPE=local",
  "INGRESS_LISTEN_ADDRESS=127.0.0.1",
  "INGRESS_TLS_PROVIDER=custom",
  "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
  "STORAGE_ROOT=/var/lib/latex-renderer/storage",
  "RENDERER_IMAGE=sha256:" + "1".repeat(64),
  "",
].join("\n");
const move = (text: string) => text.replaceAll(previous, current);
const after = move(before);
const encode = (from: string, to: string) =>
  encodePublicAddressReturn(machine, generation, from, to);
const lan = before
  .replace("=local", "=lan")
  .replace(
    "127.0.0.1",
    "192.168.1.2\nINGRESS_LAN_NETWORKS=192.168.1.0/24,10.0.0.0/8",
  );
const oidc =
  before.replace(
    "AUTH_MODE=password",
    [
      "AUTH_BACKEND=native",
      "AUTH_PASSWORD_ENABLED=true",
      "AUTH_OIDC_ENABLED=true",
      "OIDC_ISSUER=https://identity.example.test/tenant",
      "OIDC_CLIENT_ID=private-fixture-client",
      "OIDC_DISPLAY_NAME=School Account",
    ].join("\n"),
  ) +
  "ADMIN_API_URL=" +
  previous +
  "\n";
const invalid = /^Invalid public address return$/;

describe("one generation of public address return", () => {
  it.each([before, lan, oidc])(
    "rebuilds only the prior origin on today's settings %#",
    (from) => {
      const to = serverSetupEnvironmentFile(
        "ingress",
        from,
        importServerSetupReview(move(from)),
        1001,
      );
      const contents = encode(from, to);
      const live =
        to
          .replace("1".repeat(64), "2".repeat(64))
          .replace(/^MAX_LOG_BYTES=\d+$/m, "MAX_LOG_BYTES=123456") +
        [
          "ARTIFACT_RETENTION_HOURS=72",
          "HTTP_IDLE_TIMEOUT_SECONDS=450",
          "BACKUP_SCHEDULE=weekly",
          "ADMIN_API_WRITE_ENABLED=false",
          "PRIVATE_FIXTURE_TOKEN=canary-current",
          "TICKET_SIGNING_KID=v7",
          "",
        ].join("\n");
      const record = decodePublicAddressReturn(contents, machine, live);
      expect(record.bindingSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(record).toEqual({
        format: 1,
        generation,
        previousOrigin: previous,
        bindingSha256: record.bindingSha256,
      });
      expect(Object.isFrozen(record)).toBe(true);
      expect(contents).toBe(JSON.stringify(record) + "\n");
      const plan = planPublicAddressReturn(contents, machine, live);
      expect(Object.isFrozen(plan) && Object.isFrozen(plan.patch)).toBe(true);
      expect(plan.reviewSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(plan).toEqual({
        readyForApply: false,
        currentOrigin: current,
        patch: { publicOrigin: previous },
        recordSha256: createHash("sha256").update(contents).digest("hex"),
        reviewSha256: plan.reviewSha256,
      });
      expect(contents + JSON.stringify(plan)).not.toMatch(
        /canary|private-fixture|School Account|identity\.example|TICKET_SIGNING|renderer\.sqlite|192\.168/,
      );
      const candidate = patchServerSetupReview(
        importServerSetupReview(live),
        plan.patch,
        "ingress",
        { preserveOmittedIdle: true },
      );
      const rebuilt = serverSetupEnvironmentFile(
        "ingress",
        live,
        candidate,
        1001,
      );
      expect(importServerSetupReview(rebuilt)).toEqual(
        importServerSetupReview(live.replaceAll(current, previous)),
      );
      expect(rebuilt).toContain("TICKET_SIGNING_KID=v7\n");
      expect(rebuilt).toContain("PRIVATE_FIXTURE_TOKEN=canary-current\n");
    },
  );

  it("keeps credentials out of both the codec and review evidence", () => {
    const privateLines = [
      "PASSWORD",
      "PRIVATE_KEY",
      "TOKEN",
      "OIDC_CLIENT_SECRET",
      "LAN_INVITATION",
    ]
      .map((key) => key + "=canary\n")
      .join("");
    const contents = encode(before, after);
    expect(encode(before + privateLines, after + privateLines)).toBe(contents);
    expect(
      planPublicAddressReturn(contents, machine, after + privateLines),
    ).toEqual(planPublicAddressReturn(contents, machine, after));
  });

  it("preserves an explicit internet listener at the default HTTPS port", () => {
    const external = before
      .replace("=local", "=internet")
      .replace("127.0.0.1", "0.0.0.0")
      .replaceAll(":8443", "");
    const moved = external.replaceAll("old.", "new.");
    const contents = encode(external, moved);
    expect(planPublicAddressReturn(contents, machine, moved).patch).toEqual({
      publicOrigin: "https://old.example.test",
    });
    expect(() =>
      encode(external, moved.replace("0.0.0.0", "192.0.2.1")),
    ).toThrow(invalid);
  });

  it("pins a repeated review to this host, generation, destination and today's settings", () => {
    const contents = encode(before, after);
    const { reviewSha256 } = planPublicAddressReturn(contents, machine, after);
    const recheck = (record: string, live = after) =>
      planPublicAddressReturn(record, machine, live, reviewSha256);
    expect(recheck(contents).reviewSha256).toBe(reviewSha256);
    expect(() =>
      recheck(
        encodePublicAddressReturn(machine, "d".repeat(48), before, after),
      ),
    ).toThrow(invalid);
    expect(() =>
      recheck(encode(before.replaceAll("old.", "other."), after)),
    ).toThrow(invalid);
    expect(() => recheck(contents, after + "BACKUP_SCHEDULE=weekly\n")).toThrow(
      invalid,
    );
    expect(() =>
      planPublicAddressReturn(
        contents,
        machine,
        after.replaceAll("new.", "third."),
      ),
    ).toThrow(invalid);
    expect(() =>
      planPublicAddressReturn(contents, "e".repeat(32), after),
    ).toThrow(invalid);
    expect(() =>
      encodePublicAddressReturn("0".repeat(32), generation, before, after),
    ).toThrow(invalid);
    expect(() =>
      encodePublicAddressReturn(machine, "canary", before, after),
    ).toThrow(invalid);
  });

  it("rejects noncanonical, corrupt or extended records without echoing input", () => {
    const contents = encode(before, after);
    for (const bad of [
      "",
      "null",
      "canary".repeat(200),
      '{"canary":',
      contents.trim(),
      contents.replace('"format":1', '"format":2'),
      contents.replace("{", '{"format":1,'),
      contents.replace("{", '{"retained":{"secret":"canary"},'),
      contents.replace(generation, "f".repeat(48)),
      contents.replace(previous, current),
      contents.replace(previous, "https://other.example.test:8443"),
      contents.replace(previous, previous + "/"),
      contents.replace("old.", "user:canary@old."),
      contents.replace(/"bindingSha256":"[^"]+"/, '"bindingSha256":"canary"'),
    ]) {
      expect(() => decodePublicAddressReturn(bad, machine, after)).toThrow(
        invalid,
      );
      expect(() => planPublicAddressReturn(bad, machine, after)).toThrow(
        invalid,
      );
    }
    expect(() => encode(before, after + "CANARY=one\nCANARY=two\n")).toThrow(
      invalid,
    );
  });

  it("refuses drift and combined changes in either direction", () => {
    const contents = encode(before, after);
    for (const changed of [
      before,
      after.replaceAll(":8443", ":9443"),
      after.replace("127.0.0.1", "127.0.0.2"),
      after.replace("=local", "=internet").replace("127.0.0.1", "0.0.0.0"),
      move(lan),
      after + "ADMIN_API_URL=" + current + "\n",
      after + "ADMIN_API_URL=" + previous + "\n",
      after + "STANDALONE_TRUST_LOOPBACK_PROXY=true\n",
      after.replace("renderer.sqlite3", "another.sqlite3"),
      after.replace("storage", "other-storage"),
      after.replace(
        "RENDERER_PUBLIC_URL=" + current,
        "RENDERER_PUBLIC_URL=" + previous,
      ),
      after.replaceAll(current, current + "/"),
      after.replaceAll(":8443", ":3102"),
      after.replaceAll(":8443", ":0"),
    ]) {
      expect(() => planPublicAddressReturn(contents, machine, changed)).toThrow(
        invalid,
      );
      expect(() => encode(before, changed)).toThrow(invalid);
      expect(() => encode(changed, before)).toThrow(invalid);
    }
    // Newer images and backup schedules may be installed later, but setup
    // never switches either as part of the reviewed ingress transaction.
    expect(() => encode(before, after + "BACKUP_SCHEDULE=weekly\n")).toThrow(
      invalid,
    );
    expect(() =>
      encode(before, after.replace("1".repeat(64), "2".repeat(64))),
    ).toThrow(invalid);
    for (const [from, changed] of [
      [lan, move(lan).replace("10.0.0.0/8", "10.0.0.0/16")],
      [oidc, move(oidc).replace("School Account", "Other Account")],
      [
        oidc,
        move(oidc).replace(
          "AUTH_PASSWORD_ENABLED=true",
          "AUTH_PASSWORD_ENABLED=false",
        ),
      ],
    ] as const) {
      expect(() => encode(from, changed)).toThrow(invalid);
      expect(() => encode(changed, from)).toThrow(invalid);
      expect(() =>
        planPublicAddressReturn(encode(from, move(from)), machine, changed),
      ).toThrow(invalid);
    }
  });

  it("declines valid legacy, Cloudflare and automatic LAN deployments", () => {
    const legacy = before.replace(/^INGRESS_.*\n/gm, "");
    const cloudflare =
      legacy.replace("standalone", "cloudflare") +
      "INGRESS_ACCESS_SCOPE=internet\nINGRESS_TLS_PROVIDER=cloudflare\n";
    const automatic =
      lan
        .replaceAll("old.example.test", "192-168-1-2.lan.example.test")
        .replace("=custom", "=automatic") +
      [
        "INGRESS_LAN_PROVIDER=akebi-keyless",
        "INGRESS_LAN_SERVER_ORIGIN=https://authority.example.test",
        "INGRESS_LAN_DOMAIN=lan.example.test",
        "INGRESS_LAN_ISSUER=fixture",
        "INGRESS_LAN_KEYLESS_FALLBACK=true",
        "INGRESS_LAN_CA_TERMS_ACCEPTED=false",
        "",
      ].join("\n");
    for (const unsupported of [legacy, cloudflare, automatic]) {
      expect(importServerSetupReview(unsupported).format).toBe(4);
      expect(() => encode(unsupported, after)).toThrow(invalid);
      expect(() => encode(before, unsupported)).toThrow(invalid);
      expect(() =>
        planPublicAddressReturn(encode(before, after), machine, unsupported),
      ).toThrow(invalid);
    }
  });
});
