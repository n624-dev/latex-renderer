import {
  gatewayIngressPaths,
  originIngress,
  publicHealthPaths,
  publicUpstreams,
} from "./public-routing.mjs";
import {
  publicHealthNginx,
  legacyStaticNginx,
  publicStaticNginx,
} from "./public-static-nginx.mjs";

export const standaloneTemplateVersion = "1.13.0";

// The operator example and historical standalone templates keep their original names.
export function zoneSuffix(versioned) {
  return versioned === true
    ? `_v${standaloneTemplateVersion.replaceAll(".", "_")}`
    : "";
}

export function renderGatewayRateZones(peer, versioned = false) {
  const suffix = zoneSuffix(versioned);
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
limit_req_zone $latex_renderer_api_client_key zone=latex_renderer_api_client${suffix}:10m rate=120r/m;
limit_req_zone $latex_renderer_api_probe_key zone=latex_renderer_api_probe${suffix}:1m rate=120r/m;`;
}

export function renderPublicLocations(
  versioned = false,
  versionedAssets = versioned,
) {
  const suffix = zoneSuffix(versioned);
  const rateLimits = {
    gateway: `limit_req zone=latex_renderer_api_client${suffix} burst=20 nodelay; limit_req zone=latex_renderer_api_probe${suffix} burst=20 nodelay; `,
    login: `limit_req zone=latex_renderer_login${suffix} burst=5 nodelay; `,
  };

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
      if (versioned === true && rule.subtree === "/auth") {
        for (const path of ["/auth/oidc/start", "/auth/oidc/callback"])
          locations.push(oidcLocation(path, rule.standalone));
      }
      locations.push(proxyLocation(`~ ^${rule.subtree}(/|$)`, rule.standalone));
    } else if (rule.standalone) {
      locations.push(
        publicHealthNginx,
        versionedAssets ? publicStaticNginx : legacyStaticNginx,
        proxyLocation("/", rule.standalone),
      );
    }
  }
  return locations.join("\n");
}

function proxyLocation(location, upstream, directives = "") {
  return `  location ${location} { ${directives}proxy_pass ${publicUpstreams[upstream]}; }`;
}

// Keep the server's header policy and the original request target. HTTP/1.1
// allows chunked bodies to stream. The first response buffer must fit a
// 16 KiB Location plus cookies, and Nginx validates buffer sizes even when off.
function oidcLocation(path, upstream) {
  return `  location = ${path} {
    access_log off;
    error_log /dev/null emerg;
    client_max_body_size 256;
    client_body_buffer_size 1k;
    client_body_in_file_only off;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_cache off;
    proxy_buffering off;
    proxy_max_temp_file_size 0;
    proxy_buffer_size 32k;
    proxy_buffers 4 32k;
    proxy_pass ${publicUpstreams[upstream]};
  }`;
}
