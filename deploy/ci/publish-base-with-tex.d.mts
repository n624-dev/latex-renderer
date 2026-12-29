import type { PublicationServices } from "../scripts/ghcr-base-publication.mjs";

export function publishBaseWithTex(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  services?: PublicationServices,
): Promise<void>;
