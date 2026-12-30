import type {
  RendererDatabase,
  reconcileFontUpdate,
} from "@latex-renderer/database";

export function reconcileFontUpdateOnStartup(
  db: RendererDatabase,
  storageRoot: string,
): ReturnType<typeof reconcileFontUpdate>;
