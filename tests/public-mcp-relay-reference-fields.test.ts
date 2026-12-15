import { describe, expect, it } from "vitest";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  isRelayCursorMap,
  relayReferenceField,
  relayReferenceValueMatches,
} from "../apps/public-mcp-gateway/src/relay-references.js";

type JsonSchema = Record<string, unknown>;
type StringField = {
  location: string;
  field: string;
  pattern?: string;
  literals: string[];
};

// Strings named like identifiers that are not Renderer object IDs.
const plainValues = new Set([
  // A TeX package name from the runtime inventory.
  "packageId",
  // The client's own file handle for an attachment.
  "file_id",
]);
const idLikeName = /(?:Id|Ids|Ref|Of)$|^id$|^removed$|cursor$/i;
const idPattern = /^\^(source_ref|[a-z]+)_\[a-f0-9\]\{32\}\$$/;
const entityPrefixes = [
  "job",
  "project",
  "revision",
  "source",
  "pdfupload",
  "probe",
  "inspection",
  "artifact",
];

function isRecord(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function includesString(schema: JsonSchema): boolean {
  const { type } = schema;
  return type === "string" || (Array.isArray(type) && type.includes("string"));
}

function collect(
  schema: unknown,
  location: string,
  fields: StringField[],
  cursorMaps: string[],
  field?: string,
): void {
  if (Array.isArray(schema)) {
    for (const item of schema)
      collect(item, location, fields, cursorMaps, field);
    return;
  }
  if (!isRecord(schema)) return;
  if (field !== undefined && includesString(schema)) {
    const literals = [
      ...(typeof schema.const === "string" ? [schema.const] : []),
      ...(Array.isArray(schema.enum)
        ? schema.enum.filter((item): item is string => typeof item === "string")
        : []),
    ];
    fields.push({
      location,
      field,
      ...(typeof schema.pattern === "string" && { pattern: schema.pattern }),
      literals,
    });
  }
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && isRecord(value)) {
      for (const [name, property] of Object.entries(value))
        collect(property, `${location}.${name}`, fields, cursorMaps, name);
    } else if (["items", "anyOf", "oneOf", "allOf"].includes(key)) {
      collect(
        value,
        key === "items" ? `${location}[]` : location,
        fields,
        cursorMaps,
        field,
      );
    } else if (key === "additionalProperties" && isRecord(value)) {
      if (field !== undefined && /cursor/i.test(field)) cursorMaps.push(field);
      collect(value, `${location}.*`, fields, cursorMaps, `${field ?? ""}.*`);
    } else if (isRecord(value) || Array.isArray(value)) {
      collect(value, location, fields, cursorMaps);
    }
  }
}

function catalogFields() {
  const fields: StringField[] = [];
  const cursorMaps: string[] = [];
  for (const [name, definition] of Object.entries(
    rendererMcpToolDefinitions(1024 ** 2),
  ))
    for (const io of ["input", "output"] as const) {
      const schema = io === "input" ? definition.inputSchema : definition.outputSchema;
      collect(
        schema.toJSONSchema({ io, unrepresentable: "any" }),
        `${name}.${io}`,
        fields,
        cursorMaps,
      );
    }
  return { fields, cursorMaps };
}

describe("public MCP relay reference fields", () => {
  it("classifies every Renderer ID and cursor field in the tool catalog", () => {
    const { fields, cursorMaps } = catalogFields();
    expect(fields.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const { location, field, pattern, literals } of fields) {
      if (field.endsWith(".*")) {
        const parent = field.slice(0, -2);
        if (/cursor/i.test(parent) && !isRelayCursorMap(parent))
          offenders.push(`${location}: cursor map ${parent} is not classified`);
        continue;
      }
      const reference = relayReferenceField(field);
      const id = pattern === undefined ? undefined : idPattern.exec(pattern)?.[1];
      if (id !== undefined) {
        const sample = `${id}_${"a".repeat(32)}`;
        if (!reference) offenders.push(`${location}: ${field} holds ${id} IDs`);
        else if (!relayReferenceValueMatches(reference, sample))
          offenders.push(`${location}: ${field} does not accept ${id} IDs`);
        else if (reference.kind === "object" && reference.entity !== "any")
          for (const other of entityPrefixes)
            if (
              other !== id &&
              relayReferenceValueMatches(reference, `${other}_${"a".repeat(32)}`) &&
              !(reference.entity === "upload" && ["source", "pdfupload"].includes(other))
            )
              offenders.push(`${location}: ${field} also accepts ${other} IDs`);
      } else if (
        reference === undefined &&
        idLikeName.test(field) &&
        !plainValues.has(field)
      )
        offenders.push(`${location}: ${field} looks like an ID or cursor`);
      for (const literal of literals)
        if (
          reference &&
          !(
            reference.kind === "object" &&
            reference.entity === "any" &&
            !relayReferenceValueMatches(reference, literal)
          )
        )
          offenders.push(`${location}: literal ${field}=${literal} would be sealed`);
    }
    expect(offenders).toEqual([]);
    expect([...new Set(cursorMaps)]).toEqual(["nextCursors"]);
  });

  it.each([
    ["jobId", "job"],
    ["retryOf", "job"],
    ["retryOfJobId", "job"],
    ["projectId", "project"],
    ["draftProjectIds", "project"],
    ["revisionId", "revision"],
    ["revisionIds", "revision"],
    ["projectRevisionId", "revision"],
    ["removed", "revision"],
    ["sourceId", "source"],
    ["revisionOf", "source"],
    ["uploadId", "upload"],
  ] as const)("binds %s to %s IDs", (field, entity) => {
    expect(relayReferenceField(field)).toMatchObject({ kind: "object", entity });
  });

  it.each([
    "cursor",
    "nextCursor",
    "revisionsNextCursor",
    "jobsNextCursor",
  ])("treats %s as a connection-bound cursor", (field) => {
    expect(relayReferenceField(field)).toEqual({ kind: "cursor" });
  });

  it("keeps entity names and literals outside reference handling", () => {
    for (const field of ["source", "job", "project", "revision", "packageId"])
      expect(relayReferenceField(field), field).toBeUndefined();
    const revision = relayReferenceField("revisionId");
    if (!revision) throw new Error("Missing revision field");
    expect(
      relayReferenceValueMatches(revision, `revision_${"a".repeat(32)}`),
    ).toBe(true);
    expect(relayReferenceValueMatches(revision, `job_${"a".repeat(32)}`)).toBe(
      false,
    );
  });
});
