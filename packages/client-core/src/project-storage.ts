import {
  revisionCleanupPlanSchema,
  sharedSourceBytes,
} from "@latex-renderer/contracts/renderer-mcp-definitions";

interface CleanupPlanTransport {
  runAuthoringOperation(
    operation: "plan_project_revision_cleanup",
    input: { projectId: string; revisionIds: readonly string[] },
  ): Promise<unknown>;
}

/** Plan a cleanup of the selected revisions and add how many bytes of their
 * archives stay because other references keep them. */
export async function planProjectRevisionCleanup(
  client: CleanupPlanTransport,
  projectId: string,
  revisionIds: readonly string[],
) {
  const plan = revisionCleanupPlanSchema.parse(
    await client.runAuthoringOperation("plan_project_revision_cleanup", {
      projectId,
      revisionIds,
    }),
  );
  return { ...plan, sharedSourceBytes: sharedSourceBytes(plan.entries) };
}
