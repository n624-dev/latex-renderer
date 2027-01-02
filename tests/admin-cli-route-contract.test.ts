import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { program } from "../apps/admin-cli/src/index.js";
import {
  openApiOperations,
  openApiPathItems,
} from "./helpers/http-route-contract.js";

const adminSpec = "openapi/admin.openapi.yaml";
const rendererSpec = "openapi/renderer.openapi.yaml";
const prefix = "/admin/api/v1";
const cli = "apps/admin-cli/dist/index.js";
const jobId = `job_${"a".repeat(32)}`;
const sourceId = `source_${"b".repeat(32)}`;
const imageOperation = "imgop_fixture";
const updateOperation = "updop_fixture";
const expiresAt = "2099-01-01T00:00:00Z";
const localKey = `lra_${"a".repeat(32)}_${"b".repeat(43)}`;

function run(args: string[], env: NodeJS.ProcessEnv, input = "") {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [cli, ...args],
      { env, timeout: 10_000 },
      (error, stdout, stderr) =>
        error
          ? reject(
              new Error(`Admin CLI ${args.join(" ")}: ${stderr}`, {
                cause: error,
              }),
            )
          : resolve(stdout),
    );
    child.stdin?.on("error", () => {}); // A command can exit before reading stdin.
    child.stdin?.end(input);
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function documentedOperations(file: string, base: string) {
  const items = new Map(openApiPathItems(file));
  return openApiOperations(file).flatMap(({ method, path }) => {
    const operation = items.get(path)?.[method.toLowerCase()] as {
      "x-admin-cli"?: string[] | { reason: string };
      parameters?: {
        name?: string;
        in?: string;
        schema?: { enum?: string[] };
      }[];
    };
    const key = `${method} ${base}${path}`;
    const association = operation["x-admin-cli"];
    if (association === undefined && file === rendererSpec) return [];
    const commands = Array.isArray(association) ? association : [];
    if (!Array.isArray(association))
      expect(association?.reason, key).toMatch(/\S/);
    else expect(commands, key).toEqual([...new Set(commands)]);
    if (Array.isArray(association))
      expect(commands.length, key).toBeGreaterThan(0);
    const pattern = (base + path)
      .split(/\{(\w+)\}/)
      .map((part, index) => {
        if (index % 2 === 0) return escapeRegExp(part);
        const values = operation.parameters?.find(
          (p) => p.in === "path" && p.name === part,
        )?.schema?.enum;
        if (values) return `(?:${values.map(escapeRegExp).join("|")})`;
        return part === "path" ? ".+" : "[^/]+";
      })
      .join("");
    return [{ method, path, key, commands, match: new RegExp(`^${pattern}$`) }];
  });
}

async function cliExamples(env: NodeJS.ProcessEnv) {
  const examples = new Map<string, string>();
  async function visit(parts: string[]) {
    const help = await run([...parts, "--help"], env);
    const children = (help.split("\nCommands:\n")[1]?.split("\n\n")[0] ?? "")
      .split("\n")
      .flatMap((line) => {
        const name = /^ {2}([a-z][a-z-]*)(?:[ [<]|$)/.exec(line)?.[1];
        return name && name !== "help" ? [name] : [];
      });
    const path = parts.join(" ");
    const example = /^Example: n624-latex admin (.+)$/m.exec(help)?.[1];
    expect(example, `Help example for ${path || "Admin CLI"}`).toBeDefined();
    if (path && example) {
      if (children.length > 0)
        expect(example === path || example.startsWith(path + " "), path).toBe(
          true,
        );
      const child = example.slice(path.length + 1).split(" ")[0] ?? "";
      if (!children.includes(child)) examples.set(path, example);
    }
    for (const child of children) await visit([...parts, child]);
  }
  await visit([]);
  return examples;
}

async function matrixCommands(
  operations: ReturnType<typeof documentedOperations>,
) {
  const matrix = await readFile(
    "docs/admin-operation-compatibility.md",
    "utf8",
  );
  const section = matrix
    .split("## 管理画面と管理コマンド\n")[1]
    ?.split("\n### ")[0];
  const commands = new Set<string>();
  for (const row of (section ?? "")
    .split("\n")
    .filter((line) => line.startsWith("|"))) {
    const [, , , cliColumn, , notes = ""] = row.split("|");
    if (cliColumn?.trim() !== "○") continue;
    const references = [...notes.matchAll(/`([^`]+)`/g)]
      .map(([, code = ""]) => code)
      .filter((code) => !code.startsWith("--"));
    const route = /^(GET|POST|PATCH|DELETE|PUT) (\/\S+)$/;
    const examples = references
      .filter((code) => !route.test(code))
      .map((example) => example.split(/ (?:-|<)/)[0] ?? "");
    expect(examples.length, row).toBeGreaterThan(0);
    for (const command of examples) commands.add(command);
    for (const reference of references) {
      const match = route.exec(reference);
      if (!match) continue;
      const operation = operations.find(
        ({ method, path }) => method === match[1] && path === match[2],
      );
      expect(
        operation?.commands.some((command) => examples.includes(command)),
        reference,
      ).toBe(true);
    }
  }
  return commands;
}

type Schema = {
  $ref?: string;
  properties?: Record<string, Schema>;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
};
type Parameter = { $ref?: string; name?: string; in?: string };

it("offers every input of the Admin API operations that a command uses", () => {
  const spec = parse(readFileSync(adminSpec, "utf8")) as Schema;
  const resolve = <T extends { $ref?: string }>(value: T): T =>
    value.$ref === undefined
      ? value
      : resolve(
          value.$ref
            .slice(2)
            .split("/")
            .reduce<unknown>(
              (node, part) => (node as Record<string, unknown>)[part],
              spec,
            ) as T,
        );
  // Inputs with another name in the CLI, or that a command derives itself.
  const renamed: Record<string, string> = {
    ownerUserId: "user",
    userId: "user",
    scopes: "scope",
    outputs: "svg",
    selector: "image",
    languages: "language",
    normalAutoUpdateMode: "normal",
    securityAutoUpdateEnabled: "security",
    q: "query",
  };
  // An object field stands for the fields inside it, unless the CLI reads the
  // whole object from one renamed input.
  const fields = (input: Schema): string[] => {
    const schema = resolve(input);
    return [
      ...Object.entries(schema.properties ?? {}).flatMap(([name, value]) => {
        const nested = Object.hasOwn(renamed, name) ? [] : fields(value);
        return nested.length > 0 ? nested : [name];
      }),
      ...[schema.oneOf, schema.anyOf, schema.allOf]
        .flatMap((variants) => variants ?? [])
        .flatMap(fields),
    ];
  };
  const inputs = (paths: string[]) =>
    new Set(
      paths.flatMap((path) => {
        const names: string[] = [];
        let command: (typeof program.commands)[number] = program;
        for (const part of path.split(" ")) {
          const child = command.commands.find((item) => item.name() === part);
          if (child === undefined) throw new Error(`Unknown command ${path}`);
          command = child;
          names.push(
            ...command.options.map((option) => option.attributeName()),
          );
        }
        return [
          ...names,
          ...command.registeredArguments.map((argument) => argument.name()),
        ];
      }),
    );
  const derived = new Set([
    "GET /jobs includeAvailability", // Set automatically by the result picker.
    "GET /jobs/{id}/artifacts/{path} disposition", // Browser display only.
    "POST /sources/{id}/download sha256", // Browser detail pins displayed metadata.
    "POST /jobs/source-tickets size",
    "POST /jobs/source-tickets sha256",
    "POST /users password", // Read from stdin.
    "POST /users type", // The value of --authentication.
    "POST /users/{id}/password password", // Read from stdin.
    "POST /updates/policy channel", // Only the stable channel exists.
    "POST /tex-environment/country country",
  ]);
  const missing: string[] = [];
  for (const [path, item] of openApiPathItems(adminSpec)) {
    for (const method of ["get", "post", "patch", "put", "delete"]) {
      const operation = item[method] as
        | {
            "x-admin-cli"?: string[] | object;
            parameters?: Parameter[];
            requestBody?: { content: Record<string, { schema: Schema }> };
          }
        | undefined;
      const commands = operation?.["x-admin-cli"];
      if (operation === undefined || !Array.isArray(commands)) continue;
      const available = inputs(commands as string[]);
      const names = [
        ...[
          ...((item.parameters ?? []) as Parameter[]),
          ...(operation.parameters ?? []),
        ]
          .map(resolve)
          .flatMap((parameter) =>
            parameter.in === "query" && parameter.name ? [parameter.name] : [],
          ),
        ...Object.values(operation.requestBody?.content ?? {}).flatMap(
          ({ schema }) => fields(schema),
        ),
      ];
      for (const name of new Set(names)) {
        const key = `${method.toUpperCase()} ${path} ${name}`;
        if (derived.has(key)) continue;
        if (
          !available.has(renamed[name] ?? name) &&
          !(name === "apiKeyId" && available.has("key"))
        )
          missing.push(key);
      }
    }
  }
  expect(missing).toEqual([]);
});

it("matches the Admin CLI help, operation matrix, and actual HTTP requests in both directions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "admin-cli-route-contract-"));
  const calls: { method: string; path: string }[] = [];
  const inputFolder = join(directory, "project");
  const output = join(directory, "download");
  const uploadPath = `/api/v1/sources/${sourceId}/content`;
  let origin = "";
  const server = createServer((req, res) => {
    req.resume().once("end", () => {
      const method = req.method ?? "";
      const path = new URL(req.url ?? "", origin).pathname;
      calls.push({ method, path });
      if (path === uploadPath) {
        res.writeHead(204).end();
        return;
      }
      if (/\/(download|archive|artifacts\/[^/]+|previews\/[^/]+)$/.test(path)) {
        res
          .writeHead(200, { "Content-Type": "application/octet-stream" })
          .end("artifact");
        return;
      }
      let body: object = { id: "key_fixture", apiKey: "fixture-issuance" };
      if (path.endsWith("/system/font-updates"))
        body = {
          sources: "unconfigured",
          fontsourcePaused: false,
          effective: {
            acquisition: "disabled",
            normalUpdates: "disabled",
            securityUpdates: "disabled",
            automaticRepair: "disabled",
            activation: "disabled",
          },
          ...(method === "PATCH"
            ? {
                id: 1,
                revision: 1,
                configured: {
                  enabled: true,
                  normalUpdates: true,
                  securityUpdates: false,
                  pinned: false,
                },
              }
            : {
                readiness: "unknown",
                updateAvailability: "unknown",
                capacity: { usedBytes: 7, limitBytes: 10, remainingBytes: 3 },
                truncated: false,
                targets: [],
              }),
        };
      else if (path.endsWith("/system/fontsource/preview"))
        body = { previewToken: "a".repeat(64) };
      else if (path.endsWith("/system/fontsource/confirm"))
        body = { fontsourcePaused: false };
      else if (path.endsWith("/jobs/source-tickets"))
        body = {
          sourceId,
          expiresAt,
          uploadRequired: true,
          uploadUrl: origin + uploadPath,
          uploadTicket: "fixture-upload-ticket",
        };
      else if (path.endsWith(`/sources/${sourceId}/render`))
        body = { jobId, expiresAt, jobTicket: "fixture-job-ticket" };
      else if (path.startsWith(prefix + "/tex-environment/"))
        body = { id: imageOperation, status: "succeeded", items: [] };
      else if (path.startsWith(prefix + "/updates/"))
        body = {
          id: updateOperation,
          status: "succeeded",
          outcome: {
            application: "succeeded",
            updater: "not-required",
            complete: true,
          },
        };
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    });
  });
  try {
    await mkdir(inputFolder);
    await writeFile(join(inputFolder, "main.tex"), "fixture");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    origin = `http://127.0.0.1:${address.port}`;
    const env = {
      ...process.env,
      LC_ALL: "C.UTF-8",
      XDG_CONFIG_HOME: directory,
      APPDATA: directory,
      LATEX_RENDER_BASE_URL: origin,
      LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: origin,
      LATEX_RENDER_ADMIN_API_KEY: "fixture-admin-key",
      CF_ACCESS_CLIENT_ID: "",
      CF_ACCESS_CLIENT_SECRET: "",
    };
    const examples = await cliExamples(env);
    const operations = [
      ...documentedOperations(adminSpec, prefix),
      ...documentedOperations(rendererSpec, ""),
    ].sort(
      (a, b) =>
        // Literal routes such as /jobs/render-targets take precedence over /jobs/{id}.
        Number(a.path.includes("{")) - Number(b.path.includes("{")),
    );
    expect([...examples.keys()].sort()).toEqual(
      [...(await matrixCommands(operations))].sort(),
    );
    expect(
      [...new Set(operations.flatMap(({ commands }) => commands))].sort(),
    ).toEqual(
      [...examples.keys()].filter((name) => !name.startsWith("auth ")).sort(),
    );

    const workerPaths = new Map(
      ["pause", "drain", "resume"].map(
        (action) => ["worker " + action, prefix + "/worker/" + action] as const,
      ),
    );
    for (const command of workerPaths.keys())
      expect(examples.has(command), command).toBe(true);
    for (const [name, example] of examples) {
      calls.length = 0;
      if (name === "system set-font-updates")
        expect(example).toContain(
          "--enabled on --normal-updates on --security-updates off",
        );
      const args =
        example
          .split(" < ")[0]
          ?.split(" ")
          .map((arg) => {
            switch (arg) {
              case "<preview-token>":
                return "a".repeat(64);
              case "<job-id>":
                return jobId;
              case "<source-id>":
                return sourceId;
              case "<operation-id>":
                return name.startsWith("tex ")
                  ? imageOperation
                  : updateOperation;
              case "./project":
                return inputFolder;
              case "./main.tex":
                return output + ".tex";
              case "./result.pdf":
                return output;
              default:
                return arg.replace(/^<([a-z-]+)>$/, "fixture-$1");
            }
          }) ?? [];
      await run(
        args,
        env,
        name === "auth login" ? localKey : "fixture-password",
      );
      // These commands share one OpenAPI path but must send distinct actions.
      const workerPath = workerPaths.get(name);
      if (workerPath)
        expect(calls, name).toEqual([{ method: "POST", path: workerPath }]);
      // Exercise the extra routes selected by transfer or language options.
      if (name === "jobs download") {
        await run(
          [
            "jobs",
            "download",
            jobId,
            "--reason",
            "Support",
            "--include-source",
            "--output",
            output + ".bundle.zip",
          ],
          env,
        );
        await run(
          ["jobs", "download", jobId, "--output", output + ".zip"],
          env,
        );
        await run(
          [
            "jobs",
            "download",
            jobId,
            "--artifact",
            "previews/page-1.png",
            "--output",
            output + ".png",
          ],
          env,
        );
      } else if (name === "tex apply") {
        await run(
          args.map((arg) =>
            arg === "--clear-languages" ? "--all-languages" : arg,
          ),
          env,
        );
      }
      const observed = calls.map(({ method, path }) => {
        const operation = operations.find(
          (op) => method === op.method && op.match.test(path),
        );
        expect(operation, `${name} called ${method} ${path}`).toBeDefined();
        return operation?.key;
      });
      expect([...new Set(observed)].sort(), name).toEqual(
        operations
          .filter(({ commands }) => commands.includes(name))
          .map(({ key }) => key)
          .sort(),
      );
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}, 600_000);
