import assert from "node:assert/strict";
import { setupIngressUnit } from "../../scripts/server-setup-units.mjs";
import { withRestoration } from "../host-maintenance.mjs";
import { installA } from "./https-bootstrap-guest.mjs";
import { prepareServingPredecessor } from "./https-predecessor-guest.mjs";

// Called only from the sealed Apply resume. The outer driver restores
// maintenance and removes the phase root even if listener cleanup fails.
export async function servePredecessor(input) {
  let starting = false;
  const context = {
    ...input,
    startingIngress() {
      assert(!starting);
      starting = true;
    },
  };
  const { run, stage, maintenance } = context;
  await stage("https-stage");
  return withRestoration(
    async () => {
      const result = await prepareServingPredecessor(context, (a) =>
        installA(context, a),
      );
      assert(
        starting && maintenance.paused("latex-renderer-update-refresh.timer"),
      );
      // Future supervised cases must revalidate here while A still serves.
      await stage("https-cleanup");
      return result;
    },
    () => {
      // Only stop our own listener, including a partially failed start.
      if (!starting) return;
      run("/usr/bin/systemctl", ["stop", setupIngressUnit], {
        timeout: 60_000,
      });
      const state = run(
        "/usr/bin/systemctl",
        ["show", "-p", "ActiveState", "--value", setupIngressUnit],
        {
          encoding: "utf8",
          stdio: "pipe",
          timeout: 10_000,
        },
      );
      assert.equal(state.trim(), "inactive");
    },
  );
}
