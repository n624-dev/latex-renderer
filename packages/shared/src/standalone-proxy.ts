export {
  gatewayForwardingHeader,
  movedGatewayOperations,
  standaloneGatewayHeader,
  standaloneGatewayMarker,
  standaloneProbeAuthorization,
} from "./standalone-probe.mjs";

export const movedGatewayRoutes = [
  "/api/v1/environment",
  "/api/v1/environment/*",
  "/api/v1/pdf-inspections/compare",
  "/api/v1/sources/downloads/*",
  "/api/v1/fonts",
  "/api/v1/fonts/*",
] as const;
