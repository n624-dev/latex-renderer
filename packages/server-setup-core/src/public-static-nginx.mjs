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
export const publicStaticNginx = `
  location ${healthFallbacks.web} { proxy_pass ${publicUpstreams.web}; }
  location = ${standaloneStaticPaths.root} {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files /index.html ${healthFallbacks.web};
    add_header Strict-Transport-Security "max-age=63072000" always;
    add_header Cache-Control "public, max-age=0, must-revalidate, no-transform" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
  }
  location ~ ${standaloneStaticPaths.pattern} {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files $uri $uri/index.html ${healthFallbacks.web};
    add_header Strict-Transport-Security "max-age=63072000" always;
    add_header Cache-Control "public, max-age=0, must-revalidate, no-transform" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
  }
`;
