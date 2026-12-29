import { expect, it } from "vitest";
import type { RenderApiScope } from "../packages/contracts/src/index.js";
import {
  fontCatalogueEntrySchema,
  type FontRights,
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
  "blocks shared first-party preparation when third-party rendering is %s",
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
    f.state.policy = "automatic";
    expect(await f.run()).toBe("blocked");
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
    expect(await f.run()).toBe("blocked");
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

it("requires reviewed rights for each actual use, including archive extraction", async () => {
  const f = enabled();
  f.state.outputs.push("svg");
  f.state.thirdParty = true;
  f.record.archive = true;
  const { rights } = f.license;
  rights.deliverSvg = rights.thirdPartyRender = rights.unpack = "allow";
  const required: (keyof FontRights)[] = [
    "server",
    "privateUse",
    "backup",
    "restore",
    "embedPdf",
    "subsetPdf",
    "deliverSvg",
    "thirdPartyRender",
    "unpack",
  ];
  for (const key of required) {
    rights[key] = "unknown";
    expect(await f.run()).toBe("blocked");
    rights[key] = "allow";
  }
  await preview(f);
  f.state.scope = "shared";
  f.state.administrator = true;
  rights.sharedUse = "allow";
  expect(await f.run()).toBe("blocked");
  rights.distributeOriginal = "allow";
  await preview(f);
  f.license.basis = "declaration";
  expect(await f.run()).toBe("blocked");
  f.entry.license = null;
  expect(await f.run()).toBe("blocked");
});

it("never substitutes or uses unchecked, dynamic, log, running or unapproved evidence", async () => {
  const invalid: ((f: Fixture) => void)[] = [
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
