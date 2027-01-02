import {
  readFontFetchPolicy,
  type RendererDatabase,
} from "@latex-renderer/database";
import { externalFontFetch } from "./font-fetch.js";
import type { DebianFetchPolicy } from "./font-fetch-providers.js";

export function fontFetchService(deps: {
  database: RendererDatabase;
  fontFamilyIntake?: { debian?: DebianFetchPolicy | undefined };
}): () => ReturnType<typeof externalFontFetch> {
  let catalogue:
    | {
        revision: number;
        debian: DebianFetchPolicy | undefined;
        localRelease: DebianFetchPolicy["localRelease"];
        packages: DebianFetchPolicy["packages"];
        minimumReleaseDate: number | undefined;
        service: ReturnType<typeof externalFontFetch>;
      }
    | undefined;
  function service() {
    const policy = readFontFetchPolicy(deps.database);
    const debian = deps.fontFamilyIntake?.debian;
    if (
      !catalogue ||
      catalogue.revision !== policy.revision ||
      catalogue.debian !== debian ||
      catalogue.localRelease !== debian?.localRelease ||
      catalogue.packages !== debian?.packages ||
      catalogue.minimumReleaseDate !== debian?.minimumReleaseDate
    )
      catalogue = {
        revision: policy.revision,
        debian,
        localRelease: debian?.localRelease,
        packages: debian?.packages,
        minimumReleaseDate: debian?.minimumReleaseDate,
        service: externalFontFetch({
          enabled: policy.providers,
          fontsource: deps.database.raw,
          ...(debian && {
            debian,
            debianIndex: deps.database.raw,
          }),
        }),
      };
    return catalogue.service;
  }
  return service;
}
