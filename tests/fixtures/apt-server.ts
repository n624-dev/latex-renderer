import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stageServer } from "../../deploy/apt/build-package.mjs";
import { checkServerFiles } from "../../deploy/apt/server-files.mjs";

export const dpkgDeb = "/usr/bin/dpkg-deb";

export async function packagedServer(root: string) {
  if (existsSync(dpkgDeb)) return (await serverArchive(root)).server;
  const server = join(root, "server");
  await stageServer(server, "1.0.0");
  return server;
}

// Exercise the real server payload and archive metadata without downloading
// a runtime, bundling the client or installing anything.
export async function serverArchive(root: string) {
  const staging = join(root, "staging");
  const prefix = "usr/lib/n624-latex/server";
  const archive = join(root, "fixture.deb");
  const extracted = join(root, "extracted");
  await stageServer(join(staging, prefix), "1.0.0");
  await mkdir(join(staging, "DEBIAN"));
  await writeFile(
    join(staging, "DEBIAN/control"),
    [
      "Package: n624-latex",
      "Version: 1.0.0",
      "Architecture: all",
      "Maintainer: APT test <apt-test@example.invalid>",
      "Description: Server payload fixture",
      "",
    ].join("\n"),
  );
  const run = (...args: string[]) =>
    execFileSync(dpkgDeb, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  run("--root-owner-group", "--build", staging, archive);
  run("--extract", archive, extracted);
  const contents = run("--contents", archive).trim().split("\n");
  const server = join(extracted, prefix);
  const check = (listing = contents) =>
    checkServerFiles(server, listing, ["privileged-runtime.py"]);
  await check();
  return { server, contents, check };
}
