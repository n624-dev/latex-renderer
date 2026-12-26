import { readFileSync } from "node:fs";
import { argv, stdout } from "node:process";
import { relative } from "node:path";
import ts from "typescript";

// This is a review inventory, not an interpreter. Computed names, shadowing,
// higher-order callbacks and generated shell commands require runtime checks.
function inventory(path) {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const bindings = new Map([["process", "process"]]);
  const launches = new Set([
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "spawn",
    "spawnSync",
    "fork",
  ]);
  const sites = [];
  const source = (name) => name?.replace(/^node:/, "");
  function member(base, key) {
    if (base instanceof Map) return base.get(key);
    if (base === "child_process" && launches.has(key)) return key;
    if (base === "process" && key === "execve") return key;
    if (key === "default") return base;
  }
  function property(expr) {
    return (
      ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)
    );
  }
  function local(expr) {
    if (ts.isIdentifier(expr)) return expr.text;
    if (property(expr))
      return (
        local(expr.expression) +
        "." +
        (expr.name ?? expr.argumentExpression).text
      );
    return expr.getText();
  }
  function binding(expr) {
    if (!expr) return;
    if (ts.isIdentifier(expr)) return bindings.get(expr.text);
    if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr))
      return binding(expr.expression);
    if (
      ts.isCallExpression(expr) &&
      ["require", "import"].includes(expr.expression.getText())
    )
      return source(expr.arguments[0]?.text);
    if (property(expr))
      return (
        bindings.get(local(expr)) ??
        member(
          binding(expr.expression),
          (expr.name ?? expr.argumentExpression).text,
        )
      );
    if (ts.isArrayLiteralExpression(expr))
      return new Map(expr.elements.map((item, i) => [i, binding(item)]));
    if (ts.isObjectLiteralExpression(expr)) {
      const fields = new Map();
      for (const item of expr.properties) {
        if (
          !ts.isPropertyAssignment(item) &&
          !ts.isShorthandPropertyAssignment(item)
        )
          continue;
        const value = binding(item.initializer ?? item.name);
        if (value) fields.set(item.name.text, value);
      }
      return fields;
    }
  }
  function bind(name, value) {
    if (!value) return;
    if (ts.isParenthesizedExpression(name)) return bind(name.expression, value);
    if (ts.isIdentifier(name) || property(name))
      bindings.set(local(name), value);
    if (property(name)) {
      const object = binding(name.expression);
      if (object instanceof Map)
        object.set((name.name ?? name.argumentExpression).text, value);
    }
    if (ts.isArrayLiteralExpression(name))
      name.elements.forEach((item, i) => bind(item, member(value, i)));
    // Assignment patterns use object literals in the TypeScript AST.
    if (ts.isObjectLiteralExpression(name)) {
      for (const item of name.properties) {
        if (
          !ts.isPropertyAssignment(item) &&
          !ts.isShorthandPropertyAssignment(item)
        )
          continue;
        bind(item.initializer ?? item.name, member(value, item.name.text));
      }
    }
    if (ts.isObjectBindingPattern(name)) {
      for (const item of name.elements)
        bind(
          item.name,
          item.initializer
            ? binding(item.initializer)
            : member(value, (item.propertyName ?? item.name).text),
        );
    }
  }
  function walk(node, visit) {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  }
  function recordBindings(node) {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const base = source(node.moduleSpecifier.text);
      const { name, namedBindings } = node.importClause;
      if (name) bind(name, base);
      if (namedBindings && ts.isNamespaceImport(namedBindings))
        bind(namedBindings.name, base);
      else
        for (const item of namedBindings?.elements ?? [])
          bind(item.name, member(base, (item.propertyName ?? item.name).text));
    }
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node)
    )
      bind(node.name, binding(node.initializer));
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      bind(node.left, binding(node.right));
  }
  // Seed forward references, then replay assignments in source order so a
  // later assignment cannot hide the API used at an earlier call site.
  walk(file, recordBindings);
  const printer = ts.createPrinter({ removeComments: true });
  walk(file, (node) => {
    recordBindings(node);
    if (!ts.isCallExpression(node)) return;
    const name = node.expression.getText();
    const wrapper =
      (path.endsWith("/updater-slot-entry.mjs") && name === "execute") ||
      (/\/(?:update-manager(?:-helper)?|updater-activation|release-assembly|release-build-worker|release-mcpb-signing|restore-test)\.mjs$/.test(
        path,
      ) &&
        /^(?:runCapture|runLogged|runBuild|runCommand|execute|run|openssl)$/.test(
          name,
        ));
    const api = wrapper ? name : binding(node.expression);
    if (!wrapper && !launches.has(api) && api !== "execve") return;
    const count =
      api === "runLogged" && path.endsWith("/update-manager.mjs") ? 3 : 2;
    const shape = node.arguments
      .slice(0, ["exec", "execSync"].includes(api) ? 1 : count)
      .map((arg) =>
        printer
          .printNode(ts.EmitHint.Expression, arg, file)
          .replace(/\s*\n\s*/g, " "),
      );
    sites.push([api, ...shape]);
  });
  // Retain modules that pass their bindings to another function as well.
  for (const [local, api] of bindings) {
    if (
      (launches.has(api) || api === "execve") &&
      !sites.some(([name]) => name === api)
    )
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
