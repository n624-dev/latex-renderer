import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, onTestFinished } from "vitest";
import { refreshTimerGuard } from "../deploy/scripts/http-services.mjs";
import { retryCiMutation } from "../deploy/ci/retry-ci-mutation.mjs";
import { verifyRefreshCutover } from "../deploy/ci/host-maintenance.mjs";

it.each(["normal", "missed pause", "missed restore"])(
  "checks live refresh timers at compact cutover (%s)",
  async (fault) => {
    const root = mkdtempSync(join(tmpdir(), "refresh-cutover-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const timers = [
      "latex-renderer-image-refresh.timer",
      "latex-renderer-update-refresh.timer",
    ] as const;
    const active = new Set<string>();
    const dropIn = (unit: string) => join(root, unit + ".d/90-ci-cutover.conf");
    const run = (action: string, ...args: string[]) => {
      const unit = args.find((arg) => arg.startsWith("latex-renderer-")) ?? "";
      if (action === "show") {
        const state = active.has(unit) ? "active" : "inactive";
        return args.includes("--value")
          ? state
          : "LoadState=loaded\nActiveState=" + state;
      }
      if (action === "start") {
        for (const timer of args) {
          // A calendar tick would otherwise let a refresh job take the lock.
          expect(readFileSync(dropIn(timer), "utf8")).toContain(
            "OnCalendar=\nOnActiveSec=1d\nPersistent=false",
          );
          active.add(timer);
        }
      }
      if (action === "stop") for (const name of args) active.delete(name);
      return "";
    };
    const reconcileHttpServices = ({ run: control }: { run: typeof run }) => {
      expect(active).toEqual(new Set(timers));
      const guard = refreshTimerGuard(control, root);
      guard.pause();
      if (fault === "missed pause") active.add(timers[0]);
      control("stop", "latex-renderer-internal-api.socket");
      guard.resume();
      if (fault === "missed restore") active.delete(timers[1]);
    };
    const lifecycle = readFileSync(
      "deploy/ci/compact-job-lifecycle.py",
      "utf8",
    );
    const script = lifecycle.match(
      /const checkBoundary =[^]*?(?=""", "mode-transition-fixture")/,
    )?.[0];
    if (!script) throw new Error("Missing mode transition fixture");
    const check = runInNewContext(`(async () => { ${script} })()`, {
      assert,
      process: { argv: ["node", "fixture", "module", "true"] },
      console: { log: () => {} },
      execFileSync: (_cmd: string, [action, ...args]: [string, ...string[]]) =>
        run(action, ...args),
      reconcileHttpServices,
      retryCiMutation,
      verifyRefreshCutover: (
        ctl: typeof run,
        reconcile: (control: typeof run) => void,
      ) => verifyRefreshCutover(ctl, reconcile, root),
    }) as Promise<void>;
    if (fault === "normal") await check;
    else
      await expect(check).rejects.toThrow(
        fault === "missed pause"
          ? /image-refresh.timer/
          : /update-refresh.timer/,
      );
    expect(active.size).toBe(0);
    for (const timer of timers) expect(existsSync(dropIn(timer))).toBe(false);
  },
);

it("allows classic, compact and restoration reconciliations before the lifecycle wrapper expires", () => {
  const lifecycle = readFileSync("deploy/ci/compact-job-lifecycle.py", "utf8");
  expect(lifecycle).toContain("reconcile(check_boundary=True)");
  const limit = Number(
    lifecycle.match(
      /subprocess.run\(args, check=True, [^\n]+timeout=(\d+) \* 60/,
    )?.[1],
  );
  expect(limit).toBeGreaterThan(15);
  const driver = readFileSync("deploy/ci/compact-application-idle.mjs", "utf8");
  const wrapper = Number(
    driver.match(/"--mode-transition",?\s*\],[^]*?(\d+) \* 60_000/)?.[1],
  );
  expect(wrapper).toBeGreaterThan(3 * limit + 10);
});
