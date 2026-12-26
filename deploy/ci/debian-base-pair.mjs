import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isMainModule } from "../scripts/is-main-module.mjs";

const dockerfiles = ["renderer/Dockerfile.base", "renderer/Dockerfile"];
const imageRepository = "https://registry-1.docker.io/v2/library/debian";
const suites = [
  ["debian", "bookworm"],
  ["debian-security", "bookworm-security"],
];
const indexTypes =
  "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";
const manifestTypes =
  "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
const maxBytes = 2 * 1024 ** 2;

export function pinnedPair(sources) {
  const pairs = sources.map((source) => ({
    image: /^FROM debian:bookworm-slim@(sha256:[a-f0-9]{64})$/m.exec(
      source,
    )?.[1],
    snapshot: /^ARG DEBIAN_SNAPSHOT=(\d{8}T\d{6}Z)$/m.exec(source)?.[1],
  }));
  const [first] = pairs;
  if (
    !first?.image ||
    !first.snapshot ||
    pairs.some(
      ({ image, snapshot }) =>
        image !== first.image || snapshot !== first.snapshot,
    )
  )
    throw new Error(
      "Both renderer Dockerfiles must pin the same Debian image and APT snapshot",
    );
  return first;
}

export function snapshotTime(snapshot) {
  const [, year, month, day, hour, minute, second] =
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(snapshot ?? "") ?? [];
  const time = Date.parse(
    `${year}-${month}-${day}T${hour}:${minute}:${second}Z`,
  );
  if (Number.isNaN(time)) throw new Error("Invalid Debian snapshot");
  return time;
}

// An APT snapshot from before the image would offer older packages than the
// ones that the image already contains.
export function isConsistentPair(created, snapshot) {
  const newest = Math.max(...created.map((value) => Date.parse(value)));
  if (!created.length || Number.isNaN(newest))
    throw new Error("The Debian image has no creation time");
  return newest <= snapshotTime(snapshot);
}

export function formatStatus({
  pinned,
  consistent,
  image,
  snapshot,
  packagesChanged,
}) {
  const lines = ["## Debian pins", ""];
  if (!consistent)
    lines.push(
      `The pinned Debian image is newer than APT snapshot ${pinned.snapshot}.`,
      "",
    );
  if (consistent && image === pinned.image && !packagesChanged)
    lines.push("The pinned Debian image and packages are current.");
  else
    lines.push(
      "Newer Debian content is available. Update both pins in one change:",
      "",
      "| Pin | Current | Available |",
      "| --- | --- | --- |",
      `| Image | ${pinned.image} | ${image === pinned.image ? "No change" : image} |`,
      `| APT snapshot | ${pinned.snapshot} | ${snapshot}${packagesChanged ? "" : " (same packages)"} |`,
    );
  return `${lines.join("\n")}\n`;
}

export function packageIndexes(release) {
  const lines = [
    ...release.matchAll(
      /^ ([a-f0-9]{64}) +\d+ main\/binary-(amd64|arm64)\/Packages\.xz$/gm,
    ),
  ];
  if (new Set(lines.map((line) => line[2])).size !== 2)
    throw new Error(
      "The Debian release index does not list both architectures",
    );
  return lines
    .map((line) => `${line[2]} ${line[1]}`)
    .sort()
    .join("\n");
}

// The end of the previous UTC day no longer changes in the snapshot archive.
export function candidateSnapshot(now = new Date()) {
  return `${new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10).replaceAll("-", "")}T235959Z`;
}

async function download(url, headers = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await globalThis.fetch(url, {
        headers,
        signal: globalThis.AbortSignal.timeout(30_000),
      });
      if (!response.ok)
        throw new Error(
          `HTTP ${response.status} from ${new globalThis.URL(url).hostname}`,
        );
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new Error("Oversized upstream metadata");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (attempt >= 3) throw error;
      await sleep(attempt * 5_000);
    }
  }
}

async function debianImage() {
  const { token } = JSON.parse(
    await download(
      "https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/debian:pull",
    ),
  );
  const read = async (path, accept) => {
    const bytes = await download(`${imageRepository}/${path}`, {
      Authorization: `Bearer ${token}`,
      Accept: accept,
    });
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (path.includes("sha256:") && !path.endsWith(digest))
      throw new Error("Debian image digest mismatch");
    return { digest, content: JSON.parse(bytes) };
  };
  return {
    latest: async () =>
      (await read("manifests/bookworm-slim", indexTypes)).digest,
    async created(digest) {
      const { content } = await read(`manifests/${digest}`, indexTypes);
      return Promise.all(
        ["amd64", "arm64"].map(async (architecture) => {
          const child = content.manifests?.find(
            ({ platform }) =>
              platform?.os === "linux" &&
              platform.architecture === architecture,
          );
          if (!child)
            throw new Error(`The Debian image has no ${architecture} platform`);
          const manifest = await read(
            `manifests/${child.digest}`,
            manifestTypes,
          );
          return (await read(`blobs/${manifest.content.config.digest}`, "*/*"))
            .content.created;
        }),
      );
    },
  };
}

async function snapshotIndexes(snapshot) {
  return Promise.all(
    suites.map(async ([archive, suite]) => {
      const path = `/archive/${archive}/${snapshot}/dists/${suite}/InRelease`;
      const release = await download(
        `https://snapshot.debian.org${path}`,
      ).catch(() => download(`https://snapshot-cloudflare.debian.org${path}`));
      return packageIndexes(release.toString("utf8"));
    }),
  );
}

// Report whether the pins belong together and whether newer ones exist. This
// never changes a file: a reviewed change updates the pins, and the Base build
// still verifies the image digest and the signed APT indexes.
async function main() {
  const pinned = pinnedPair(
    await Promise.all(dockerfiles.map((path) => readFile(path, "utf8"))),
  );
  const upstream = await debianImage();
  if (process.argv[2] === "--validate-pinned") {
    if (
      !isConsistentPair(await upstream.created(pinned.image), pinned.snapshot)
    )
      throw new Error("Pinned Debian image is newer than the APT snapshot");
    return;
  }
  const snapshot = candidateSnapshot();
  const [image, created, before, after] = await Promise.all([
    upstream.latest(),
    upstream.created(pinned.image),
    snapshotIndexes(pinned.snapshot),
    snapshotIndexes(snapshot),
  ]);
  if (
    image !== pinned.image &&
    !isConsistentPair(await upstream.created(image), snapshot)
  )
    throw new Error(
      "The newest Debian image is newer than the proposed APT snapshot. Check again after the next UTC day",
    );
  const consistent = isConsistentPair(created, pinned.snapshot);
  const summary = formatStatus({
    pinned,
    consistent,
    image,
    snapshot,
    packagesChanged: before.join("\n") !== after.join("\n"),
  });
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  if (!consistent)
    throw new Error(
      "The pinned Debian image is newer than its APT snapshot. See the job summary.",
    );
}

if (isMainModule(import.meta.url))
  await main().catch((error) => {
    console.error(`The Debian pin check failed: ${error.message}`);
    process.exitCode = 1;
  });
