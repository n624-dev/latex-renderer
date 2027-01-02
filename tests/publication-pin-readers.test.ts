import { afterEach, expect, it, vi } from "vitest";
import {
  InvalidPublicationPin,
  publicationPinReaders,
} from "../deploy/scripts/ghcr-base-publication.mjs";
import { InvalidPublicationEvidence } from "../deploy/ci/daily-tex-review.mjs";
import { pinnedTexIndexes } from "../deploy/ci/pinned-tex-index.mjs";

const api = "https://api.github.com/repos/n624-dev/latex-renderer/git/";
const day = "2026-03-01";
const name = "ghcr-daily/" + day;
const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);
const ref = (tag = name) => ({
  ref: "refs/tags/" + tag,
  object: { type: "tag", sha },
});
const record = (tag = name) => ({
  tag,
  sha,
  message: digest + "\n",
  object: { type: "commit", sha: "c".repeat(40) },
});
function sequence(...responses: Response[]) {
  return vi.fn<typeof fetch>(() => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return Promise.resolve(response);
  });
}
afterEach(() => {
  vi.useRealTimers();
});

it("exposes only fixed-repository reads and validates names before sending GETs", async () => {
  for (const [kind, tag, path] of [
    ["daily", day, name],
    ["revision", day + "-r2", "ghcr-revision/" + day + "-r2"],
    ["period", "weekly-2026-W09", "ghcr-period/weekly-2026-W09"],
    ["period", "monthly-2026-03", "ghcr-period/monthly-2026-03"],
  ] as const) {
    const fetchImpl = sequence(
      Response.json(ref(path)),
      Response.json(record(path)),
    );
    const pins = publicationPinReaders({ fetchImpl, now: () => 0 });
    expect(Object.keys(pins[kind])).toEqual(["read"]);
    expect(await pins[kind].read(tag)).toBe(digest);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      api + "ref/tags/" + path,
      api + "tags/" + sha,
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({ method: "GET", redirect: "error" });
      expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      expect(init?.signal).toBe(fetchImpl.mock.calls[0]?.[1]?.signal);
    }
  }
  const fetchImpl = sequence();
  const pins = publicationPinReaders({ fetchImpl });
  for (const [kind, tag] of [
    ["daily", "2026-02-30"],
    ["daily", day + "-r2"],
    ["revision", day],
    ["period", "weekly-2026-W99"],
    ["period", "latest"],
    ["daily", "https://example.invalid"],
  ] as const)
    await expect(pins[kind].read(tag)).rejects.toBeInstanceOf(
      InvalidPublicationPin,
    );
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("distinguishes an absent ref from a dangling object, malformed proof and transport failure", async () => {
  const absent = () => new Response(null, { status: 404 });
  const fetchImpl = sequence(absent(), new Response(null, { status: 503 }));
  const pins = publicationPinReaders({ fetchImpl });
  expect(await pins.daily.read(day)).toBeNull();
  await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  for (const responses of [
    [Response.json(ref("wrong"))],
    [Response.json({ ...ref(), object: { type: "tag", sha: [sha] } })],
    [Response.json(ref()), absent()],
    [Response.json(ref()), Response.json({ ...record(), sha: "f".repeat(40) })],
    [Response.json(ref()), Response.json(record("other"))],
    [
      Response.json(ref()),
      Response.json({ ...record(), object: { type: "commit", sha: "bad" } }),
    ],
    [
      Response.json(ref()),
      Response.json({ ...record(), message: digest + " private" }),
    ],
    [new Response("{")],
    [new Response(" ".repeat(65537))],
  ]) {
    const request = sequence(...responses);
    await expect(
      publicationPinReaders({ fetchImpl: request }).daily.read(day),
    ).rejects.toBeInstanceOf(InvalidPublicationPin);
    expect(request).toHaveBeenCalledTimes(responses.length);
  }
  const indexes = pinnedTexIndexes(
    publicationPinReaders({ fetchImpl: sequence(Response.json(ref("wrong"))) }),
  );
  indexes.retain({ digest, bytes: "{}" }, day);
  const native = {
    digest,
    architecture: "amd64" as const,
    manifestDigest: "sha256:" + "1".repeat(64),
    configDigest: "sha256:" + "2".repeat(64),
  };
  await expect(indexes.reader([native])(native)).rejects.toBeInstanceOf(
    InvalidPublicationEvidence,
  );
});

it("stops all pin namespaces on rate limits, including exhausted quota on successful responses", async () => {
  for (const response of [
    new Response(null, { status: 429 }),
    new Response(null, { status: 403, headers: { "retry-after": "60" } }),
    Response.json(ref(), { headers: { "x-ratelimit-remaining": "0" } }),
  ]) {
    const fetchImpl = sequence(response);
    const pins = publicationPinReaders({ fetchImpl });
    await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
    await expect(pins.period.read("monthly-2026-03")).rejects.toThrow(
      "unavailable",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  }
  const fetchImpl = sequence(
    Response.json(ref()),
    Response.json(record(), { headers: { "x-ratelimit-remaining": "0" } }),
  );
  const pins = publicationPinReaders({ fetchImpl });
  expect(await pins.daily.read(day)).toBe(digest);
  await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("counts both requests and streamed bodies against a single per-pin deadline", async () => {
  let clock = 0;
  const fetchImpl = vi.fn<typeof fetch>(() => {
    if (!clock) {
      clock = 3200;
      return Promise.resolve(Response.json(ref()));
    }
    return Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              clock += 1800;
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify(record())),
              );
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      ),
    );
  });
  const pins = publicationPinReaders({ fetchImpl, now: () => clock });
  await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  expect(fetchImpl.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("starts the aggregate clock lazily and prevents a second GET after the batch deadline", async () => {
  let clock = 0;
  const fetchImpl = vi.fn<typeof fetch>(() => {
    if (clock === 90000)
      return Promise.resolve(new Response(null, { status: 404 }));
    clock += 200;
    return Promise.resolve(Response.json(ref()));
  });
  const pins = publicationPinReaders({ fetchImpl, now: () => clock });
  clock = 90000;
  expect(await pins.period.read("monthly-2026-03")).toBeNull();
  clock += 29900;
  await expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  await expect(pins.revision.read(day + "-r2")).rejects.toThrow("unavailable");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("cancels stalled bodies and pending requests even when injected fetch ignores abort", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const fetchImpl = sequence(
    Response.json(ref()),
    new Response(new ReadableStream<Uint8Array>({ cancel })),
  );
  const pins = publicationPinReaders({ fetchImpl, now: () => 0 });
  const pending = expect(pins.daily.read(day)).rejects.toThrow("unavailable");
  await vi.advanceTimersByTimeAsync(5000);
  await pending;
  expect(cancel).toHaveBeenCalledTimes(1);
  const controller = new AbortController();
  const stuck = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
  const aborted = publicationPinReaders({
    fetchImpl: stuck,
    signal: controller.signal,
  });
  const request = aborted.daily.read(day);
  controller.abort();
  await expect(request).rejects.toThrow("unavailable");
  await expect(aborted.daily.read(day)).rejects.toThrow("unavailable");
  expect(stuck).toHaveBeenCalledTimes(1);
  expect(stuck.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});
