import { posix } from "node:path";
import { texTokens, groupEnd } from "@latex-renderer/shared/tex-tokens";
import { staticEntrypointRequirements } from "./entrypoint-requirements.js";

const include = /^(input|include|subfile)$/;
const primitive = /^(font|jfont|tfont)$/;
const nfss =
  /^(fontfamily|kanjifamily|usefont|DeclareFixedFont|DeclareMathAlphabet|DeclareSymbolFont|rmdefault|sfdefault|ttdefault|mcdefault|gtdefault)$/;
const spec =
  /^(set(main|sans|mono)(j)?font|setmathfont(face)?|fontspec|jfontspec|(new|renew)(j|CJK)?font(family|face)|setCJK(main|sans|mono)font|setCJKfamilyfont|CJKfontspec)$/;
const key = (command: string) => command.slice(1);

export function unsupported(command: string, engine: string) {
  const name = key(command);
  if (/CJK/.test(name)) return engine !== "xelatex";
  if (spec.test(name))
    return (
      engine !== "lualatex" && (engine !== "xelatex" || name.includes("j"))
    );
  return (
    /^(jfont|tfont|kanjifamily|mcdefault|gtdefault)$/.test(name) &&
    !["uplatex", "platex", "lualatex"].includes(engine)
  );
}

export function metricCommand(command: string) {
  return primitive.test(key(command)) || nfss.test(key(command));
}

export function specCommand(command: string) {
  return spec.test(key(command));
}

interface Request {
  path: string;
  command: string;
  line: number;
  name: string | null;
  encoding?: string;
  faceIndex?: number;
}

// Walk only validated archive entries. No filesystem lookup or TeX expansion.
export async function fontRequests(
  main: string,
  paths: Set<string>,
  read: (path: string) => Promise<string>,
  inspectPackages = false,
) {
  const packages = new Map<string, number>();
  const state = { generatesFiles: false };
  const pending = new Set([main]);
  const requests: Request[] = [];
  let truncated = false;
  let remaining = 1024 * 1024;
  for (const path of pending) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    let source: string;
    try {
      source = await read(path);
    } catch {
      truncated = true;
      continue;
    }
    remaining -= Buffer.byteLength(source);
    if (remaining < 0) {
      truncated = true;
      break;
    }
    let tokens: ReturnType<typeof texTokens>;
    try {
      tokens = texTokens(source, {
        maxTokens: 100000,
        onFileContents: () => {
          state.generatesFiles = true;
        },
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      truncated = true;
      continue;
    }
    if (inspectPackages && path === main) {
      const end = tokens.findIndex(
        ({ value }, i) =>
          value === "\\endinput" ||
          ((value === "\\begin" || value === "\\end") &&
            tokens[i + 2]?.value === "document"),
      );
      const preamble = staticEntrypointRequirements(
        source,
        false,
        end < 0 ? tokens : tokens.slice(0, end),
      );
      if (!preamble.truncated) {
        for (const item of preamble.items)
          if (item.kind === "package" && !paths.has(item.name + ".sty"))
            packages.set(item.name, item.line);
      }
    }
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token?.value === "\\end" && tokens[i + 2]?.value === "document")
        break;
      if (!token?.value.startsWith("\\")) continue;
      const cmd = key(token.value);
      if (cmd === "endinput") break;
      if (
        !include.test(cmd) &&
        !metricCommand(token.value) &&
        !specCommand(token.value)
      )
        continue;
      if (requests.length >= 64) {
        truncated = true;
        break;
      }
      let j = i + 1;
      function group(open = "{") {
        const first = tokens[j];
        if (first?.value !== open) return;
        const end = groupEnd(tokens, j, open === "{" ? "}" : "]");
        j = end + 1;
        const close = tokens[end];
        if (close)
          return source
            .slice(first.offset + 1, close.offset)
            .replace(/%[^\r\n]*(?:\r?\n|\r)\s*/g, "")
            .trim();
      }
      let encoding: string | undefined;
      const encoded = cmd === "usefont" || cmd.startsWith("Declare");
      if (
        cmd.includes("new") ||
        cmd === "setmathfontface" ||
        cmd === "setCJKfamilyfont" ||
        cmd.startsWith("Declare")
      ) {
        if (tokens[j]?.value === "{") group();
        else j++;
      }
      if (encoded) encoding = group();
      if (cmd.endsWith("default") && tokens[j]?.value === "}") j++;
      let options = group("[");
      let name = group();
      if (primitive.test(cmd)) {
        const start = tokens[i + 1]?.offset ?? source.length;
        name = /^\\(?:[A-Za-z@]+|.)\s*=?\s*(?:"([^"]+)"|([^\s%{}]+))/
          .exec(source.slice(start, start + 512))
          ?.slice(1)
          .find(Boolean);
      } else if (cmd === "input" && !name) {
        const start = tokens[j]?.offset ?? source.length;
        name = /^[^\s%]+/.exec(source.slice(start, start + 201))?.[0];
      }
      options ??= group("[");
      i = Math.max(i, j - 1);
      const literal = (text?: string) =>
        text && text.length <= 200 && !/[\\#{}%$^~\p{Cc}]/u.test(text)
          ? text
          : null;
      const faceIndex = /(?:^|,)\s*FontIndex\s*=\s*([0-9]{1,2})\s*(?:,|$)/.exec(
        options ?? "",
      )?.[1];
      const request = {
        path,
        ...(faceIndex !== undefined && { faceIndex: Number(faceIndex) }),
        command: token.value,
        line: token.line,
        ...(encoded && encoding && literal(encoding) ? { encoding } : {}),
      };
      if (include.test(cmd)) {
        const file = literal(name);
        if (file && !file.startsWith("/")) {
          const relative = [
            posix.normalize(file),
            posix.join(posix.dirname(path), file),
          ];
          const target = relative
            .flatMap((p) => [p, p + ".tex"])
            .find((p) => paths.has(p));
          if (target) {
            if (pending.size < 32 || pending.has(target)) pending.add(target);
            else truncated = true;
            continue;
          }
        }
        truncated = true;
        requests.push({ ...request, name: null });
        continue;
      }
      const dynamic =
        (encoded && !literal(encoding)) ||
        (options &&
          (/[\\#]|(?:Path|Extension)\s*=/.test(options) ||
            (faceIndex === undefined && /FontIndex\s*=/.test(options))));
      requests.push({ ...request, name: dynamic ? null : literal(name) });
      if (options) {
        for (const match of options.matchAll(
          /(?:^|,)\s*((?:BoldItalic|Bold|Italic|Upright|SmallCaps)Font)\s*=\s*(?:\{([^}]*)\}|([^,]*))/g,
        )) {
          if (requests.length >= 64) {
            truncated = true;
            break;
          }
          if (!match[1]) continue;
          const value = (match[2] ?? match[3])?.trim();
          requests.push({
            ...request,
            command: token.value + "." + match[1],
            name: dynamic || value?.includes("*") ? null : literal(value),
          });
        }
      }
    }
  }
  if (state.generatesFiles) packages.clear();
  return { requests, truncated, packages };
}
