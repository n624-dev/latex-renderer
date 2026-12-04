import { readFileSync } from "node:fs";

// Actual v1.7.2 setup output with a loopback TLS listener.
export const predecessorIngress = readFileSync(
  new URL("./managed-ingress-v172.conf", import.meta.url),
  "utf8",
);

export function predecessorLanIngress(
  hostname: string,
  networks: readonly string[],
) {
  return predecessorIngress
    .replace(
      "no HTTP listener or provider calls",
      "private TLS-bridge backend only",
    )
    .replaceAll("$realip_remote_addr", "$remote_addr")
    .replace(
      "  127.0.0.0/8 1;\n  ::1/128 1;",
      networks.map((network) => `  ${network} 1;`).join("\n"),
    )
    .replace("127.0.0.1:8443 ssl http2", "127.0.0.1:3180")
    .replaceAll("localhost:8443", hostname)
    .replaceAll("localhost", hostname)
    .replace(
      /^ {2}ssl_certificate .*\n {2}ssl_certificate_key .*\n {2}ssl_protocols .*$/m,
      "  set_real_ip_from 127.0.0.1;\n  real_ip_header X-Latex-Renderer-Lan-Peer;\n  real_ip_recursive off;",
    );
}
