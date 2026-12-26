import type { RendererDatabase, WorkerJobRow } from "@latex-renderer/database";

export function resolveRenderDate(
  database: RendererDatabase,
  job: Pick<WorkerJobRow, "id"> & Partial<Pick<WorkerJobRow, "engine">>,
) {
  if (job.engine !== "lualatex") return undefined;
  const profile = database.jobs.reproducibility(job.id);
  if (profile === undefined) return undefined;
  return {
    datePolicyVersion: profile.policyVersion,
    appliedReproducibility: {
      mode: profile.mode,
      epochSeconds:
        profile.mode === "latest" && profile.policyVersion === 2
          ? Math.floor(Date.now() / 1000)
          : profile.epochSeconds,
    },
  };
}
