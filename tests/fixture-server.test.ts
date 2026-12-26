import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import { startFixtureServer } from "./helpers/fixture-server.js";

it("replaces only a port that the child failed to bind", async () => {
  const held = createServer().listen(0, "127.0.0.1");
  await once(held, "listening");
  const address = held.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture address");
  try {
    const { child, port } = await startFixtureServer(
      (port) =>
        spawn(process.execPath, [
          "-e",
          `require("node:net").createServer().listen(${port}, "127.0.0.1", () => console.log("ready"))`,
        ]),
      "ready",
      address.port,
    );
    try {
      expect(port).not.toBe(address.port);
      expect(port).toBeLessThan(32_768);
    } finally {
      child.kill();
      await once(child, "close");
    }
  } finally {
    held.close();
  }
});

it("reports a listener permission failure without another launch", async () => {
  const launch = vi.fn(() =>
    spawn(process.execPath, ["-e", 'throw Error("listen EACCES")']),
  );
  await expect(startFixtureServer(launch, "ready")).rejects.toThrow(
    "listen EACCES",
  );
  expect(launch).toHaveBeenCalledOnce();
});
