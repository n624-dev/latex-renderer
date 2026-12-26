import { Buffer } from "node:buffer";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { loadClientDistribution } from "@latex-renderer/web/client-distribution";
import {
  createPublicStaticAssets,
  siteOrigin,
} from "@latex-renderer/web/static-site";

const outputDirectory = fileURLToPath(new URL("./dist/", import.meta.url));
const clientDistributionDirectory = fileURLToPath(
  new URL("../../client-dist/", import.meta.url),
);
const maximumAssetBytes = 25 * 1024 * 1024;
const distribution = loadClientDistribution(clientDistributionDirectory);

await rm(outputDirectory, { recursive: true, force: true });

// Deployments of a public site set its origin. Release builds have none, so
// self-hosted copies do not link to another site.
for (const asset of createPublicStaticAssets(
  distribution,
  siteOrigin(process.env.PUBLIC_ORIGIN),
)) {
  const content = asset.content;
  const size =
    typeof content === "string"
      ? Buffer.byteLength(content, "utf8")
      : content.byteLength;
  if (size > maximumAssetBytes) {
    throw new Error(
      `Static asset exceeds the Workers 25 MiB limit: ${asset.path}`,
    );
  }
  const destination = join(outputDirectory, asset.path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(
    destination,
    content,
    typeof content === "string" ? "utf8" : undefined,
  );
}
