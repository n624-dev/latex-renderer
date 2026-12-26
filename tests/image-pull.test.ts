import { expect, it, vi } from "vitest";
import {
  retryImagePull,
  transientPullFailure,
} from "../deploy/scripts/image-pull.mjs";

const interrupted =
  "failed to copy: read tcp 192.0.2.1:49368->192.0.2.2:443: read: connection reset by peer\n\n";

it.each([
  interrupted,
  'Error response from daemon: Get "https://ghcr.io/v2/": net/http: TLS handshake timeout',
  'Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded',
  "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable",
  'Error response from daemon: Get "https://registry.example/v2/signature/forbidden/manifests/latest": net/http: TLS handshake timeout',
  "failed to copy: httpReadSeeker: failed open: unexpected status code from GET request to https://ghcr.io/v2/blob: 502 Bad Gateway",
  "Error response from daemon: unexpected status from HEAD request: 503 Service Unavailable",
  "unexpected EOF",
])("retries an interrupted pull: %s", (message) => {
  expect(transientPullFailure(message)).toBe(true);
});

it.each([
  "",
  "Error response from daemon: manifest unknown",
  "Error response from daemon: unauthorized: authentication required",
  "Error response from daemon: received unexpected HTTP status: 403 Forbidden",
  "Error response from daemon: unexpected status from HEAD request: 403 Forbidden",
  "failed to register layer: write /usr/lib/x: no space left on device",
  "Error response from daemon: failed to register layer: unexpected EOF",
  "Error response from daemon: failed to verify digest: EOF",
  "permission denied: EOF",
  "filesystem layer verification failed for digest sha256:aaaa",
  "x509: certificate signed by unknown authority",
  `${interrupted}Error response from daemon: manifest unknown`,
])("keeps a final pull error: %s", (message) => {
  expect(transientPullFailure(message)).toBe(false);
});

it.each([
  [1, interrupted, 2],
  [3, interrupted, 3],
  [3, "Error response from daemon: manifest unknown", 1],
] as const)(
  "stops after %i failures ending in %j",
  async (failures, message, attempts) => {
    const wait = vi.fn(() => Promise.resolve());
    const report = vi.fn();
    let calls = 0;
    const pull = retryImagePull(
      (stderr) => {
        calls += 1;
        if (calls > failures) return Promise.resolve("pulled");
        for (const part of [message.slice(0, 20), message.slice(20)])
          stderr(part);
        return Promise.reject(new Error("exit 1"));
      },
      { wait, report },
    );
    if (failures < attempts) await expect(pull).resolves.toBe("pulled");
    else await expect(pull).rejects.toThrow("exit 1");
    expect(calls).toBe(attempts);
    expect(wait.mock.calls).toEqual([[5_000], [10_000]].slice(0, attempts - 1));
    expect(report).toHaveBeenCalledTimes(attempts - 1);
  },
);
