import { reconcileFontUpdate } from "../../packages/database/dist/index.js";

export async function reconcileFontUpdateOnStartup(db, storageRoot) {
  try {
    // The partial index also covers frequent idle wakeups. Only the reconciler
    // can decide ownership after taking the directory lock and re-reading SQLite.
    const pending = db.raw
      .prepare(
        "SELECT 1 FROM font_update_operations WHERE status='running' LIMIT 1",
      )
      .get();
    if (!pending) return { status: "idle" };

    // No independent review source is connected. Unknown is not a denial.
    return await reconcileFontUpdate(db, storageRoot, () => undefined);
  } catch {
    // A failed probe must leave the operation intact and allow startup.
    return { status: "blocked" };
  }
}
