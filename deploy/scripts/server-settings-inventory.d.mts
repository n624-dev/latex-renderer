import type {
  ServerSetupReview,
  SetupHostSettings,
} from "../../packages/server-setup-core/src/index.mjs";

type Inventory = NonNullable<SetupHostSettings["inventory"]>;

export const imageUpdateStateMaxBytes: number;
export function supplementalInventory(
  files?: Record<string, Record<string, string> | null>,
  options?: {
    initial?: boolean;
    imageUpdateState?:
      { current?: unknown; desired: Record<string, unknown> } | null | false;
  },
): Inventory;
export function readSettingsInventory(
  contents: string | null,
  gid: number,
  options?: { initial?: boolean },
): Promise<Inventory>;
export function setupEnvironmentInventory(
  review: ServerSetupReview,
  settings?: SetupHostSettings,
  options?: { initial?: boolean },
): NonNullable<SetupHostSettings["inventory"]>;
export function inventoryLine(
  row: NonNullable<SetupHostSettings["inventory"]>[number],
  translate?: (key: string) => string,
): string;
