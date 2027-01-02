const routes = new Map([
  ["/", "html"],
  ["/assets/setup.js", "script"],
  ["/assets/setup.css", "css"],
  ["/api/session", "session"],
  ["/api/status", "status"],
  ["/api/doctor", "doctor"],
  ["/api/sample-render", "sample"],
]);

// Event numbers preserve ordering, including overlapping requests to one route.
export function clientSetupTrace() {
  let sequence = 0;
  let domContentLoaded: number | null = null;
  let load: number | null = null;
  const requests = new Map<
    object,
    {
      route: string;
      started: number;
      response: { at: number; status: number } | null;
      outcome: "pending" | "finished" | "failed";
      ended: number | null;
    }
  >();
  return {
    start(request: object, pathname: string) {
      requests.set(request, {
        route: routes.get(pathname) ?? "other",
        started: ++sequence,
        response: null,
        outcome: "pending",
        ended: null,
      });
    },
    respond(request: object, status: number) {
      const entry = requests.get(request);
      if (entry) entry.response = { at: ++sequence, status };
    },
    end(request: object, outcome: "finished" | "failed") {
      const entry = requests.get(request);
      if (!entry) return;
      entry.outcome = outcome;
      entry.ended = ++sequence;
    },
    domContentLoaded() {
      domContentLoaded = ++sequence;
    },
    load() {
      load = ++sequence;
    },
    report() {
      return JSON.stringify({
        domContentLoaded,
        load,
        requests: [...requests.values()],
      });
    },
  };
}
