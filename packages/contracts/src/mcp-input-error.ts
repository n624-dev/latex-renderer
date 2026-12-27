import type { z } from "zod";

type Translate = (message: string) => string;
type Issue = z.core.$ZodIssue;
const maxIssues = 5;
const maxCharacters = 500;
const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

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

function expected(issue: Issue, translate?: Translate): string {
  switch (issue.code) {
    case "invalid_type":
      if (issue.expected === "nonoptional")
        return translate ? "required" : "a required value";
      return issue.expected === "int" ? "integer" : issue.expected;
    case "invalid_value":
      return choices(issue.values, translate);
    case "too_small":
    case "too_big": {
      const small = issue.code === "too_small";
      const limit = String(small ? issue.minimum : issue.maximum);
      if (translate) {
        const sign = issue.exact
          ? "="
          : small
            ? issue.inclusive
              ? "≥"
              : ">"
            : issue.inclusive
              ? "≤"
              : "<";
        const unit =
          issue.origin === "array"
            ? "array.length "
            : issue.origin === "string"
              ? "string.length "
              : "";
        return `${unit}${sign} ${limit}`;
      }
      const bound = issue.exact
        ? "exactly"
        : small
          ? issue.inclusive
            ? "at least"
            : "more than"
          : issue.inclusive
            ? "at most"
            : "less than";
      const unit =
        issue.origin === "array"
          ? " items"
          : issue.origin === "string"
            ? " characters"
            : "";
      return `${bound} ${limit}${limit === "1" ? unit.replace(/s$/, "") : unit}`;
    }
    case "invalid_format":
      if (translate)
        return issue.format === "regex" ? "pattern (tools/list)" : issue.format;
      return issue.format === "regex"
        ? "a string matching the tool's pattern"
        : issue.format;
    case "invalid_union":
      if ("options" in issue && issue.options.length)
        return choices(issue.options, translate);
  }
  return translate ? "tools/list" : "the format shown in the tool schema";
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
    case "Supply requirements or set revision.inspectEntrypoint to true":
      return "requirements | revision.inspectEntrypoint=true";
    case "Supply revisionId when using replaceVersion":
      return "replaceVersion ⇒ revisionId";
    case "Use check alone, collection=registered for registered fonts, or query for installed fonts":
      return one("check | collection=registered | query");
    case "Use date or both createdFrom and createdBefore in ascending order":
      return one("date | createdFrom < createdBefore");
    case "Use sources=true with Source search filters":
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
    case "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      return "pattern (tools/list)";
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
  function visit(errors: readonly Issue[], parent: PropertyKey[]) {
    for (const issue of errors) {
      if (lines.length > maxIssues) return;
      const path = [...parent, ...issue.path];
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) {
          if (lines.length > maxIssues) return;
          const name = field([...path, key]);
          lines.push(
            translate
              ? translate("Remove the unknown field {field}.").replace(
                  "{field}",
                  name,
                )
              : `Unknown field ${name}. Remove it.`,
          );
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
      const result = await schema.safeParseAsync(input);
      return result.success
        ? { value: result.data }
        : {
            issues: [
              { message: mcpInputError(result.error.issues, input, translate) },
            ],
          };
    },
  };
  return target;
}
