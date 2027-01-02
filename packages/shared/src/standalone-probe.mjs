export const gatewayForwardingHeader = "X-Latex-Renderer-Gateway-Forwarded";
export const standaloneGatewayHeader = "X-Latex-Renderer-Standalone-Gateway";
// This reserved Authorization value cannot authenticate a Gateway request.
export const standaloneProbeAuthorization = "LatexRendererRouteProbe";

/** @param {string} method @param {string} target */
export async function standaloneGatewayMarker(method, target) {
  const operation = new globalThis.TextEncoder().encode(`${method} ${target}`);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", operation);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const source = `/api/v1/sources/downloads/source_${"0".repeat(32)}`;
const font = `/api/v1/fonts/font_${"0".repeat(32)}`;
export const movedGatewayOperations = /** @type {const} */ ([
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
  ["GET", "/api/v1/fonts"],
  ["POST", "/api/v1/fonts"],
  ["POST", "/api/v1/fonts/check"],
  ["POST", "/api/v1/fonts/diagnose"],
  ["POST", "/api/v1/fonts/export"],
  ["POST", "/api/v1/fonts/import"],
  ["POST", "/api/v1/fonts/preparation"],
  ["GET", font],
  ["DELETE", font],
  ["POST", `${font}/share`],
  ["POST", `${font}/disable`],
]);
