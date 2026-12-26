import type { RendererOutputState } from "./renderer-output-settings.mjs";
import type { RendererOutputMode } from "../../packages/server-setup-core/src/output-mode.mjs";
export function rendererLoopMinimumBytes(
  limits: { blocks: number; inodes: number },
  current?: { size: number; blocks: number; bsize: number; files: number },
): number;
export function reviewRendererOutput(
  environment: NodeJS.ProcessEnv,
  recorded?: RendererOutputState | null,
): RendererOutputState | null;
export function prepareRendererOutput(
  environment: NodeJS.ProcessEnv,
  options?: {
    statePath?: string;
    installTools?: boolean;
    logger?: Pick<Console, "log" | "warn">;
  },
): RendererOutputState;
export function prepareRendererOutputIfChanged(
  environment: NodeJS.ProcessEnv,
): void;
export function selectRendererOutputBackend(
  mode: RendererOutputMode,
  backends: Partial<Record<RendererOutputMode, () => RendererOutputState>> & {
    monitoring: () => RendererOutputState;
  },
  unavailable: (reason: string) => void,
): RendererOutputState;
