import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { auditTypeLabel } from "../apps/admin-web/src/browser/admin/system.js";

/** Production sources that can write audit entries. */
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return ["node_modules", "dist", "ci", "browser"].includes(entry.name)
        ? []
        : sources(path);
    return /(?<!\.test|\.d)\.(?:ts|mjs)$/.test(entry.name)
      ? [readFileSync(path, "utf8")]
      : [];
  });
}

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1] ?? "");
}

it("labels every actor and target type written to the audit log", () => {
  const actors = new Set<string>();
  const targets = new Set<string>();
  const unresolved: string[] = [];
  for (const text of ["apps", "packages", "deploy/scripts"].flatMap(sources)) {
    for (const value of matches(text, /\btargetType:\s*([^,;\n]+)/g)) {
      const literal = /^"([^"]+)"$/.exec(value)?.[1];
      if (literal) targets.add(literal);
      else if (value !== "string") unresolved.push(value);
    }
    for (const value of matches(text, /\bactorType:\s*([^,;\n]+)/g)) {
      const literal = /"([^"]+)"$/.exec(value)?.[1];
      if (literal) actors.add(literal);
    }
    // Actors passed on as `actor.type`.
    for (const value of matches(text, /\btype: "([^"]+)",\s*id\b/g))
      actors.add(value);
    // Host scripts insert the row themselves.
    for (const [, columns = "", row = ""] of text.matchAll(
      /INSERT INTO audit_logs\s*\(([^)]+)\)\s*VALUES \(([^)]+)\)/g,
    )) {
      if (/^[\s?,]+$/.test(row)) continue;
      const values = row.split(",");
      const names = columns.split(",").map((name) => name.trim());
      actors.add(
        values[names.indexOf("actor_type")]?.trim().slice(1, -1) ?? "",
      );
      targets.add(
        values[names.indexOf("target_type")]?.trim().slice(1, -1) ?? "",
      );
    }
  }
  const declared = /export type ActorType =([^;]+);/.exec(
    readFileSync("packages/shared/src/index.ts", "utf8"),
  )?.[1];
  for (const value of matches(declared ?? "", /"([^"]+)"/g)) actors.add(value);

  // A computed target type would escape this check.
  expect(unresolved).toEqual([]);
  expect([...actors]).toEqual(
    expect.arrayContaining(["admin_key", "local", "oauth", "password", "user"]),
  );
  expect([...targets]).toEqual(
    expect.arrayContaining(["api_key", "auth-configuration", "system_setting"]),
  );
  expect([...actors].filter((type) => !auditTypeLabel("actor", type))).toEqual(
    [],
  );
  expect(
    [...targets].filter((type) => !auditTypeLabel("target", type)),
  ).toEqual([]);
});

it("leaves an unknown type to the raw value", () => {
  for (const type of ["future_type", "constructor", ""])
    expect(auditTypeLabel("target", type)).toBeUndefined();
});
