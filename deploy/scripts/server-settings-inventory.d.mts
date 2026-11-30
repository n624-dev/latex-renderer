import type {
  ServerSetupReview,
  SetupHostSettings,
} from "../../packages/server-setup-core/src/index.mjs";

export function supplementalInventory(files?: Record<string, Record<string, string> | null>): NonNullable<SetupHostSettings["inventory"]>;
export function setupEnvironmentInventory(review: ServerSetupReview, settings?: SetupHostSettings): NonNullable<SetupHostSettings["inventory"]>;
export function inventoryLine(row: NonNullable<SetupHostSettings["inventory"]>[number]): string;
