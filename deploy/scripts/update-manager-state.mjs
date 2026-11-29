export class UpdateManagerWriteError extends Error {
  constructor(cause, published) {
    super(
      published
        ? "Update Manager could not confirm durable storage. Restart the Update Manager and verify its state before retrying"
        : "Update Manager could not commit the change",
      { cause },
    );
    this.status = 503;
    this.code = published
      ? "UPDATE_STATE_RECOVERY_REQUIRED"
      : "UPDATE_STATE_WRITE_FAILED";
    this.published = published;
  }
}

export function createUpdateManagerState(initial, write, now = () => new Date()) {
  let current = initial;
  let pending = Promise.resolve();
  let recoveryError = null;

  return {
    get current() {
      return current;
    },
    get recoveryError() {
      return recoveryError;
    },
    update(change) {
      const commit = pending.then(async () => {
        if (recoveryError) throw recoveryError;
        const patch =
          typeof change === "function" ? await change(current) : change;
        const next = { ...current, ...patch, updatedAt: now().toISOString() };
        try {
          await write(next);
        } catch (error) {
          if (error instanceof UpdateManagerWriteError && error.published) {
            // The rename is visible on disk, but its durability is uncertain.
            current = next;
            recoveryError = error;
          }
          throw error;
        }
        current = next;
        return next;
      });
      pending = commit.then(() => {}, () => {});
      return commit;
    },
  };
}
