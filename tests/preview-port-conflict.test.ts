import { describe, expect, it } from "vitest";
import { isAddressInUse } from "../apps/public-web/preview-port-conflict.mjs";

describe("Wrangler preview port conflicts", () => {
  it.each([
    "✘ [ERROR] Address already in use (127.0.0.1:35755).",
    "✘ [ERROR] \u001b[1mAddress already in use (127.0.0.1:35755).\u001b[0m",
    "Error: listen EADDRINUSE: address already in use 127.0.0.1:35755",
  ])("recognizes a bind failure in %s", (output) => {
    expect(isAddressInUse(output)).toBe(true);
  });

  it.each([
    "✘ [ERROR] Could not resolve the Worker entry point",
    "Error: listen EACCES: permission denied 127.0.0.1:35755",
    "",
  ])("leaves other startup failures fatal (%s)", (output) => {
    expect(isAddressInUse(output)).toBe(false);
  });
});
