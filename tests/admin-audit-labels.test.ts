import { rendererMcpToolPolicies } from "../packages/contracts/src/index.js";
import { auditLabels } from "../packages/shared/src/audit-messages.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { auditTypeLabel } from "../apps/admin-web/src/browser/admin/system.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";

it.each(displayLocales)(
  "uses the API key rotation message in the %s audit log",
  (locale) => {
    expect(auditLabels(locale, []).actions["api_key.rotated"]).toBe(
      adminCatalog(locale).apiKeyRotated.replace(/[.。]$/u, ""),
    );
  },
);

it("names the ZIP download separately from the outcome in each audit log", () => {
  const action = "remote_mcp.tool.read_job_archive";
  for (const locale of displayLocales) {
    const label = auditLabels(locale, []).actions[action];
    expect(label, locale).toContain("ZIP");
    expect(label, locale).not.toMatch(/read[ _]job[ _]archive/i);
    expect(auditLabels(locale, ["read_job_archive"]).actions[action]).toBe(
      label,
    );
  }
  expect(auditLabels("ja", []).actions[action]).toBe("変換記録のZIPを取得");
});

it.each(displayLocales)(
  "labels saved font preferences and their target in %s",
  (locale) => {
    const action = "font_update.preferences_saved";
    expect(auditTypeLabel("target", "font_update_target")).toBe(
      "auditFontUpdateTarget",
    );
    const saved = auditLabels(locale, []).actions[action];
    const target = adminCatalog(locale).auditFontUpdateTarget;
    expect(saved).toMatch(/\S/);
    expect(target).toMatch(/\S/);
    expect(target).not.toBe("font_update_target");
    if (locale === "ja") {
      expect(saved).toBe("フォントの更新設定を保存しました");
      expect(target).toBe("フォントの更新対象");
    }
    if (locale === "en") {
      expect(saved).toBe("Font update preferences saved");
      expect(target).toBe("Font update target");
    } else {
      expect(saved).not.toBe(auditLabels("en", []).actions[action]);
      expect(target).not.toBe(adminCatalog("en").auditFontUpdateTarget);
    }
  },
);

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
    expect.arrayContaining([
      "api_key",
      "auth-configuration",
      "font_update_target",
      "system_setting",
    ]),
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

it("names the actions and classifies the results found in production writers", () => {
  const actions = new Set<string>();
  const results = new Set<string>();
  const tools = Object.keys(rendererMcpToolPolicies);
  const strings = (s: string) => matches(s, /"([a-z][a-z_.-]+)"/g);
  for (const source of ["apps", "packages", "deploy/scripts"].flatMap(
    sources,
  )) {
    if (
      !/\.audit\(|audit_logs|auditAction:|registerReadyRender\(|setupChangeAudit|function audit\(/.test(
        source,
      )
    )
      continue;
    for (const expression of matches(
      source,
      /\b(?:action|auditAction):\s*([^,;]+)/g,
    ))
      for (const literal of strings(expression))
        if (literal.includes(".")) actions.add(literal);
    for (const action of matches(
      source,
      /\baudit(?:ConfigChange)?\(\s*(?:deps,\s*)?actor,\s*"([a-z_.]+)"/g,
    ))
      actions.add(action);
    for (const name of matches(
      source,
      /this\.audit\(\s*actor,\s*[\w.]+,\s*"(\w+)"/g,
    ))
      actions.add("project." + name);
    for (const action of matches(source, /VALUES\s*\(\?,'local',\?,'([^']+)'/g))
      actions.add(action);
    for (const block of matches(
      source,
      /\.audit\(\s*\{([\s\S]*?)\n\s*\},?\s*\)/g,
    )) {
      const value = /\bresult:\s*([^,}]+)/.exec(block)?.[1];
      if (value) for (const literal of strings(value)) results.add(literal);
    }
    if (
      source.includes("result: result.status") ||
      source.includes("auditAction:")
    )
      for (const name of matches(source, /\bstatus:\s*"(\w+)"/g))
        if (source.includes("auditAction:")) results.add(name);
    if (source.includes("setupChangeAudit"))
      for (const expression of matches(source, /result:\s*([^,\n]+)/g))
        for (const literal of strings(expression)) results.add(literal);
    if (source.includes("tex_environment.$" + "{action}"))
      for (const group of matches(
        source,
        /for \(const action of \[([^\]]+)\]/g,
      ))
        for (const name of strings(group))
          actions.add("tex_environment." + name + "_requested");
    if (source.includes("font.$" + "{action}")) {
      for (const name of matches(
        source,
        /this\.audit\([^,]+,\s*id,\s*(?:pack \? )?"(\w+)"/g,
      ))
        actions.add("font." + name);
      for (const group of matches(source, /action: ("share"[^)]+)/g))
        for (const name of strings(group)) actions.add("font." + name);
      actions.add("font.upload");
    }
  }
  for (const name of ["pause", "resume", "drain"])
    actions.add("worker." + name + (name === "drain" ? "ed" : "d"));
  for (const prefix of ["maintenance", "service_account"])
    for (const name of ["enabled", "disabled"])
      actions.add(prefix + "." + name);
  for (const name of ["create", "verify"])
    actions.add("backup." + name + "_requested");
  for (const tool of [
    ...tools,
    "read_source_resource",
    "read_render_resource",
    "read_job_archive",
  ])
    actions.add("remote_mcp.tool." + tool);
  expect([...actions]).toEqual(
    expect.arrayContaining([
      "render.completed",
      "render.lease_recovered",
      "application_update.apply_requested",
      "tex_environment.cleanup_requested",
      "project.revision_adopted",
      "font.share",
      "font_update.preferences_saved",
      "fontsource.continuity.confirmed",
    ]),
  );
  const classified = [
    "failure",
    "failed",
    "rejected",
    "timeout",
    "canceled",
    "success",
    "succeeded",
    "requested",
  ];
  expect([...results].filter((name) => !classified.includes(name))).toEqual([]);
  expect([...results]).toEqual(
    expect.arrayContaining([
      "failed",
      "failure",
      "success",
      "requested",
      "rejected",
      "timeout",
      "succeeded",
    ]),
  );
  for (const locale of displayLocales) {
    const labels = auditLabels(locale, tools);
    expect(
      [...actions].filter(
        (name) =>
          !labels.actions[name]?.trim() || labels.actions[name] === name,
      ),
      locale,
    ).toEqual([]);
  }
});
