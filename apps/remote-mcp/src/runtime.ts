import type { PersonalFontToolDependencies } from "@latex-renderer/renderer-core";
import { RemoteRenderService } from "@latex-renderer/remote-mcp-core";
import { PLATFORM_VERSION } from "@latex-renderer/shared";
import { resolveDisplayLocale } from "@latex-renderer/shared/locale";
import { createRemoteMcpHandler } from "./mcp.js";
import {
  createRemotePersonalFonts,
  type RemotePersonalFonts,
} from "./personal-fonts.js";
import type { RemoteMcpAppDependencies } from "./app.js";

export function createRemoteMcpRuntime(
  options: PersonalFontToolDependencies & {
    publicOrigin: string;
    rendererVersion: string;
    maxQueueLength: number;
    maxOutputBytes: number;
    artifactRetentionHours: number;
  },
): Pick<RemoteMcpAppDependencies, "database" | "publicOrigin" | "mcp"> & {
  personalFonts: RemotePersonalFonts;
  relayDownload: RemoteRenderService["relayDownload"];
} {
  const { database, publicOrigin } = options;
  const renders = new RemoteRenderService(
    database,
    options.storageRoot,
    options.rendererVersion,
    publicOrigin,
    options.maxQueueLength,
    options.maxUserStorageBytes,
    options.environmentRoot,
    options.sourceLimits,
    options.maxOutputBytes,
    options.artifactRetentionHours,
    { minFreeStorageBytes: options.minFreeStorageBytes },
  );
  const personalFonts = createRemotePersonalFonts(options, publicOrigin);
  const mcp = createRemoteMcpHandler(
    renders,
    PLATFORM_VERSION,
    (userId) =>
      resolveDisplayLocale({
        saved: database.users.displayLocale(userId) ?? undefined,
      }),
    personalFonts,
  );
  return {
    database,
    publicOrigin,
    personalFonts,
    mcp,
    relayDownload: renders.relayDownload.bind(renders),
  };
}
