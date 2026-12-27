import type { Context, MiddlewareHandler } from "hono";
import {
  matchesReadTag,
  readTag,
} from "../../../../deploy/scripts/conditional-read.mjs";
import type { AppActor } from "../types.js";

export function authenticatedActor<T extends AppActor>(
  c: Context,
  actor: T,
): T {
  c.set("readActor", actor);
  return actor;
}

function statusSnapshot(body: string) {
  const status = JSON.parse(body) as {
    health?: { checkedAt?: string };
    rendering?: {
      admission?: { ageSeconds?: number };
    };
  };
  // Keep the measurement time, freshness and transition times. Only the
  // time of this request and the age derived from it are volatile. Screens
  // display the waiting time, so a waiting job is a change.
  delete status.health?.checkedAt;
  delete status.rendering?.admission?.ageSeconds;
  return JSON.stringify(status);
}

// Run after the complete handler, including ownership, limits and auditing.
// Session establishment has no readActor. Never buffer downloads or Draft files.
export function conditionalRead(writeEnabled: boolean): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const actor = c.get("readActor") as AppActor | undefined;
    if (
      !actor ||
      c.req.method !== "GET" ||
      c.res.status !== 200 ||
      !c.res.headers.get("Content-Type")?.startsWith("application/json") ||
      c.res.headers.has("Content-Disposition") ||
      /\/(?:artifacts|previews|draft|downloads)(?:\/|$)/.test(c.req.path)
    )
      return;
    const body = await c.res.text();
    const tag = readTag(
      [actor, writeEnabled, c.req.url],
      c.req.path.endsWith("/system/status")
        ? statusSnapshot(body)
        : /\/jobs\/job_[a-f0-9]{32}$/.test(c.req.path)
          ? JSON.stringify({
              ...(JSON.parse(body) as object),
              observedAt: undefined,
            })
          : c.req.path.endsWith("/storage-usage")
            ? JSON.stringify({
                ...(JSON.parse(body) as object),
                measuredAt: undefined,
              })
            : body,
    );
    const unchanged = matchesReadTag(c.req.header("If-None-Match"), tag);
    c.res = new Response(unchanged ? null : body, {
      status: unchanged ? 304 : 200,
      headers: c.res.headers,
    });
    c.res.headers.set("ETag", tag);
    if (unchanged) {
      c.res.headers.delete("Content-Type");
      c.res.headers.delete("Content-Length");
    }
  };
}
