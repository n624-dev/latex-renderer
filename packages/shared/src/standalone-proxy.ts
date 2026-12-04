export const gatewayForwardingHeader = "X-Latex-Renderer-Gateway-Forwarded";

export const movedGatewayRoutes = {
  "/api/v1/environment": "/api/v1/environment",
  "/api/v1/environment/*": "/api/v1/environment/profiles",
  "/api/v1/pdf-inspections/compare": "/api/v1/pdf-inspections/compare",
  "/api/v1/sources/downloads/*": `/api/v1/sources/downloads/source_${"0".repeat(32)}/archive`,
} as const;
