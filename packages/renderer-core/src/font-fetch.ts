import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  fontSourceSchema,
  fontLookupSchema,
  type FontLookup,
  type FontSource,
  type FontBlob,
} from "@latex-renderer/contracts/font-supply";
import {
  assertDistinctFontFaces,
  fontFamilyGroups,
  familyItemId,
  familyPin,
  bindInspectedFontsource,
  catalogueKey,
  checkFontsourcePin,
} from "@latex-renderer/database";
import {
  planFetchedFont,
  type FetchedFile,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { fontContentBudget } from "./font-content.js";
import { fetchFailure, type FontProgress } from "./font-https.js";
import {
  refreshGoogleIndex,
  liveGoogle,
  type GoogleSnapshot,
} from "./font-fetch-google.js";
import {
  debianPackages,
  fontsourceFile,
  fontsourceFamily,
  currentFontsourceFamily,
  type FontsourceFamily,
  githubAsset,
  githubCandidates,
  fontsourceCandidates,
  latestFontsource,
  type DebianFetchPolicy,
  type FontIdentifier,
} from "./font-fetch-providers.js";
import {
  blob,
  requireSource,
  withFontFetch,
  type FetchSession,
  type Provider,
} from "./font-fetch-transport.js";

export interface FontRead {
  progress?: FontProgress;
  signal: AbortSignal;
  current(source: Provider): boolean;
}
export interface FontAcquisition extends FontRead {
  inspect(
    file: FetchedFile,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<Buffer>;
  // Compare against durable pins on the owner's side, including after inspection.
  accepts(
    pin: FontSource,
    evidence: Artifact["evidence"],
    inspectionSha256?: string,
  ): boolean;
}

type GoogleIndex = GoogleSnapshot["catalogue"];
type Styles = Awaited<ReturnType<GoogleIndex["styles"]>>;
type Artifact = Awaited<
  ReturnType<
    | Styles["read"]
    | typeof githubAsset
    | typeof fontsourceFile
    | ReturnType<typeof debianPackages>
  >
>;
type Verified = Pick<
  ReturnType<ReturnType<typeof planFetchedFont>["verify"]>,
  "files"
>;

function bindFiles(pin: FontSource, verified: Verified) {
  const { files } = verified;
  const inspections = files.map((f) => f.inspection);
  assertDistinctFontFaces(inspections);
  return files.map(({ member, inspection, engines, glyphs, provenance }) => {
    const source =
      member === null
        ? pin
        : { ...pin, itemId: sha256Hex(JSON.stringify([pin.itemId, member])) };
    requireSource(
      (member === null) ===
        isDeepStrictEqual(pin.artifact, inspection.original),
    );
    requireSource(
      member === null || pin.artifact.sha256 !== inspection.output.sha256,
    );
    return { source, member, inspection, engines, glyphs, provenance };
  });
}

// The outer archive is transport evidence. Only originals, outputs and
// decoder options enter storage. Recompute every identity at the handoff.
function storageBlobs({ files }: Verified) {
  const blobs = new Map<string, Buffer>();
  const budget = fontContentBudget("family");
  function add(expected: FontBlob, bytes: Buffer) {
    budget.record(expected);
    requireSource(
      Buffer.isBuffer(bytes) &&
        bytes.length === expected.size &&
        sha256Hex(bytes) === expected.sha256,
    );
    blobs.set(expected.sha256, bytes);
  }
  for (const { inspection, originalBytes, bytes, optionsBytes } of files) {
    add(inspection.original, originalBytes);
    add(inspection.output, bytes);
    if (inspection.unpack) {
      requireSource(optionsBytes);
      add(inspection.unpack.options, optionsBytes);
    } else requireSource(optionsBytes === null);
  }
  return blobs;
}

function exact(input: FontIdentifier | FontsourceFamily, fields: string[]) {
  const keys = Object.keys(input);
  requireSource(
    keys.length === fields.length + 1 &&
      keys.includes("source") &&
      fields.every((k) => keys.includes(k)),
  );
}

// The API retains one instance per trusted policy generation.
export function externalFontFetch(
  policy: {
    enabled?: readonly Provider[];
    debian?: DebianFetchPolicy;
    fontsource?: DatabaseSync;
    googleIndex?: DatabaseSync;
    debianIndex?: DatabaseSync;
  } = {},
) {
  const enabled = new Set(policy.enabled);
  const db = policy.fontsource;
  const history = policy.debianIndex ?? policy.googleIndex ?? db;
  const debian =
    enabled.has("debian-main") && policy.debian && history
      ? debianPackages(policy.debian, history)
      : undefined;
  const accepted = new Map<string, { artifact: string; inspection: string }>();
  let index: GoogleSnapshot | undefined;

  function permitted(owner: FontRead, source: Provider) {
    try {
      return (
        enabled.has(source) &&
        !owner.signal.aborted &&
        Object.is(owner.current(source), true)
      );
    } catch {
      return false;
    }
  }

  async function acquire(
    source: Provider,
    owner: FontAcquisition,
    resolve: (session: FetchSession) => Promise<Artifact>,
    valid = () => true,
  ) {
    return withFontFetch(
      owner.signal,
      () => valid() && permitted(owner, source),
      async (session) => verify(session, owner, source, await resolve(session)),
      owner.progress,
    );
  }

  async function verify(
    session: FetchSession,
    owner: FontAcquisition,
    source: Provider,
    result: Artifact,
  ) {
    const { bytes, version, filename, identity, evidence } = result;
    const pin = fontSourceSchema.parse({
      source,
      version,
      itemId: sha256Hex(identity),
      artifact: blob(bytes),
    });
    requireSource(
      source === evidence.source &&
        isDeepStrictEqual(pin.artifact, evidence.artifact),
    );
    const key = source === "github-releases" ? pin.itemId : catalogueKey(pin);
    const artifact = sha256Hex(JSON.stringify(pin));
    const checkPin = (inspection?: string) => {
      session.check();
      if ("check" in result) result.check();
      const prior = accepted.get(key);
      requireSource(
        prior === undefined
          ? accepted.size < 10000
          : prior.artifact === artifact,
      );
      requireSource(
        Object.is(
          owner.accepts(
            structuredClone(pin),
            structuredClone(evidence),
            inspection,
          ),
          true,
        ),
      );
      session.check();
    };
    checkPin();
    const file = { filename, original: pin.artifact };
    const plan = planFetchedFont(file);
    const request = Buffer.from(bytes);
    const inspectionSignal = AbortSignal.any([
      session.signal,
      AbortSignal.timeout(30000),
    ]);
    const response = await session.wait(
      owner.inspect(structuredClone(file), request, inspectionSignal),
      inspectionSignal,
    );
    if (inspectionSignal.aborted) throw fetchFailure("FONT_FETCH_CONNECTION");
    checkPin();
    requireSource(
      request.equals(bytes) &&
        Buffer.isBuffer(response) &&
        response.length <= plan.limit,
    );
    const verified = plan.verify(bytes, Buffer.from(response));
    // GitHub can issue names outside TeX's alphabet. Keep the original spelling
    // even if an opaque storage basename was needed at the reader boundary.
    if (
      evidence.source === "github-releases" &&
      /\.otc$/i.test(evidence.name)
    ) {
      const only = verified.files[0];
      requireSource(
        verified.files.length === 1 &&
          only &&
          only.member === null &&
          only.inspection.originalFilename === filename,
      );
      only.inspection.originalFilename = evidence.name;
    }
    const records = structuredClone(bindFiles(pin, verified));
    const face = records[0]?.inspection.faces[0];
    if (
      evidence.source === "google-fonts" ||
      evidence.source === "fontsource"
    ) {
      requireSource(
        records.length === 1 &&
          records[0]?.inspection.faces.length === 1 &&
          face &&
          face.family === evidence.family &&
          face.slant === (evidence.style === "italic" ? "italic" : "upright"),
      );
      if (evidence.source === "google-fonts")
        requireSource(
          face.postScriptName === evidence.postScriptName &&
            face.weight === evidence.weight,
        );
    }
    if (evidence.source === "fontsource") {
      const variable = evidence.weight === "wght";
      requireSource(
        face &&
          face.variable === variable &&
          evidence.variants.includes(face.weight) &&
          (variable
            ? face.axes?.some(
                (axis) =>
                  axis.tag === "wght" &&
                  axis.default === face.weight &&
                  axis.min < axis.max &&
                  evidence.variants.every(
                    (weight) => weight >= axis.min && weight <= axis.max,
                  ),
              )
            : face.weight === evidence.weight),
      );
    }
    const inspection = sha256Hex(JSON.stringify(records));
    const check = () => checkPin(inspection);
    const prior = accepted.get(key);
    requireSource(!prior || prior.inspection === inspection);
    storageBlobs(verified);
    check();
    const digest = sha256Hex(JSON.stringify([pin, evidence, records]));
    if (source === "fontsource") {
      requireSource(db);
      bindInspectedFontsource(db, identity, pin.artifact, digest, () => {
        check();
        return true;
      });
      check();
    }
    accepted.set(key, { artifact, inspection });
    const transfer = {
      pin: structuredClone(pin),
      evidence: structuredClone(evidence),
      artifactBytes: bytes,
      files: verified.files,
      digest,
      inspectionSha256: inspection,
    };
    function checkRecords() {
      check();
      requireSource(
        transfer.digest === digest &&
          transfer.inspectionSha256 === inspection &&
          isDeepStrictEqual(pin, transfer.pin) &&
          isDeepStrictEqual(evidence, transfer.evidence) &&
          isDeepStrictEqual(records, bindFiles(pin, transfer)),
      );
      if (source === "fontsource")
        requireSource(db && checkFontsourcePin(db, identity, pin.artifact));
    }
    function checkedBlobs() {
      checkRecords();
      requireSource(
        Buffer.isBuffer(transfer.artifactBytes) &&
          isDeepStrictEqual(blob(transfer.artifactBytes), pin.artifact),
      );
      return storageBlobs(transfer);
    }
    const groups = fontFamilyGroups(records.map((r) => r.inspection));
    const families = groups.flatMap((group) => group.families);

    function registration(selected?: readonly string[]) {
      const group =
        selected === undefined
          ? groups.length === 1
            ? groups[0]
            : undefined
          : groups.find(
              ({ names }) =>
                names.length === selected.length &&
                names.every((name) => selected.includes(name)),
            );
      requireSource(group);
      const choices = new Set(group.names);
      const blobs = checkedBlobs();
      const expected = records
        .filter(({ inspection }) => {
          const matches = inspection.faces.filter((face) =>
            choices.has(face.family),
          );
          // Never expose excluded faces via the original collection file.
          requireSource(
            !matches.length || matches.length === inspection.faces.length,
          );
          return matches.length;
        })
        .map(({ inspection, source }) => ({
          inspection,
          source,
          version,
          license: null,
        }));
      const allowed = new Set(
        expected.flatMap(({ inspection: { original, output, unpack } }) => [
          original.sha256,
          output.sha256,
          ...(unpack ? [unpack.options.sha256] : []),
        ]),
      );
      const inputs = structuredClone(expected);
      check();
      return {
        inputs,
        check: () => {
          // The caller can retain the transfer during asynchronous staging.
          // Revalidate the entire batch, including the outer archive.
          checkedBlobs();
          requireSource(isDeepStrictEqual(inputs, expected));
          check();
        },
        readBlob: (hash: string) => {
          checkRecords();
          requireSource(isDeepStrictEqual(inputs, expected));
          requireSource(allowed.has(hash));
          const data = blobs.get(hash);
          requireSource(data && sha256Hex(data) === hash);
          return Buffer.from(data);
        },
      };
    }
    function selectGroup(selected?: readonly string[]) {
      requireSource(
        evidence.source === "github-releases" ||
          evidence.source === "debian-main",
      );
      const namespace =
        evidence.source === "github-releases"
          ? String(evidence.repositoryId)
          : evidence.packageName;
      return combine(namespace, [registration(selected)]);
    }
    function selectFamily(name?: string) {
      if (name === undefined) return selectGroup();
      const group = groups.find(({ names }) => names.includes(name));
      requireSource(group);
      return selectGroup(group.names);
    }
    const choices = groups.map(({ names, families, fileCount, faceCount }) =>
      structuredClone({ names, families, fileCount, faceCount }),
    );
    return Object.assign(transfer, {
      registration,
      families,
      choices,
      selectGroup,
      selectFamily,
    });
  }

  interface Part {
    inputs: {
      inspection: Verified["files"][number]["inspection"];
      source: FontSource;
      version: string;
      license: null;
    }[];
    check: () => void;
    readBlob: (hash: string) => Buffer;
  }
  function combine(namespace: string, parts: Part[]) {
    const expected = structuredClone(parts.flatMap((part) => part.inputs));
    const [group] = fontFamilyGroups(expected.map((input) => input.inspection));
    requireSource(group);
    const pin = familyPin(familyItemId(namespace, group.names), expected);
    assertDistinctFontFaces(expected.map((member) => member.inspection));
    const inputs = structuredClone(expected);
    const savedPin = structuredClone(pin);
    const readers = new Map<string, Part["readBlob"]>();
    for (const part of parts) {
      part.check();
      for (const {
        inspection: { original, output, unpack },
      } of part.inputs)
        for (const item of [
          original,
          output,
          ...(unpack ? [unpack.options] : []),
        ])
          readers.set(item.sha256, part.readBlob);
    }
    function check() {
      for (const part of parts) part.check();
      requireSource(
        isDeepStrictEqual(expected, inputs) && isDeepStrictEqual(savedPin, pin),
      );
    }
    return {
      pin,
      inputs,
      check,
      family: group.families[0],
      families: group.families,
      names: group.names,
      fileCount: group.fileCount,
      faceCount: group.faceCount,
      readBlob: (hash: string) => {
        const read = readers.get(hash);
        requireSource(
          read &&
            isDeepStrictEqual(expected, inputs) &&
            isDeepStrictEqual(savedPin, pin),
        );
        return read(hash);
      },
    };
  }

  async function acquireFiles(
    session: FetchSession,
    owner: FontAcquisition,
    source: "google-fonts" | "fontsource",
    namespace: string,
    files: (() => Promise<Artifact>)[],
  ) {
    const budget = fontContentBudget("family");
    const parts: Part[] = [];
    for (const read of files) {
      session.check();
      const result = await verify(session, owner, source, await read());
      const part = result.registration();
      for (const {
        inspection: { original, output, unpack },
      } of part.inputs) {
        budget.record(original);
        budget.record(output);
        if (unpack) budget.record(unpack.options);
      }
      parts.push(part);
    }
    return combine(namespace, parts);
  }

  function active(owner: FontRead) {
    const snapshot = index;
    if (!permitted(owner, "google-fonts"))
      throw fetchFailure("FONT_FETCH_DENIED");
    if (!snapshot || !liveGoogle(snapshot))
      throw fetchFailure("FONT_FETCH_MISSING");
    return snapshot;
  }
  return {
    async currentFamily(
      owner: FontAcquisition,
      lookup: FontLookup,
      names: readonly string[],
    ) {
      const key = fontLookupSchema.parse(lookup);
      switch (key.source) {
        case "google-fonts": {
          await this.refreshGoogle(owner);
          const styles = await this.googleStyles(
            owner,
            this.googleFamilyId(owner, key.family),
          );
          return styles.acquireFamily(owner);
        }
        case "debian-main":
          return (await this.acquire(owner, key)).selectGroup(names);
        case "github-releases": {
          const result = await acquire(key.source, owner, async (session) => {
            const candidates = await githubCandidates(
              session,
              key.repositoryId,
            );
            // The saved repository does not distinguish multiple assets.
            const [only] = candidates;
            requireSource(only && candidates.length === 1 && only.view.latest);
            return githubAsset(session, only.input, only.expected);
          });
          return result.selectGroup(names);
        }
        case "fontsource":
          if (!db) throw fetchFailure("FONT_FETCH_DENIED");
          return withFontFetch(
            owner.signal,
            () => permitted(owner, key.source),
            async (session) =>
              acquireFiles(
                session,
                owner,
                key.source,
                JSON.stringify([key.id, key.subset]),
                await currentFontsourceFamily(session, key, db),
              ),
            owner.progress,
          );
      }
    },
    async search(
      owner: FontAcquisition,
      source: Exclude<Provider, "google-fonts">,
      query: string,
      offset = 0,
    ) {
      requireSource(
        typeof query === "string" &&
          query.length <= 200 &&
          Number.isSafeInteger(offset) &&
          offset >= 0 &&
          offset <= 10000,
      );
      const allowed = () => permitted(owner, source);
      const rows = await withFontFetch(
        owner.signal,
        allowed,
        async (session) => {
          switch (source) {
            case "github-releases":
              return (await githubCandidates(session, query)).map((row) => ({
                ...row,
                kind: "github-releases" as const,
              }));
            case "debian-main":
              if (!debian) throw fetchFailure("FONT_FETCH_DENIED");
              return (await debian.search(session, query)).map((row) => ({
                ...row,
                kind: "debian-main" as const,
              }));
            case "fontsource":
              if (!db) throw fetchFailure("FONT_FETCH_DENIED");
              return (await fontsourceCandidates(session, query)).map(
                (row) => ({ ...row, kind: "fontsource" as const }),
              );
            default:
              throw fetchFailure("FONT_FETCH_DENIED");
          }
        },
        owner.progress,
      );
      const page = rows.slice(offset, offset + 64);
      const expires = performance.now() + 90000;
      let used = false;
      return {
        total: rows.length,
        candidates: page.map((row) => structuredClone(row.view)),
        async select(index: number, subset?: string) {
          const row = page[index];
          requireSource(
            !used &&
              performance.now() < expires &&
              Number.isInteger(index) &&
              row,
          );
          used = true;
          if (!allowed()) throw fetchFailure("FONT_FETCH_DENIED");
          if (row.kind === "fontsource") {
            requireSource(db && subset && row.view.subsets.includes(subset));
            return withFontFetch(
              owner.signal,
              allowed,
              async (session) => {
                const { input, files } = await latestFontsource(
                  session,
                  row,
                  subset,
                  db,
                );
                return {
                  input,
                  family: await acquireFiles(
                    session,
                    owner,
                    "fontsource",
                    JSON.stringify([input.id, subset]),
                    files,
                  ),
                };
              },
              owner.progress,
            );
          }
          requireSource(subset === undefined);
          const distribution = await acquire(source, owner, (session) => {
            if (row.kind === "github-releases")
              return githubAsset(session, row.input, row.expected);
            if (!debian) throw fetchFailure("FONT_FETCH_DENIED");
            return debian(session, row.input.packageName, row.expected);
          });
          return { input: row.input, distribution };
        },
      };
    },
    async refreshGoogle(owner: FontRead) {
      owner.signal.throwIfAborted();
      if (!permitted(owner, "google-fonts"))
        throw fetchFailure("FONT_FETCH_DENIED");
      if (index && liveGoogle(index, 3_600_000)) return;
      const next = await withFontFetch(
        owner.signal,
        () => permitted(owner, "google-fonts"),
        (session) =>
          refreshGoogleIndex(session, policy.googleIndex ?? db, index),
        owner.progress,
      );
      if (!permitted(owner, "google-fonts"))
        throw fetchFailure("FONT_FETCH_DENIED");
      index = next;
    },
    searchGoogle(owner: FontRead, query: string, offset = 0) {
      return active(owner).catalogue.search(query, offset);
    },
    googleFamilyId(owner: FontRead, name: string) {
      return active(owner).catalogue.familyId(name);
    },
    async googleStyles(owner: FontRead, id: string) {
      const snapshot = active(owner);
      const valid = () => snapshot === index && liveGoogle(snapshot);
      const styles = await withFontFetch(
        owner.signal,
        () => valid() && permitted(owner, "google-fonts"),
        (session) => snapshot.catalogue.styles(session, id),
        owner.progress,
      );
      return {
        entries: structuredClone(styles.entries),
        acquireFamily: (operation: FontAcquisition) =>
          withFontFetch(
            operation.signal,
            () => valid() && permitted(operation, "google-fonts"),
            (session) =>
              acquireFiles(
                session,
                operation,
                "google-fonts",
                "google/fonts",
                styles.entries.map(
                  (file) => () => styles.read(session, file.id),
                ),
              ),
            operation.progress,
          ),
        acquire: (operation: FontAcquisition, fileId: string) =>
          acquire(
            "google-fonts",
            operation,
            (session) => styles.read(session, fileId),
            valid,
          ),
      };
    },
    async fontsourceFamily(owner: FontAcquisition, input: FontsourceFamily) {
      const id = { ...input };
      exact(id, ["id", "version", "subset", "format"]);
      requireSource(Object.is(id.source, "fontsource"));
      if (!db) throw fetchFailure("FONT_FETCH_DENIED");
      return withFontFetch(
        owner.signal,
        () => permitted(owner, id.source),
        async (session) =>
          acquireFiles(
            session,
            owner,
            id.source,
            JSON.stringify([id.id, id.subset]),
            await fontsourceFamily(session, id, db),
          ),
        owner.progress,
      );
    },
    async acquire(owner: FontAcquisition, input: FontIdentifier) {
      const id = { ...input };
      return acquire(id.source, owner, (session) => {
        switch (id.source) {
          case "github-releases":
            exact(id, ["repository", "repositoryId", "releaseId", "assetId"]);
            return githubAsset(session, id);
          case "fontsource":
            exact(id, ["id", "version", "subset", "weight", "style", "format"]);
            if (!db) throw fetchFailure("FONT_FETCH_DENIED");
            return fontsourceFile(session, id, db);
          case "debian-main":
            exact(id, ["packageName"]);
            if (!debian) throw fetchFailure("FONT_FETCH_DENIED");
            return debian(session, id.packageName);
          default:
            throw fetchFailure("FONT_FETCH_DENIED");
        }
      });
    },
  };
}
