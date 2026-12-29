import {
  publicationFailed,
  publishReceipts,
} from "../scripts/ghcr-base-publication.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";
import { texInventoryAssembly } from "./tex-inventory-assembly.mjs";

export async function publishBaseWithTex(args, env, services) {
  const [verb, directory] = args;
  if (args.length !== 2 || verb !== "publish" || !directory)
    throw new Error("usage: publish-base-with-tex.mjs publish RECEIPTS");
  await publishReceipts(
    directory,
    env,
    services,
    texInventoryAssembly(directory),
  );
}

if (isMainModule(import.meta.url))
  publishBaseWithTex(process.argv.slice(2), process.env).catch(
    publicationFailed,
  );
