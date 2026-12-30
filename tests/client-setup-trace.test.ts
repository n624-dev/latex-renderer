import { expect, it } from "vitest";
import { clientSetupTrace } from "./helpers/client-setup-trace.js";

it("distinguishes pending headers and bodies from failed and finished requests", () => {
  const trace = clientSetupTrace();
  const html = {};
  const script = {};
  const failed = {};
  trace.start(html, "/");
  trace.respond(html, 200);
  trace.start(script, "/assets/setup.js");
  trace.start(failed, "/assets/setup.js");
  trace.end(html, "finished");
  trace.respond(script, 200);
  trace.end(failed, "failed");
  trace.start({}, "/assets/setup.css");
  expect(JSON.parse(trace.report())).toEqual({
    domContentLoaded: null,
    load: null,
    requests: [
      {
        route: "html",
        started: 1,
        response: { at: 2, status: 200 },
        outcome: "finished",
        ended: 5,
      },
      {
        route: "script",
        started: 3,
        response: { at: 6, status: 200 },
        outcome: "pending",
        ended: null,
      },
      {
        route: "script",
        started: 4,
        response: null,
        outcome: "failed",
        ended: 7,
      },
      {
        route: "css",
        started: 8,
        response: null,
        outcome: "pending",
        ended: null,
      },
    ],
  });
});

it("reports lifecycle events and only fixed labels even with sensitive request data", () => {
  const trace = clientSetupTrace();
  const session = {
    url: "http://user:password@example.test/api/session?key=private#token",
    authorization: "Bearer secret",
    body: "private",
  };
  trace.start(session, new URL(session.url).pathname);
  trace.domContentLoaded();
  trace.start({}, "/unknown/private");
  trace.load();
  expect(JSON.parse(trace.report())).toEqual({
    domContentLoaded: 2,
    load: 4,
    requests: [
      {
        route: "session",
        started: 1,
        response: null,
        outcome: "pending",
        ended: null,
      },
      {
        route: "other",
        started: 3,
        response: null,
        outcome: "pending",
        ended: null,
      },
    ],
  });
});
