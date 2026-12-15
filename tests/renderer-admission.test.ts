import { describe, expect, it } from "vitest";
import {
  assessHostResources,
  resourceWaitMessage,
} from "../apps/renderer-worker/src/admission.js";
import { parseHostResourceWait } from "../packages/contracts/src/host-resource-wait.js";
describe("host render admission", () => {
  const ready = {
    availableBytes: 2048,
    memoryStallPercent: 0,
    ioStallPercent: 0,
  };
  it("admits a render only when the required headroom is available", () => {
    expect(assessHostResources(ready, 2048)).toBe("ready");
    expect(assessHostResources(ready, 2049)).toBe("memory_low");
  });
  it("does not interpret missing metrics as spare capacity", () => {
    expect(assessHostResources({ ...ready, availableBytes: null }, 1)).toBe(
      "metrics_unavailable",
    );
  });
  it("waits for severe memory or I/O stalls even if MemAvailable is sufficient", () => {
    expect(assessHostResources({ ...ready, memoryStallPercent: 10 }, 1)).toBe(
      "memory_pressure",
    );
    expect(assessHostResources({ ...ready, ioStallPercent: 50 }, 1)).toBe(
      "io_pressure",
    );
  });
  it("stores the wait reason and numbers as a language-neutral record", () => {
    const message = resourceWaitMessage(
      "memory_low",
      { ...ready, availableBytes: 700 * 1024 ** 2 + 1 },
      832 * 1024 ** 2 - 1,
      true,
    );
    expect(message).toBe(
      "Waiting for host resources (reason=memory_low; availableMiB=700; requiredMiB=832; longWait=true). The Job has waited a long time; waiting alone does not fail it. Cancel it if it is no longer needed.",
    );
    expect(parseHostResourceWait(message)).toEqual({
      reason: "memory_low",
      availableMiB: 700,
      requiredMiB: 832,
      longWait: true,
    });
    expect(
      parseHostResourceWait(resourceWaitMessage("io_pressure", ready, 1, false)),
    ).toEqual({
      reason: "io_pressure",
      availableMiB: 0,
      requiredMiB: 1,
      longWait: false,
    });
    expect(
      parseHostResourceWait(
        resourceWaitMessage(
          "metrics_unavailable",
          { ...ready, availableBytes: null },
          1,
          false,
        ),
      ),
    ).toMatchObject({ reason: "metrics_unavailable", availableMiB: null });
    expect(resourceWaitMessage("ready", ready, 1, false)).toBe("");
    expect(message).not.toMatch(/[^\x20-\x7e]/);
  });
});
