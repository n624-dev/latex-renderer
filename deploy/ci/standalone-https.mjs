import { readFile, writeFile } from "node:fs/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { ciCertificate, ciHostname } from "./standalone-fixture.mjs";

export function prepareCiCertificate(
  run,
  hostname,
  privateKey,
  cert,
  aliases = [],
) {
  run("/usr/bin/openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-subj",
    `/CN=${hostname}`,
    "-addext",
    [
      `subjectAltName=DNS:${hostname}`,
      ...aliases.map((name) => `DNS:${name}`),
    ].join(","),
    // Managed custom TLS requires a leaf. The host trusts this leaf directly.
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-addext",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "-addext",
    "extendedKeyUsage=serverAuth",
    "-keyout",
    privateKey,
    "-out",
    cert,
  ]);
}

// Called only after the CI entry has checked its sealed run/boot marker and
// finished downloading and verifying the baseline. Never used by an installer.
export async function activateStandaloneHttps(run) {
  run("/usr/sbin/update-ca-certificates", []);
  // --use-system-ca reads the system store once, before this CA was added.
  // Trust it in this CI driver too; child processes still opt in explicitly.
  setDefaultCACertificates([
    ...getCACertificates("default"),
    await readFile(ciCertificate, "utf8"),
  ]);
  const hosts = await readFile("/etc/hosts", "utf8");
  const present = hosts
    .split(/\r?\n/)
    .some((line) =>
      line.split("#", 1)[0].trim().split(/\s+/).slice(1).includes(ciHostname),
    );
  if (!present)
    await writeFile("/etc/hosts", hosts + `\n127.0.0.1 ${ciHostname}\n`);
  startStandaloneNginx(run);
}

export function startStandaloneNginx(run) {
  run("/usr/sbin/nginx", ["-t"]);
  try {
    run("/usr/bin/systemctl", ["start", "nginx"]);
  } catch (error) {
    try {
      const journal = run(
        "/usr/bin/journalctl",
        ["--no-pager", "-b", "-u", "nginx.service", "-n", "15", "-o", "cat"],
        {
          encoding: "utf8",
          stdio: "pipe",
          timeout: 5000,
          maxBuffer: 32 * 1024,
        },
      );
      const lines = journal
        .split("\n")
        .filter((line) => /nginx:|\[emerg\]/.test(line));
      console.error((lines.join("\n") || journal).trim().slice(-1200));
    } catch {
      console.error("Nginx startup journal unavailable");
    }
    try {
      const listeners = run(
        "/usr/bin/ss",
        ["-H", "-ltnp", "( sport = :80 or sport = :443 )"],
        {
          encoding: "utf8",
          stdio: "pipe",
          timeout: 5000,
          maxBuffer: 32 * 1024,
        },
      );
      console.error(
        "TCP listeners on 80 and 443:",
        listeners.trim().slice(0, 4096) || "none",
      );
    } catch {
      console.error("TCP listeners on 80 and 443 unavailable");
    }
    throw error;
  }
}
