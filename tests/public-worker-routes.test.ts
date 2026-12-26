import { describe, expect, it } from "vitest";
import { PUBLIC_ORIGIN } from "../packages/shared/src/version.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import {
  desiredPublicWorkerPatterns,
  planPublicWorkerRoutes,
} from "../deploy/scripts/sync-public-worker-routes.mjs";

describe("public Worker Route reconciliation", () => {
  const hostname = "latex.example.com";
  const script = "latex-renderer-public-web";
  const patterns = desiredPublicWorkerPatterns(hostname);
  const options = { patterns, script };

  it("routes the policies, localized homes and sitemap only on the official host", () => {
    const host = new URL(PUBLIC_ORIGIN).hostname;
    const official = desiredPublicWorkerPatterns(host);
    const paths = [
      "/sitemap.xml",
      ...displayLocales.map((locale) => `/${locale}/`),
    ];
    for (const prefix of ["", "/ja", "/en"])
      for (const slug of ["privacy", "terms"])
        paths.push(`${prefix}/${slug}`, `${prefix}/${slug}/*`);
    for (const path of paths) {
      expect(official).toContain(host + path);
      expect(patterns).not.toContain(hostname + path);
    }
    expect(official).not.toContain(`${host}/en/*`);
  });

  it("adds only the explicit public paths and preserves unrelated routes", () => {
    const gateway = {
      id: "gateway",
      pattern: `${hostname}/api/v1/render-tickets`,
      script: "latex-renderer-gateway",
    };
    const plan = planPublicWorkerRoutes([gateway], options);

    expect(plan.create).toEqual(patterns);
    expect(plan.remove).toEqual([]);
    expect(plan.create).not.toContain(`${hostname}/*`);
  });

  it("removes drift owned by the public Worker without touching Gateway routes", () => {
    const stale = {
      id: "stale",
      pattern: `${hostname}/old-public/*`,
      script,
    };
    const gateway = {
      id: "gateway",
      pattern: `${hostname}/api/v1/health`,
      script: "latex-renderer-gateway",
    };
    const existing = patterns.map((pattern, index) => ({
      id: String(index),
      pattern,
      script,
    }));

    expect(
      planPublicWorkerRoutes([...existing, stale, gateway], options),
    ).toEqual({
      create: [],
      remove: [stale],
    });
  });

  it("refuses to replace a route assigned to another Worker", () => {
    expect(() =>
      planPublicWorkerRoutes(
        [
          {
            id: "conflict",
            pattern: `${hostname}/`,
            script: "someone-else",
          },
        ],
        options,
      ),
    ).toThrow("owned by another script");
  });

  it("plans a reversible rollback for only the public Worker", () => {
    const publicRoute = {
      id: "public",
      pattern: `${hostname}/`,
      script,
    };
    const gateway = {
      id: "gateway",
      pattern: `${hostname}/api/v1/health`,
      script: "latex-renderer-gateway",
    };

    expect(
      planPublicWorkerRoutes([publicRoute, gateway], {
        ...options,
        enabled: false,
      }),
    ).toEqual({
      create: [],
      remove: [publicRoute],
    });
  });
});
