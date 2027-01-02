import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { inspectStructure, maxFontBytes } from "./font-structure.js";

// Loaded only by the restricted reader. No document, path, name or program
// crosses stdin. The second write comes after the Worker verifies the cache.
function requireLoad(ok: unknown): asserts ok {
  if (!ok) throw new Error("Font load failed");
}

function receive(size: number) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(0, bytes, offset, size - offset, null);
    requireLoad(n);
    offset += n;
  }
  return bytes;
}

const variable = "/tmp/texmf-var";
const directory = variable + "/luatex-cache/generic/fonts/otl";

type Entry = { path: string; key: string };

// Capture each file's Lua and compiled entries in selection order. The one
// cache budget includes the hash and length of each group in a batch.
function snapshot(files: readonly { sha256: string }[]) {
  let budget = maxFontBytes;
  const chunks: Buffer[] = [];
  const entries: Entry[] = [];
  const names = readdirSync(directory).sort();
  for (const { sha256 } of files) {
    const length = Buffer.alloc(4);
    if (files.length > 1) {
      chunks.push(Buffer.from(sha256, "hex"), length);
      budget -= 36;
    }
    const start = budget;
    for (const name of names) {
      if (!name.startsWith("lr" + sha256)) continue;
      const path = directory + "/" + name;
      const stat = lstatSync(path);
      const header = Buffer.from(JSON.stringify([name, stat.size]) + "\n");
      budget -= header.length + stat.size;
      requireLoad(
        budget >= 0 && stat.isFile() && stat.nlink === 1 && stat.size,
      );
      entries.push({ path, key: sha256 });
      chunks.push(header, readFileSync(path));
    }
    requireLoad(start > budget);
    length.writeUInt32BE(start - budget);
  }
  return { cache: Buffer.concat(chunks), entries };
}

// Reset atime before each fresh process. Require a read from this file's
// cache without creation, rewrite or replacement of any entry.
function cached(entries: Entry[], selected: string, load: () => void) {
  const before = entries.map(({ path }) => {
    const stat = lstatSync(path);
    requireLoad(stat.isFile() && stat.nlink === 1);
    utimesSync(path, 0, stat.mtime);
    return lstatSync(path, { bigint: true });
  });
  load();
  let accessed = false;
  for (const [i, { path, key }] of entries.entries()) {
    const stat = lstatSync(path, { bigint: true });
    const prior = before[i];
    requireLoad(
      prior &&
        prior.atimeNs === 0n &&
        stat.ino === prior.ino &&
        stat.ctimeNs === prior.ctimeNs,
    );
    accessed ||= key === selected && stat.atimeNs > 0n;
  }
  requireLoad(accessed);
}

const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

// FontIndex selects the face. Lua observes its file and PostScript name,
// so that pair must identify exactly one face before even the warm load.
export function requireLoadNames(
  faces: readonly { postScriptName?: string }[],
) {
  const names = new Set<string>();
  for (const { postScriptName } of faces) {
    requireLoad(typeof postScriptName === "string" && postScriptName.trim());
    requireLoad(!names.has(postScriptName));
    names.add(postScriptName);
  }
}

export function loadPlan(description: string, size: number, family = false) {
  const limit = family ? 64 : 16;
  requireLoad(
    Number.isSafeInteger(size) &&
      size > 0 &&
      size <= (family ? 2 : 1) * maxFontBytes &&
      description.length <= limit * 13,
  );
  const parts = description.split(",");
  requireLoad(parts.length <= limit && (!family || parts.length >= 2));
  let remaining = size;
  const plan = parts.map((part) => {
    const [format, length] = part.split(":");
    requireLoad(format === "ttf" || format === "otf" || format === "ttc");
    const count = parts.length === 1 ? size : Number(length);
    requireLoad(
      Number.isSafeInteger(count) &&
        count > 0 &&
        count <= maxFontBytes &&
        count <= remaining &&
        part === (parts.length === 1 ? format : `${format}:${count}`),
    );
    remaining -= count;
    return { format, size: count };
  });
  requireLoad(remaining === 0);
  return plan;
}

const fonts = "/tmp/fonts";
const fc = "/tmp/font-cache";
const fcConfig = "/tmp/job-fonts.conf";

// The only Xe request is an ordinary family lookup, as in a fontspec Job.
// No filenames, feature syntax, collection indices or TeX control characters.
export function xeFamily(
  format: string,
  faces: ReturnType<typeof inspectStructure>,
) {
  const face = faces[0];
  requireLoad(
    (format === "ttf" || format === "otf") &&
      faces.length === 1 &&
      face &&
      face.index === 0 &&
      face.variable === false &&
      face.colorTables?.length === 0 &&
      face.style === "Regular" &&
      face.weight === 400 &&
      face.slant === "upright" &&
      face.width === 5 &&
      (!face.legacyFamily || face.legacyFamily === face.family) &&
      face.family.length <= 80 &&
      /^[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*$/.test(face.family),
  );
  return face.family;
}

const maxXdvBytes = 64 * 1024;

// Walk only the instructions emitted by the fixed one-glyph probe.
// Every operand must fit before EOP, including an entire opaque special.
function checkXePage(
  body: Buffer,
  definition: Buffer,
  marker: Buffer,
  maxStack: number,
) {
  let cursor = 0,
    depth = 0,
    challenged = false,
    drawn = false;
  function take(size: number) {
    requireLoad(size <= body.length - cursor);
    const start = cursor;
    cursor += size;
    return body.subarray(start, cursor);
  }
  while (cursor < body.length) {
    const op = take(1).readUInt8();
    if (op === 138) continue; // nop
    if (op === 141) requireLoad(++depth <= maxStack);
    else if (op === 142) requireLoad(--depth >= 0);
    else if (op >= 143 && op <= 170) {
      // Each axis has right/down1..4 and two register families (0..4).
      const move = (op - 143) % 14;
      take(move < 4 ? move + 1 : (move - 4) % 5);
    } else if (op >= 239 && op <= 242) {
      const width = op - 238;
      const length = take(width).readUIntBE(0, width);
      const payload = take(length);
      if (payload.toString("latin1", 0, 3) === "lr-") {
        requireLoad(!challenged && payload.equals(marker));
        challenged = true;
      }
    } else {
      // Only the exact postamble definition, its selection (fnt_num_0..63
      // or fnt1..4) and a single XDV_GLYPHS run are allowed here.
      requireLoad(op === 252 && challenged && !drawn);
      requireLoad(take(definition.length - 1).equals(definition.subarray(1)));
      const select = take(1).readUInt8();
      requireLoad(select >= 171 && select <= 238);
      const width = select - 234;
      const number =
        width > 0 ? take(width).readUIntBE(0, width) : select - 171;
      requireLoad(number === definition.readUInt32BE(1));
      const glyphs = take(17);
      requireLoad(
        glyphs[0] === 253 &&
          glyphs.readUInt16BE(5) === 1 &&
          glyphs.readUInt16BE(15) === 1,
      );
      drawn = true;
    }
  }
  requireLoad(depth === 0 && drawn);
}

// XDV 7 with one page and one unmodified native font. Check both back
// pointers against the preamble, page and postamble boundaries.
export function xeObservation(xdv: Buffer, filename: string, token: string) {
  requireLoad(xdv.length <= maxXdvBytes);
  let end = xdv.length;
  while (xdv[end - 1] === 223) end--;
  const trailer = end - 6;
  requireLoad(
    trailer >= 15 &&
      xdv[0] === 247 &&
      xdv[1] === 7 &&
      end <= xdv.length - 4 &&
      xdv[trailer] === 249 &&
      xdv[end - 1] === 7,
  );
  const post = xdv.readUInt32BE(trailer + 1);
  const def = post + 29;
  requireLoad(def + 16 <= trailer && xdv[post] === 248);
  const page = xdv.readUInt32BE(post + 1);
  const start = def + 12;
  const index = start + xdv.readUInt8(def + 11);
  const path = xdv.subarray(start, index);
  requireLoad(
    page === 15 + xdv.readUInt8(14) &&
      page + 46 <= post &&
      xdv[page] === 139 &&
      xdv.readInt32BE(page + 41) === -1 &&
      xdv[post - 1] === 140 &&
      xdv.readUInt16BE(post + 27) === 1 &&
      xdv[def] === 252 &&
      xdv.readUInt16BE(def + 9) === 0 &&
      index + 4 === trailer &&
      path.equals(Buffer.from(filename)) &&
      xdv.readUInt32BE(index) === 0,
  );
  checkXePage(
    xdv.subarray(page + 45, post - 1),
    xdv.subarray(def, trailer),
    Buffer.from("lr-" + token),
    xdv.readUInt16BE(post + 25),
  );
  return path.toString() + "#0\n";
}

const texEnv = {
  PATH: process.env.PATH,
  HOME: "/tmp",
  TEXMFVAR: variable,
  TEXMFCACHE: variable + ":/opt/texlive/2026/texmf-var",
};
const texArgs = [
  "-no-shell-escape",
  "-interaction=batchmode",
  "-halt-on-error",
  "probe.tex",
];
const limits = { timeout: 25000, killSignal: "SIGKILL" } as const;

function xeLoad(family: string, filename: string, token: string) {
  // Read the allowlisted family as character data with no active tokens.
  writeFileSync("family.txt", family + "\n");
  writeFileSync(
    "probe.tex",
    String.raw`\documentclass{article}
\usepackage{fontspec}
\pagestyle{empty}
\begin{document}
\newread\familyfile
\openin\familyfile=family.txt
\begingroup\endlinechar=-1
\global\readline\familyfile to \probefamily
\endgroup\closein\familyfile
\expandafter\fontspec\expandafter{\probefamily}
\ifnum\XeTeXfonttype\font=2\else\errmessage{Expected OpenType}\fi
\ifnum\XeTeXcountglyphs\font>1\else\errmessage{Missing glyph}\fi
\noindent\special{lr-${token}}\XeTeXglyph 1\relax
\end{document}
`,
  );
  // Only the Xe process runs between the access checks. An fc-match read
  // or the reader's own integrity check cannot satisfy either one.
  cached([{ path: filename, key: filename }], filename, () => {
    const tex = spawnSync("xelatex", ["-no-pdf", ...texArgs], {
      ...limits,
      stdio: "ignore",
      env: {
        ...texEnv,
        FONTCONFIG_FILE: fcConfig,
        TEXMFCNF: "/opt/renderer:",
        OSFONTDIR: fonts,
        TTFONTS: fonts + ":",
        OPENTYPEFONTS: fonts + ":",
      },
    });
    requireLoad(tex.status === 0 && !tex.signal && !tex.error);
  });
  const stat = lstatSync("probe.xdv");
  requireLoad(stat.isFile() && stat.nlink === 1 && stat.size <= maxXdvBytes);
  const observation = xeObservation(readFileSync("probe.xdv"), filename, token);
  unlinkSync("probe.xdv");
  return observation;
}

type XeFile = { filename: string; family: string; sha256: string };

function matchFamilies(files: XeFile[]) {
  // Apply the Job's installed-family conflict check before adding our dir.
  const key = (value: string) => value.replace(/[- _.]/g, "").toLowerCase();
  const families = new Set(files.map(({ family }) => key(family)));
  requireLoad(families.size === files.length);
  for (const [tool, args] of [
    ["fc-list", ["-f", "%{family}\\n"]],
    ["luaotfload-tool", ["--list=*", "--fields=familyname"]],
  ] as const) {
    const installed = spawnSync(tool, args, {
      ...limits,
      env: texEnv,
      maxBuffer: 4 * 1024 ** 2,
      stdio: ["ignore", "pipe", "ignore"],
    });
    requireLoad(
      installed.status === 0 &&
        !installed.signal &&
        !installed.error &&
        !installed.stdout
          .toString()
          .split(/[,\n]/)
          .some((value) => families.has(key(value))),
    );
  }
  mkdirSync(fc);
  writeFileSync(
    fcConfig,
    `<fontconfig><cachedir>${fc}</cachedir><include>/etc/fonts/fonts.conf</include><dir>${fonts}</dir></fontconfig>`,
  );
  for (const { family, filename } of files) {
    const match = spawnSync(
      "fc-match",
      ["-f", "%{file}#%{index}", "--", family + ":style=Regular"],
      {
        ...limits,
        env: { ...texEnv, FONTCONFIG_FILE: fcConfig },
        maxBuffer: 16384,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    requireLoad(
      match.status === 0 &&
        !match.signal &&
        !match.error &&
        match.stdout.equals(Buffer.from(filename + "#0")),
    );
  }
}

function xeSnapshot(files: XeFile[]) {
  const names = readdirSync(fc).filter((name) => name !== "CACHEDIR.TAG");
  const [name] = names;
  requireLoad(
    names.length === 1 &&
      name &&
      /^[a-f0-9]{32}-[a-z0-9_]+\.cache-[0-9]+$/.test(name),
  );
  const path = fc + "/" + name;
  const stat = lstatSync(path);
  const prefix = Buffer.concat([
    Buffer.from("xelatex-fc-v1\n"),
    ...files.map(({ sha256 }) => Buffer.from(sha256, "hex")),
  ]);
  requireLoad(
    stat.isFile() &&
      stat.nlink === 1 &&
      stat.size &&
      stat.size + prefix.length <= maxFontBytes,
  );
  const bytes = readFileSync(path);
  requireLoad(
    files.every(({ filename }) =>
      bytes.includes(filename.slice(fonts.length + 1) + "\0"),
    ),
  );
  return {
    cache: Buffer.concat([prefix, bytes]),
    entries: [{ path, key: "shared" }],
  };
}

function prepare(
  { format, size }: { format: string; size: number },
  xe: boolean,
) {
  const bytes = receive(size);
  const faces = inspectStructure(format, bytes);
  requireLoad(faces.every((face) => !face.colorTables?.length));
  const sha256 = hash(bytes);
  const family = xe ? xeFamily(format, faces) : "";
  const filename = (xe ? fonts + "/" : "") + "lr" + sha256 + "." + format;
  writeFileSync(filename, bytes, { flag: "wx", mode: 0o400 });

  // Only the local hash, inspected extension, contiguous integer indices
  // and challenge hex enter this fixed source. Compare names as data.
  const load = (token: string, selected = faces) => {
    if (xe) {
      requireLoad(hash(readFileSync(filename)) === sha256);
      return xeLoad(family, filename, token);
    }
    const definitions = selected.map(
      ({ index }) => String.raw`\begingroup
\fontspec${format === "ttc" ? "[FontIndex=" + String(index) + "]" : ""}{${filename}}
\directlua{
  local f = assert(font.getfont(font.current()))
  local path = f.filename
  assert(path == "${filename}" or path == "./${filename}" or path == "/tmp/${filename}")
  local out = assert(io.open("observed","a"))
  assert(type(f.psname) == "string")
  assert(out:write("${token} ",f.psname,string.char(10)))
  assert(out:close())
}
\endgroup`,
    );
    writeFileSync(
      "probe.tex",
      String.raw`\documentclass{article}
\usepackage{fontspec}
\begin{document}
${definitions.join("\n")}
\end{document}
`,
    );
    const tex = spawnSync("lualatex", texArgs, {
      ...limits,
      env: texEnv,
      stdio: "ignore",
    });
    const expected = Buffer.from(
      selected
        .map(({ postScriptName }) => token + " " + postScriptName + "\n")
        .join(""),
    );
    requireLoad(
      tex.status === 0 &&
        !tex.signal &&
        lstatSync("observed").size === expected.length &&
        readFileSync("observed").equals(expected) &&
        hash(readFileSync(filename)) === sha256,
    );
    unlinkSync("observed");
    return "";
  };

  const frame = JSON.stringify({
    format,
    size,
    sha256,
    faceCount: faces.length,
    faces,
  });
  return { filename, family, sha256, faces, load, frame };
}

export function probeFont(description: string, size: number) {
  const family = description.startsWith("family-");
  if (family) description = description.slice(7);
  const xe = description.startsWith("xelatex-");
  const plan = loadPlan(xe ? description.slice(8) : description, size, family);
  process.chdir("/tmp");
  mkdirSync(variable);
  if (xe) mkdirSync(fonts);
  let count = 0;
  const files = plan.map((part) => {
    const file = prepare(part, xe);
    count += file.faces.length;
    requireLoad(count <= (family ? plan.length * 32 : 32));
    return file;
  });
  requireLoadNames(files.flatMap((file) => file.faces));
  const frame = files.map((file) => file.frame).join("\n");
  requireLoad(Buffer.byteLength(frame) <= 512 * 1024);
  if (xe) matchFamilies(files);
  for (const file of files) file.load("warm");
  const capture = () => (xe ? xeSnapshot(files) : snapshot(files));
  const { cache, entries } = capture();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(cache.length);
  for (const data of [header, cache]) {
    let offset = 0;
    while (offset < data.length) {
      const n = writeSync(1, data, offset, data.length - offset);
      requireLoad(n);
      offset += n;
    }
  }
  const challenge = receive(32);
  requireLoad(readSync(0, Buffer.alloc(1), 0, 1, null) === 0);
  const receipt = createHash("sha256");
  if (xe) receipt.update("xelatex-xdv7\0");
  for (const { faces, sha256, load } of files)
    for (const face of faces)
      cached(entries, xe ? "shared" : sha256, () => {
        receipt.update(load(challenge.toString("hex"), [face]));
      });
  requireLoad(capture().cache.equals(cache));
  for (const { filename, sha256 } of files)
    requireLoad(hash(readFileSync(filename)) === sha256);
  process.stdout.write(
    receipt.update(challenge).update(cache).update(frame).digest(),
  );
  process.stdout.write(frame);
}
