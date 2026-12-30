import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function offlineSigningKeys() {
  const root = mkdtempSync(join(tmpdir(), "tl-"));
  function close() {
    try {
      execFileSync("/usr/bin/gpgconf", ["--kill", "gpg-agent"], {
        env: { HOME: root, GNUPGHOME: root },
        timeout: 5000,
        killSignal: "SIGKILL",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  function gpg(args: string[], data?: Buffer) {
    return execFileSync(
      "/usr/bin/gpg",
      [
        "--no-options",
        "--batch",
        "--disable-dirmngr",
        "--pinentry-mode",
        "loopback",
        "--passphrase",
        "",
        ...args,
      ],
      {
        cwd: root,
        env: { HOME: root, GNUPGHOME: root, LC_ALL: "C" },
        input: data ?? Buffer.alloc(0),
        stdio: "pipe",
        timeout: 10000,
        killSignal: "SIGKILL",
      },
    );
  }

  function create(args: string[]) {
    const status = gpg(["--status-fd", "1", ...args]).toString();
    const fingerprint = status.match(/KEY_CREATED [PSB] ([A-F0-9]{40})/)?.[1];
    if (!fingerprint) throw new Error("Missing fixture key");
    return fingerprint;
  }

  try {
    const pin = create([
      "--quick-generate-key",
      "Database fixture",
      "ed25519",
      "cert",
      "0",
    ]);
    const subkey = create(["--quick-add-key", pin, "ed25519", "sign", "0"]);
    const other = create([
      "--quick-generate-key",
      "Other fixture",
      "ed25519",
      "sign",
      "0",
    ]);
    function sign(data: Buffer, signer = pin) {
      return gpg(
        ["--local-user", signer, "--armor", "--detach-sign", "--output", "-"],
        data,
      );
    }

    return { root, pin, subkey, other, gpg, sign, close };
  } catch (error) {
    close();
    throw error;
  }
}
