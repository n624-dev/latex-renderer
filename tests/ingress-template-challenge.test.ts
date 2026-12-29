import { expect, it, vi } from "vitest";
import {
  ingressTemplateChallenge,
  renderIngressCandidate,
  renderLegacyIngressNginx,
} from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import { custom, lan } from "./fixtures/online-ingress.js";

vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  let counter = 0;
  return {
    ...crypto,
    randomBytes: (size: number) => Buffer.alloc(size, ++counter),
  };
});

const header = "X-Latex-Renderer-Template";
const denial = (...values: string[]) => ({
  status: 421,
  headers: { [header.toLowerCase()]: values },
});

it.each([custom, lan])(
  "binds $tlsProvider challenges to production across candidate ports",
  (review) => {
    const first = ingressTemplateChallenge(review);
    const [marker = "", nonce = ""] = first.headers[header].split(":");
    expect(marker).toMatch(/^[0-9a-f]{64}$/);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    const { nginx } = generateManagedIngressFiles(review);
    for (const bytes of [
      nginx,
      renderIngressCandidate(review, 50000),
      renderIngressCandidate(review, 51000),
    ]) {
      expect(bytes.split(marker)).toHaveLength(2);
      expect(bytes).not.toContain(nonce);
    }
    const legacy = renderLegacyIngressNginx(review);
    expect(legacy).not.toContain(header);
    expect(legacy).not.toContain(marker);
    const next = ingressTemplateChallenge(review);
    expect(next.headers[header].split(":")[0]).toBe(marker);
    expect(first.matches(denial(nonce))).toBe(true);
    expect(first.matches(denial(nonce))).toBe(false);
    expect(next.matches(denial(nonce))).toBe(false);
  },
);

it("rejects missing, ambiguous, stale and non-denial evidence on the first attempt", () => {
  for (const fault of ["missing", "duplicate", "marker", "extra", "status"]) {
    const challenge = ingressTemplateChallenge(custom);
    const [marker = "", nonce = ""] = challenge.headers[header].split(":");
    const response =
      fault === "missing"
        ? { status: 421, headers: {} }
        : fault === "duplicate"
          ? denial(nonce, nonce)
          : fault === "marker"
            ? denial(marker)
            : fault === "extra"
              ? denial(nonce + "x")
              : { ...denial(nonce), status: 200 };
    expect(challenge.matches(response)).toBe(false);
    expect(challenge.matches(denial(nonce))).toBe(false);
  }
  const clock = vi.spyOn(globalThis.performance, "now").mockReturnValue(100);
  try {
    const challenge = ingressTemplateChallenge(custom);
    clock.mockReturnValue(12100);
    expect(challenge.matches(denial(challenge.headers[header].slice(65)))).toBe(
      false,
    );
  } finally {
    clock.mockRestore();
  }
});
