import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (unit: string) =>
  readFileSync(new URL(`../deploy/systemd/${unit}`, import.meta.url), "utf8");

// Provisional values for #614 until production measurement. Node sizes its
// V8 heap from the lower of MemoryHigh and MemoryMax, so the soft limit also
// bounds the heap at roughly half of it.
const limited = {
  "latex-renderer-api.service": ["1G", "1536M"],
  "latex-renderer-admin-api.service": ["1G", "1536M"],
  "latex-renderer-internal-api.service": ["1G", "1536M"],
  "latex-renderer-remote-mcp.service": ["1G", "1536M"],
  "latex-renderer-public-mcp-gateway.service": ["1536M", "2G"],
  "latex-renderer-web.service": ["768M", "1G"],
  "latex-renderer-standalone-gateway.service": ["768M", "1G"],
  "latex-renderer-public-mcp-agent.service": ["768M", "1G"],
} as const;

const units = Object.keys(limited) as Array<keyof typeof limited>;

function bytes(value: string) {
  const match = /^([1-9][0-9]*)([KMG]?)$/.exec(value);
  if (!match) throw new Error(`Unsupported size ${value}`);
  const scale = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 } as const;
  return Number(match[1]) * scale[match[2] as keyof typeof scale];
}

function serviceSettings(text: string) {
  const section = /^\[Service\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  if (!section) throw new Error("Missing [Service] section");
  const settings = new Map<string, string[]>();
  for (const line of (section[1] ?? "").split("\n")) {
    const [, key, value] = /^([A-Za-z]+)=(.*)$/.exec(line) ?? [];
    if (key === undefined || value === undefined) continue;
    settings.set(key, [...(settings.get(key) ?? []), value]);
  }
  return settings;
}

describe("long-running service resource limits", () => {
  it.each(units)("bounds memory and tasks for %s", (unit) => {
    const settings = serviceSettings(read(unit));
    const [high, max] = limited[unit];
    expect(settings.get("MemoryHigh")).toEqual([high]);
    expect(settings.get("MemoryMax")).toEqual([max]);
    expect(settings.get("TasksMax")).toEqual(["256"]);
    // Reaching MemoryMax ends in an OOM kill and restart, not swap thrashing.
    expect(settings.get("MemorySwapMax")).toEqual(["0"]);
    // Only the affected service stops on OOM; Restart brings it back.
    expect(settings.get("OOMPolicy")).toEqual(["stop"]);
    expect(settings.get("Restart")).toEqual(["on-failure"]);
  });

  it.each(units)(
    "keeps a soft limit below a generous hard limit for %s",
    (unit) => {
      const settings = serviceSettings(read(unit));
      const high = bytes(settings.get("MemoryHigh")?.[0] ?? ""),
        max = bytes(settings.get("MemoryMax")?.[0] ?? "");
      expect(high).toBeLessThan(max);
      // Lower values would shrink the Node heap below the request and
      // artifact sizes these services handle.
      expect(high).toBeGreaterThanOrEqual(768 * 1024 ** 2);
      expect(max - high).toBeGreaterThanOrEqual(256 * 1024 ** 2);
      // CPU is left to the scheduler: a quota would throttle request latency.
      expect(settings.has("CPUQuota")).toBe(false);
    },
  );

  it("leaves the LAN HTTPS bridge on its existing tighter limits", () => {
    const settings = serviceSettings(read("latex-renderer-lan-https.service"));
    expect(settings.get("MemoryHigh")).toEqual(["48M"]);
    expect(settings.get("MemoryMax")).toEqual(["64M"]);
  });

  it("documents the drop-in override in each limited unit", () => {
    for (const unit of units) {
      const text = read(unit);
      expect(text).toContain(
        "run `systemctl edit` on the unit name that is actually running",
      );
      // The release also installs the Web unit under its legacy name.
      expect(text).not.toMatch(/systemctl edit latex-renderer-/);
    }
    expect(read("latex-renderer-web.service")).toContain(
      "latex-renderer-admin-web.service",
    );
  });
});
