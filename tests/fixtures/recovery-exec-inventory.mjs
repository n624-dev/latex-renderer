import { readFileSync } from "node:fs";
import { argv, stdout } from "node:process";
import { relative } from "node:path";
import ts from "typescript";

// This is a review inventory, not an interpreter. Computed names, shadowing,
// higher-order callbacks and generated shell commands require runtime checks.
function inventory(path) {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const bindings = new Map([["process", "process"]]);
  const launches = new Set(["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"]);
  const sites = [];
  const source = (name) => name?.replace(/^node:/, "");
  function member(base, key) {
    if (base === "child_process" && launches.has(key)) return key;
    if (base === "process" && key === "execve") return key;
    if (key === "default") return base;
  }
  function binding(expr) {
    if (!expr) return;
    if (ts.isIdentifier(expr)) return bindings.get(expr.text);
    if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr)) return binding(expr.expression);
    if (ts.isCallExpression(expr) && ["require", "import"].includes(expr.expression.getText()))
      return source(expr.arguments[0]?.text);
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr))
      return member(binding(expr.expression), (expr.name ?? expr.argumentExpression).text);
  }
  function bind(name, value) {
    if (!value) return;
    if (ts.isIdentifier(name)) bindings.set(name.text, value);
    if (ts.isObjectBindingPattern(name)) {
      for (const item of name.elements)
        bind(item.name, item.initializer ? binding(item.initializer) : member(value, (item.propertyName ?? item.name).text));
    }
  }
  function walk(node, visit) {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  }
  walk(file, (node) => {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const base = source(node.moduleSpecifier.text);
      const { name, namedBindings } = node.importClause;
      if (name) bind(name, base);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) bind(namedBindings.name, base);
      else for (const item of namedBindings?.elements ?? [])
        bind(item.name, member(base, (item.propertyName ?? item.name).text));
    }
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node))
      bind(node.name, binding(node.initializer));
  });
  const printer = ts.createPrinter({ removeComments: true });
  walk(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const api = binding(node.expression);
    if (!launches.has(api) && api !== "execve") return;
    const shape = node.arguments.slice(0, ["exec", "execSync"].includes(api) ? 1 : 2)
      .map((arg) => printer.printNode(ts.EmitHint.Expression, arg, file).replace(/\s*\n\s*/g, " "));
    sites.push([api, ...shape]);
  });
  // Retain modules that pass their bindings to another function as well.
  for (const [local, api] of bindings) {
    if ((launches.has(api) || api === "execve") && !sites.some(([name]) => name === api))
      sites.push([api, "reference", local]);
  }
  return sites;
}

const result = {};
for (const path of argv.slice(2)) {
  const sites = inventory(path);
  if (sites.length) result[relative(".", path)] = sites;
}
stdout.write(JSON.stringify(result));
