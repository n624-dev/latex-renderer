export function brokenUpdaterSource(markerPath, nonce) {
  // systemd restarts this fixture until recovery stops it, possibly in the
  // middle of a write. Rename a complete file so the evidence is never partial.
  return `import { renameSync, writeFileSync } from 'node:fs';
const partial = ${JSON.stringify(`${markerPath}.partial`)};
writeFileSync(partial, JSON.stringify({nonce:${JSON.stringify(nonce)}, cwd:process.cwd()}), {mode:0o600});
renameSync(partial, ${JSON.stringify(markerPath)});
throw new Error('intentional E2E startup failure');
`;
}

export function assertStartupRecovery({
  failure,
  marker,
  nonce,
  brokenRoot,
  state,
  before,
}) {
  if (
    failure?.status !== 1 ||
    !String(failure.stderr).includes("New Updater did not become healthy") ||
    marker?.nonce !== nonce ||
    marker.cwd !== brokenRoot ||
    state.current !== before.current ||
    state.previous !== before.previous ||
    state.candidate !== null ||
    state.pending !== null
  )
    throw new Error(
      `Missing evidence of broken Updater startup and complete recovery: ${JSON.stringify(
        {
          status: failure?.status ?? null,
          stderr: String(failure?.stderr ?? "").slice(-4000),
          started: marker?.nonce === nonce && marker?.cwd === brokenRoot,
          state,
          before,
        },
      )}`,
    );
}

export function schemaRollbackRefused(error) {
  return (
    error?.status === 75 &&
    String(error.stderr).includes(
      "Application rollback preparation failed: Application schema does not permit rollback. Recover from the verified pre-upgrade database and storage point (docs/update-recovery.md).",
    )
  );
}
