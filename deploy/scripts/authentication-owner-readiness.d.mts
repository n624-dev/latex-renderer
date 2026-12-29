import type { DatabaseSync } from "node:sqlite";
import type { ProductionAuthenticationPlan } from "../../packages/server-setup-core/src/index.mjs";

export function authenticationOwnerBinding(
  database: DatabaseSync,
  plan: ProductionAuthenticationPlan,
  ownerIdSha256?: string,
): string;

export function authenticationOwnerReadiness(
  database: DatabaseSync,
  plan: ProductionAuthenticationPlan,
): {
  ready: boolean;
  methods: Partial<
    Record<ProductionAuthenticationPlan["bootstrapMethod"], boolean>
  >;
};
