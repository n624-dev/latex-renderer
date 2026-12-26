import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  ciHostname,
  ciCertificate,
  ciPrivateKey,
  standaloneEnvironment,
  standaloneProxy,
  standaloneNginxIdentity,
  standaloneSmokeArgs,
} from "../deploy/ci/standalone-fixture.mjs";
import {
  parseEnvironmentFile,
  validateProfileValues,
} from "../deploy/scripts/validate-production-profile.mjs";

const template = readFileSync(".env.example", "utf8");
it("uses the production static-reader identity only in the guarded disposable proxy", () => {
  expect(
    standaloneNginxIdentity("user www-data;\nworker_processes auto;\n"),
  ).toBe("user latex-renderer;\nworker_processes auto;\n");
  expect(() => standaloneNginxIdentity("user root;\n")).toThrow("Unexpected");
  const provision = readFileSync("deploy/ci/provision-update-host.mjs", "utf8");
  expect(provision.indexOf("Provisioning is restricted")).toBeLessThan(
    provision.indexOf("standaloneNginxIdentity("),
  );
});
it("rejects the original example but accepts the actual generated CI profile", () => {
  expect(() => validateProfileValues(parseEnvironmentFile(template))).toThrow(
    "example placeholder",
  );
  const generated = standaloneEnvironment(template);
  expect(() =>
    validateProfileValues(parseEnvironmentFile(generated)),
  ).not.toThrow();
  const values = parseEnvironmentFile(generated);
  for (const key of ["PUBLIC_ORIGIN", "RENDERER_PUBLIC_URL", "ADMIN_API_URL"])
    expect(values.get(key)).toBe(`https://${ciHostname}`);
  expect(values.get("DEPLOYMENT_MODE")).toBe("standalone");
  expect(values.get("AUTH_MODE")).toBe("password");
  expect(generated).not.toMatch(/^STANDALONE_TRUST_LOOPBACK_PROXY=/m);
  expect(generated).not.toMatch(/^NODE_(?:EXTRA_CA_CERTS|USE_SYSTEM_CA)=/m);
});
it("uses the same host and certificate paths throughout the actual proxy template", () => {
  const proxy = standaloneProxy(
    readFileSync("deploy/reverse-proxy/nginx.conf.example", "utf8"),
  );
  expect(proxy).not.toContain("latex.example.com");
  expect(proxy).not.toContain("/etc/letsencrypt/");
  expect(proxy).toContain(`server_name ${ciHostname};`);
  expect(proxy).toContain(`proxy_set_header Host ${ciHostname};`);
  expect(proxy).toContain(`proxy_set_header X-Forwarded-Host ${ciHostname};`);
  expect(proxy).toContain(`ssl_certificate ${ciCertificate};`);
  expect(proxy).toContain(`ssl_certificate_key ${ciPrivateKey};`);
});
it("does not suppress unrelated production-profile errors", () => {
  expect(() =>
    standaloneEnvironment(
      template.replace("AUTH_MODE=password", "AUTH_MODE=invalid"),
    ),
  ).toThrow("AUTH_MODE");
  expect(() =>
    standaloneEnvironment(template + "\nPUBLIC_ORIGIN=https://other.test\n"),
  ).toThrow("duplicate");
});
it("uses the same scoped Node CA setting for the restored and installed smoke clients", () => {
  expect(standaloneSmokeArgs).toEqual([
    "NODE_USE_SYSTEM_CA=1",
    "/bin/sh",
    "/opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh",
  ]);
  expect(readFileSync("deploy/ci/predecessor-recovery.mjs", "utf8")).toContain(
    'run("/usr/bin/env", standaloneSmokeArgs)',
  );
  expect(readFileSync("deploy/ci/update-e2e.mjs", "utf8")).toContain(
    "standaloneSmokeArgs as smokeArgs",
  );
});
it("derives certificate identity and hosts entry from the shared fixture hostname", () => {
  const script = readFileSync("deploy/ci/provision-update-host.mjs", "utf8");
  expect(script).toContain(
    "prepareCiCertificate(run, ciHostname, ciPrivateKey, ciCertificate)",
  );
  const activation = readFileSync("deploy/ci/standalone-https.mjs", "utf8");
  expect(activation).toContain("`/CN=${hostname}`");
  expect(activation).toContain("`subjectAltName=DNS:${hostname}`");
  expect(activation).toContain("`\\n127.0.0.1 ${ciHostname}\\n`");
  expect(script).not.toContain('"/etc/hosts"');
  expect(script).not.toContain('run("/usr/sbin/update-ca-certificates"');
  expect(script).toContain('["stop", "nginx"]');
  expect(script).not.toContain('["restart", "nginx"]');
  expect(script).not.toContain('["start", "nginx"]');
  expect(
    script.indexOf("const environment = standaloneEnvironment"),
  ).toBeLessThan(script.indexOf('run("/bin/sh"'));
});

it("limits the disposable proxy to loopback without the distribution default site", () => {
  const main = standaloneNginxIdentity(
    "user www-data;\nhttp {\n include /etc/nginx/conf.d/*.conf;\n include /etc/nginx/sites-enabled/*;\n}",
  );
  expect(main).toContain("include /etc/nginx/conf.d/*.conf;");
  expect(main).not.toContain("sites-enabled");
  const proxy = standaloneProxy(
    readFileSync("deploy/reverse-proxy/nginx.conf.example", "utf8"),
  );
  expect(proxy.match(/listen [^;]+;/g)).toEqual([
    "listen 127.0.0.1:443 ssl http2;",
    "listen 127.0.0.1:80;",
  ]);
});

it("keeps every HTTPS listener on the CI loopback address", () => {
  // A hosted runner can already use 127.0.0.2:443 (actions/runner-images#15496).
  const proxy = standaloneProxy(
    readFileSync("deploy/reverse-proxy/nginx.conf.example", "utf8"),
  );
  const https = [...proxy.matchAll(/\blisten\s+([^\s;]*\b443)(?=[\s;])/g)];
  expect(https.length).toBeGreaterThan(0);
  for (const match of https) expect(match[1]).toBe("127.0.0.1:443");
});
