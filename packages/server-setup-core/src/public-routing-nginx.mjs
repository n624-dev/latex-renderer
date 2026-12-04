import {
  gatewayIngressPaths,
  originIngress,
  publicHealthPaths,
  publicUpstreams,
} from "./public-routing.mjs";
import {
  publicHealthNginx,
  publicStaticNginx,
} from "./public-static-nginx.mjs";

const rateLimits = {
  gateway:
    "limit_req zone=latex_renderer_api_client burst=20 nodelay; limit_req zone=latex_renderer_api_probe burst=20 nodelay; ",
  login: "limit_req zone=latex_renderer_login burst=5 nodelay; ",
};

export function renderGatewayRateZones(peer) {
  // Gateway rejects this reserved Authorization value before any operation.
  // Use a new client zone name so the v1.7.2 master can reload with a different key.
  return `map $http_authorization $latex_renderer_api_client_key {
  default ${peer};
  ~^LatexRendererRouteProbe$ "";
}
map $http_authorization $latex_renderer_api_probe_key {
  default "";
  ~^LatexRendererRouteProbe$ ${peer};
}
limit_req_zone $latex_renderer_api_client_key zone=latex_renderer_api_client:10m rate=120r/m;
limit_req_zone $latex_renderer_api_probe_key zone=latex_renderer_api_probe:1m rate=120r/m;`;
}

export function renderPublicLocations() {
  const gatewayPaths = gatewayIngressPaths
    .filter((path) => path !== publicHealthPaths.api)
    .map((path) =>
      path.endsWith("*") ? `^~ ${path.slice(0, -1)}` : `= ${path}`,
    );
  const locations = gatewayPaths.map((location) =>
    proxyLocation(location, "gateway", rateLimits.gateway),
  );

  for (const rule of originIngress) {
    if (rule.standaloneChildrenOnly) {
      locations.push(proxyLocation(`^~ ${rule.subtree}/`, rule.standalone));
    } else if (rule.standalone === "deny") {
      locations.push(`  location ~ ${rule.pattern} { return 404; }`);
    } else if (rule.exact) {
      locations.push(
        proxyLocation(
          `= ${rule.exact}`,
          rule.standalone,
          rateLimits[rule.rateLimit],
        ),
      );
    } else if (rule.standalone && rule.pattern) {
      locations.push(proxyLocation(`~ ${rule.pattern}`, rule.standalone));
    } else if (rule.standalone && rule.subtree) {
      locations.push(proxyLocation(`~ ^${rule.subtree}(/|$)`, rule.standalone));
    } else if (rule.standalone) {
      locations.push(
        publicHealthNginx,
        publicStaticNginx,
        proxyLocation("/", rule.standalone),
      );
    }
  }
  return locations.join("\n");
}

function proxyLocation(location, upstream, directives = "") {
  return `  location ${location} { ${directives}proxy_pass ${publicUpstreams[upstream]}; }`;
}
