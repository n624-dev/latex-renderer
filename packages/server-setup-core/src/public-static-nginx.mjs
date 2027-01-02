import {
  passiveHealthSocket,
  publicHealthPaths,
  publicUpstreams,
  standaloneStaticPaths,
} from "./public-routing.mjs";

const healthFallbacks = {
  gateway: "@latex_renderer_legacy_api_health",
  web: "@latex_renderer_web",
};

// Only the existing public-static generator's routes are exposed here. Every
// authenticated route and every source/artifact remains behind its API.
export const publicHealthNginx = `
  location ${healthFallbacks.gateway} { proxy_pass ${publicUpstreams.gateway}; }
  location = ${publicHealthPaths.api} {
    proxy_pass http://unix:${passiveHealthSocket};
    proxy_intercept_errors on;
    error_page 502 504 = ${healthFallbacks.gateway};
  }
  location = ${publicHealthPaths.web} {
    proxy_pass http://unix:${passiveHealthSocket};
    proxy_intercept_errors on;
    error_page 502 504 = ${healthFallbacks.web};
  }
${publicHealthPaths.webSuffixes.map((suffix) => `  location = ${publicHealthPaths.web}${suffix} { proxy_pass http://unix:${passiveHealthSocket}; }`).join("\n")}
`;
const compression = `gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_types text/css text/javascript application/javascript application/json;`;

function staticHeaders(policy) {
  return `    add_header Strict-Transport-Security "max-age=63072000" always;
    add_header Cache-Control "${policy}";
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;`;
}

const htmlHeaders = staticHeaders("no-store, no-transform");

const rangeError = "    error_page 416 = @latex_renderer_static_range_error;";
export const immutableLocation = `  location ~ "^/(?:assets/fonts/[a-z0-9-]+\\.[a-f0-9]{16}\\.(?:woff2|css)|assets/[a-f0-9]{24}/(?:styles\\.css|site\\.js|login\\.js|favicon\\.svg|docs-search\\.json)|[a-zA-Z-]+/assets/[a-f0-9]{24}/docs-search\\.json)$" {
    ${compression}
    root /opt/latex-renderer/current/apps/public-web/dist;
    types { text/css css; text/javascript js; application/json json; image/svg+xml svg; font/woff2 woff2; }
    # The range filter can turn a 200 into a 416 after add_header runs.
    set $latex_renderer_asset_cache "public, max-age=31536000, immutable";
    if ($http_range != "") { set $latex_renderer_asset_cache ""; }
    try_files $uri =404;
${rangeError}
${staticHeaders("$latex_renderer_asset_cache")}
  }
  location @latex_renderer_static_range_error {
    # The original headers survive the range filter. An empty local directive
    # prevents inheriting server add_header rules on the second pass.
    add_header Cache-Control "";
    return 416;
  }
`;

function staticLocations(rangeHandler) {
  return `
  gzip off;
  location ${healthFallbacks.web} { proxy_pass ${publicUpstreams.web}; }
  location ~ ^/(?:app|admin)/assets/ {
    ${compression}
    proxy_pass ${publicUpstreams.web};
  }
  location ~ ^/(?:assets/(?:styles\\.css|site\\.js|login\\.js|docs-search\\.json)|[a-zA-Z-]+/assets/docs-search\\.json)$ {
    ${compression}
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files $uri ${healthFallbacks.web};${rangeHandler}
${staticHeaders("public, max-age=0, must-revalidate")}
  }
  location = ${standaloneStaticPaths.root} {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files /index.html ${healthFallbacks.web};${rangeHandler}
${htmlHeaders}
  }
  location ~ ${standaloneStaticPaths.pattern} {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files $uri $uri/index.html ${healthFallbacks.web};${rangeHandler}
${htmlHeaders}
  }
`;
}
// Keep the pre-versioned template byte-for-byte for ingress recognition.
export const legacyStaticNginx = staticLocations("");
export const publicStaticNginx =
  staticLocations("\n" + rangeError) + immutableLocation;
