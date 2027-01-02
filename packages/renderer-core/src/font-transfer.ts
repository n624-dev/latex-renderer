import type { FontCandidate } from "@latex-renderer/contracts/personal-font-tool";
import type { FontProvider } from "@latex-renderer/contracts/font-supply";
import { AppError } from "@latex-renderer/shared";
import type { FontAcquisition, externalFontFetch } from "./font-fetch.js";
import type {
  FontIdentifier,
  FontsourceFamily,
} from "./font-fetch-providers.js";
import { dispatchFetchedFont } from "./font-family-dispatch.js";
import { fontObservations, fontProviderLookup } from "./font-observations.js";
import type { RendererFontStore } from "./font-store.js";

type Fetcher = ReturnType<typeof externalFontFetch>;
type Distribution = Awaited<ReturnType<Fetcher["acquire"]>>;
type Selected = ReturnType<Distribution["selectGroup"]>;
type Identifier =
  Exclude<FontIdentifier, { source: "fontsource" }> | FontsourceFamily;
type Input = Parameters<typeof fontProviderLookup>[0];
type Dispatch = Parameters<typeof dispatchFetchedFont>[0];
export interface InspectedFamily {
  input: Input;
  selected: Selected;
}
type Acquired =
  | InspectedFamily
  | {
      choices: Distribution["choices"];
      choose(names: string[]): InspectedFamily;
    };
const conflict = () =>
  new AppError("FONT_CONFLICT", "Check the status before retrying.", 409);

function distribution(input: Input, archive: Distribution): Acquired {
  if (archive.choices.length <= 1)
    return { input, selected: archive.selectGroup() };
  return {
    choices: archive.choices,
    choose: (names) => ({ input, selected: archive.selectGroup(names) }),
  };
}

// Search results retain the exact provider row on the server. The caller
// controls when to resume, but can only choose within this immutable page.
export function createFontTransfer(
  fetcher: Fetcher,
  dispatch: Dispatch,
  store: RendererFontStore,
  signal: AbortSignal,
  current: FontAcquisition["current"],
  progress: (state: "fetching" | "waiting" | "inspecting") => void,
) {
  const { authorize, userId, database } = dispatch;
  const observed = new Set<string>();
  const owner: FontAcquisition = {
    signal,
    current,
    progress(state) {
      authorize();
      progress(state);
    },
    accepts: fontObservations(database, authorize, observed),
    inspect(file, bytes, inspection) {
      authorize();
      progress("inspecting");
      return dispatchFetchedFont(dispatch, file, bytes, inspection);
    },
  };
  async function search(source: FontProvider, query: string, offset?: number) {
    if (source === "google-fonts") await fetcher.refreshGoogle(owner);
    const page =
      source === "google-fonts"
        ? fetcher.searchGoogle(owner, query, offset)
        : await fetcher.search(owner, source, query, offset);
    const candidates: FontCandidate[] =
      "entries" in page
        ? page.entries.map(({ name, variantCount, license }) => ({
            name,
            ...(variantCount && { variantCount }),
            ...(license && { license }),
          }))
        : page.candidates;
    function validate(index: number, subset?: string) {
      authorize();
      const candidate = candidates[index];
      if (
        !Number.isInteger(index) ||
        !candidate ||
        (candidate.subsets
          ? !subset || !candidate.subsets.includes(subset)
          : subset !== undefined)
      )
        throw conflict();
    }
    async function select(index: number, subset?: string): Promise<Acquired> {
      validate(index, subset);
      if ("entries" in page) {
        const row = page.entries[index];
        const live = fetcher.searchGoogle(owner, query, offset);
        if (
          !row ||
          live.version !== page.version ||
          live.entries[index]?.id !== row.id
        )
          throw conflict();
        return {
          input: { source: "google-fonts" },
          selected: await (
            await fetcher.googleStyles(owner, row.id)
          ).acquireFamily(owner),
        };
      }
      const result = await page.select(index, subset);
      return "distribution" in result
        ? distribution(result.input, result.distribution)
        : { input: result.input, selected: result.family };
    }
    return {
      candidates: structuredClone(candidates),
      total: page.total,
      validate,
      select,
    };
  }
  async function acquire(input: Identifier): Promise<Acquired> {
    return input.source === "fontsource"
      ? { input, selected: await fetcher.fontsourceFamily(owner, input) }
      : distribution(input, await fetcher.acquire(owner, input));
  }
  function register(
    { selected, input }: InspectedFamily,
    target: "private" | "shared",
    personalAttempt?: string,
  ) {
    authorize();
    return store.applyFamily(
      userId,
      {
        ...selected,
        lookup: fontProviderLookup(input, selected.names),
        observed,
        ...(personalAttempt && { personalAttempt }),
      },
      null,
      undefined,
      signal,
      authorize,
      target,
    );
  }
  return { search, acquire, register };
}
