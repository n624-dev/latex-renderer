import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  authenticationFailureDiagnostic,
  createAuthenticationChangeHost,
} from "../deploy/scripts/configure-authentication.mjs";

const { execFileSync, delay } = vi.hoisted(() => ({
  execFileSync: vi.fn<(file: string, args: string[]) => string>(),
  delay: vi.fn<(ms: number) => Promise<void>>(),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync,
}));
vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof import("node:timers/promises")>()),
  setTimeout: delay,
}));

describe("socket-triggered Owner consumer startup", () => {
  it.each([
    ["loaded", "inactive", "dead", "0", true],
    ["loaded", "failed", "failed", "0", true],
    ["loaded", "failed", "failed", "42", false],
    ["loaded", "inactive", "dead", "", false],
    ["loaded", "inactive", "running", "0", false],
    ["loaded", "active", "running", "42", false],
    ["masked", "inactive", "dead", "0", false],
  ] as const)(
    "checks service state and PID before treating %s/%s/%s PID %s as stopped",
    async (load, active, sub, pid, stopped) => {
      const unit = "latex-renderer-remote-mcp.service";
      execFileSync.mockImplementation((file, args) => {
        if (file === "/usr/bin/getent") return "latex-renderer:x:123:\n";
        expect(file).toBe("/usr/bin/systemctl");
        expect(args[0]).toBe("show");
        expect(args.at(-1)).toBe(unit);
        return `LoadState=${load}\nActiveState=${active}\nSubState=${sub}\nMainPID=${pid}\n`;
      });
      const { host } = createAuthenticationChangeHost(false);
      await expect(host.ownerUnitStatus?.(unit)).resolves.toMatchObject({
        stopped,
      });
    },
  );

  it.each([10_000, 31_000])(
    "allows the service startup budget for readiness at %d ms",
    async (readyAt) => {
      let elapsed = 0;
      const now = vi
        .spyOn(globalThis.performance, "now")
        .mockImplementation(() => elapsed);
      delay.mockImplementation((ms) => {
        elapsed += ms;
        return Promise.resolve();
      });
      execFileSync.mockImplementation((file, args) => {
        if (file === "/usr/bin/getent") return "latex-renderer:x:123:\n";
        expect(file).toBe("/usr/bin/systemctl");
        expect(args[0]).toBe("show");
        expect(args.at(-1)).toBe("latex-renderer-admin-api.service");
        return `LoadState=loaded\nUnitFileState=disabled\nActiveState=${elapsed >= readyAt ? "active" : "activating"}\n`;
      });
      try {
        const { host } = createAuthenticationChangeHost(false);
        const status = host.ownerUnitStatus?.(
          "latex-renderer-admin-api.service",
        );
        if (readyAt === 10_000) {
          await expect(status).resolves.toMatchObject({
            active: true,
            failed: false,
          });
          expect(elapsed).toBe(readyAt);
        } else {
          await expect(status).rejects.toThrow(
            "Owner consumer state is indeterminate",
          );
          expect(elapsed).toBe(30_000);
        }
      } finally {
        now.mockRestore();
      }
    },
  );
});

describe("bounded private authentication operation diagnostics", () => {
  it.each([
    "arguments",
    "mutation-lock",
    "review-path",
    "review-read",
    "recovery-order",
    "auth-secrets",
    "owner-readiness",
    "service-active",
    "readiness",
    "apply",
  ])(
    "reports only the trusted %s phase with the original failure prefix",
    (phase) => {
      const message = authenticationFailureDiagnostic(phase);
      expect(message).toMatch(
        /^Authentication operation failed; configuration was not certified\./,
      );
      expect(message).toContain(`[phase=${phase}]`);
      expect(message.length).toBeLessThan(256);
      expect(message.split("\n")).toHaveLength(2);
    },
  );
  it.each([
    null,
    undefined,
    1,
    {},
    new Error("private-marker"),
    "private-marker",
    "readiness\nprivate-marker",
    "x".repeat(100000),
  ])(
    "does not serialize an invalid or credential-bearing phase (%#)",
    (phase) => {
      const message = authenticationFailureDiagnostic(phase);
      expect(message).toContain("[phase=unknown]");
      expect(message).not.toContain("private-marker");
      expect(message.length).toBeLessThan(256);
    },
  );
  it.skipIf(process.geteuid?.() === 0)(
    "preserves the non-root refusal with no secret argument echo",
    () => {
      const command = spawnSync(
        process.execPath,
        [
          "deploy/scripts/configure-authentication.mjs",
          "--setup-apply",
          "/private-marker",
        ],
        { encoding: "utf8", timeout: 10000 },
      );
      expect(command.status).toBe(1);
      expect(command.stderr).toContain("[phase=arguments]");
      expect(command.stderr).not.toContain("private-marker");
      expect(command.stdout).toBe("");
    },
  );
});
