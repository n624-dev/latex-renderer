import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertUserStorageQuota,
  RendererDatabase,
  validateFontSelection,
} from "@latex-renderer/database";
import { inspectionFrame } from "@latex-renderer/database/font-handoff";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareDurableFonts } from "../packages/renderer-core/src/durable-font-preparation.js";
import { releaseSnapshot } from "../packages/renderer-core/src/font-release-snapshot.js";
import { observation, now, release } from "./helpers/font-review.js";
import { blob, registration } from "./helpers/font-evidence.js";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RenderApiScope } from "../packages/contracts/src/index.js";
import {
  fontCatalogueEntrySchema,
  fontInspectionSchema,
  fontRegistrationEvidenceSchema,
} from "../packages/contracts/src/font-supply.js";
import {
  prepareFonts,
  type FontPreparationSnapshot,
} from "../packages/renderer-core/src/font-preparation.js";
import { defined } from "./helpers/assert-defined.js";

const mib = 1024 ** 2;
const hash = (i: number) => i.toString(16).padStart(64, "0");
function fixture(count = 1, size = 100) {
  const actor = { userId: "user", type: "service_account", id: "account" };
  const scopes = new Set<RenderApiScope>([
    "render:create",
    "render:project:read",
    "render:fonts:read",
    "render:fonts:write",
    "render:fonts:share",
  ]);
  const records = Array.from({ length: count }, (_, i) => {
    const original = { sha256: hash(i + 1), size };
    const entry = fontCatalogueEntrySchema.parse({
      filename: `F${i}.ttf`,
      version: "1",
      original,
      faces: [
        {
          index: 0,
          family: `Family ${i}`,
          style: "Regular",
          postScriptName: `Family${i}`,
          weight: 400,
        },
      ],
      engines: ["lualatex", "xelatex"],
      license: {
        licenseName: "Example",
        copyright: "Example",
        licenseText: { sha256: hash(81), size: 12 },
        documents: [],
        reservedNames: [],
        basis: "review",
        evidence: { sha256: hash(82), size: 12 },
        rights: {
          server: "allow",
          thirdPartyRender: "unknown",
          privateUse: "allow",
          sharedUse: "unknown",
          distributeOriginal: "deny",
          redistributeInPack: "deny",
          unpack: "unknown",
          convert: "unknown",
          modify: "deny",
          embedPdf: "allow",
          subsetPdf: "allow",
          deliverSvg: "unknown",
          backup: "allow",
          restore: "allow",
        },
      },
      source: {
        source: "google-fonts",
        itemId: `f${i}`,
        version: "a".repeat(40),
        artifact: original,
      },
    });
    return { entry, archive: false, output: original, chargedBytes: size };
  });
  const pages = records.map(({ entry }) => ({
    catalogue: { complete: true, entries: [entry] },
  }));
  const state: FontPreparationSnapshot = {
    actor,
    scopes,
    administrator: false,
    phase: "preparation",
    origin: "document",
    inputDigest: hash(90),
    runtimeDigest: "sha256:" + hash(91),
    scope: "private",
    thirdParty: false,
    outputs: ["pdf"],
    selected: [],
    remainingBytes: 64 * mib,
    report: {
      engine: "lualatex",
      truncated: false,
      unavailable: [],
      selectionIssues: [],
      candidates: [],
      items: records.map((_, i) => ({
        path: "private.tex",
        line: i + 1,
        command: "\\setmainfont",
        name: `Family ${i}`,
        status: "missing",
        runtime: "not_found",
        candidates: [],
      })),
    },
    local: {
      runtimeDigest: "sha256:" + hash(91),
      requests: new Map(pages.map((page, i) => [i, page])),
    },
    reviewed: (pin) =>
      records.find((r) => r.entry.source.itemId === pin.itemId),
  };
  const claims = new Set<string>();
  const controller = new AbortController();
  type Boundary = Parameters<typeof prepareFonts>[1];
  const attempts: Parameters<Boundary["attempt"]>[0][] = [];
  const boundary: Boundary = {
    current: () => state,
    claim: (id) => {
      if (claims.has(id)) return false;
      claims.add(id);
      return true;
    },
    attempt(plan) {
      attempts.push(plan);
      return Promise.resolve();
    },
  };
  const run = () => prepareFonts("preparation", boundary, controller.signal);
  const record = defined(records[0]);
  return {
    state,
    actor,
    scopes,
    controller,
    boundary,
    attempts,
    run,
    record,
    records,
    entry: record.entry,
    license: defined(record.entry.license),
    page: defined(pages[0]).catalogue,
    item: defined(state.report.items[0]),
  };
}
function enabled(count = 1, size = 100) {
  const f = fixture(count, size);
  f.state.enabledSources = ["google-fonts"];
  return f;
}
async function preview(f: ReturnType<typeof enabled>) {
  const result = await f.run();
  if (typeof result === "string") throw new Error(result);
  return result;
}

it("starts disabled, leaves manual intake alone and defaults to confirmation for enabled sources", async () => {
  const f = fixture();
  expect(await f.run()).toBe("blocked");
  f.state.policy = "automatic";
  expect(await f.run()).toBe("blocked");
  f.state.enabledSources = ["google-fonts"];
  f.state.policy = "manual";
  expect(await f.run()).toBe("manual");
  delete f.state.policy;
  const { plan, digest, confirm } = await preview(f);
  expect(f.attempts).toHaveLength(0);
  expect(plan.files).toEqual([f.record]);
  expect(plan.requests).toMatchObject([
    { index: 0, faceIndex: 0, source: f.entry.source },
  ]);
  expect(JSON.stringify(plan)).not.toContain("private.tex");
  expect(
    await Promise.all([confirm(f.actor, digest), confirm(f.actor, digest)]),
  ).toEqual(["attempted", "blocked"]);
  expect(f.attempts).toEqual([plan]);
});

it("consumes even rejected confirmations and binds the actor, preparation and displayed plan", async () => {
  for (const change of [
    { id: "other" },
    { userId: "other" },
    { type: "other" },
  ]) {
    const f = enabled();
    const p = await preview(f);
    expect(await p.confirm({ ...f.actor, ...change }, p.digest)).toBe(
      "blocked",
    );
    expect(await p.confirm(f.actor, p.digest)).toBe("blocked");
    expect(f.attempts).toHaveLength(0);
  }
  const f = enabled();
  const p = await preview(f);
  const other = await prepareFonts("other", f.boundary, f.controller.signal);
  if (typeof other === "string") throw new Error(other);
  expect(await p.confirm(f.actor, other.digest)).toBe("blocked");
  other.plan.files.length = 0;
  expect(await other.confirm(f.actor, other.digest)).toBe("blocked");
  expect(f.attempts).toHaveLength(0);
});

type Fixture = ReturnType<typeof enabled>;
const changes: Record<string, (f: Fixture) => void> = {
  owner: (f) => {
    f.state.actor = { ...f.actor, userId: "other" };
  },
  policy: (f) => {
    f.state.policy = "automatic";
  },
  source: (f) => {
    f.state.enabledSources = ["debian-main"];
  },
  approval: (f) => {
    f.state.reviewed = () => undefined;
  },
  version: (f) => {
    f.entry.source.version = "b".repeat(40);
  },
  artifact: (f) => {
    f.entry.source.artifact.sha256 = hash(99);
    f.entry.original.sha256 = hash(99);
    f.record.output.sha256 = hash(99);
  },
  license: (f) => {
    f.license.evidence.sha256 = hash(93);
  },
  rights: (f) => {
    f.license.rights.server = "deny";
  },
  quota: (f) => {
    f.state.remainingBytes = 99;
  },
  charge: (f) => {
    f.record.chargedBytes++;
  },
  engine: (f) => {
    f.state.report.engine = "xelatex";
  },
  runtime: (f) => {
    f.state.runtimeDigest = "sha256:" + hash(94);
    f.state.local.runtimeDigest = f.state.runtimeDigest;
  },
  input: (f) => {
    f.state.inputDigest = hash(95);
  },
  face: (f) => {
    defined(f.entry.faces[0]).weight = 500;
  },
  request: (f) => {
    f.item.name = f.entry.filename;
  },
  scope: (f) => {
    f.state.scope = "shared";
    f.state.administrator = true;
    f.license.rights.thirdPartyRender = "allow";
    f.license.rights.sharedUse = f.license.rights.distributeOriginal = "allow";
  },
  incomplete: (f) => {
    f.page.complete = false;
  },
  conflict: (f) => {
    f.page.entries.push(structuredClone(f.entry));
  },
  running: (f) => {
    f.state.phase = "running";
  },
  cancellation: (f) => {
    f.state.phase = "cancelled";
  },
};
it.each(Object.keys(changes))("revalidates %s before handoff", async (key) => {
  const f = enabled();
  const p = await preview(f);
  defined(changes[key])(f);
  expect(await p.confirm(f.actor, p.digest)).toBe("blocked");
  expect(f.attempts).toHaveLength(0);
});
it("checks all existing permissions again, including sharing and administrator status", async () => {
  for (const scope of enabled().scopes) {
    const f = enabled();
    f.state.scope = "shared";
    f.license.rights.thirdPartyRender = "allow";
    f.license.rights.sharedUse = f.license.rights.distributeOriginal = "allow";
    expect(await f.run()).toBe("blocked");
    Object.assign(f.state, { administrator: "false" });
    expect(await f.run()).toBe("blocked");
    f.state.administrator = true;
    const p = await preview(f);
    f.scopes.delete(scope);
    expect(await p.confirm(f.actor, p.digest)).toBe("blocked");
  }
});

it.each(["unknown", "deny"] as const)(
  "requires fresh confirmation when third-party metadata changes to %s",
  async (decision) => {
    const f = enabled();
    f.state.scope = "shared";
    f.state.administrator = true;
    const { rights } = f.license;
    rights.sharedUse =
      rights.distributeOriginal =
      rights.thirdPartyRender =
        "allow";
    const p = await preview(f);
    rights.thirdPartyRender = decision;
    expect(await p.confirm(f.actor, p.digest)).toBe("blocked");
    await preview(f);
    expect(f.attempts).toHaveLength(0);
  },
);

it.each(["woff", "woff2"])(
  "requires distinct, fully charged lossless %s output without conversion rights",
  async (extension) => {
    const f = enabled();
    f.entry.filename = "F." + extension;
    const { rights } = f.license;
    rights.convert = "deny";
    rights.unpack = "allow";
    f.record.chargedBytes = 300;
    expect(await f.run()).toBe("blocked");
    f.record.output = { sha256: f.entry.original.sha256, size: 200 };
    expect(await f.run()).toBe("blocked");
    f.record.output = { sha256: hash(88), size: 200 };
    rights.unpack = "deny";
    await preview(f);
    rights.unpack = "allow";
    f.record.chargedBytes = 299;
    expect(await f.run()).toBe("blocked");
    f.record.chargedBytes = 300;
    f.state.remainingBytes = 299;
    expect(await f.run()).toBe("blocked");
    f.state.remainingBytes = 300;
    const p = await preview(f);
    expect(p.plan).toMatchObject({ jobBytes: 200, charge: 300 });
    expect(await p.confirm(f.actor, p.digest)).toBe("attempted");
  },
);

it("rejects changed non-WOFF bytes even with conversion rights", async () => {
  const f = enabled();
  f.license.rights.convert = "allow";
  f.record.output = { sha256: hash(88), size: 100 };
  f.record.chargedBytes = 200;
  expect(await f.run()).toBe("blocked");
});

it("allows missing license metadata while keeping scope checks", async () => {
  const f = enabled();
  f.state.outputs.push("svg");
  f.state.thirdParty = true;
  f.record.archive = true;
  f.state.enabledSources = ["github-releases"];
  f.entry.source = {
    ...f.entry.source,
    source: "github-releases",
    version: "v1",
    artifact: blob("archive"),
  };
  f.license.rights.unpack = "deny";
  await preview(f);
  f.entry.license = null;
  await preview(f);
  f.state.scope = "shared";
  expect(await f.run()).toBe("blocked");
});

it("never substitutes or uses unchecked, dynamic, log, running or unapproved evidence", async () => {
  const invalid: ((f: Fixture) => void)[] = [
    (f) => {
      f.record.archive = true;
    },
    (f) => {
      f.entry.license = null;
      f.entry.source.artifact = blob("substituted direct file");
    },
    (f) => {
      f.item.name = null;
    },
    (f) => {
      f.item.name = "Other";
    },
    (f) => {
      f.item.command = "\\setmathfont";
    },
    (f) => {
      f.item.status = "not_checked";
    },
    (f) => {
      f.item.runtime = "installed";
    },
    (f) => {
      f.state.origin = "log";
    },
    (f) => {
      f.state.phase = "running";
    },
    (f) => {
      f.state.report.truncated = true;
    },
    (f) => {
      f.state.local.runtimeDigest = null;
    },
    (f) => {
      f.state.runtimeDigest = "sha256:" + hash(92);
    },
    (f) => {
      f.entry.engines = [];
    },
    (f) => {
      f.entry.source.version = "main";
    },
    (f) => {
      f.entry.source.itemId = "https://example.invalid/font";
    },
    (f) => {
      Object.assign(f.entry.source, { url: "https://example.invalid/font" });
    },
    (f) => {
      const other = structuredClone(f.record);
      other.entry.version = "2";
      f.state.reviewed = () => other;
    },
    (f) => {
      f.page.entries.push({ ...f.entry, version: "2" });
    },
  ];
  for (const change of invalid) {
    const f = enabled();
    f.state.policy = "automatic";
    change(f);
    expect(await f.run()).toBe("blocked");
    expect(f.attempts).toHaveLength(0);
  }
});

it("counts unique files, existing selections, output bytes and owner charge independently", async () => {
  const full = enabled(16, 4 * mib);
  full.state.policy = "automatic";
  expect(await full.run()).toBe("attempted");
  expect(defined(full.attempts[0]).files).toHaveLength(16);
  expect(await enabled(17).run()).toBe("blocked");
  const selected = [
    {
      id: "font_" + "a".repeat(32),
      output: { sha256: hash(89), size: 32 * mib },
    },
  ];
  const tooMany = enabled(16);
  tooMany.state.selected = selected;
  expect(await tooMany.run()).toBe("blocked");
  const large = enabled(2, 16 * mib + 1);
  large.state.selected = selected;
  expect(await large.run()).toBe("blocked");
  const repeated = enabled(2);
  repeated.state.report.items[1] = { ...repeated.item, line: 2 };
  repeated.state.local.requests = new Map(
    [0, 1].map((i) => [i, { catalogue: repeated.page }]),
  );
  repeated.state.remainingBytes = 100;
  const { plan } = await preview(repeated);
  expect(plan.files).toHaveLength(1);
  expect(plan.requests).toHaveLength(2);
  expect(plan.charge).toBe(100);
});

it("claims once across handles even on failure and never retries automatically", async () => {
  const f = enabled();
  f.state.policy = "automatic";
  f.boundary.attempt = (plan) => {
    f.attempts.push(plan);
    return Promise.reject(new Error("failed"));
  };
  expect(await Promise.all([f.run(), f.run()])).toEqual(["failed", "blocked"]);
  expect(await f.run()).toBe("blocked");
  expect(f.attempts).toHaveLength(1);
});
it("rechecks automatic intake after claiming and refuses a partial batch", async () => {
  const f = enabled(2);
  f.state.policy = "automatic";
  f.boundary.claim = () => {
    f.state.remainingBytes = 199;
    return true;
  };
  expect(await f.run()).toBe("blocked");
  expect(f.attempts).toHaveLength(0);
  const mixed = enabled(2);
  mixed.state.policy = "automatic";
  defined(mixed.state.report.items[1]).name = null;
  expect(await mixed.run()).toBe("blocked");
  expect(mixed.attempts).toHaveLength(0);
});
it("honours cancellation before confirmation and during the sole attempt", async () => {
  const f = enabled();
  const p = await preview(f);
  f.controller.abort();
  expect(await p.confirm(f.actor, p.digest)).toBe("cancelled");
  expect(f.attempts).toHaveLength(0);
  const g = enabled();
  g.state.policy = "automatic";
  g.boundary.attempt = (_, signal, stillValid) => {
    expect(stillValid()).toBe(true);
    g.scopes.delete("render:fonts:write");
    expect(stillValid()).toBe(false);
    g.controller.abort();
    expect(signal.aborted).toBe(true);
    expect(stillValid()).toBe(false);
    return Promise.resolve();
  };
  expect(await g.run()).toBe("cancelled");
});

function durable(count = 1) {
  const f = enabled(count);
  const root = mkdtempSync(join(tmpdir(), "font-preparation-"));
  const file = join(root, "renderer.db");
  const db = new RendererDatabase(file);
  const peer = new RendererDatabase(file);
  onTestFinished(() => {
    for (const connection of [db, peer]) {
      if (connection.raw.isOpen) connection.close();
    }
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  for (const id of ["user", "other"])
    db.users.insertInvitation({
      id,
      displayName: id,
      role: "user",
      createdBy: "test",
      timestamp: "date",
    });
  db.serviceAccounts.insert({
    id: "account",
    ownerUserId: "user",
    name: "Service",
    clientType: "generic",
    timestamp: "date",
  });
  type Owner = Parameters<typeof prepareDurableFonts>[1];
  const owner: Owner = {
    db,
    storageRoot: root,
    maxUserStorageBytes: mib,
    minFreeStorageBytes: 10,
    readFreeStorageBytes: () => mib,
    current: () => f.state,
    attempt: f.boundary.attempt.bind(f.boundary),
  };
  const run = (id = "preparation", connection = db) =>
    prepareDurableFonts(
      id,
      connection === db ? owner : { ...owner, db: connection },
      f.controller.signal,
    );
  const claims = () =>
    peer.raw.prepare("SELECT * FROM font_preparation_claims").all();
  return { ...f, db, peer, file, owner, run, claims };
}

it("binds exact offline review bytes and rechecks revocation at confirmation and during a claim", async () => {
  const f = durable();
  const input = release();
  defined(input.record.entry.license).rights.subsetPdf = "allow";
  let active = true;
  const snapshot = () =>
    defined(
      releaseSnapshot(
        {
          now: () => now,
          current: () => ({ complete: true, entries: [observation(input)] }),
        },
        () => (active ? "acquire" : "hidden"),
        109,
      ),
    );
  const approval = observation(input);
  defined(f.state.report.items[0]).name = "Demo";
  f.state.enabledSources = ["github-releases"];
  f.owner.current = () => ({
    ...f.state,
    local: {
      ...f.state.local,
      requests: new Map([
        [0, { catalogue: defined(snapshot().catalogue(["Demo"])?.pages[0]) }],
      ]),
    },
    reviewed: (pin) => snapshot().resolve(pin)?.review,
  });
  const pending = await f.run();
  const other = await f.run("second");
  if (typeof pending === "string" || typeof other === "string")
    throw new Error("Missing preview");
  expect(pending.plan.files[0]).toMatchObject({
    reviewSha256: approval.sha256,
  });
  let valid: boolean | undefined;
  f.owner.attempt = (_plan, _signal, current) => {
    active = false;
    valid = current();
    return Promise.resolve();
  };
  expect(await pending.confirm(f.actor, pending.digest)).toBe("failed");
  expect(valid).toBe(false);
  expect(await other.confirm(f.actor, other.digest)).toBe("blocked");
  expect(f.claims()).toMatchObject([{ released: 1 }]);
});

it("commits one claim across confirmations, a lost reply and restart without retaining inputs", async () => {
  const f = durable();
  const first = await f.run();
  const second = await f.run("preparation", f.peer);
  if (typeof first === "string" || typeof second === "string")
    throw new Error("No preview");
  expect(first.digest).toBe(second.digest);
  expect(f.claims()).toEqual([]);
  const pending = first.confirm(f.actor, first.digest);
  expect(f.peer.fonts.pendingBytes()).toBe(100);
  expect(f.claims()).toMatchObject([
    {
      preparation_hash: sha256Hex("preparation"),
      plan_hash: first.digest,
      owner_user_id: "user",
      released: 0,
    },
  ]);
  expect(await second.confirm(f.actor, second.digest)).toBe("blocked");
  await pending;
  expect(f.attempts).toHaveLength(1);
  expect(f.claims()).toMatchObject([{ released: 1, exchanged: 0 }]);
  expect(JSON.stringify(f.claims())).not.toContain("private.tex");
  f.db.close();
  const restarted = new RendererDatabase(f.file);
  try {
    restarted.migrate();
    f.state.policy = "automatic";
    expect(await f.run("preparation", restarted)).toBe("blocked");
    f.state.actor = { userId: "other", type: "user", id: "other" };
    f.state.inputDigest = hash(93);
    expect(await f.run("preparation", restarted)).toBe("blocked");
    expect(await f.run("fresh", restarted)).toBe("attempted");
    expect(f.attempts).toHaveLength(2);
  } finally {
    restarted.close();
  }
});

it("holds the full reviewed WOFF2 charge once against competing intake, with only output bytes in the Job", async () => {
  const f = durable();
  f.state.policy = "automatic";
  f.entry.filename = "F.woff2";
  f.license.rights.unpack = "allow";
  f.record.output = { sha256: hash(73), size: 200 };
  f.record.chargedBytes = 299;
  expect(await f.run()).toBe("blocked");
  f.record.chargedBytes = 1300;
  f.owner.maxUserStorageBytes = 1299;
  expect(await f.run()).toBe("blocked");
  f.owner.maxUserStorageBytes = 1300;
  f.owner.readFreeStorageBytes = () => 1309;
  expect(await f.run()).toBe("failed");
  expect(f.claims()).toEqual([]);
  f.owner.readFreeStorageBytes = () => 1310;
  const pending = f.run();
  expect(f.attempts).toMatchObject([{ jobBytes: 200, charge: 1300 }]);
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(1300);
  expect(f.peer.jobs.storageUsageForUser("other")).toBe(0);
  expect(f.peer.fonts.pendingBytes()).toBe(1300);
  expect(f.peer.fonts.list("user")).toEqual([]);
  expect(() => assertUserStorageQuota(f.peer, "user", 1300, 1)).toThrow();
  const competitor = f.run("second", f.peer);
  expect(await pending).toBe("attempted");
  expect(await competitor).toBe("blocked");
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(0);
  expect(f.peer.fonts.pendingBytes()).toBe(0);
  expect(await f.run("second", f.peer)).toBe("attempted");
});

it.each(["failure", "cancel", "revoked", "expired", "mutation"])(
  "releases capacity and keeps the claim after %s",
  async (mode) => {
    const f = durable();
    f.state.policy = "automatic";
    let check: (() => boolean) | undefined;
    let validBefore: boolean | undefined, validAfter: boolean | undefined;
    f.owner.attempt = (plan, signal, valid) => {
      check = valid;
      validBefore = valid();
      if (mode === "failure") throw new Error("Inspection failed");
      if (mode === "cancel") f.controller.abort();
      if (mode === "revoked") f.scopes.delete("render:fonts:write");
      if (mode === "mutation") plan.files.length = 0;
      if (mode === "expired") {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(Number(f.claims()[0]?.expires_at));
        onTestFinished(() => {
          clock.mockRestore();
        });
      }
      validAfter = valid() || (mode === "cancel" && !signal.aborted);
      return Promise.resolve();
    };
    expect(await f.run()).toBe(mode === "cancel" ? "cancelled" : "failed");
    expect(validBefore).toBe(true);
    if (mode !== "failure") expect(validAfter).toBe(false);
    expect(f.peer.jobs.storageUsageForUser("user")).toBe(0);
    expect(f.claims()).toMatchObject([{ released: 1 }]);
    f.scopes.add("render:fonts:write");
    expect(check?.()).toBe(false);
    const retry = {
      ...f.owner,
      db: f.peer,
      attempt: f.boundary.attempt.bind(f.boundary),
    };
    expect(
      await prepareDurableFonts(
        "preparation",
        retry,
        new AbortController().signal,
      ),
    ).toBe("blocked");
    expect(f.attempts).toEqual([]);
  },
);

it("blocks a selected face substitution even if the registration ID and original hash still match", async () => {
  const f = durable();
  const row = registration("a", "user");
  f.db.fonts.reserve(row);
  f.db.fonts.finish(row.id, "ready");
  f.state.selected = [
    { id: row.id, output: { sha256: row.sha256, size: row.size } },
  ];
  const pending = await f.run();
  if (typeof pending === "string") throw new Error(pending);
  // Simulate storage damage beyond the normal immutability guard.
  f.peer.raw.exec("DROP TRIGGER immutable_font_version");
  f.peer.raw
    .prepare("UPDATE font_versions SET faces_json=? WHERE id=?")
    .run(row.faces.replace("Test-Regular", "Swap-Regular"), row.id);
  expect(await pending.confirm(f.actor, pending.digest)).toBe("blocked");
  expect(f.claims()).toEqual([]);
  expect(f.attempts).toEqual([]);
});

it("checks the exact selected bytes, account, role and quota again on confirmation", async () => {
  const f = durable();
  const row = registration("a", "user");
  f.db.fonts.reserve(row);
  f.db.fonts.finish(row.id, "ready");
  const output = { sha256: row.sha256, size: row.size };
  f.state.selected = [{ id: row.id, output }];
  for (const change of [
    () => {
      f.owner.maxUserStorageBytes++;
    },
    () =>
      f.peer.raw.exec(
        "UPDATE service_accounts SET security_version=security_version+1",
      ),
    () =>
      f.peer.raw.exec("UPDATE users SET security_version=security_version+1"),
    () => f.scopes.delete("render:fonts:share"),
    () =>
      f.peer.settings.upsert("lockdown_generation", "new", "operator", "date"),
    () => f.peer.raw.exec("UPDATE font_versions SET state='disabled'"),
  ]) {
    const p = await f.run();
    if (typeof p === "string") throw new Error(p);
    change();
    expect(await p.confirm(f.actor, p.digest)).toBe("blocked");
  }
  f.peer.raw.exec("UPDATE font_versions SET state='ready'");
  output.size++;
  expect(await f.run()).toBe("blocked");
  output.size--;
  output.sha256 = hash(42);
  expect(await f.run()).toBe("blocked");
  output.sha256 = row.sha256;
  f.state.administrator = true;
  expect(await f.run()).toBe("blocked");
  f.state.administrator = false;
  f.peer.raw.exec("UPDATE service_accounts SET status='disabled'");
  expect(await f.run()).toBe("blocked");
  expect(f.claims()).toEqual([]);
  expect(f.attempts).toEqual([]);
});

it("requires a persistent independent commit and rejects document-derived Fontsource under either policy", async () => {
  const f = durable();
  f.state.policy = "automatic";
  const nested = f.db.transaction(() => f.run());
  expect(await nested).toBe("blocked");
  f.entry.source.source = "fontsource";
  f.entry.source.version = "1.2.3";
  f.state.enabledSources = ["fontsource"];
  expect(await f.run()).toBe("blocked");
  f.state.policy = "confirm";
  expect(await f.run()).toBe("blocked");
  expect(f.claims()).toEqual([]);
  expect(f.attempts).toEqual([]);
});

it("stops after a committed claim if the review is withdrawn before handoff", async () => {
  const f = durable();
  f.state.policy = "automatic";
  f.owner.current = () => (f.peer.fonts.pendingBytes() ? undefined : f.state);
  expect(await f.run()).toBe("blocked");
  expect(f.claims()).toMatchObject([{ released: 1 }]);
  expect(f.peer.fonts.pendingBytes()).toBe(0);
  expect(await f.run()).toBe("blocked");
  expect(f.attempts).toEqual([]);
});

it("expires an abandoned hold after connection loss without allowing replay", async () => {
  const f = durable();
  f.state.policy = "automatic";
  const pending = f.run();
  const expiry = Number(defined(f.claims()[0]).expires_at);
  f.db.close();
  expect(await pending).toBe("failed");
  expect(f.peer.fonts.pendingBytes()).toBe(100);
  const clock = vi.spyOn(Date, "now").mockReturnValue(expiry);
  try {
    expect(f.peer.jobs.storageUsageForUser("user")).toBe(0);
    expect(f.peer.fonts.pendingBytes()).toBe(0);
    expect(await f.run("preparation", f.peer)).toBe("blocked");
    expect(await f.run("next", f.peer)).toBe("attempted");
  } finally {
    clock.mockRestore();
  }
});

it("accounts for staging bytes and live per-user limits alongside an active hold", async () => {
  const f = durable();
  f.state.policy = "automatic";
  f.owner.maxUserStorageBytes = 200 * mib;
  f.owner.readFreeStorageBytes = () => 200 * mib;
  const staged = { ...registration("b", "user"), charge: 100 * mib - 100 };
  f.db.fonts.reserve(staged);
  f.db.settings.setUserLimit(
    "user",
    "max_user_storage_bytes",
    100 * mib,
    false,
  );
  const pending = f.run();
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(100 * mib);
  expect(f.peer.fonts.pendingBytes()).toBe(100 * mib);
  const other = f.run("second", f.peer);
  f.peer.settings.setUserLimit(
    "user",
    "max_user_storage_bytes",
    undefined,
    false,
  );
  expect(await other).toBe("blocked");
  expect(await pending).toBe("failed");
  expect(f.peer.fonts.pendingBytes()).toBe(staged.charge);
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(staged.charge);
  expect(f.claims()).toMatchObject([{ released: 1 }]);
});

function staging(count = 1) {
  const f = durable(count);
  f.state.enabledSources = ["github-releases"];
  f.state.policy = "automatic";
  const blobs = new Map<string, Buffer>();
  const files = f.records.map((review, index) => {
    const { entry } = review;
    const license = defined(entry.license);
    const web = index === 0;
    const filename = entry.filename;
    const output = `output-${index}`;
    const original = web ? "original" : output;
    const contents = new Set([
      original,
      output,
      "Licence\n",
      "Review",
      "Notice",
    ]);
    if (web) contents.add("options");
    for (const text of contents)
      blobs.set(blob(text).sha256, Buffer.from(text));
    if (web) entry.filename = "F0.woff2";
    entry.original = blob(original);
    entry.source = {
      ...entry.source,
      source: "github-releases",
      version: "v1",
      artifact: entry.original,
    };
    license.licenseText = blob("Licence\n");
    license.evidence = blob("Review");
    license.documents = [
      { role: "notice", name: "NOTICE", blob: blob("Notice") },
      { role: "terms", name: "Terms", blob: blob("Notice") },
    ];
    license.rights.unpack = "allow";
    review.output = blob(output);
    const [face] = fontInspectionSchema.shape.faces.parse(
      JSON.parse(registration().faces),
    );
    const inspection = fontInspectionSchema.parse({
      original: entry.original,
      output: review.output,
      filename,
      faces: [{ ...face, ...entry.faces[0] }],
      unpack: web
        ? {
            format: "woff2",
            tool: { name: "sfnt-unpack", version: "1" },
            options: blob("options"),
          }
        : null,
    });
    Object.assign(review, { inspection });
    const record = fontRegistrationEvidenceSchema.parse({
      fontId: registration().id,
      ownerUserId: f.actor.userId,
      version: entry.version,
      origin: entry.source.source,
      source: entry.source,
      original: entry.original,
      output: review.output,
      unpack: inspection.unpack,
      license,
    });
    // Each registration pays for the stored hex digest, metadata and distinct role bytes.
    review.chargedBytes =
      64 +
      Buffer.byteLength(
        JSON.stringify(record) +
          JSON.stringify(inspection.faces) +
          filename +
          entry.version +
          license.licenseName +
          "Licence\n",
      ) +
      [...contents].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
    return {
      inspection: structuredClone(inspection),
      frame: Buffer.from(
        inspectionFrame("ttf", inspection.output, inspection.faces),
      ),
      member: null as string | null,
    };
  });
  const exact = f.records.reduce((sum, r) => sum + r.chargedBytes, 0);
  const inspect = vi.fn(() => Promise.resolve({ files, blobs }));
  const owner = {
    db: f.db,
    storageRoot: f.owner.storageRoot,
    maxUserStorageBytes: exact,
    minFreeStorageBytes: 10,
    readFreeStorageBytes: () => exact + 10,
    current: () => f.state,
    inspect,
  };
  const run = (db = f.db, id = "preparation", signal = f.controller.signal) =>
    prepareDurableFonts(id, { ...owner, db }, signal);
  const rows = (db = f.peer) =>
    db.raw.prepare("SELECT * FROM font_versions ORDER BY filename").all();
  return { ...f, files, blobs, exact, inspect, owner, run, rows };
}

it("exchanges once at both exact limits, retaining private B1 evidence and no selectable IDs", async () => {
  const f = staging(2);
  f.state.policy = "confirm";
  let beforeCommit: number[] | undefined;
  f.owner.readFreeStorageBytes = () => {
    if (f.rows(f.db).length)
      beforeCommit = [
        f.db.fonts.pendingBytes(),
        f.peer.fonts.pendingBytes(),
        f.rows().length,
        Number(f.claims()[0]?.released),
      ];
    return f.exact + 10;
  };
  const first = await f.run();
  const other = await f.run(f.peer);
  if (typeof first === "string" || typeof other === "string")
    throw new Error("Missing preview");
  const pending = first.confirm(f.actor, first.digest);
  expect(f.peer.fonts.pendingBytes()).toBe(f.exact);
  expect(await other.confirm(f.actor, other.digest)).toBe("blocked");
  expect(await pending).toBe("attempted");
  expect(f.inspect).toHaveBeenCalledTimes(1);
  expect(beforeCommit).toEqual([f.exact, f.exact, 0, 0]);
  expect(f.claims()).toMatchObject([
    { released: 1, exchanged: 1, reserved_bytes: f.exact },
  ]);
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(f.exact);
  expect(f.peer.fonts.pendingBytes()).toBe(f.exact);
  expect(f.rows()).toMatchObject(
    f.records.map(({ chargedBytes }) => ({
      state: "staging",
      scope: "private",
      charged_bytes: chargedBytes,
    })),
  );
  expect(f.peer.fonts.list("user")).toEqual([]);
  expect([...fontBackupRows(f.peer.raw)]).toEqual([]);
  for (const row of f.rows()) {
    const id = String(row.id);
    expect(() => f.peer.fonts.inspect("user", id)).toThrow();
    expect(() =>
      f.peer.transaction(() =>
        validateFontSelection(f.peer, "user", "lualatex", [id]),
      ),
    ).toThrow();
  }
  const directory = join(f.owner.storageRoot, "fonts");
  expect(readdirSync(directory).sort()).toEqual([...f.blobs.keys()].sort());
  for (const [hash, data] of f.blobs)
    expect(readFileSync(join(directory, hash))).toEqual(data);
});

it("returns surplus to the owner but never offsets an underfunded file with another file's surplus", async () => {
  const f = staging(2);
  const second = defined(f.records[1]);
  f.record.chargedBytes++;
  second.chargedBytes--;
  expect(await f.run()).toBe("failed");
  expect(f.rows()).toEqual([]);
  expect(f.peer.fonts.pendingBytes()).toBe(0);
  expect(f.claims()).toMatchObject([{ released: 1 }]);
  second.chargedBytes++;
  f.owner.maxUserStorageBytes++;
  f.owner.readFreeStorageBytes = () => f.exact + 11;
  expect(await f.run()).toBe("blocked");
  expect(await f.run(f.peer, "fresh")).toBe("attempted");
  expect(f.peer.jobs.storageUsageForUser("user")).toBe(f.exact);
  expect(f.peer.fonts.pendingBytes()).toBe(f.exact);
});

it("binds the reviewed archive member and rejects a conflicting selected face", async () => {
  const f = staging();
  const file = defined(f.files[0]);
  const member = "family/F0.woff2";
  f.record.archive = true;
  f.entry.source.artifact = blob("archive");
  Object.assign(f.record, { memberSha256: sha256Hex(JSON.stringify(member)) });
  file.member = "different/F0.woff2";
  expect(await f.run()).toBe("failed");
  file.member = member;
  const prior = registration("c", "user");
  prior.faces = JSON.stringify(file.inspection.faces);
  f.db.fonts.reserve(prior);
  f.db.fonts.finish(prior.id, "ready");
  f.owner.maxUserStorageBytes += prior.charge;
  f.state.selected = [
    { id: prior.id, output: { sha256: prior.sha256, size: prior.size } },
  ];
  expect(await f.run(f.db, "conflict")).toBe("failed");
  expect(f.rows()).toMatchObject([{ id: prior.id, state: "ready" }]);
  f.state.selected = [];
  expect(await f.run(f.db, "clean")).toBe("attempted");
  expect(f.peer.fonts.list("user").map((row) => row.id)).toEqual([prior.id]);
});

it.each([
  "original",
  "output-0",
  "options",
  "Review",
  "Notice",
  "Licence\n",
  "frame",
  "recipe",
  "face",
  "matching forged frame",
  "missing",
  "extra",
])(
  "fails closed on changed or incomplete restricted evidence (%s)",
  async (change) => {
    const f = staging();
    const file = defined(f.files[0]);
    if (change === "frame") file.frame[0] = 0;
    else if (change === "recipe")
      defined(file.inspection.unpack).tool.version = "2";
    else if (change === "face") defined(file.inspection.faces[0]).math = true;
    else if (change === "matching forged frame") {
      defined(file.inspection.faces[0]).fsType = 2;
      file.frame = Buffer.from(
        inspectionFrame("ttf", file.inspection.output, file.inspection.faces),
      );
    } else if (change === "missing") f.blobs.delete(blob("Notice").sha256);
    else if (change === "extra") f.files.push(file);
    else defined(f.blobs.get(blob(change).sha256)).fill(0);
    expect(await f.run()).toBe("failed");
    expect(f.rows()).toEqual([]);
    expect(f.claims()).toMatchObject([{ released: 1 }]);
    expect(await f.run(f.peer)).toBe("blocked");
    expect(f.inspect).toHaveBeenCalledTimes(1);
  },
);

it.each([
  "actor",
  "selection",
  "lockdown",
  "rights",
  "plan",
  "quota",
  "space",
  "unknown",
  "cancel",
])(
  "rolls back the whole exchange on %s change inside the reservation lock",
  async (change) => {
    const f = staging(2);
    const selected = registration("a", "user");
    f.db.fonts.reserve(selected);
    f.db.fonts.finish(selected.id, "ready");
    f.state.selected = [
      {
        id: selected.id,
        output: { sha256: selected.sha256, size: selected.size },
      },
    ];
    f.owner.maxUserStorageBytes += selected.charge;
    let observed = false;
    f.owner.readFreeStorageBytes = () => {
      if (f.rows(f.db).length === 3) {
        observed = true;
        if (change === "actor")
          f.db.raw.exec("UPDATE service_accounts SET status='disabled'");
        if (change === "selection")
          f.db.fonts.change(
            defined(f.db.users.get("user")),
            selected.id,
            "disable",
          );
        if (change === "lockdown")
          f.db.settings.upsert(
            "lockdown_generation",
            "new",
            "operator",
            "date",
          );
        if (change === "rights") f.license.rights.embedPdf = "deny";
        if (change === "plan") f.state.inputDigest = hash(96);
        if (change === "quota") f.db.fonts.reserve(registration("b", "user"));
        if (change === "space") return f.exact + 9;
        if (change === "unknown") return NaN;
        if (change === "cancel") f.controller.abort();
      }
      return f.exact + 10;
    };
    expect(await f.run()).toBe(change === "cancel" ? "cancelled" : "failed");
    expect(observed).toBe(true);
    expect(f.rows()).toMatchObject([{ id: selected.id, state: "ready" }]);
    expect(f.peer.jobs.storageUsageForUser("user")).toBe(selected.charge);
    expect(f.claims()).toMatchObject([{ released: 1 }]);
  },
);

it.each(["abort", "interrupted cleanup"])(
  "preserves the claim after commit and %s, including on restart",
  async (mode) => {
    const f = staging();
    const directory = join(f.owner.storageRoot, "fonts");
    f.owner.current = () => {
      if (
        f.rows().length &&
        readdirSync(directory).some((name) => f.blobs.has(name))
      )
        f.controller.abort();
      return f.state;
    };
    if (mode === "interrupted cleanup")
      vi.spyOn(f.db.fonts, "finish").mockImplementation(() => {
        throw new Error("interruption");
      });
    expect(await f.run()).toBe("cancelled");
    expect(readdirSync(directory)).toHaveLength(1);
    expect(f.rows()).toMatchObject([
      { scope: "private", state: mode === "abort" ? "deleting" : "staging" },
    ]);
    expect(f.peer.jobs.storageUsageForUser("user")).toBe(f.exact);
    f.db.close();
    const restarted = new RendererDatabase(f.file);
    try {
      expect(restarted.fonts.list("user")).toEqual([]);
      collectFonts(
        restarted.raw,
        f.owner.storageRoot,
        new Set(),
        "9999-01-01T00:00:00.000Z",
        16,
      );
      expect(restarted.jobs.storageUsageForUser("user")).toBe(0);
      expect(readdirSync(directory)).toEqual([]);
      expect(
        await f.run(restarted, "preparation", new AbortController().signal),
      ).toBe("blocked");
      expect(f.claims()).toMatchObject([{ released: 1 }]);
      expect(f.inspect).toHaveBeenCalledTimes(1);
    } finally {
      restarted.close();
    }
  },
);
