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

export function createUpdateManagerState(
  initial,
  write,
  now = () => new Date(),
) {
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
        if (patch === null) return current;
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
      pending = commit.then(
        () => {},
        () => {},
      );
      return commit;
    },
  };
}

// Step records are display data only. No completion, recovery or locking
// decision may read them, and losing them must not change an operation.
const stepId = /^[a-z][a-z0-9-]{0,39}$/;
const stepStates = new Set([
  "planned",
  "running",
  "succeeded",
  "skipped",
  "not-run",
  "failed",
  "interrupted",
  "unconfirmed",
]);

/** Root-written steps of the privileged helper and its deployment driver. */
export const helperProgressPath = "/run/latex-renderer-update-progress";
const maxHelperProgressBytes = 16 * 1024;

export function createProgress(ids) {
  return { steps: ids.map((id) => ({ id, status: "planned" })) };
}

function closeStep(step, status, at) {
  step.status = status;
  step.finishedAt = at > (step.startedAt ?? "") ? at : step.startedAt;
}

/** Reaching a step only confirms the end of the one before it. */
export function startStep(
  progress,
  id,
  { at = new Date().toISOString(), previous = "succeeded" } = {},
) {
  if (!progress) return;
  const { steps } = progress;
  const running = steps.findIndex((step) => step.status === "running");
  if (running >= 0) closeStep(steps[running], previous, at);
  let index = steps.findIndex((step) => step.id === id);
  if (index < 0) {
    // A newer release can report a step this plan does not know.
    index = steps.findLastIndex((step) => step.status !== "planned") + 1;
    steps.splice(index, 0, { id });
  }
  steps.forEach((step, position) => {
    if (position < index && step.status === "planned") step.status = "skipped";
    // Another candidate repeats these steps from the start.
    if (position > index) steps[position] = { id: step.id, status: "planned" };
  });
  steps[index] = { id, status: "running", startedAt: at };
}

/** Close every open step once the result of the operation is known. */
export function settleProgress(
  progress,
  status,
  at = new Date().toISOString(),
) {
  for (const step of progress?.steps ?? []) {
    if (step.status === "running") closeStep(step, status, at);
    else if (step.status === "planned")
      step.status = status === "succeeded" ? "skipped" : "not-run";
  }
}

/** Accept only the known shape from disk; anything else means no progress. */
export function storedProgress(value) {
  if (!Array.isArray(value?.steps) || value.steps.length > 32) return undefined;
  const text = (entry) => typeof entry === "string" && entry.length <= 64;
  const count = (entry) => Number.isSafeInteger(entry) && entry >= 0;
  const pick = (source, keys, valid) =>
    Object.fromEntries(
      keys.filter((key) => valid(source[key])).map((key) => [key, source[key]]),
    );
  const steps = [];
  for (const step of value.steps) {
    if (!stepId.test(step?.id ?? "") || !stepStates.has(step.status))
      return undefined;
    steps.push({
      id: step.id,
      status: step.status,
      ...pick(step, ["startedAt", "finishedAt"], text),
      ...pick(step, ["receivedBytes", "totalBytes"], count),
    });
  }
  return { ...pick(value, ["fromVersion", "toVersion"], text), steps };
}

/** Add the helper's steps if the file belongs to this operation. */
export function mergeHelperProgress(progress, operationId, contents) {
  if (!progress || contents.length > maxHelperProgressBytes) return false;
  const [owner, ...lines] = contents.split("\n");
  if (owner !== operationId) return false;
  for (const line of lines) {
    const [id, time] = line.split(" ");
    if (!stepId.test(id) || Number.isNaN(Date.parse(time))) continue;
    dropUnreported(progress, id);
    startStep(progress, id, { at: new Date(time).toISOString() });
  }
  return true;
}

/** The deployment has no optional steps. A step without a record is unknown,
 * so leave it out instead of calling it skipped or done. */
export function dropUnreported(progress, before) {
  if (!progress) return;
  const end =
    before === undefined
      ? progress.steps.length
      : progress.steps.findIndex((step) => step.id === before);
  progress.steps = progress.steps.filter(
    (step, index) => index >= end || step.status !== "planned",
  );
}

/** Start the helper's record, or remove an earlier one when the caller did not
 * name an operation. Failing to write it never affects the deployment. */
export function createHelperProgress(
  operationId,
  path,
  { writeFileSync, appendFileSync, rmSync },
) {
  let recording = false;
  try {
    if (/^updop_[A-Za-z0-9_-]{1,80}$/.test(operationId ?? "")) {
      writeFileSync(path, `${operationId}\n`, { mode: 0o644 });
      recording = true;
    } else rmSync(path, { force: true });
  } catch {
    // The operation log still describes the work.
  }
  return (id) => {
    if (!recording) return;
    try {
      appendFileSync(path, `${id} ${new Date().toISOString()}\n`);
    } catch {
      recording = false;
    }
  };
}

/** Keep the current steps for a restart without an operation journal write.
 * Writes are ordered, never awaited by an operation, and allowed to fail. */
export function createProgressFile(path, { readFile, writeFile }) {
  let pending = Promise.resolve();
  return {
    save(id, progress) {
      if (!progress) return pending;
      const contents = JSON.stringify({ id, progress });
      pending = pending
        .then(() => writeFile(path, contents, { mode: 0o640 }))
        .catch(() => {});
      return pending;
    },
    async load(id) {
      try {
        const saved = JSON.parse(await readFile(path, "utf8"));
        return saved?.id === id ? storedProgress(saved.progress) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
