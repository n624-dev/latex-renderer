import { execFileSync } from "node:child_process";
import { chmod, chown, lstat } from "node:fs/promises";

// These values are per-user, not machine-wide defaults. Hosted images can put
// runner paths in /etc/environment, which PAM reapplies after sudo/runuser.
export const userEnvironmentKeys = Object.freeze([
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "DOCKER_CONFIG",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
]);

export function withoutUserEnvironmentDefaults(text) {
  return text
    .split(/(?<=\n)/)
    .filter((line) => {
      const key = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/)?.[1];
      return !userEnvironmentKeys.includes(key);
    })
    .join("");
}

// Supported hosts keep the host tool directories root-owned and not writable
// by group or others. Hosted runner images do not, so fixture hosts match a
// supported host before setup checks them. On these images /opt also has a
// default ACL, which would make every new directory below it writable.
export const hostToolDirectories = Object.freeze([
  "/opt",
  "/usr/local",
  "/usr/local/bin",
]);

const removeAcl = `import errno, os, sys
for name in ("system.posix_acl_default", "system.posix_acl_access"):
    try:
        os.removexattr(sys.argv[1], name)
    except OSError as error:
        if error.errno not in (errno.ENODATA, errno.ENOTSUP):
            raise
`;

export async function sealHostToolDirectories(
  directories = hostToolDirectories,
  owner = { uid: 0, gid: 0 },
) {
  for (const directory of directories) {
    const info = await lstat(directory);
    if (!info.isDirectory())
      throw new Error(`Expected a directory: ${directory}`);
    execFileSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", "-c", removeAcl, directory],
      {
        stdio: ["ignore", "ignore", "inherit"],
        timeout: 10_000,
      },
    );
    await chown(directory, owner.uid, owner.gid);
    await chmod(directory, info.mode & 0o7755);
  }
}
