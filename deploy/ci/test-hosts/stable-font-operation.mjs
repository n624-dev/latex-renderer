// Evaluated with stable-fonts.mjs in the installed application account.
// This fixture starts an unmanaged update. Startup recovery cannot release it.
export async function runFixtureUpdate(
  database,
  updates,
  target,
  revision,
  request,
  run,
) {
  try {
    updates.start(target, revision, request);
  } catch {
    throw new Error("stable-font fixture-start-failed");
  }
  try {
    return await run();
  } catch {
    // Staging may already have failed, or activation may have committed
    // before the Worker released its lease. Never undo either result.
    try {
      database.cleanupTransaction(() => {
        if (
          database.raw
            .prepare(
              "SELECT 1 FROM font_update_operations WHERE id=? AND target_id=? AND revision=? AND directory_id IS NULL AND status='running'",
            )
            .get(request.id, target, revision + 1)
        ) {
          updates.fail(request.id, "validation");
        }
      });
    } catch {
      throw new Error("stable-font fixture-cleanup-failed");
    }
    throw new Error("stable-font fixture-activation-failed");
  }
}
