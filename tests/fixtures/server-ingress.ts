import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

export function ingressTlsFixture(
  options: {
    ca?: boolean;
    subjectAltName?: string | null;
    extendedKeyUsage?: string;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "renderer-ingress-tls-"));
  try {
    const certificate = join(root, "cert.pem");
    const key = join(root, "key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        `basicConstraints=critical,CA:${options.ca ? "TRUE" : "FALSE"}`,
        ...(options.subjectAltName === null
          ? []
          : [
              "-addext",
              `subjectAltName=${options.subjectAltName ?? "DNS:localhost,IP:127.0.0.1,IP:::1"}`,
            ]),
        "-addext",
        `extendedKeyUsage=${options.extendedKeyUsage ?? "serverAuth"}`,
        "-out",
        certificate,
        "-keyout",
        key,
      ],
      { stdio: "ignore", timeout: 10000 },
    );
    return {
      root,
      certificatePath: certificate,
      keyPath: key,
      certificate: readFileSync(certificate),
      key: readFileSync(key),
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export function signedIngressTlsFixture({ intermediate = false } = {}) {
  const authority = ingressTlsFixture({ ca: true });
  const { root, cleanup } = authority;
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, {
      cwd: root,
      stdio: "ignore",
      timeout: 10000,
    });
  try {
    if (intermediate) {
      openssl(
        "req",
        "-new",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-subj",
        "/CN=Test Intermediate",
        "-keyout",
        "intermediate.key",
        "-out",
        "intermediate.csr",
      );
      writeFileSync(
        join(root, "intermediate.cnf"),
        "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n",
      );
      openssl(
        "x509",
        "-req",
        "-in",
        "intermediate.csr",
        "-CA",
        "cert.pem",
        "-CAkey",
        "key.pem",
        "-set_serial",
        "100",
        "-days",
        "1",
        "-extfile",
        "intermediate.cnf",
        "-out",
        "intermediate.pem",
      );
    }
    writeFileSync(join(root, "index"), "");
    writeFileSync(join(root, "serial"), "01\n");
    writeFileSync(
      join(root, "ca.cnf"),
      `
[ca]
default_ca = local
[local]
database = index
serial = serial
new_certs_dir = .
certificate = ${intermediate ? "intermediate.pem" : "cert.pem"}
private_key = ${intermediate ? "intermediate.key" : "key.pem"}
default_md = sha256
policy = names
x509_extensions = server
[names]
commonName = supplied
[server]
basicConstraints = critical,CA:FALSE
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost,IP:127.0.0.1
`,
    );
    openssl(
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "leaf.key",
      "-out",
      "leaf.csr",
    );
    const sign = (...validity: string[]) =>
      openssl(
        "ca",
        "-batch",
        "-notext",
        "-config",
        "ca.cnf",
        "-in",
        "leaf.csr",
        ...validity,
      );
    sign("-days", "1", "-out", "leaf.pem");
    sign(
      "-subj",
      "/CN=expired-localhost",
      "-startdate",
      "20000101000000Z",
      "-enddate",
      "20000102000000Z",
      "-out",
      "expired.pem",
    );
    const leaf = readFileSync(join(root, "leaf.pem"));
    const chain = intermediate
      ? readFileSync(join(root, "intermediate.pem"))
      : Buffer.alloc(0);
    return {
      root,
      caPath: authority.certificatePath,
      ca: authority.certificate,
      leaf,
      certificate: Buffer.concat([leaf, chain]),
      expiredCertificate: Buffer.concat([
        readFileSync(join(root, "expired.pem")),
        chain,
      ]),
      key: readFileSync(join(root, "leaf.key")),
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
