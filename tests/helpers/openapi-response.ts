import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import { openApiOperations, readOpenApi } from "./http-route-contract.js";

type Surface = "admin" | "app" | "gateway" | "renderer";
type Header = { required?: boolean; schema: { type?: string } };
type ResponseDefinition = {
  $ref?: string;
  content?: Record<string, { schema?: { type?: string; format?: string } }>;
  headers?: Record<string, Header | { $ref: string }>;
};
type OpenApiDocument = {
  paths: Record<
    string,
    Record<string, { responses: Record<string, ResponseDefinition> }>
  >;
  components: {
    responses: Record<string, ResponseDefinition>;
    headers?: Record<string, Header>;
  };
};

/** `absentHeaders` names required headers which a layer in front of the tested
 * server adds. */
export function responseContract(
  surface: Surface,
  absentHeaders: readonly string[] = [],
) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats.default(ajv);
  const id = (name: Surface) => `https://openapi.example/${name}.openapi.yaml`;
  const read = (name: Surface) =>
    readOpenApi(`openapi/${name}.openapi.yaml`) as OpenApiDocument;
  const doc = read(surface);
  ajv.addSchema(doc, id(surface));
  if (surface !== "gateway") ajv.addSchema(read("gateway"), id("gateway"));
  const pointerSegment = (segment: string) =>
    segment.replaceAll("~", "~0").replaceAll("/", "~1");
  function validator(pointer: string) {
    const uri = id(surface) + pointer;
    return ajv.getSchema(uri) ?? ajv.compile({ $ref: uri });
  }

  const succeeded = new Set<string>();
  const conform = async (
    operation: string,
    response: Response,
    status: number,
  ) => {
    const [method = "", path = ""] = operation.split(" ");
    const label = `${surface} ${operation} ${status}`;
    let diagnostic = label;
    if (
      response.status !== status &&
      response.status >= 400 &&
      response.headers.get("content-type")?.startsWith("application/json")
    ) {
      // Identify the failing route or authorization check without printing a response body.
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: { code?: unknown } } | null;
      const errorCode = body?.error?.code;
      if (
        typeof errorCode === "string" &&
        /^[A-Z][A-Z0-9_]{0,79}$/.test(errorCode)
      )
        diagnostic += ` (${errorCode})`;
    }
    expect(response.status, diagnostic).toBe(status);
    const responses = doc.paths[path]?.[method.toLowerCase()]?.responses;
    const code = responses?.[status] ? String(status) : "default";
    if (status < 400) succeeded.add(operation);
    const entry = status >= 400 ? responses?.[code] : responses?.[status];
    if (!entry) throw new Error(`Missing OpenAPI response for ${label}`);
    const pointer =
      entry.$ref ??
      `#/paths/${pointerSegment(path)}/${method.toLowerCase()}/responses/${code}`;
    const definition = entry.$ref
      ? doc.components.responses[
          entry.$ref.replace(/^#\/components\/responses\//, "")
        ]
      : entry;
    if (!definition)
      throw new Error(`Unresolved response reference for ${label}: ${pointer}`);

    function validate(
      location: string,
      value: unknown,
      detail: string,
      base = pointer,
    ) {
      const check = validator(base + location);
      expect(check(value), `${detail}: ${ajv.errorsText(check.errors)}`).toBe(
        true,
      );
    }

    for (const [name, item] of Object.entries(definition.headers ?? {})) {
      const header =
        "$ref" in item
          ? doc.components.headers?.[
              item.$ref.replace(/^#\/components\/headers\//, "")
            ]
          : item;
      if (!header) throw new Error(`Unresolved header ${name} for ${label}`);
      const value = response.headers.get(name);
      if (value === null && (!header.required || absentHeaders.includes(name)))
        continue;
      validate(
        "/schema",
        header.schema.type === "integer" && value !== null
          ? Number(value)
          : value,
        `${label} header ${name}`,
        "$ref" in item
          ? item.$ref
          : `${pointer}/headers/${pointerSegment(name)}`,
      );
    }

    const copy = response.clone();
    if (!definition.content) {
      expect(await copy.text(), `${label} body with no declared content`).toBe(
        "",
      );
      return undefined;
    }
    const media = copy.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    const schema = definition.content[media]?.schema;
    if (!schema)
      throw new Error(`Missing response schema for ${label} (${media})`);
    if (schema.type === "string" && schema.format === "binary") {
      const bytes = Buffer.from(await copy.arrayBuffer());
      expect(bytes.length, `${label} binary body`).toBeGreaterThan(0);
      return bytes;
    }
    const location = `/content/${pointerSegment(media)}/schema`;
    const body: unknown =
      media === "application/json" ? await copy.json() : await copy.text();
    validate(location, body, label);
    return body;
  };
  return Object.assign(conform, {
    component: (path: string) => validator(`#/components/schemas/${path}`),
    /** Requires a checked successful reply from each documented operation. */
    expectComplete(checkedElsewhere: readonly string[] = []) {
      const documented = openApiOperations(
        `openapi/${surface}.openapi.yaml`,
        surface === "gateway",
      ).map(({ method, path }) => `${method} ${path}`);
      const checked = new Set([...succeeded, ...checkedElsewhere]);
      expect([...checked].sort()).toEqual(documented.sort());
    },
  });
}

/** Exercise the same registration through each surface's authenticated requests. */
export async function checkFontResponses(
  conform: ReturnType<typeof responseContract>,
  prefix: "" | "/api/v1",
  sourceId: string,
  request: (
    method: string,
    path: string,
    body?: Blob,
  ) => Response | Promise<Response>,
) {
  const path = prefix + "/fonts";
  const invalid = new Blob(["{}\n"], { type: "application/octet-stream" });
  await expect(
    conform("POST " + path, await request("POST", path, invalid), 400),
  ).resolves.toMatchObject({ error: { code: "FONT_DECLARATION" } });
  const declaration = {
    filename: "Features.otf",
    version: "1",
    licenseName: "Apache-2.0",
    licenseText: await readFile("LICENSE", "utf8"),
  };
  const file = await openAsBlob("tests/fixtures/managed-fonts/Features.otf");
  const body = new Blob([JSON.stringify(declaration), "\n", file], {
    type: "application/octet-stream",
  });
  const uploaded = await conform(
    "POST " + path,
    await request("POST", path, body),
    201,
  );
  expect(uploaded).toMatchObject({
    ...declaration,
    size: file.size,
    scope: "private",
    state: "ready",
    engines: ["lualatex", "xelatex"],
    faces: [{ index: 0, postScriptName: "ProofFeatures-Regular" }],
  });
  const { id } = uploaded as { id: string };
  const detail = path + "/{fontId}";
  const url = path + "/" + id;
  await expect(
    conform("GET " + path, await request("GET", path), 200),
  ).resolves.toMatchObject({ items: [{ id, family: "ProofFeatures" }] });
  const inspected = await conform(
    "GET " + detail,
    await request("GET", url),
    200,
  );
  if (prefix === "") {
    const { shareTerms, ...original } = inspected as Record<string, unknown>;
    expect(original).toEqual(uploaded);
    expect(shareTerms).toMatchObject([
      {
        filename: declaration.filename,
        licenseName: declaration.licenseName,
        licenseText: declaration.licenseText,
        share: "unknown",
        faces: [{ family: "ProofFeatures", style: "Regular" }],
      },
    ]);
  } else expect(inspected).toEqual(uploaded);
  const post = async (suffix: string, payload: object, status = 200) => {
    const body =
      payload instanceof Blob
        ? payload
        : new Blob([JSON.stringify(payload)], { type: "application/json" });
    return conform(
      "POST " + path + suffix,
      await request("POST", path + suffix, body),
      status,
    );
  };
  const fontIds = [id];
  const check = {
    sourceId,
    engine: "lualatex",
    entrypoint: "main.tex",
    fontIds,
  };
  expect(await post("/check", check)).not.toHaveProperty("diagnosis");
  expect(
    await post("/check", { ...check, diagnosis: { characters: "A字" } }),
  ).toHaveProperty("diagnosis.items");
  await post("/check", { ...check, diagnosis: { readiness: [] } }, 400);
  const pack = await post("/export", { fontIds });
  if (!Buffer.isBuffer(pack)) throw new Error("Expected binary pack");
  await post(
    "/import",
    new Blob([Uint8Array.from(pack)], { type: "application/octet-stream" }),
    201,
  );
  await post("/diagnose", {});
  for (const action of ["share", "disable", "delete"]) {
    const method = action === "delete" ? "DELETE" : "POST";
    const suffix = action === "delete" ? "" : "/" + action;
    await expect(
      conform(
        method + " " + detail + suffix,
        await request(method, url + suffix),
        200,
      ),
    ).resolves.toEqual({ id, action });
  }
  await conform("GET " + detail, await request("GET", url), 404);
}
