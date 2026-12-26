import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runGhcrRetention } from "../deploy/scripts/ghcr-retention.mjs";
import {
  advisoryHoldDigests,
  parseAdvisoryCatalog,
} from "../deploy/scripts/security-advisories.mjs";

const digest = (id: number) => `sha256:${id.toString(16).padStart(64, "0")}`;
const manifest = {
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
};
function version(id: number, tags: string[], updated = "2026-08-01T00:00:00Z") {
  return {
    id,
    name: digest(id),
    metadata: { container: { tags } },
    updated_at: updated,
    created_at: updated,
  };
}
type Version = ReturnType<typeof version>;
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
}
function fixture(
  options: {
    mode?:
      "removed" | "404-present" | "404-absent" | "204-present" | "403" | "lag";
    list?: Version[];
    permission?: number;
    onRead?: (list: Version[], count: number) => void;
  } = {},
) {
  const list = structuredClone(
    options.list ?? [
      version(1, ["latest", "2026-09-29"]),
      version(2, ["2026-06-28"]),
      version(5, ["2026-08-30", "weekly-2026-W35"]),
    ],
  );
  let reads = 0,
    lagId: number | undefined,
    lagReads = 0;
  const fetchImpl = vi.fn<typeof fetch>((input, init) => {
    const url = requestUrl(input);
    if (url.includes("state=deleted"))
      return Promise.resolve(
        new Response("[]", { status: options.permission ?? 200 }),
      );
    if (init?.method === "DELETE") {
      const id = Number(url.split("/").at(-1));
      const status = options.mode?.startsWith("404")
        ? 404
        : options.mode === "403"
          ? 403
          : 204;
      if (
        !options.mode ||
        options.mode === "removed" ||
        options.mode === "404-absent"
      )
        list.splice(
          list.findIndex((v) => v.id === id),
          1,
        );
      if (options.mode === "lag") lagId = id;
      return Promise.resolve(new Response(null, { status }));
    }
    reads += 1;
    options.onRead?.(list, reads);
    if (lagId !== undefined && ++lagReads === 3)
      list.splice(
        list.findIndex((v) => v.id === lagId),
        1,
      );
    return Promise.resolve(new Response(JSON.stringify(list)));
  });
  const spawnImpl = vi.fn(() => ({ status: 0 }));
  const readManifestImpl = vi
    .fn<(digest: string) => Promise<unknown>>()
    .mockResolvedValue(manifest);
  const log = vi.fn<(record: Record<string, unknown>) => void>();
  const sleep = vi
    .fn<(ms: number) => Promise<unknown>>()
    .mockResolvedValue(undefined);
  const config = {
    env: {
      GITHUB_TOKEN: "fixture-not-a-secret",
      GHCR_MAINTENANCE_TOKEN: "maintenance-token",
    },
    now: new Date("2026-09-30T12:00:00Z"),
    fetchImpl,
    spawnImpl,
    readManifestImpl,
    readSecurityHolds: () => Promise.resolve(new Set<string>()),
    sleep,
    log,
  };
  return { list, fetchImpl, spawnImpl, readManifestImpl, sleep, log, config };
}
const deleteCalls = (f: ReturnType<typeof fixture>) =>
  f.fetchImpl.mock.calls.filter(([, init]) => init?.method === "DELETE");
const transportError = (code = "ECONNRESET") =>
  Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("fixture-not-a-secret"), { code }),
  });

describe("verified GHCR retention", () => {
  it("requires the locked maintenance job's separate credential for project deletes", async () => {
    const f = fixture();
    for (const credential of [undefined, f.config.env.GITHUB_TOKEN]) {
      const env = { ...f.config.env, GHCR_MAINTENANCE_TOKEN: credential };
      await expect(runGhcrRetention({ ...f.config, env })).rejects.toThrow(
        "dedicated registry maintenance credential",
      );
      expect(deleteCalls(f)).toEqual([]);
      await expect(
        runGhcrRetention({
          ...f.config,
          env: { ...env, GHCR_DRY_RUN: "true" },
        }),
      ).resolves.toMatchObject({ dryRun: true, deletedVersions: 0 });
    }
    await runGhcrRetention(f.config);
    expect(deleteCalls(f)).toHaveLength(1);
    expect(deleteCalls(f)[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer maintenance-token",
    });

    const daily = readFileSync(
      ".github/workflows/renderer-image-daily.yml",
      "utf8",
    );
    const publisher = readFileSync(
      ".github/workflows/renderer-security-advisories.yml",
      "utf8",
    );
    const [build, maintenance] = daily.split("  registry-maintenance:");
    expect(build).not.toMatch(/GHCR_MAINTENANCE_TOKEN|ghcr-retention\.mjs/);
    expect(maintenance).toContain("environment: renderer-registry-maintenance");
    expect(maintenance).toContain("packages: read");
    expect(maintenance).toContain("secrets.GHCR_MAINTENANCE_TOKEN");
    for (const workflow of [maintenance, publisher]) {
      expect(workflow).toContain("group: renderer-base-advisory-retention");
      expect(workflow).toContain("vars.GHCR_RETENTION_CUTOVER_COMPLETE");
    }
  });

  it("backfills historical Base candidates before the first delete and stops on an archive failure", async () => {
    const f = fixture();
    const backfillBaseArchive = vi.fn((candidate: string) => {
      expect(candidate).toBe(digest(2));
      expect(deleteCalls(f)).toEqual([]);
      return Promise.resolve();
    });
    backfillBaseArchive.mockRejectedValueOnce(
      new Error("archive write failed"),
    );
    await expect(
      runGhcrRetention({ ...f.config, backfillBaseArchive }),
    ).rejects.toThrow("archive write failed");
    expect(deleteCalls(f)).toEqual([]);
    await expect(
      runGhcrRetention({ ...f.config, backfillBaseArchive }),
    ).resolves.toMatchObject({ deletedVersions: 1 });
    expect(backfillBaseArchive).toHaveBeenCalledTimes(2);
  });

  it.each([
    "ECONNRESET",
    "ETIMEDOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_CONNECT_TIMEOUT",
  ])(
    "retries transient GET %s without leaking transport details",
    async (code) => {
      const f = fixture();
      f.fetchImpl.mockRejectedValueOnce(transportError(code));
      expect(await runGhcrRetention(f.config)).toMatchObject({
        deletedVersions: 1,
      });
      expect(f.sleep).toHaveBeenCalledExactlyOnceWith(1000);
      expect(f.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "retention_api_retry",
          method: "GET",
          reason: code,
        }),
      );
      expect(JSON.stringify(f.log.mock.calls)).not.toContain(
        "fixture-not-a-secret",
      );
      expect(deleteCalls(f)).toHaveLength(1);
    },
  );

  it("bounds persistent read failures to three requests without mutations", async () => {
    const f = fixture();
    f.fetchImpl.mockRejectedValue(transportError());
    await expect(runGhcrRetention(f.config)).rejects.toThrow("attempt 3/3");
    expect(f.fetchImpl).toHaveBeenCalledTimes(3);
    expect(f.sleep.mock.calls).toEqual([[1000], [2000]]);
    expect(f.spawnImpl).not.toHaveBeenCalled();
    expect(deleteCalls(f)).toHaveLength(0);
  });

  it("retries the entire GET after a truncated response body", async () => {
    const f = fixture();
    f.fetchImpl.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(transportError("UND_ERR_SOCKET"));
          },
        }),
      ),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.sleep).toHaveBeenCalledTimes(1);
  });

  it.each([408, 500, 502, 503, 504])(
    "retries temporary metadata HTTP %s only on GET",
    async (status) => {
      const f = fixture();
      f.fetchImpl.mockResolvedValueOnce(new Response("temporary", { status }));
      expect(await runGhcrRetention(f.config)).toMatchObject({
        deletedVersions: 1,
      });
      expect(f.sleep).toHaveBeenCalledTimes(1);
    },
  );

  it.each([401, 403, 404])(
    "does not retry metadata authorization/identity HTTP %s",
    async (status) => {
      const f = fixture();
      f.fetchImpl.mockResolvedValueOnce(new Response(null, { status }));
      await expect(runGhcrRetention(f.config)).rejects.toThrow(
        `HTTP ${status}`,
      );
      expect(f.fetchImpl).toHaveBeenCalledTimes(1);
      expect(f.sleep).not.toHaveBeenCalled();
      expect(deleteCalls(f)).toHaveLength(0);
    },
  );

  it("honors a short Retry-After but defers long or missing rate-limit waits", async () => {
    const f = fixture();
    f.fetchImpl.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "retry-after": "2" } }),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.sleep).toHaveBeenCalledExactlyOnceWith(2000);
    const longHints: HeadersInit[] = [
      {},
      { "retry-after": "60" },
      { "retry-after": "bad" },
    ];
    for (const headers of longHints) {
      const g = fixture();
      g.fetchImpl.mockResolvedValueOnce(
        new Response(null, { status: 429, headers }),
      );
      await expect(runGhcrRetention(g.config)).rejects.toThrow("deferred");
      expect(g.fetchImpl).toHaveBeenCalledTimes(1);
      expect(g.sleep).not.toHaveBeenCalled();
      expect(deleteCalls(g)).toHaveLength(0);
    }
  });

  it("does not retry TLS verification failures or corrupt JSON", async () => {
    const f = fixture();
    f.fetchImpl.mockRejectedValueOnce(transportError("CERT_HAS_EXPIRED"));
    await expect(runGhcrRetention(f.config)).rejects.toThrow("fetch failed");
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.sleep).not.toHaveBeenCalled();
    const g = fixture();
    g.fetchImpl.mockResolvedValueOnce(new Response("broken JSON"));
    await expect(runGhcrRetention(g.config)).rejects.toThrow();
    expect(g.fetchImpl).toHaveBeenCalledTimes(1);
    expect(deleteCalls(g)).toHaveLength(0);
  });

  it("rejects oversized metadata before parsing or mutation", async () => {
    const f = fixture();
    f.fetchImpl.mockResolvedValueOnce(
      new Response("[]", {
        headers: { "content-length": String(9 * 1024 ** 2) },
      }),
    );
    await expect(runGhcrRetention(f.config)).rejects.toThrow("8 MiB");
    expect(deleteCalls(f)).toHaveLength(0);
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it("rechecks the whole inventory after a retry before DELETE", async () => {
    const f = fixture({
      onRead: (list, count) => {
        if (count === 2) list.push(version(9, ["new-index"]));
      },
    });
    const original = f.fetchImpl.getMockImplementation();
    if (!original) throw new Error("Missing fixture transport");
    let reads = 0;
    f.fetchImpl.mockImplementation((input, init) => {
      if (requestUrl(input).includes("state=active") && ++reads === 2)
        return Promise.reject(transportError());
      return original(input, init);
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "inventory changed",
    );
    expect(f.sleep).toHaveBeenCalledTimes(1);
    expect(deleteCalls(f)).toHaveLength(0);
  });

  it("observes absence after a lost DELETE reply, without resending or claiming confirmed deletion", async () => {
    const f = fixture();
    const original = f.fetchImpl.getMockImplementation();
    if (!original) throw new Error("Missing fixture transport");
    f.fetchImpl.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (init?.method === "DELETE") throw transportError();
      return response;
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
      alreadyAbsentVersions: 1,
    });
    expect(deleteCalls(f)).toHaveLength(1);
    expect(f.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "delete_verified",
        responseConfirmed: false,
        result: "already-absent",
      }),
    );
  });

  it("stops if a lost DELETE reply leaves the candidate present", async () => {
    const f = fixture({ mode: "204-present" });
    const original = f.fetchImpl.getMockImplementation();
    if (!original) throw new Error("Missing fixture transport");
    f.fetchImpl.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (init?.method === "DELETE") throw transportError();
      return response;
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "deletion NOT confirmed",
    );
    expect(deleteCalls(f)).toHaveLength(1);
    expect(
      f.log.mock.calls.some(([r]) => r.event === "retention_complete"),
    ).toBe(false);
  });

  it("does not infer deletion from unreadable inventory after DELETE", async () => {
    const f = fixture();
    const original = f.fetchImpl.getMockImplementation();
    if (!original) throw new Error("Missing fixture transport");
    let deleted = false;
    f.fetchImpl.mockImplementation(async (input, init) => {
      if (deleted) throw transportError();
      const response = await original(input, init);
      if (init?.method === "DELETE") deleted = true;
      return response;
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow("attempt 3/3");
    expect(deleteCalls(f)).toHaveLength(1);
    expect(
      f.log.mock.calls.some(([r]) => r.event === "retention_complete"),
    ).toBe(false);
  });

  it("never retries DELETE on a temporary HTTP failure", async () => {
    const f = fixture();
    const original = f.fetchImpl.getMockImplementation();
    if (!original) throw new Error("Missing fixture transport");
    f.fetchImpl.mockImplementation((input, init) =>
      init?.method === "DELETE"
        ? Promise.resolve(new Response(null, { status: 503 }))
        : original(input, init),
    );
    await expect(runGhcrRetention(f.config)).rejects.toThrow("HTTP 503");
    expect(deleteCalls(f)).toHaveLength(1);
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it("counts only DELETE 204 followed by absence in a readable active inventory", async () => {
    const f = fixture();
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
      alreadyAbsentVersions: 0,
    });
    expect(f.list.map((v) => v.id)).toEqual([1, 5]);
    expect(f.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "delete_response",
        versionId: 2,
        status: 204,
      }),
    );
    expect(f.log).toHaveBeenCalledWith(
      expect.objectContaining({ event: "delete_verified", versionId: 2 }),
    );
  });
  it.each(["404-present", "204-present"] as const)(
    "rejects %s when the version is still active",
    async (mode) => {
      const f = fixture({ mode });
      await expect(runGhcrRetention(f.config)).rejects.toThrow(
        "deletion NOT confirmed",
      );
      expect(f.sleep).toHaveBeenCalledTimes(2);
      expect(
        f.log.mock.calls.some(([r]) => r.event === "retention_complete"),
      ).toBe(false);
    },
  );
  it("does not count an already-absent 404 as a deletion", async () => {
    const f = fixture({ mode: "404-absent" });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
      alreadyAbsentVersions: 1,
    });
  });
  it("allows bounded eventual consistency after 204", async () => {
    const f = fixture({ mode: "lag" });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.sleep).toHaveBeenCalledTimes(2);
  });
  it("fails on deletion denial without logging credentials", async () => {
    const f = fixture({ mode: "403" });
    await expect(runGhcrRetention(f.config)).rejects.toThrow("HTTP 403");
    expect(JSON.stringify(f.log.mock.calls)).not.toContain(
      "fixture-not-a-secret",
    );
  });
  it.each([403, 404])(
    "fails Admin preflight %s before any mutation",
    async (permission) => {
      const f = fixture({ permission });
      await expect(runGhcrRetention(f.config)).rejects.toThrow(
        "package Admin access",
      );
      expect(deleteCalls(f)).toHaveLength(0);
      expect(f.spawnImpl).not.toHaveBeenCalled();
    },
  );
  it("never promotes date tags during maintenance and preserves existing fixed tags", async () => {
    const f = fixture({
      list: [
        version(1, ["latest", "2026-09-29"]),
        version(2, ["2026-09-14", "weekly-2026-W38"]),
        version(5, ["2026-09-15"]),
        version(6, ["2026-02-01", "monthly-2026-02"]),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.list).toEqual([
      version(1, ["latest", "2026-09-29"]),
      version(2, ["2026-09-14", "weekly-2026-W38"]),
      version(6, ["2026-02-01", "monthly-2026-02"]),
    ]);
    expect(f.spawnImpl).not.toHaveBeenCalled();
  });
  it("retains Daily, Weekly and Monthly through their UTC expiry boundaries", async () => {
    const f = fixture({
      list: [
        version(1, ["2027-03-15"]),
        version(2, ["2027-03-14"]),
        version(3, ["2026-12-28", "weekly-2026-W53"]),
        version(4, ["weekly-2026-W52"]),
        version(5, ["monthly-2026-04"]),
        version(6, ["monthly-2026-03"]),
        version(7, [
          "monthly-2026-02",
          "weekly-2027-W10",
          "weekly-2027-W11",
          "weekly-2027-W13",
        ]),
      ],
    });
    const config = { ...f.config, now: new Date("2027-03-28T23:59:59Z") };
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 2,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 2, 3, 5, 7]);

    config.now = new Date("2027-03-29T00:00:00Z");
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 2,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 5, 7]);

    config.now = new Date("2027-04-01T00:00:00Z");
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 2,
    });
    expect(f.list.map(({ id }) => id)).toEqual([7]);
  });
  it("retains one recovery source for an unpinned pre-cutover week in the December 14 dry run", async () => {
    const f = fixture({
      list: Array.from({ length: 7 }, (_, i) =>
        version(i + 1, [`2026-11-${23 + i}`]),
      ),
    });
    const config = { ...f.config, now: new Date("2026-12-14T12:00:00Z") };
    expect(
      await runGhcrRetention({
        ...config,
        env: { ...config.env, GHCR_DRY_RUN: "true" },
      }),
    ).toMatchObject({ plannedVersions: 6, deletedVersions: 0 });
    expect(f.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "retention_plan",
        weeklyRecovery: [
          {
            tag: "weekly-2026-W48",
            source: "2026-11-29",
            versionId: 7,
            digest: digest(7),
          },
        ],
      }),
    );
    expect(f.spawnImpl).not.toHaveBeenCalled();
    expect(deleteCalls(f)).toHaveLength(0);

    await runGhcrRetention(config);
    expect(f.list).toEqual([version(7, ["2026-11-29"])]);
    expect(
      await runGhcrRetention({
        ...config,
        now: new Date("2027-02-21T00:00:00Z"),
      }),
    ).toMatchObject({ deletedVersions: 0 });
    expect(
      await runGhcrRetention({
        ...config,
        now: new Date("2027-02-22T00:00:00Z"),
      }),
    ).toMatchObject({ deletedVersions: 1 });
  });
  it("protects the recorded current period digest while its registry tag is missing", async () => {
    const f = fixture({
      list: [version(1, ["2026-06-27"]), version(2, ["2026-06-28"])],
    });
    await runGhcrRetention({
      ...f.config,
      readPeriodPin: (tag) =>
        Promise.resolve(tag === "monthly-2026-09" ? digest(1) : null),
    });
    expect(f.list.map(({ id }) => id)).toEqual([1]);
  });
  it("protects the publication and reachable children when package tags lag", async () => {
    const f = fixture({
      list: [
        version(1, ["2026-06-27"]),
        version(2, ["2026-06-28"]),
        version(3, []),
      ],
    });
    f.readManifestImpl.mockResolvedValueOnce({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: [{ digest: digest(3) }],
    });
    const config = {
      ...f.config,
      env: { ...f.config.env, GHCR_PUBLICATION_DIGEST: digest(1) },
    };
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 3]);
  });
  it("defers deletion when a just-published digest is missing from the inventory", async () => {
    const f = fixture();
    await expect(
      runGhcrRetention({
        ...f.config,
        env: { ...f.config.env, GHCR_PUBLICATION_DIGEST: digest(9) },
      }),
    ).rejects.toThrow("Published Base missing from GHCR inventory");
    expect(deleteCalls(f)).toHaveLength(0);
  });
  it("stops when a deletion candidate gains a protected tag", async () => {
    const f = fixture({
      onRead: (list, count) => {
        if (count === 2)
          list.find((v) => v.id === 2)?.metadata.container.tags.push("saved");
      },
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "changed since planning",
    );
    expect(deleteCalls(f)).toHaveLength(0);
  });
  it("replans if a new retained index appears after reference checks", async () => {
    const f = fixture({
      onRead: (list, count) => {
        if (count === 2) list.push(version(9, ["new-retained-index"]));
      },
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "inventory changed since reference checks",
    );
    expect(deleteCalls(f)).toHaveLength(0);
  });
  it("removes unsupported legacy Runtime by default, protecting mixed tags", async () => {
    const tag = `runtime-v1-2026-09-05-${"a".repeat(32)}`;
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(3, [tag]),
        version(4, [tag, "saved"]),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedLegacyRuntimeVersions: 1,
    });
    expect(f.list.map((v) => v.id)).toEqual([1, 4]);
  });
  it("supports a diagnostic legacy preservation override", async () => {
    const f = fixture({
      list: [version(3, [`runtime-v1-2026-09-05-${"a".repeat(32)}`])],
    });
    expect(
      await runGhcrRetention({
        ...f.config,
        env: { ...f.config.env, GHCR_PURGE_LEGACY_RUNTIMES: "false" },
      }),
    ).toMatchObject({ deletedVersions: 0 });
  });
  it("prioritizes unsupported Runtime cleanup before dated Base", async () => {
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["2026-08-26"]),
        version(5, ["2026-08-30", "weekly-2026-W35"]),
        version(3, [`runtime-v1-2026-09-05-${"a".repeat(32)}`]),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 2,
    });
    expect(
      deleteCalls(f).map(([input]) =>
        (typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url
        )
          .split("/")
          .at(-1),
      ),
    ).toEqual(["3", "2"]);
  });
  it("protects latest, recent dates, unknown tags and newly requested old dates", async () => {
    const f = fixture({
      list: [
        version(1, ["latest", "2026-08-01"]),
        version(2, ["2026-09-16"]),
        version(3, ["saved"]),
        version(4, ["2026-05-01"], "2026-09-29T00:00:00Z"),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("keeps a revision for 14 days from its publication", async () => {
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["2026-05-01-r2"], "2026-09-16T12:00:00Z"),
        version(3, ["2026-05-01-r3"], "2026-09-14T12:00:00Z"),
        version(4, ["2026-05-01-r4", "monthly-2026-05"]),
        version(5, ["2026-05-01-r1"]),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 2, 4, 5]);
  });
  it("protects both native children while a monthly alias outlives its revision", async () => {
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["2026-01-01-r2", "monthly-2026-01"]),
        version(3, []),
        version(4, []),
        version(5, []),
      ],
    });
    f.readManifestImpl.mockImplementation((ref) =>
      Promise.resolve(
        ref === digest(2)
          ? {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [{ digest: digest(3) }, { digest: digest(4) }],
            }
          : manifest,
      ),
    );
    await runGhcrRetention({
      ...f.config,
      now: new Date("2026-12-31T23:59:59Z"),
    });
    expect(f.list.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    await runGhcrRetention({
      ...f.config,
      now: new Date("2027-01-01T00:00:00Z"),
    });
    expect(f.list.map((item) => item.id)).toEqual([1]);
  });
  it("deletes expired untagged manifests after checking references", async () => {
    const f = fixture({ list: [version(1, ["latest"]), version(4, [])] });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedUntaggedVersions: 1,
    });
    expect(f.readManifestImpl).toHaveBeenCalledTimes(2);
  });
  it("keeps a signed long-lived daily Base and both platform manifests until expiry", async () => {
    const expiry = "2026-10-28T00:00:00.000Z";
    const catalog = parseAdvisoryCatalog(
      JSON.stringify({
        version: 2,
        sourceCommit: "a".repeat(40),
        publishedAt: "2026-08-01T00:00:00.000Z",
        advisories: [
          {
            id: "LR-LONG-LIVED",
            cves: ["CVE-2026-12345"],
            affected: { digests: [digest(7)] },
            fixedDigest: digest(2),
            publishedAt: "2026-08-01T00:00:00.000Z",
            expiresAt: expiry,
          },
        ],
      }),
    );
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["2026-08-01"]),
        version(3, []),
        version(4, []),
        version(5, []),
      ],
    });
    f.readManifestImpl.mockImplementation((ref) =>
      Promise.resolve(
        ref === digest(2)
          ? {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [{ digest: digest(3) }, { digest: digest(4) }],
            }
          : manifest,
      ),
    );
    const config = {
      ...f.config,
      env: { ...f.config.env, GHCR_OWNER: "N624-DEV" },
      readSecurityHolds: ({ now }: { now?: number }) =>
        Promise.resolve(new Set<string>(advisoryHoldDigests(catalog, now))),
    };
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
    expect(
      await runGhcrRetention({ ...config, now: new Date(expiry) }),
    ).toMatchObject({ deletedVersions: 3 });
    expect(f.list.map(({ id }) => id)).toEqual([1]);
  });

  it("retains a keep-tagged index and both native manifests without reading a Git hold", async () => {
    const tag = `advisory-keep-${digest(2).slice(7)}`;
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["2026-08-01", tag]),
        version(3, []),
        version(4, []),
        version(5, []),
      ],
    });
    f.readManifestImpl.mockImplementation((ref) =>
      Promise.resolve(
        ref === digest(2)
          ? {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [{ digest: digest(3) }, { digest: digest(4) }],
            }
          : manifest,
      ),
    );
    const readSecurityHolds = vi.fn(() => Promise.resolve(new Set<string>()));
    const config = {
      ...f.config,
      readSecurityHolds,
      now: new Date("2026-11-10T00:00:00Z"),
    };
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 1,
    });
    expect(f.list.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
    const fixed = f.list.find(({ id }) => id === 2);
    if (!fixed) throw new Error("Missing held Base");
    fixed.metadata.container.tags = ["2026-08-01"];
    expect(await runGhcrRetention(config)).toMatchObject({
      deletedVersions: 3,
    });
  });

  it("stops deletion when signed retention holds cannot be verified", async () => {
    const f = fixture();
    await expect(
      runGhcrRetention({
        ...f.config,
        readSecurityHolds: () =>
          Promise.reject(
            new Error("Cannot verify signed advisory retention holds"),
          ),
      }),
    ).rejects.toThrow("Cannot verify signed advisory retention holds");
    expect(deleteCalls(f)).toEqual([]);
  });
  it("preserves untagged index children transitively", async () => {
    const f = fixture({
      list: [version(1, ["latest"]), version(4, []), version(6, [])],
    });
    f.readManifestImpl.mockImplementation((d) =>
      Promise.resolve(
        d === digest(6)
          ? manifest
          : {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [{ digest: digest(d === digest(1) ? 4 : 6) }],
            },
      ),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("retains both native Base children but collects expired uploads from an abandoned run", async () => {
    const f = fixture({
      list: [
        version(1, ["latest", "2026-09-29"]),
        version(4, []),
        version(6, []),
        version(8, []),
      ],
    });
    f.readManifestImpl.mockImplementation((d) =>
      Promise.resolve(
        d === digest(1)
          ? {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [
                {
                  digest: digest(4),
                  platform: { os: "linux", architecture: "amd64" },
                },
                {
                  digest: digest(6),
                  platform: { os: "linux", architecture: "arm64" },
                },
              ],
            }
          : manifest,
      ),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 1,
      deletedUntaggedVersions: 1,
    });
    expect(deleteCalls(f)).toHaveLength(1);
    expect(deleteCalls(f)[0]?.[0]).toBe(
      "https://api.github.com/users/n624-dev/packages/container/latex-renderer-texlive/versions/8",
    );
  });
  it("preserves untagged attestation subjects", async () => {
    const f = fixture({ list: [version(1, ["latest"]), version(4, [])] });
    f.readManifestImpl.mockImplementation((d) =>
      Promise.resolve(
        d === digest(1)
          ? { ...manifest, subject: { digest: digest(4) } }
          : manifest,
      ),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("preserves a tagged old Base referenced by a retained index", async () => {
    const f = fixture();
    f.readManifestImpl.mockImplementation((d) =>
      Promise.resolve(
        d === digest(1)
          ? {
              schemaVersion: 2,
              mediaType: "application/vnd.oci.image.index.v1+json",
              manifests: [{ digest: digest(2) }],
            }
          : manifest,
      ),
    );
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("stops on invalid manifest data before any DELETE", async () => {
    const f = fixture();
    f.readManifestImpl.mockResolvedValue({ schemaVersion: 99 });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "Invalid/unsupported",
    );
    expect(deleteCalls(f)).toHaveLength(0);
  });
  it("stops on an unreadable active list after DELETE instead of inferring absence", async () => {
    const f = fixture();
    let deleted = false;
    const originalFetch = f.fetchImpl.getMockImplementation();
    if (!originalFetch) throw new Error("Missing fixture transport");
    f.fetchImpl.mockImplementation((input, init) => {
      if (init?.method === "DELETE") deleted = true;
      else if (deleted)
        return Promise.resolve(new Response(null, { status: 403 }));
      return originalFetch(input, init);
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "version list failed: HTTP 403",
    );
    expect(
      f.log.mock.calls.some(([r]) => r.event === "retention_complete"),
    ).toBe(false);
  });
  it("preserves malformed period names as unknown tags", async () => {
    const f = fixture({
      list: [
        version(1, ["latest"]),
        version(2, ["weekly-2026-W00"]),
        version(3, ["weekly-2025-W53"]),
        version(4, ["monthly-2025-13"]),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("stops on missing referenced manifests before DELETE", async () => {
    const f = fixture({ list: [version(1, ["latest"]), version(4, [])] });
    f.readManifestImpl.mockResolvedValue({
      ...manifest,
      subject: { digest: digest(99) },
    });
    await expect(runGhcrRetention(f.config)).rejects.toThrow(
      "missing from inventory",
    );
    expect(deleteCalls(f)).toHaveLength(0);
  });
  it("preserves recent untagged and unreadable ages", async () => {
    const f = fixture({
      list: [
        version(4, [], "2026-09-29T00:00:00Z"),
        version(6, [], "invalid"),
        version(7, ["2026-05-01"], "invalid"),
      ],
    });
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it("dry-run plans without writes or Admin permission", async () => {
    const f = fixture({ permission: 403 });
    expect(
      await runGhcrRetention({
        ...f.config,
        env: { ...f.config.env, GHCR_DRY_RUN: "true" },
      }),
    ).toMatchObject({ dryRun: true, plannedVersions: 1, deletedVersions: 0 });
    expect(f.spawnImpl).not.toHaveBeenCalled();
    expect(deleteCalls(f)).toHaveLength(0);
    expect(f.list).toHaveLength(3);
  });
  it("repeat cleanup does not count already-deleted versions", async () => {
    const f = fixture();
    await runGhcrRetention(f.config);
    expect(await runGhcrRetention(f.config)).toMatchObject({
      deletedVersions: 0,
    });
  });
  it.each([
    { GHCR_DRY_RUN: "yes" },
    { GHCR_OWNER: "../bad" },
    { GHCR_REPOSITORY: "ghcr.io/other/image" },
    { GHCR_OWNER_TYPE: "other" },
    { GHCR_REQUEST_TIMEOUT_SECONDS: "0" },
    { GHCR_PUBLICATION_DIGEST: "invalid" },
  ])("rejects invalid configuration %j before requests", async (env) => {
    const f = fixture();
    await expect(
      runGhcrRetention({ ...f.config, env: { ...f.config.env, ...env } }),
    ).rejects.toThrow();
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });
});
