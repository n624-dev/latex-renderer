export const projectModes: readonly [
  "timed",
  "final",
  "individual",
  "latest",
  "all",
];
export const projectModeLabels: {
  readonly timed: "timedOutputs";
  readonly final: "finalOnly";
  readonly latest: "latestSuccess";
  readonly all: "allSuccesses";
  readonly individual: "individualOutputs";
};
export type RetentionOptionMessage =
  | (typeof projectModeLabels)[keyof typeof projectModeLabels]
  | "storageYes"
  | "storageNo";
type Translate = (key: RetentionOptionMessage) => string;
export function retentionOptions(name: string): readonly string[] | undefined;
export function retentionCode(name: string, word: string): number | undefined;
export function retentionWord(
  name: string,
  value: unknown,
  translate?: Translate,
): string | undefined;
export function readableRetentionRow(
  row: object,
  translate?: Translate,
  name?: string,
): Record<string, unknown>;
export function retentionAudit(
  entry: unknown,
  translate?: Translate,
):
  | {
      transitions: { name: string; before?: string; after: string }[];
      data: Record<string, unknown>;
    }
  | undefined;
