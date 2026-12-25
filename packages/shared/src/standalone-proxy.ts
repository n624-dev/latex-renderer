export const gatewayForwardingHeader = "X-Latex-Renderer-Gateway-Forwarded";
export const standaloneGatewayHeader = "X-Latex-Renderer-Standalone-Gateway";
// This reserved Authorization value cannot authenticate a Gateway request.
export const standaloneProbeAuthorization = "LatexRendererRouteProbe";

export async function standaloneGatewayMarker(method: string, target: string) {
  const operation = new TextEncoder().encode(`${method} ${target}`);
  const digest = await crypto.subtle.digest("SHA-256", operation);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const movedGatewayRoutes = [
  "/api/v1/environment",
  "/api/v1/environment/*",
  "/api/v1/pdf-inspections/compare",
  "/api/v1/sources/downloads/*",
] as const;

const source = `/api/v1/sources/downloads/source_${"0".repeat(32)}`;
export const movedGatewayOperations = [
  ["GET", "/api/v1/environment"],
  ["GET", "/api/v1/environment/profiles"],
  ["POST", "/api/v1/environment/packages/check"],
  ["GET", "/api/v1/environment/packages/search"],
  ["POST", "/api/v1/environment/fonts/check"],
  ["GET", "/api/v1/environment/fonts/search"],
  ["POST", "/api/v1/environment/requirements/check"],
  ["POST", "/api/v1/environment/requirements/probe"],
  ["POST", "/api/v1/pdf-inspections/compare"],
  ["GET", "/api/v1/sources/downloads/list"],
  ["GET", source],
  ["GET", `${source}/archive`],
  ["GET", `${source}/file?path=main.tex`],
] as const;
