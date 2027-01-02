import { ingressReloadObserver } from "./ingress-reload-observer.mjs";
import { verifyServingRoutes } from "./ingress-serving-routes.mjs";
import { verifyIngressInterface } from "./ingress-transport.mjs";

export function ingressReloadHost(io) {
  return ingressReloadObserver(io, {
    verifyIngressInterface,
    verifyServingRoutes,
  });
}
