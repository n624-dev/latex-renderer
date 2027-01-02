import {
  looksLikeRelayReference,
  minRelayReferenceBytes,
  relayReferencePrefix,
} from "@latex-renderer/contracts/request-id";
import { createCipheriv, createDecipheriv, createHmac } from "node:crypto";
import {
  rendererRelayDownloadTargetSchema,
  type RendererRelayDownloadTarget,
} from "@latex-renderer/contracts";
import type { ConnectionAuthorization } from "./connections.js";
import { DispatchFailure } from "./renderer-dispatch.js";

export const maxPublicReferenceLength = 4096;
const encodedReference = new RegExp(`^${relayReferencePrefix}[A-Za-z0-9_-]+$`);
// Records whose keys are names chosen by the Renderer and whose values are
// all continuation cursors.
const cursorMapProperty = /^nextCursors$/;
const resourceProperty = /resourceUri$/i;
// The relay operation accepts resource URIs up to this length.
const maxSourceResourceUriLength = 2048;
// Every Renderer database ID is newId(prefix): a lowercase prefix and 32 hex
// digits. A field named `id` seals any such value, whatever the entity.
const localId = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*_[a-f0-9]{32}$/;
const entityIds = {
  font: /^font_[a-f0-9]{32}$/,
  job: /^job_[a-f0-9]{32}$/,
  user: /^user_[a-f0-9]{32}$/,
  project: /^project_[a-f0-9]{32}$/,
  revision: /^revision_[a-f0-9]{32}$/,
  source: /^source_[a-f0-9]{32}$/,
  upload: /^(?:source|pdfupload)_[a-f0-9]{32}$/,
  probe: /^probe_[a-f0-9]{32}$/,
  inspection: /^inspect_[a-f0-9]{32}$/,
  artifact: /^artifact_[a-f0-9]{32}$/,
  // The state of a Project's final version selection.
  final: /^final_[a-f0-9]{32}$/,
  any: localId,
} as const;
export type RelayEntity = keyof typeof entityIds;
export type RelayReferenceField =
  | {
      kind: "object";
      entity: RelayEntity;
      /** Seal only values in the entity's ID form; leave other values. */
      matchingOnly: boolean;
    }
  | { kind: "cursor" | "source-ref" };
// Entity names alone (`job`, `source`, ...) name nested objects or literal
// values such as a navigation item's `source`. An entity name followed by
// Id, Ids, Ref or Refs holds IDs of that entity: the established names in
// any letter case, and other names when a camel-case entity word ends them.
const entityWord =
  "font|job|project|revision|source|upload|probe|inspection|artifact";
const listedEntityProperty = new RegExp(
  `^(?:${entityWord}|projectRevision|baseRevision|parentRevision|adoptedRevision|expectedRevision|latestRevision|draftOriginRevision|originRevision|originalSource|previousJob)(?:Ids?|Refs?)$`,
  "i",
);
const listedEntity = new RegExp(`(${entityWord})(?:Ids?|Refs?)$`, "i");
const camelEntityProperty =
  /[a-z0-9](Font|Job|Project|Revision|Source|Upload|Probe|Inspection|Artifact)(?:Ids?|Refs?)$/;
const namedEntityProperties: Readonly<
  Record<string, { entity: RelayEntity; matchingOnly: boolean }>
> = {
  id: { entity: "any", matchingOnly: true },
  userId: { entity: "user", matchingOnly: false },
  affectedUsers: { entity: "user", matchingOnly: false },
  retryOf: { entity: "job", matchingOnly: false },
  revisionOf: { entity: "source", matchingOnly: true },
  removed: { entity: "revision", matchingOnly: true },
  unavailable: { entity: "font", matchingOnly: true },
  selectionRevision: { entity: "final", matchingOnly: false },
  expectedSelectionRevision: { entity: "final", matchingOnly: false },
};

/**
 * Classifies a property name whose string values the relay replaces with
 * references bound to the connection. Object references keep one sealing
 * kind; opening one also checks the ID form of the entity the field names,
 * so an ID of one entity is refused where another entity is expected.
 */
export function relayReferenceField(
  key: string,
): RelayReferenceField | undefined {
  if (/cursor$/i.test(key)) return { kind: "cursor" };
  if (/^sourceRefs?$/i.test(key)) return { kind: "source-ref" };
  // Only `sourceRef` and its list form `sourceRefs` name Source references.
  // Another name ending in SourceRef(s) is left unclassified, so the catalog
  // guard reports it.
  if (/sourceRefs?$/i.test(key)) return undefined;
  const named = Object.hasOwn(namedEntityProperties, key)
    ? namedEntityProperties[key]
    : undefined;
  if (named) return { kind: "object", ...named };
  const entity = (
    listedEntityProperty.test(key)
      ? listedEntity.exec(key)?.[1]
      : camelEntityProperty.exec(key)?.[1]
  )?.toLowerCase() as RelayEntity | undefined;
  return entity && { kind: "object", entity, matchingOnly: false };
}

/** Whether a value has the ID form the reference field expects. */
export function relayReferenceValueMatches(
  field: RelayReferenceField,
  value: string,
): boolean {
  if (field.kind === "object") return entityIds[field.entity].test(value);
  return field.kind === "cursor" || /^source_ref_[a-f0-9]{32}$/.test(value);
}

/** Whether a property holds a record of continuation cursors. */
export function isRelayCursorMap(key: string): boolean {
  return cursorMapProperty.test(key);
}
const resourcePrefix = "latex-renderer://relay/";
export const relayResourceUriPattern = new RegExp(
  `^${resourcePrefix}${encodedReference.source.slice(1)}`,
);

// Newly prepared IDs are bound to this grant even when another connection
// uses the same public client and profile. Existing object references retain
// their established lifetime.
export function preparedFontKind(auth: ConnectionAuthorization) {
  return JSON.stringify([
    "prepared-font",
    auth.id,
    auth.transportId,
    auth.localGrantId,
  ]);
}

export class RelayReferences {
  readonly #key: Buffer;
  readonly #nonceKey: Buffer;

  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new Error("Invalid gateway reference key");
    this.#key = Buffer.from(key);
    this.#nonceKey = createHmac("sha256", key)
      .update("latex-renderer-reference-nonce-v1")
      .digest();
  }

  seal(
    authorization: ConnectionAuthorization,
    kind: string,
    value: string,
  ): string {
    // Bind both the nonce and the tag to the same scope across reconnects.
    const scope = context(authorization, kind);
    const nonce = createHmac("sha256", this.#nonceKey)
      .update(String(scope.length) + ":")
      .update(scope)
      .update(value, "utf8")
      .digest()
      .subarray(0, 12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(scope);
    const ciphertext = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    return `${relayReferencePrefix}${Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url")}`;
  }

  open(
    authorization: ConnectionAuthorization,
    kind: string,
    value: string,
  ): string {
    if (
      value.length > maxPublicReferenceLength ||
      !encodedReference.test(value)
    )
      throw new DispatchFailure("invalid_reference");
    const bytes = Buffer.from(
      value.slice(relayReferencePrefix.length),
      "base64url",
    );
    if (
      bytes.length < minRelayReferenceBytes ||
      `${relayReferencePrefix}${bytes.toString("base64url")}` !== value
    )
      throw new DispatchFailure("invalid_reference");
    // The envelope is unchanged. Only a valid tag for the original context
    // can authenticate a reference issued before client binding.
    for (const makeContext of [context, legacyContext]) {
      try {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          this.#key,
          bytes.subarray(0, 12),
        );
        decipher.setAAD(makeContext(authorization, kind));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        continue;
      }
    }
    throw new DispatchFailure("invalid_reference");
  }

  resource(authorization: ConnectionAuthorization, uri: string): string {
    if (uri === "latex-renderer://remote-mcp/guide") return uri;
    if (!uri.startsWith(resourcePrefix))
      throw new DispatchFailure("invalid_reference");
    return this.open(
      authorization,
      "resource",
      uri.slice(resourcePrefix.length),
    );
  }

  arguments(
    authorization: ConnectionAuthorization,
    input: Record<string, unknown>,
  ): Record<string, unknown> {
    return mapRecord(input, (key, value) => {
      // Source search accepts a literal project name or a bound project reference.
      const field =
        key === "project" &&
        input.sources === true &&
        typeof value === "string" &&
        (looksLikeRelayReference(value) || entityIds.project.test(value))
          ? relayReferenceField("projectId")
          : relayReferenceField(key);
      if (field === undefined || typeof value !== "string") return value;
      const kinds =
        field.kind === "object" && field.entity === "font"
          ? [field.kind, preparedFontKind(authorization)]
          : [field.kind];
      for (const kind of kinds) {
        try {
          const opened = this.open(authorization, kind, value);
          if (relayReferenceValueMatches(field, opened)) return opened;
        } catch (error) {
          if (
            !(error instanceof DispatchFailure) ||
            error.code !== "invalid_reference"
          )
            throw error;
        }
      }
      throw new DispatchFailure("invalid_reference", key);
    });
  }

  result(
    authorization: ConnectionAuthorization,
    output: Record<string, unknown>,
    download: (
      target: RendererRelayDownloadTarget,
      file: Record<string, unknown>,
    ) => string | undefined = () => undefined,
  ): Record<string, unknown> {
    const transformed = mapRecord(output, (key, value) => {
      if (typeof value !== "string") return value;
      if (
        resourceProperty.test(key) &&
        value.startsWith("latex-renderer://jobs/")
      )
        return resourcePrefix + this.seal(authorization, "resource", value);
      if (
        resourceProperty.test(key) &&
        value.startsWith("latex-renderer://sources/")
      )
        return value.length > maxSourceResourceUriLength
          ? undefined
          : resourcePrefix + this.seal(authorization, "resource", value);
      if (key === "downloadUrl" || key === "webResultUrl") return undefined;
      const field = relayReferenceField(key);
      if (
        field === undefined ||
        (field.kind === "object" &&
          field.matchingOnly &&
          !relayReferenceValueMatches(field, value))
      )
        return value;
      return this.seal(authorization, field.kind, value);
    });
    const source = output.result,
      result = transformed.result;
    if (!isRecord(source) || !isRecord(result)) return transformed;
    // Registered lists predate structured details. Only the first token of
    // each list entry is an ID. Never interpret the family or license text.
    const search = result.search;
    if (
      output.operation === "search_fonts" &&
      isRecord(search) &&
      search.query === "registered" &&
      Array.isArray(search.matches)
    ) {
      search.matches = search.matches.map((line: unknown) =>
        typeof line === "string"
          ? line.replace(/^font_[a-f0-9]{32}(?= )/, (id) =>
              this.seal(authorization, "object", id),
            )
          : line,
      );
    }
    const attach = (record: unknown, target: unknown) => {
      if (!isRecord(record)) return;
      const parsed = rendererRelayDownloadTargetSchema.safeParse(target);
      const url = parsed.success ? download(parsed.data, record) : undefined;
      if (url) record.downloadUrl = url;
    };
    if (isRecord(source.bundle) && output.operation === "get_render_artifacts")
      attach(result.bundle, {
        kind: "job_archive",
        jobId: source.bundle.jobId,
        sha256: source.bundle.sha256,
        size: source.bundle.size,
        manifestSha256: source.bundle.manifestSha256,
      });
    if (isRecord(source.sourceDownload))
      attach(result.sourceDownload, {
        kind: "one_off_source",
        sourceId: source.sourceDownload.sourceId,
        path: source.sourceDownload.path,
        sha256: source.sourceDownload.sha256,
      });
    if (isRecord(source.sourceZip))
      attach(result.sourceZip, {
        kind: "source",
        projectId: source.projectId,
        revisionId: source.revisionId,
        sha256: source.sourceZip.sha256,
      });
    if (isRecord(source.pdf) && source.pdf.availability === "available") {
      if (isRecord(result.pdf)) delete result.pdf.bundle;
      attach(result.pdf, {
        kind: "artifact",
        jobId: source.pdf.jobId,
        path: "result.pdf",
        sha256: source.pdf.sha256,
      });
      for (const key of ["manifest", "report"]) {
        const file = source[key];
        if (!isRecord(file) || file.availability !== "available") continue;
        attach(result[key], {
          kind: "production",
          jobId: source.pdf.jobId,
          pdfSha256: source.pdf.sha256,
          filename: file.filename,
          sha256: file.sha256,
        });
      }
    }
    if (
      isRecord(source.preview) &&
      typeof source.preview.resourceUri === "string"
    ) {
      const id =
        /^latex-renderer:\/\/jobs\/(job_[a-f0-9]{32})\/(?:preview\/[1-9][0-9]*|artifact\/previews%2F[a-z]+(?:-[a-z]+)?-[1-9][0-9]*%2Fpage-[1-9][0-9]*\.png)$/.exec(
          source.preview.resourceUri,
        )?.[1];
      if (id)
        attach(result.preview, {
          kind: "artifact",
          jobId: id,
          path: source.preview.relativePath,
          sha256: source.preview.sha256,
        });
    }
    if (
      isRecord(source.job) &&
      isRecord(result.job) &&
      Array.isArray(source.job.artifacts) &&
      Array.isArray(result.job.artifacts)
    ) {
      const artifacts: unknown[] = result.job.artifacts;
      const jobId = source.job.id;
      source.job.artifacts.forEach((item: unknown, index) => {
        if (isRecord(item))
          attach(artifacts[index], {
            kind: "artifact",
            jobId,
            path: item.relativePath,
            sha256: item.sha256,
          });
      });
    }
    return transformed;
  }
}

function context(authorization: ConnectionAuthorization, kind: string): Buffer {
  return Buffer.from(
    JSON.stringify([
      "latex-renderer-reference-v2",
      authorization.instanceId,
      authorization.profileId,
      kind,
      authorization.clientId
        ? ["client", authorization.clientId]
        : ["authorization", authorization.id],
    ]),
  );
}

function legacyContext(
  authorization: ConnectionAuthorization,
  kind: string,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      "latex-renderer-reference-v1",
      authorization.instanceId,
      authorization.profileId,
      kind,
    ]),
  );
}

function mapRecord(
  value: Record<string, unknown>,
  map: (key: string, value: unknown) => unknown,
): Record<string, unknown> {
  const visit = (key: string, item: unknown): unknown =>
    Array.isArray(item)
      ? item.map((value) => visit(key, value))
      : isRecord(item)
        ? isRelayCursorMap(key)
          ? Object.fromEntries(
              Object.entries(item)
                .map(([name, cursor]) => [name, map("cursor", cursor)] as const)
                .filter(([, cursor]) => typeof cursor === "string"),
            )
          : mapRecord(item, map)
        : map(key, item);
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [key, visit(key, item)] as const)
      .filter(([, item]) => item !== undefined),
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function publicReferenceJsonSchema(
  schema: JsonSchema,
  personalFonts = false,
): JsonSchema {
  function visit(value: JsonSchema, field?: string): JsonSchema {
    if (
      field !== undefined &&
      (relayReferenceField(field) !== undefined ||
        (personalFonts && field === "reference")) &&
      value.type === "string"
    )
      return {
        type: "string",
        pattern: encodedReference.source,
        maxLength: maxPublicReferenceLength,
        ...(value.description === undefined
          ? {}
          : { description: value.description }),
      };
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key === "properties" && isRecord(item))
          return [
            key,
            Object.fromEntries(
              Object.entries(item).map(([field, property]) => [
                field,
                isRecord(property) ? visit(property, field) : property,
              ]),
            ),
          ];
        const childField = ["items", "anyOf", "oneOf", "allOf"].includes(key)
          ? field
          : undefined;
        if (isRecord(item)) return [key, visit(item, childField)];
        return [
          key,
          Array.isArray(item)
            ? item.map((entry: unknown) =>
                isRecord(entry) ? visit(entry, childField) : entry,
              )
            : item,
        ];
      }),
    );
  }
  return visit(schema);
}

type JsonSchema = Record<string, unknown>;
