import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type { PsiLimit } from "../../packages/server-setup-core/src/psi-limit.mjs";
import type { readHostResources, ResourceFinding } from "./host-resources.mjs";

export function setupResourceFindings(
  review: ServerSetupReview,
  overrides?: Readonly<Record<string, PsiLimit | null>>,
  read?: typeof readHostResources,
): ResourceFinding[];
