import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkAuthoringPackage,
  checkChatGptPackage,
  checkClaudePackage,
  checkSubmissionReady,
  listingTranslationLocales,
  PackageCheckError,
  pngSize,
  verifyArchive,
  type PackageEntry,
} from "../client/plugin-package-checks.mjs";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";

let root: string;
let chatgpt: PackageEntry[];
let claude: PackageEntry[];
let authoring: PackageEntry[];
const builtZips = new Map<string, Buffer>();

async function build(
  directory: string,
  args: string[] = [],
  env: Record<string, string> = {},
) {
  await promisify(execFile)(
    process.execPath,
    ["client/build-authoring-plugin.mjs", ...args],
    {
      cwd: directory,
      timeout: 20_000,
      env: { ...process.env, LATEX_RENDERER_PLUGIN_STRICT: "0", ...env },
    },
  );
}

async function zipPath(name: string, directory = root) {
  const { version } = JSON.parse(await readFile("package.json", "utf8")) as {
    version: string;
  };
  return join(
    directory,
    "client-dist",
    `latex-renderer-${name}-plugin-${version}.zip`,
  );
}

async function entries(name: string) {
  const bytes = await readZipBytes(await readFile(await zipPath(name)));
  return [...bytes].map(([path, data]) => ({ path, data }));
}

async function prepare(directory: string) {
  await mkdir(join(directory, "client"), { recursive: true });
  await cp("package.json", join(directory, "package.json"));
  for (const file of [
    "client/build-authoring-plugin.mjs",
    "client/plugin-package-checks.mjs",
  ])
    await cp(file, join(directory, file));
  for (const folder of ["integrations/latex-renderer", "integrations/listing"])
    await cp(folder, join(directory, folder), { recursive: true });
  await symlink(
    resolve("node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
}

function withText(list: PackageEntry[], body: string | Buffer) {
  return [
    ...list,
    {
      path: "skills/latex-renderer/references/extra.md",
      data: typeof body === "string" ? Buffer.from(body) : body,
    },
  ];
}

type Json = Record<string, unknown>;

function withJson(
  list: PackageEntry[],
  path: string,
  change: (value: Json) => void,
): PackageEntry[] {
  return list.map((entry) => {
    if (entry.path !== path) return entry;
    const value = JSON.parse(entry.data.toString("utf8")) as Json;
    change(value);
    return { path, data: Buffer.from(JSON.stringify(value)) };
  });
}

function openAi(value: Json) {
  return (value.extensions as Json)["com.openai"] as {
    interface: Json;
    review: { test_cases: { positive: unknown[]; negative: unknown[] } };
    publication: { translations: Json };
  };
}

function png(width: number, height: number) {
  const data = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a", "hex").copy(data);
  data.writeUInt32BE(13, 8);
  data.write("IHDR", 12, "latin1");
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "plugin-package-checks-"));
  await prepare(root);
  await build(root, [], { TZ: "UTC" });
  [chatgpt, claude, authoring] = await Promise.all([
    entries("chatgpt"),
    entries("claude"),
    entries("authoring"),
  ]);
  for (const name of ["chatgpt", "claude", "authoring"])
    builtZips.set(name, await readFile(await zipPath(name)));
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ChatGPT plugin package", () => {
  it("packages the complete directory listing", async () => {
    expect(() => checkChatGptPackage(chatgpt)).not.toThrow();
    const manifest = JSON.parse(
      chatgpt.find(({ path }) => path === "plugin.json")?.data.toString() ?? "",
    ) as Json;
    const listing = openAi(manifest);
    const source = JSON.parse(
      await readFile("integrations/listing/openai.json", "utf8"),
    ) as {
      description: string;
      interface: Json;
      review: { test_cases: { positive: unknown[]; negative: unknown[] } };
    };
    expect(manifest.description).toBe(source.description);
    // The 1.12.0-fix1 submission ZIP's plugin.json includes English policy
    // links, all eight review cases and release notes in extensions["com.openai"].
    expect(listing.interface).toMatchObject({
      longDescription: source.interface.longDescription,
      displayName: "LaTeX Renderer",
      developerName: "n624-dev",
      category: "Education & Research",
      logo: "./assets/icon.png",
      composerIcon: "./assets/icon.png",
      privacyPolicyURL: "https://latex-render.n624.jp/en/privacy/",
      termsOfServiceURL: "https://latex-render.n624.jp/en/terms/",
      websiteURL: "https://latex-render.n624.jp/en/docs/",
    });
    expect(listing.publication).not.toHaveProperty("countries");
    expect(listing.publication).toHaveProperty(
      "release_notes",
      "Initial public release. Connect a compatible LaTeX Renderer server to edit LaTeX projects, compile PDFs, and review render results in ChatGPT.",
    );
    expect(manifest.author).not.toHaveProperty("email");
    expect(listing.review.test_cases.positive).toHaveLength(5);
    expect(listing.review.test_cases.negative).toHaveLength(3);
    expect(listing.review.test_cases).toEqual(source.review.test_cases);
    for (const item of listing.review.test_cases.negative)
      expect(item).toHaveProperty(
        "expected_behavior",
        expect.stringMatching(/\S/),
      );
    expect(Object.keys(listing.publication.translations).sort()).toEqual(
      [...listingTranslationLocales].sort(),
    );
    expect(JSON.stringify(manifest)).not.toContain("pendingConfirmation");
    const icon = chatgpt.find(({ path }) => path === "assets/icon.png");
    expect(icon && pngSize(icon.data)).toEqual({ width: 512, height: 512 });
  });

  it.each([
    [
      "a non-HTTPS policy URL",
      (value: Json) => {
        openAi(value).interface.privacyPolicyURL =
          "http://latex-render.n624.jp/privacy/";
      },
      /privacyPolicyURL must be an HTTPS URL/,
    ],
    [
      "a missing terms URL",
      (value: Json) => {
        delete openAi(value).interface.termsOfServiceURL;
      },
      /termsOfServiceURL/,
    ],
    [
      "an unknown category",
      (value: Json) => {
        openAi(value).interface.category = "Education";
      },
      /category/,
    ],
    [
      "four positive review cases",
      (value: Json) => {
        openAi(value).review.test_cases.positive.pop();
      },
      /exactly 5 entries/,
    ],
    [
      "a missing listing locale",
      (value: Json) => {
        delete openAi(value).publication.translations["ja-JP"];
      },
      /translations must cover/,
    ],
    [
      "a subtitle over 30 characters",
      (value: Json) => {
        (openAi(value).publication.translations["de-DE"] as Json).subtitle =
          "x".repeat(31);
      },
      /subtitle must be at most 30/,
    ],
    [
      "a tab in the listing text",
      (value: Json) => {
        openAi(value).interface.longDescription = "LaTeX\tPDF";
      },
      /control characters/,
    ],
    [
      "a logo outside the package",
      (value: Json) => {
        openAi(value).interface.logo = "./assets/missing.png";
      },
      /logo .* is not in the package/,
    ],
    [
      "an URL with credentials",
      (value: Json) => {
        value.homepage = "https://user:secret@latex-render.n624.jp/";
      },
      /credentials/,
    ],
  ])("rejects %s", (_name, change, message) => {
    expect(() =>
      checkChatGptPackage(withJson(chatgpt, "plugin.json", change)),
    ).toThrow(message);
  });

  it.each([
    ["description", 1024, (value: Json) => value],
    ["longDescription", 4000, (value: Json) => openAi(value).interface],
    [
      "description",
      4000,
      (value: Json) => openAi(value).publication.translations["ja-JP"] as Json,
    ],
  ])("limits %s to %i Unicode characters (case %#)", (field, limit, target) => {
    const check = (length: number) =>
      checkChatGptPackage(
        withJson(chatgpt, "plugin.json", (value) => {
          target(value)[field] = "𝛑".repeat(length);
        }),
      );
    expect(() => check(limit)).not.toThrow();
    expect(() => check(limit + 1)).toThrow(
      `must be at most ${limit} characters`,
    );
  });

  it("rejects a non-square or tiny icon", () => {
    for (const data of [png(512, 256), png(32, 32)])
      expect(() =>
        checkChatGptPackage(
          chatgpt.map((entry) =>
            entry.path === "assets/icon.png" ? { ...entry, data } : entry,
          ),
        ),
      ).toThrow(/square and 48 to 4096 pixels/);
  });

  it("rejects packaged credentials and unsafe paths", () => {
    const key = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    expect(() =>
      checkChatGptPackage([
        ...chatgpt,
        { path: "skills/latex-renderer/notes.md", data: Buffer.from(key) },
      ]),
    ).toThrow(PackageCheckError);
    expect(() =>
      checkChatGptPackage([
        ...chatgpt,
        { path: "../outside.txt", data: Buffer.from("x") },
      ]),
    ).toThrow(/unsafe archive path/);
    expect(() =>
      checkChatGptPackage([
        ...chatgpt,
        { path: "deploy/.env", data: Buffer.from("x") },
      ]),
    ).toThrow(/must not be packaged/);
  });
});

describe("Claude directory submission", () => {
  const directory = "integrations/claude-directory";

  it("matches the generated files and the package version", async () => {
    await promisify(execFile)(
      process.execPath,
      ["client/build-claude-directory.mjs", "--check"],
      { timeout: 10_000 },
    );
    const metadata = JSON.parse(await readFile("package.json", "utf8")) as Json;
    const manifest = JSON.parse(
      await readFile(join(directory, ".claude-plugin/plugin.json"), "utf8"),
    ) as Json;
    expect(manifest).toMatchObject({
      version: metadata.version,
      icon: "./.claude-plugin/icon.png",
    });
  });

  it("contains only small, self-contained hosted plugin files", async () => {
    const files = new Map<string, Buffer>();
    for (const entry of await readdir(directory, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) continue;
      expect(entry.isFile(), entry.name).toBe(true);
      const path = resolve(entry.parentPath, entry.name);
      files.set(path, await readFile(path));
    }
    let bytes = 0;
    for (const [path, data] of files) {
      expect(data.subarray(0, 2).toString(), path).not.toBe("#!");
      if (path === resolve(directory, ".claude-plugin/icon.png")) continue;
      expect(
        path === resolve(directory, "LICENSE") || /\.(md|json)$/.test(path),
        path,
      ).toBe(true);
      bytes += data.length;
      const body = data.toString();
      expect(body, path).not.toMatch(
        /(?:assets|agents|scripts)\/|workflow\.md|(?:japanese-[\w-]+|tikz-figure)\.tex|\w+\.(?:sh|ps1|mjs|mts)\b|openai\.yaml|n624-latex|\bCLI\b|Local (?:MCP|workflow)/i,
      );
      expect(body, path).not.toMatch(
        /(?:^|[\s`])(?:bash|sh|zsh|pwsh|powershell|node|python\d*|ruby|perl)\s+[^\n`]*\.\w+/im,
      );
      for (const match of body.matchAll(/\]\(([^)]+)\)/g)) {
        const target = match[1]?.split("#")[0];
        if (!target || target.startsWith("https://")) continue;
        expect(
          files.has(resolve(dirname(path), target)),
          `${path} -> ${target}`,
        ).toBe(true);
      }
    }
    expect(bytes).toBeLessThanOrEqual(500 * 1024);
  });
});

describe("Claude plugin package", () => {
  it("is self-contained and leaves out the ChatGPT listing sources", () => {
    expect(() => checkClaudePackage(claude)).not.toThrow();
    expect(claude.some(({ path }) => path.startsWith("listing/"))).toBe(false);
    const manifest = JSON.parse(
      claude
        .find(({ path }) => path === ".claude-plugin/plugin.json")
        ?.data.toString() ?? "",
    ) as Json;
    // policy-pages.ts exposes explicit English routes for both policies.
    expect(manifest).toMatchObject({
      description:
        "Create and edit LaTeX projects, compile PDFs, and review page previews and compiler messages on your connected LaTeX Renderer server.",
      privacyPolicyUrl: "https://latex-render.n624.jp/en/privacy/",
      termsOfServiceUrl: "https://latex-render.n624.jp/en/terms/",
      documentationUrl: "https://latex-render.n624.jp/en/docs/",
      supportUrl: expect.stringMatching(
        /^https:\/\/latex-render\.n624\.jp\/en\/docs\/troubleshooting\/#/,
      ) as unknown,
    });
    expect(manifest.author).not.toHaveProperty("email");
    const readme =
      claude.find(({ path }) => path === "README.md")?.data.toString() ?? "";
    expect(readme.trim().split(/\s+/).length).toBeGreaterThanOrEqual(40);
    expect(readme).toContain("https://latex-mcp.n624.jp/mcp");
    expect(readme).toContain(manifest.privacyPolicyUrl);
    expect(readme).toContain(manifest.documentationUrl);
  });

  it("rejects an icon or Skill that is not in the bundle", () => {
    expect(() =>
      checkClaudePackage(
        claude.filter(({ path }) => path !== "assets/icon.png"),
      ),
    ).toThrow(/icon/);
    expect(() =>
      checkClaudePackage(
        claude.filter(({ path }) => !path.endsWith("/SKILL.md")),
      ),
    ).toThrow(/Skill is missing/);
    expect(() =>
      checkClaudePackage([
        ...claude,
        { path: "listing/openai.json", data: Buffer.from("{}") },
      ]),
    ).toThrow(/listing sources/);
  });

  it("rejects a non-HTTPS server or privacy URL", () => {
    expect(() =>
      checkClaudePackage(
        withJson(claude, ".mcp.json", (value) => {
          ((value.mcpServers as Json)["latex-renderer"] as Json).url =
            "http://latex-mcp.n624.jp/mcp";
        }),
      ),
    ).toThrow(/HTTPS/);
    expect(() =>
      checkClaudePackage(
        withJson(claude, ".claude-plugin/plugin.json", (value) => {
          value.privacyPolicyUrl = "http://latex-render.n624.jp/privacy/";
        }),
      ),
    ).toThrow(/privacyPolicyUrl/);
  });
});

describe("plugin build", () => {
  it("stops before writing a ZIP that fails the listing checks", async () => {
    const listing = join(root, "integrations/listing/openai.json");
    const original = await readFile(listing, "utf8");
    try {
      const value = JSON.parse(original) as { interface: Json };
      value.interface.supportURL = "http://latex-render.n624.jp/";
      await writeFile(listing, JSON.stringify(value));
      await rm(join(root, "client-dist"), { recursive: true, force: true });
      await expect(build(root)).rejects.toThrow(/supportURL/);
      const written = existsSync(join(root, "client-dist"))
        ? await readdir(join(root, "client-dist"))
        : [];
      expect(written.filter((name) => name.includes("chatgpt"))).toEqual([]);
    } finally {
      await writeFile(listing, original);
    }
  }, 30_000);
});

describe("ChatGPT OAuth configuration", () => {
  function auth(value: Json) {
    return (
      ((value.mcpServers as Json)["latex-renderer"] as Json).extensions as Json
    )["com.openai"] as { auth: Json };
  }

  it("keeps the non-listing OAuth configuration unchanged", () => {
    const mcp = JSON.parse(
      authoring.find(({ path }) => path === "mcp.json")?.data.toString() ?? "",
    ) as Json;
    expect(auth(mcp).auth).toEqual({
      type: "oauth",
      client: { mode: "dcr" },
      defaultScopes: ["mcp", "mcp:read", "mcp:render"],
    });
  });

  it("declares the gateway resource and OAuth endpoints with CIMD", () => {
    const mcp = JSON.parse(
      chatgpt.find(({ path }) => path === "mcp.json")?.data.toString() ?? "",
    ) as Json;
    expect(auth(mcp).auth).toEqual({
      type: "oauth",
      authorizationUrl: "https://latex-mcp.n624.jp/oauth/authorize",
      tokenUrl: "https://latex-mcp.n624.jp/oauth/token",
      client: { mode: "cimd" },
      defaultScopes: ["mcp:read", "mcp:render"],
      resource: "https://latex-mcp.n624.jp/mcp",
    });
  });

  it.each([
    [
      "a missing resource",
      (value: Json) => {
        delete auth(value).auth.resource;
      },
      /auth\.resource/,
    ],
    [
      "a resource with an extra trailing slash",
      (value: Json) => {
        auth(value).auth.resource = "https://latex-mcp.n624.jp/mcp/";
      },
      /auth\.resource/,
    ],
    [
      "a different resource even when the server URL matches it",
      (value: Json) => {
        const server = (value.mcpServers as Json)["latex-renderer"] as Json;
        server.url = "https://latex-mcp.n624.jp/other";
        auth(value).auth.resource = server.url;
      },
      /auth\.resource/,
    ],
    [
      "a missing token URL",
      (value: Json) => {
        delete auth(value).auth.tokenUrl;
      },
      /auth\.tokenUrl/,
    ],
    [
      "a missing authorization URL",
      (value: Json) => {
        delete auth(value).auth.authorizationUrl;
      },
      /auth\.authorizationUrl/,
    ],
    [
      "an endpoint on another origin",
      (value: Json) => {
        auth(value).auth.tokenUrl = "https://example.com/oauth/token";
      },
      /MCP server origin/,
    ],
    [
      "a non-HTTPS endpoint",
      (value: Json) => {
        auth(value).auth.authorizationUrl =
          "http://latex-mcp.n624.jp/oauth/authorize";
      },
      /HTTPS/,
    ],
    [
      "DCR without a registration URL",
      (value: Json) => {
        auth(value).auth.client = { mode: "dcr" };
      },
      /auth\.registrationUrl/,
    ],
  ])("rejects %s", (_name, change, message) => {
    expect(() =>
      checkChatGptPackage(withJson(chatgpt, "mcp.json", change)),
    ).toThrow(message);
  });

  it("accepts DCR with a registration URL on the same origin", () => {
    expect(() =>
      checkChatGptPackage(
        withJson(chatgpt, "mcp.json", (value) => {
          auth(value).auth.client = { mode: "dcr" };
          auth(value).auth.registrationUrl =
            "https://latex-mcp.n624.jp/oauth/register";
        }),
      ),
    ).not.toThrow();
  });
});

describe("packaged secret scan", () => {
  const hex = "0123456789abcdef".repeat(2);
  const tail = "A".repeat(43);
  const segment = "abcdefghijklmnop";
  it.each([
    ["private key", ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ")],
    ["OpenAI API key", `sk-proj-${"a".repeat(32)}`],
    ["Anthropic API key", `sk-ant-${"a".repeat(32)}`],
    ["GitHub token", `ghp_${"a".repeat(36)}`],
    ["GitHub token", `github_pat_${"a".repeat(40)}`],
    ["AWS access key", `AKIA${"A".repeat(16)}`],
    ["Slack token", `xoxb-${"1".repeat(12)}`],
    ["bearer credential", `Authorization: Bearer ${"a".repeat(32)}`],
    ["URL with credentials", "https://user:secret@example.com/"],
    ["Renderer API key", `lrk_${hex}_${tail}`],
    ["admin API key", `lra_${hex}_${tail}`],
    ["JSON Web Token", `eyJ${segment}.eyJ${segment}.${segment}`],
  ])("detects a %s", (name, secret) => {
    expect(() => checkChatGptPackage(withText(chatgpt, secret))).toThrow(
      `contains a ${name}`,
    );
  });

  it.each(["RIFF", "GIF89a"])("scans text starting with %s", (header) => {
    expect(() =>
      checkChatGptPackage(withText(chatgpt, `${header}\nlrk_${hex}_${tail}`)),
    ).toThrow(/Renderer API key/);
  });

  it("scans UTF-8 text in the packaged PNG", () => {
    const text = Buffer.from(`\nlrk_${hex}_${tail}`);
    const entries = chatgpt.map(({ path, data }) => ({
      path,
      data: path === "assets/icon.png" ? Buffer.concat([data, text]) : data,
    }));
    expect(() => checkChatGptPackage(entries)).toThrow(
      "assets/icon.png contains a Renderer API key",
    );
  });

  it("detects a key in UTF-16 text", () => {
    const key = `lrk_${hex}_${tail}`;
    for (const data of [
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(key, "utf16le")]),
      Buffer.from(key, "utf16le"),
      Buffer.concat([
        Buffer.from([0xfe, 0xff]),
        Buffer.from(key, "utf16le").swap16(),
      ]),
    ])
      expect(() => checkChatGptPackage(withText(chatgpt, data))).toThrow(
        /Renderer API key/,
      );
  });

  it("detects keys after a non-ASCII prefix in BOM-less UTF-16LE and BE", () => {
    const text = "文".repeat(4096) + ` lra_${hex}_${tail}`;
    const le = Buffer.from(text, "utf16le");
    for (const data of [le, Buffer.from(le).swap16()])
      expect(() => checkChatGptPackage(withText(chatgpt, data))).toThrow(
        /admin API key/,
      );
  });

  it("accepts documentation placeholders and email addresses", () => {
    const docs = [
      'curl -H "Authorization: Bearer $TOKEN" https://example.com/mcp',
      "Authorization: Bearer <access-token>",
      "Contact support@example.com for help.",
      "Keys look like lrk_<32 hex>_<43 characters>.",
    ].join("\n");
    expect(() => checkChatGptPackage(withText(chatgpt, docs))).not.toThrow();
  });

  it("rejects reviewer credentials in the package", () => {
    for (const key of ["test_credentials", "reviewer_instructions"])
      expect(() =>
        checkChatGptPackage(
          withJson(chatgpt, "plugin.json", (value) => {
            (openAi(value).review as unknown as Json)[key] = { note: "x" };
          }),
        ),
      ).toThrow(/reviewer credentials/);
  });

  it("scans the authoring ZIP", () => {
    expect(() => checkAuthoringPackage(authoring)).not.toThrow();
    expect(() =>
      checkAuthoringPackage(withText(authoring, `lra_${hex}_${tail}`)),
    ).toThrow(/Authoring plugin: .* admin API key/);
  });

  it("allows an email address but not an @mention in default prompts", () => {
    const prompts = (list: string[]) =>
      withJson(chatgpt, "plugin.json", (value) => {
        openAi(value).interface.defaultPrompt = list;
      });
    expect(() =>
      checkChatGptPackage(prompts(["Email the PDF to me@example.com."])),
    ).not.toThrow();
    expect(() =>
      checkChatGptPackage(prompts(["Ask @latex-renderer to compile."])),
    ).toThrow(/must not mention a server/);
  });
});

describe("written ZIP", () => {
  it("detects a ZIP that differs from the checked entries", async () => {
    const bytes = builtZips.get("chatgpt") ?? Buffer.alloc(0);
    await expect(verifyArchive(bytes, chatgpt)).resolves.toBeUndefined();
    await expect(
      verifyArchive(
        bytes,
        chatgpt.map((entry) =>
          entry.path === "LICENSE"
            ? { ...entry, data: Buffer.from("changed") }
            : entry,
        ),
      ),
    ).rejects.toThrow(/Unexpected ZIP entry LICENSE/);
    await expect(
      verifyArchive(bytes, [
        ...chatgpt,
        { path: "extra.txt", data: Buffer.from("x") },
      ]),
    ).rejects.toThrow(/missing checked entries/);
  });

  it("is byte-for-byte reproducible", async () => {
    const second = await mkdtemp(join(tmpdir(), "plugin-package-repeat-"));
    try {
      await prepare(second);
      await build(second, [], { TZ: "UTC" });
      for (const name of ["chatgpt", "claude", "authoring"])
        expect(
          (await readFile(await zipPath(name, second))).equals(
            builtZips.get(name) ?? Buffer.alloc(0),
          ),
          name,
        ).toBe(true);
    } finally {
      await rm(second, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("submission builds", () => {
  it.each(["approval pending", null])(
    "rejects malformed pendingConfirmation %j",
    (pendingConfirmation) => {
      expect(() =>
        checkSubmissionReady({
          pendingConfirmation,
          review: { demo_recording_url: "https://example.com/demo" },
        }),
      ).toThrow(/pendingConfirmation must be an array/);
    },
  );

  const pendingConfirmation = ["Confirm reviewer access."];
  const review = { demo_recording_url: "https://example.com/demo" };

  it("requires resolved notes and a demo recording URL", () => {
    expect(() => checkSubmissionReady({ pendingConfirmation, review })).toThrow(
      /pendingConfirmation/,
    );
    expect(() =>
      checkSubmissionReady({ pendingConfirmation: [], review: {} }),
    ).toThrow(/demo_recording_url/);
    expect(() =>
      checkSubmissionReady({ pendingConfirmation: [], review }),
    ).not.toThrow();
  });

  it("stops the build with --strict or the environment flag", async () => {
    const listing = join(root, "integrations/listing/openai.json");
    const original = await readFile(listing, "utf8");
    try {
      const value = JSON.parse(original) as Json;
      await writeFile(
        listing,
        JSON.stringify({ ...value, pendingConfirmation }),
      );
      await expect(build(root, ["--strict"])).rejects.toThrow(
        /pendingConfirmation/,
      );
      await expect(
        build(root, [], { LATEX_RENDERER_PLUGIN_STRICT: "1" }),
      ).rejects.toThrow(/pendingConfirmation/);
    } finally {
      await writeFile(listing, original);
    }
  }, 30_000);
});
