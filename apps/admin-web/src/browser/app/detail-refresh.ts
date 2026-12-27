import type { RefreshSource } from "@latex-renderer/client-core/browser-refresh";
import type { Fetcher } from "./api.js";

export interface DetailRefresh {
  fetcher: Fetcher;
  sources: RefreshSource[];
  refresh(): void;
}

// Use the page's session and conditional refresh only while the list is visible.
export function observeDisclosure(
  page: DetailRefresh,
  details: HTMLDetailsElement,
  source: RefreshSource,
) {
  function stop() {
    const index = page.sources.indexOf(source);
    if (index >= 0) page.sources.splice(index, 1);
  }
  source.read = async (url, init) => {
    const response = await page.fetcher(url, init);
    // A removed Project does not mean that the conversion itself was deleted.
    if (response.status !== 404) return response;
    await response.body?.cancel();
    details.hidden = true;
    stop();
    return Response.json(null);
  };
  source.accept = () => details.open && !details.hidden && details.isConnected;
  details.ontoggle = () => {
    stop();
    if (details.open && !details.hidden) {
      page.sources.push(source);
      page.refresh();
    }
  };
  return () => {
    stop();
    details.hidden = true;
  };
}
