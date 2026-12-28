import { z } from "zod";

type Translate = (message: string) => string;
type Issue = z.core.$ZodIssue;
const maxIssues = 5;
const maxCharacters = 500;
const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

// Zod removes the originating schema when finalizing an issue, but retains
// its keys array. Use that array only for identity, including inside unions.
const acceptedFields = new WeakMap<readonly string[], string[]>();
export const mcpParseOptions: { error: z.core.$ZodErrorMap } = {
  error(issue) {
    if (issue.code === "unrecognized_keys" && issue.inst instanceof z.ZodObject)
      acceptedFields.set(issue.keys, Object.keys(issue.inst.shape));
    return undefined;
  },
};

const sourceFilterHint = "Use sources=true with Source search filters";

// Opt in only fixed instructions from a schema, never parser messages.
export function mcpConstraint(message: string) {
  return { error: message, params: { mcpHint: message } };
}

function field(path: PropertyKey[]): string {
  return (
    path
      .map((part) =>
        typeof part === "number"
          ? `[${part}]`
          : typeof part === "string" && identifier.test(part)
            ? part
            : "[field]",
      )
      .join(".")
      .replaceAll(".[", "[") || "arguments"
  );
}

function missing(input: unknown, path: PropertyKey[]): boolean {
  for (const part of path) {
    if (
      input === null ||
      typeof input !== "object" ||
      !Object.hasOwn(input, part)
    )
      return true;
    input = (input as Record<PropertyKey, unknown>)[part];
  }
  return false;
}

function choices(values: readonly unknown[], translate?: Translate): string {
  const options = [...new Set(values.map(String))];
  const list = options.join(", ");
  if (list.length <= 104) return list;
  if (translate) return options.slice(0, 3).join(", ") + ", … (tools/list)";
  return `one of the listed values (e.g. ${options.slice(0, 3).join(", ")}). See the tool schema for all choices`;
}

// Only translate known schema descriptions. Literal choices and field names
// must keep their wire spelling even when they look like a type name.
function typeDescription(type: string, t: Translate): string {
  switch (type) {
    case "nonoptional":
      return t("a required value");
    case "string":
      return t("a string");
    case "number":
      return t("a number");
    case "int":
    case "integer":
      return t("an integer");
    case "boolean":
      return t("a boolean (true or false)");
    case "array":
    case "tuple":
      return t("an array");
    case "object":
    case "record":
      return t("an object");
    case "null":
      return "null";
    case "date":
      return t("a date");
    default:
      return t("the format shown in tools/list");
  }
}

function expected(issue: Issue, translate?: Translate): string {
  switch (issue.code) {
    case "invalid_type":
      if (translate) return typeDescription(issue.expected, translate);
      if (issue.expected === "nonoptional") return "a required value";
      return issue.expected === "int" ? "integer" : issue.expected;
    case "invalid_value":
      return choices(issue.values, translate);
    case "too_small":
    case "too_big": {
      const small = issue.code === "too_small";
      const limit = String(small ? issue.minimum : issue.maximum);
      const condition = issue.exact
        ? "exactly {limit}"
        : small
          ? issue.inclusive
            ? "at least {limit}"
            : "more than {limit}"
          : issue.inclusive
            ? "at most {limit}"
            : "less than {limit}";
      const bound = (translate?.(condition) ?? condition).replace(
        "{limit}",
        limit,
      );
      if (translate) {
        if (issue.origin === "array")
          return translate("an array (item count: {bound})").replace(
            "{bound}",
            bound,
          );
        if (issue.origin === "string")
          return translate("a string (character count: {bound})").replace(
            "{bound}",
            bound,
          );
        return bound;
      }
      const unit =
        issue.origin === "array"
          ? " items"
          : issue.origin === "string"
            ? " characters"
            : "";
      return bound + (limit === "1" ? unit.replace(/s$/, "") : unit);
    }
    case "invalid_format":
      if (translate) {
        switch (issue.format) {
          case "regex":
            return translate("a string matching the pattern in tools/list");
          case "date":
            return translate("a date");
          case "datetime":
            return translate("a date and time");
          case "url":
            return translate("a URL");
          default:
            return translate("the format shown in tools/list");
        }
      }
      return issue.format === "regex"
        ? "a string matching the tool's pattern"
        : issue.format;
    case "invalid_union":
      if ("options" in issue && issue.options.length)
        return choices(issue.options, translate);
  }
  return translate
    ? translate("the format shown in tools/list")
    : "the format shown in the tool schema";
}

// Field names and literal values are part of the protocol, in every language.
function constraint(hint: string, t: Translate) {
  const one = (fields: string) =>
    fields + " — " + t("Choose exactly one option.");
  switch (hint) {
    case "Specify account=true or both projectId and revisionId":
      return one("account=true | (projectId + revisionId)");
    case "Specify exactly one of text or base64":
      return one("text | base64");
    case "Supply file for one ZIP or files for loose files":
      return one("file (ZIP) | files");
    case "Specify exactly one of inlineSource, sourceId, or sourceRef":
      return one("inlineSource | sourceId | sourceRef");
    case "Use either startByte or startLine":
      return one("startByte | startLine");
    case "Use bundle=true without previewPages, dpi, longEdgePx, widthPx or heightPx":
      return one(
        "bundle=true | previewPages [dpi | longEdgePx | widthPx | heightPx]",
      );
    case "Supply requirements or set revision.inspectEntrypoint to true":
      return "requirements | revision.inspectEntrypoint=true";
    case "Supply revisionId when using replaceVersion":
      return "replaceVersion ⇒ revisionId";
    case "Use check alone, collection=registered for registered fonts, or query for installed fonts":
      return one("check | collection=registered | query");
    case "Use date or both createdFrom and createdBefore in ascending order":
      return one("date | createdFrom < createdBefore");
    case sourceFilterHint:
      return "fileName, project, date, createdFrom, createdBefore ⇒ sources=true";
    case "Use engine lualatex or xelatex for font or mathFont and lualatex for japanese":
      return "font | mathFont ⇒ engine = lualatex | xelatex, japanese ⇒ engine = lualatex";
    case "Use sourceId or jobId alone with optional offset, or omit all three to list items":
      return one(
        "sourceId [offset] | jobId [offset] | [sources=true] [cursor, pageSize]",
      );
    case "Remove the NUL character":
      return "NUL — " + t("Remove this character.");
    case "Provide jobId or sourceId with an optional path":
      return one("jobId | sourceId [path]");
    case "The crop must fit in the displayed page":
      return t("Keep the crop inside the displayed page.");
    case "Select distinct page numbers":
      return t("Use distinct values.");
    default: {
      const translated = t(hint);
      return translated === hint
        ? t("Check the arguments against the tool schema.")
        : translated;
    }
  }
}

// Only show field names, schema constants and explicit, static hints. Zod's
// messages and the values it received can contain source text or credentials.
export function mcpInputError(
  issues: readonly Issue[],
  input: unknown,
  translate?: Translate,
): string {
  const lines: string[] = [];
  // A malformed selector (including sources=false) can prevent the
  // Source filter refinement from running.
  const projectLookup =
    input !== null &&
    typeof input === "object" &&
    Object.hasOwn(input, "project") &&
    (!("sources" in input) || input.sources !== true) &&
    issues.some(
      (issue) =>
        (issue.code === "custom" &&
          issue.params?.mcpHint === sourceFilterHint) ||
        issue.path[0] === "sources" ||
        issue.path[0] === "project",
    );
  if (projectLookup) {
    const lookup =
      "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.";
    lines.push(translate?.(lookup) ?? lookup);
  }
  function visit(errors: readonly Issue[], parent: PropertyKey[]) {
    for (const issue of errors) {
      if (lines.length > maxIssues) return;
      const path = [...parent, ...issue.path];
      if (issue.code === "unrecognized_keys") {
        const fields = acceptedFields.get(issue.keys);
        for (let index = 0; index < issue.keys.length; index++) {
          if (lines.length > maxIssues) return;
          // Unknown keys are user data, even when they look like identifiers.
          const name = field([...path, "[field]"]);
          const removal = translate
            ? translate("Remove the unknown field {field}.").replace(
                "{field}",
                name,
              )
            : `Unknown field ${name}. Remove it.`;
          if (index === 0 && fields?.length) {
            const list = fields.join(", ");
            const names =
              list.length <= 220
                ? list
                : fields.slice(0, 5).join(", ") + ", … (tools/list)";
            const label = translate
              ? translate("Accepted fields")
              : "Accepted fields";
            lines.push(`${removal} ${label}: ${names}.`);
          } else lines.push(removal);
        }
        continue;
      }
      if (issue.code === "invalid_union" && issue.errors.length) {
        // Prefer the closest matching object. Combine choices when every
        // branch rejects the same discriminator (for example requirements[].kind).
        const branches: Issue[][] = issue.errors;
        const closest = branches.reduce((a, b) =>
          a.length <= b.length ? a : b,
        );
        const first = closest[0];
        if (first?.code === "invalid_value") {
          const values = branches.flatMap((branch) => {
            const match = branch.find(
              (item) =>
                item.code === "invalid_value" &&
                item.path.length === first.path.length &&
                item.path.every((key, i) => key === first.path[i]),
            );
            return match?.code === "invalid_value" ? match.values : [];
          });
          visit([{ ...first, values }, ...closest.slice(1)], path);
        } else visit(closest, path);
        continue;
      }
      const hint: unknown =
        issue.code === "custom" ? issue.params?.mcpHint : undefined;
      if (projectLookup && hint === sourceFilterHint) continue;
      const name = field(path);
      if (translate) {
        if (typeof hint === "string") {
          const guidance = constraint(hint, translate);
          lines.push(
            (path.length ? name + " — " : "") +
              guidance +
              (/[.。]$/.test(guidance) ? "" : "."),
          );
        } else {
          const template = missing(input, path)
            ? "Missing {field}. Expected {expected}."
            : "Invalid {field}. Expected {expected}.";
          lines.push(
            translate(template)
              .replace("{field}", name)
              .replace("{expected}", () => expected(issue, translate)),
          );
        }
        continue;
      }
      lines.push(
        typeof hint === "string"
          ? `${path.length ? name + " — " : ""}${hint}.`
          : `${missing(input, path) ? "Missing" : "Invalid"} ${name}. Expected ${expected(issue)}.`,
      );
    }
  }
  visit(issues, []);
  const fallback = "Check the arguments against the tool schema.";
  if (!lines.length) return translate?.(fallback) ?? fallback;
  const shown = lines.slice(0, maxIssues);
  if (shown.length === lines.length && shown.join(" ").length <= maxCharacters)
    return shown.join(" ");
  const omitted =
    translate?.("More details omitted.") ?? "More details omitted.";
  while (shown.length && [...shown, omitted].join(" ").length > maxCharacters)
    shown.pop();
  return shown.length
    ? [...shown, omitted].join(" ")
    : (translate?.(fallback) ?? fallback) + " " + omitted;
}

// Pair the SDK's text-only rejection with the diagnostic from this exact
// validation. Never build structured guidance from a handler's text.
const pending = new WeakMap<object, { message?: string }>();

export function installMcpInputReplies(protocol: {
  setRequestHandler: (...args: never[]) => void;
}) {
  const register = protocol.setRequestHandler;
  protocol.setRequestHandler = new Proxy(register, {
    apply(target, receiver, args: unknown[]) {
      if (args[0] === "tools/call") {
        protocol.setRequestHandler = register;
        type Request = { params: { name: string; arguments?: object } };
        const call = args[1] as (
          request: Request,
          context: unknown,
        ) => Promise<{
          isError?: boolean;
          structuredContent?: unknown;
        }>;
        args[1] = async (request: Request, context: unknown) => {
          const { name, arguments: input = {} } = request.params;
          const validation: { message?: string } = {};
          pending.set(input, validation);
          try {
            const reply = await call(
              { ...request, params: { ...request.params, arguments: input } },
              context,
            );
            if (
              !validation.message ||
              !reply.isError ||
              reply.structuredContent !== undefined
            )
              return reply;
            return {
              ...reply,
              structuredContent: {
                success: false,
                operation: name,
                error: {
                  code: "INVALID_REQUEST",
                  status: 400,
                  message: validation.message,
                },
              },
            };
          } catch (error) {
            // Preserve the SDK protocol error code without echoing an
            // unregistered name, which may itself be sensitive.
            if (
              error instanceof Error &&
              error.message === `Tool ${name} not found`
            )
              error.message = "tools/list";
            throw error;
          } finally {
            pending.delete(input);
          }
        };
      }
      Reflect.apply(target, receiver, args);
    },
  });
}

export function withMcpInputErrors<T extends z.ZodType>(
  schema: T,
  translate?: Translate,
): T {
  // A schema may serve concurrent connections in different languages.
  const target = translate ? schema.clone() : schema;
  // The SDK joins all Standard Schema issues verbatim. Give it one safe
  // message while preserving Zod defaults, transforms and output validation.
  target["~standard"] = {
    ...schema["~standard"],
    validate: async (input) => {
      const result = await schema.safeParseAsync(input, mcpParseOptions);
      if (result.success) return { value: result.data };
      const message = mcpInputError(result.error.issues, input, translate);
      const validation =
        input && typeof input === "object" ? pending.get(input) : undefined;
      if (validation) validation.message = message;
      return { issues: [{ message }] };
    },
  };
  return target;
}
