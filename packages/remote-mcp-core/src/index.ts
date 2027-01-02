export { RemoteRenderService } from "./remote-render-service.js";
export type { RemoteArtifactContent } from "./artifacts.js";
export type {
  RemoteSourceFileInput,
  RemoteSourceSummary,
} from "./source-ingest.js";
export type { RemoteSourceUpload } from "./source-upload.js";
export {
  MAX_INLINE_ARTIFACT_BYTES as REMOTE_MCP_MAX_INLINE_ARTIFACT_BYTES,
  type EnvironmentSearch as RemoteEnvironmentSearch,
  type RendererCapabilities as RemoteRendererCapabilities,
} from "@latex-renderer/renderer-core";
export type {
  RemoteRenderDiagnostic,
  RemoteRenderDiagnostics,
} from "@latex-renderer/renderer-core";
export {
  REMOTE_MCP_SCOPES,
  requirePersonalFontPreparation,
  RemoteOAuthService,
  type AuthorizationRequest,
  type OAuthDiagnostic,
  type OAuthTokenResponse,
  type RemoteAccess,
  type RemoteMcpIdentity,
  type RemoteMcpScope,
} from "./oauth.js";
export type { DocumentRequirement } from "@latex-renderer/renderer-core";
export {
  RemoteMcpLoginContinuations,
  oauthLoginCookie,
  oauthLoginCookieName,
} from "./login-continuations.js";
export type { RenderJobSummary as RemoteJobSummary } from "@latex-renderer/renderer-core";

export {
  bindPersonalFontPreparation,
  createFontPreparationViews,
  fontPreparationDigest,
  planFor,
  RendererSourceStore,
} from "@latex-renderer/renderer-core";
