import type { PersonalFontToolResult } from "@latex-renderer/contracts/personal-font-tool";
import type { RendererDatabase } from "@latex-renderer/database";
import type { ResourceLimits } from "@latex-renderer/shared";
import { personalFontOperations } from "./personal-font-operations.js";

export interface PersonalFontToolDependencies {
  database: RendererDatabase;
  storageRoot: string;
  maxUserStorageBytes: number;
  minFreeStorageBytes?: number | undefined;
  fontInspection?: { workerUid: number } | undefined;
  maxUploadBytes?: number | undefined;
  sourceLimits?: Readonly<ResourceLimits> | undefined;
  rendererVersion?: string | undefined;
  environmentRoot?: string | undefined;
}
export type PersonalFontIdentity = {
  userId: string;
  securityVersion: number;
  connectionId: string;
  scopes: readonly string[];
} & ({ kind: "render"; serviceAccountId: string } | { kind: "mcp" });
export interface PersonalFontToolContext {
  // Re-read the authenticated credential, grant, connection and owner on each
  // call, including inside the activation transaction. No async or writes.
  authorize(): PersonalFontIdentity | undefined;
  signal: AbortSignal;
}
export interface PersonalFontTool {
  handle(
    input: unknown,
    context: PersonalFontToolContext,
  ): Promise<PersonalFontToolResult>;
  disconnect(connectionId: string): void;
  dispose(): void;
}
// One instance per server. Keep connectionId stable across calls and unique
// per authenticated connection. Never forward identity fields from arguments.
export function createPersonalFontTool(
  deps: PersonalFontToolDependencies,
): PersonalFontTool {
  return personalFontOperations(deps);
}
