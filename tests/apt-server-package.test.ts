import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { stageServer } from "../deploy/apt/build-package.mjs";
import { ingressModules, statusModules } from "../deploy/apt/server-files.mjs";
import { packagedServer } from "./fixtures/apt-server.js";
import { installation, pendingReturn } from "./fixtures/installation-return.js";

function checkImports(
  root: string,
  file: string,
  packaged: Set<string>,
  processImports: Set<string>,
) {
  const dependencies = new Set<string>();
  const returnSites = new Map<string, string>(
    file === join(root, "deploy/scripts/server-install-transaction.mjs")
      ? [
          ["validateStoredInstallationJournal", "verifyInstallationReturn"],
          ["returnRecovery", "installationReturnRecovery"],
          ["savePendingReturn", "prepareInstallationReturn"],
        ]
      : [],
  );
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  function local(name: string) {
    if (name === "node:child_process" || name === "child_process")
      processImports.add(file);
    if (isBuiltin(name)) return;
    expect(name, file).toMatch(/^\.\.?\//);
    const path = join(dirname(file), name);
    expect(packaged, file + " imports " + name).toContain(path);
    dependencies.add(path);
  }
  function release(name: string) {
    expect(name, file).toMatch(/^[\w-]+\.mjs$/);
    expect(
      existsSync(join("deploy/scripts", name)),
      file + " loads " + name,
    ).toBe(true);
  }
  function lazy(target: ts.Expression) {
    const owner = ts.findAncestor(target, ts.isFunctionDeclaration)?.name?.text;
    if (ts.isStringLiteralLike(target)) {
      // Only the full release handles hostname return intents. The shared
      // transaction module rejects them when its verifier is unavailable.
      if (
        target.text === "./public-address-return-store.mjs" &&
        owner &&
        returnSites.has(owner)
      ) {
        const enclosing = ts.findAncestor(target, ts.isFunctionLike);
        const call = target.parent;
        const declaration = call.parent.parent;
        if (
          !enclosing ||
          !ts.isFunctionDeclaration(enclosing) ||
          enclosing.parent !== source ||
          !ts.isCallExpression(call) ||
          call.arguments.length !== 1 ||
          !ts.isAwaitExpression(call.parent) ||
          !ts.isVariableDeclaration(declaration)
        )
          throw new Error("Unexpected return verifier import");
        if (!ts.isObjectBindingPattern(declaration.name))
          throw new Error("Expected a named import");
        expect(
          declaration.name.elements.map((element) => element.getText(source)),
        ).toEqual([returnSites.get(owner)]);
        returnSites.delete(owner);
        expect(packaged).not.toContain(join(dirname(file), target.text));
        return release("public-address-return-store.mjs");
      }
      // Updater adapters also run from the independently installed host tools.
      if (
        /^\/(?:opt\/latex-renderer\/updater\/bootstrap-v1\/|usr\/local\/libexec\/latex-renderer-updater-)[\w-]+\.mjs$/.test(
          target.text,
        )
      )
        return;
      return local(target.text);
    }
    const expression = target.getText(source);
    const downloaded =
      /^pathToFileURL\(script\("([\w-]+\.mjs)"\)\)\.href$/.exec(expression);
    if (downloaded?.[1]) return release(downloaded[1]);
    const recovery =
      /^pathToFileURL\(join\(root, "deploy\/scripts\/([\w-]+\.mjs)"\)\)$/.exec(
        expression,
      );
    if (recovery?.[1]) return release(recovery[1]);
    // Only the release loader and verified Updater locations may compute paths.
    if (
      owner === "installedModule" &&
      expression === "pathToFileURL(path).href"
    )
      return;
    if (owner === "readHostToolBundle" && expression === "pathToFileURL(path)")
      return;
    if (owner === "startSlot" && expression === "pathToFileURL(entry)") return;
    if (owner === "bootstrap" && expression === "path") return;
    expect(expression, file).toMatch(
      /^(?:pathToFileURL\(join\((?:bootstrapRoot|libexec|app), "[\w/-]+\.mjs"\)\)|join\(root, "bootstrap-v1\/[\w-]+\.mjs"\))$/,
    );
  }
  function visit(node: ts.Node) {
    // A child process can receive its import URL as a command argument.
    if (
      ts.isNewExpression(node) &&
      node.arguments?.[1]?.getText(source) === "import.meta.url"
    ) {
      const name = node.arguments[0];
      if (name && ts.isStringLiteralLike(name) && name.text.endsWith(".mjs"))
        local(name.text);
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier
    ) {
      if (!ts.isStringLiteralLike(node.moduleSpecifier))
        throw new Error(node.getText(source));
      local(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const [first, second] = node.arguments;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first)
        lazy(first);
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "installedModule"
      ) {
        if (!second || !ts.isStringLiteralLike(second))
          throw new Error(node.getText(source));
        release(second.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(returnSites.size, file).toBe(0);
  return dependencies;
}

it.skipIf(process.platform !== "linux")(
  "reads legacy installation journals and refuses a verified return intent without the release verifier",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "apt-reader-"));
    try {
      const server = await packagedServer(root);
      const directory = join(root, "installation-transaction");
      await mkdir(directory, { mode: 0o700 });
      const path = join(directory, "journal.json");
      for (const [kind, bytes] of [
        ["legacy", JSON.stringify(installation(), null, 2) + "\n"],
        ["intent", JSON.stringify(await pendingReturn())],
      ] as const) {
        await writeFile(path, bytes, { mode: 0o600 });
        const original = await lstat(path, { bigint: true });
        const result = spawnSync(
          process.execPath,
          [
            resolve("tests/fixtures/apt-installation-reader.mjs"),
            directory,
            kind,
          ],
          {
            cwd: server,
            env: {},
            encoding: "utf8",
            timeout: 10_000,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        expect(result.status, kind).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const current = await lstat(path, { bigint: true });
        expect([current.ino, current.ctimeNs]).toEqual([
          original.ino,
          original.ctimeNs,
        ]);
        expect(readFileSync(path, "utf8") === bytes).toBe(true);
        expect(await readdir(directory)).toEqual(["journal.json"]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("ships every server import or loads it from a verified release", async () => {
  const root = await mkdtemp(join(tmpdir(), "apt-server-"));
  try {
    await stageServer(root, "1.0.0");
    const paths = await readdir(root, { recursive: true });
    const packaged = new Set(paths.map((path) => join(root, path)));
    expect(paths.filter((path) => /\.[cm]?ts$/.test(path))).toEqual([]);
    const entries = new Set<string>();
    for (const file of ["deploy/apt/launcher.sh", ...packaged]) {
      if (!file.endsWith(".sh")) continue;
      const launcher = readFileSync(file, "utf8");
      for (const match of launcher.matchAll(
        /\$(?:root\/server\/deploy\/scripts|scripts)\/([\w-]+\.mjs)"/g,
      )) {
        if (match[1]) entries.add(join(root, "deploy/scripts", match[1]));
      }
    }
    expect(entries.size).toBeGreaterThan(0);
    for (const entry of entries) expect(packaged).toContain(entry);
    // Check every staged module, including re-exports and lazy dependencies'
    // own imports. A source checkout cannot satisfy a missing package edge.
    const graph = new Map<string, Set<string>>();
    const processImports = new Set<string>();
    for (const file of packaged)
      if (file.endsWith(".mjs"))
        graph.set(file, checkImports(root, file, packaged, processImports));

    function reachable(...entries: string[]) {
      const files = new Set(entries);
      for (const file of files) {
        const dependencies = graph.get(file);
        if (!dependencies) throw new Error("Missing packaged module " + file);
        for (const dependency of dependencies) files.add(dependency);
      }
      return files;
    }

    // Ordinary recovery shares the serving verifier. Even a transitive
    // import of the candidate launcher would bring in process execution.
    const serving = reachable(
      join(root, "deploy/scripts/ingress-serving-routes.mjs"),
    );
    expect(serving).toContain(
      join(root, "deploy/scripts/ingress-socket-evidence.mjs"),
    );
    for (const file of serving)
      expect(processImports.has(file), file).toBe(false);

    // The Python guard imports these two roots directly. Include all lazy
    // provider branches, even when ordinary CLI smoke checks never reach them.
    const closure = reachable(
      join(root, "deploy/scripts/ingress-preload.mjs"),
      join(root, "deploy/scripts/ingress-runtime-host.mjs"),
    );
    expect(closure).toEqual(
      new Set(ingressModules.map((file) => join(root, file))),
    );
    const status = reachable(
      join(root, "deploy/scripts/ingress-status-entry.mjs"),
    );
    const additions = new Set(statusModules.map((file) => join(root, file)));
    expect(new Set([...status].filter((file) => !closure.has(file)))).toEqual(
      additions,
    );
    expect([...status].filter((file) => processImports.has(file))).toEqual([
      join(root, "deploy/scripts/ingress-status-host.mjs"),
    ]);
    for (const [file, imports] of graph) {
      if (closure.has(file) || additions.has(file)) continue;
      for (const path of imports)
        expect(
          path.startsWith(join(root, "deploy/scripts/ingress-")),
          file,
        ).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
