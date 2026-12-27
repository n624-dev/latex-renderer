import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { stageServer } from "../deploy/apt/build-package.mjs";

function checkImports(file: string, packaged: Set<string>) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  function local(name: string) {
    if (isBuiltin(name)) return;
    expect(name, file).toMatch(/^\.\.?\//);
    expect(packaged, file + " imports " + name).toContain(
      join(dirname(file), name),
    );
  }
  function release(name: string) {
    expect(name, file).toMatch(/^[\w-]+\.mjs$/);
    expect(
      existsSync(join("deploy/scripts", name)),
      file + " loads " + name,
    ).toBe(true);
  }
  function lazy(target: ts.Expression) {
    if (ts.isStringLiteralLike(target)) {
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
    const owner = ts.findAncestor(target, ts.isFunctionDeclaration)?.name?.text;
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
}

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
    for (const file of packaged) {
      if (file.endsWith(".mjs")) checkImports(file, packaged);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
