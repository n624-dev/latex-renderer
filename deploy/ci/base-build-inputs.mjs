import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { isMainModule } from "../scripts/is-main-module.mjs";

// Every repository file that decides the contents of a published Base. The
// Dockerfile pins the Debian image digest and the APT snapshot. The TeX Live
// snapshot is the tag itself, and the source commit is recorded separately.
export const baseInputFiles = [
  "renderer/Dockerfile.base",
  "renderer/install-debian-packages.sh",
  "renderer/TeXLivePrefetch.pm",
  "renderer/TeXLiveDatabaseBatch.pm",
  "deploy/scripts/generate-texlive-profile.sh",
];

export async function baseBuildInputs(read = (path) => readFile(path)) {
  const aggregate = createHash("sha256");
  const contents = new Map();
  for (const path of baseInputFiles) {
    const bytes = await read(path);
    contents.set(path, bytes);
    aggregate.update(
      `${path} ${createHash("sha256").update(bytes).digest("hex")}\n`,
    );
  }
  const dockerfile = String(contents.get(baseInputFiles[0]));
  const debianImage = /^FROM debian:bookworm-slim@(sha256:[a-f0-9]{64})$/m.exec(
    dockerfile,
  )?.[1];
  const debianSnapshot = /^ARG DEBIAN_SNAPSHOT=(\d{8}T\d{6}Z)$/m.exec(
    dockerfile,
  )?.[1];
  if (!debianImage || !debianSnapshot)
    throw new Error(
      "The Base must pin its Debian image digest and APT snapshot",
    );
  return { inputs: aggregate.digest("hex"), debianImage, debianSnapshot };
}

if (isMainModule(import.meta.url)) {
  const { inputs, debianImage } = await baseBuildInputs();
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `inputs=${inputs}\ndebian_image=${debianImage}\n`,
  );
}
