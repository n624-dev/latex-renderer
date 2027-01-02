import { assetHash, publicAssetUrl } from "./asset-url.js";
import { readFileSync } from "node:fs";

export const favicon = readFileSync(
  new URL("../public/favicon.svg", import.meta.url),
  "utf8",
);

export const faviconUrl = publicAssetUrl("/assets/favicon.svg", favicon);
export const faviconETag = '"' + assetHash(favicon) + '"';
