import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import { afterEach, type Mock, vi } from "vitest";
import { inspectionFrame } from "@latex-renderer/database/font-handoff";
import type { FontInspection } from "@latex-renderer/contracts/font-supply";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import type { WorkerConfig } from "../../apps/renderer-worker/src/config.js";
import * as docker from "../../apps/renderer-worker/src/docker.js";
import { defined } from "./assert-defined.js";

const start: Mock = vi.hoisted(() => vi.fn());
export { start };
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (command: string, ...args: unknown[]): unknown =>
      command === "/usr/bin/flock"
        ? Reflect.apply(actual.spawn, actual, [command, ...args])
        : start(command, ...args),
  };
});

afterEach(() => {
  start.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

export function loadRuntime(root: string, image: string) {
  const state = join(root, "state.json");
  const env = join(root, "renderer.env");
  writeFileSync(state, JSON.stringify({ current: { runtimeImageId: image } }));
  writeFileSync(env, "RENDERER_IMAGE=" + image);
  const config: WorkerConfig = {
    ...DEFAULT_RESOURCE_LIMITS,
    databasePath: join(root, "renderer.db"),
    storageRoot: root,
    workerId: "worker",
    image,
    rendererEnvironmentFile: env,
    imageManagerStatePath: state,
    runtimeActivationJournal: join(root, "activating"),
    seccompProfile: resolve("deploy/security/seccomp.json"),
    apparmorProfile: undefined,
    containerUid: 10000,
    containerGid: 10000,
    maxOutputBytes: 1024,
    maxOutputFileCount: 10,
    maxOutputDirectoryCount: 10,
    maxLogBytes: 1024,
    maxSvgObjects: 10,
    maxSvgBytes: 1024,
    maxSvgTotalBytes: 1024,
    svgConversionTimeoutSeconds: 1,
    jobTimeoutMs: 60000,
  };
  vi.stubEnv(
    "DOCKER_HOST",
    "unix:///run/user/" + String(process.getuid?.()) + "/docker.sock",
  );
  vi.stubEnv("DOCKER_CONTEXT", undefined);
  vi.spyOn(docker, "runDocker").mockImplementation(([command]) =>
    Promise.resolve(
      command === "info"
        ? '["name=seccomp,profile=builtin","name=rootless"]\ntrue true\n'
        : "c".repeat(64),
    ),
  );
  const cleanup = vi
    .spyOn(docker, "dockerStopVerified")
    .mockResolvedValue(undefined);
  return { config, env, cleanup };
}

const cache = Buffer.from("opaque reader cache");

// Keep the real B16 host exchange, receipt checks and cleanup. Only the
// isolated peer is synthetic. It cannot see the second write before warmup.
export function reader(
  f: {
    approved: { engine: string };
    inspections: Pick<FontInspection, "filename" | "output" | "faces">[];
  },
  options: {
    replay?: Buffer;
    changeCache?: boolean;
    beforeWarm?: () => void;
    afterToken?: () => void;
  } = {},
) {
  const xe = f.approved.engine === "xelatex";
  const hashes = f.inspections.map(({ output }) =>
    Buffer.from(output.sha256, "hex"),
  );
  const names = f.inspections.map(
    ({ output }) => "lr" + output.sha256 + ".ttf",
  );
  const warmed = xe
    ? Buffer.concat([
        Buffer.from("xelatex-fc-v1\n"),
        ...hashes,
        Buffer.from(names.join("\0") + "\0"),
        cache,
      ])
    : hashes.length === 1
      ? cache
      : Buffer.concat(
          hashes.flatMap((hash) => [
            hash,
            Buffer.from([0, 0, 0, cache.length]),
            cache,
          ]),
        );
  const header = Buffer.alloc(4);
  header.writeUInt32BE(warmed.length);
  const observed = structuredClone(f.inspections);
  const writes: Buffer[] = [];
  const child = new EventEmitter(),
    stdout = new EventEmitter();
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, done) {
      writes.push(chunk);
      done();
      if (writes.length === 1) {
        options.beforeWarm?.();
        stdout.emit("data", Buffer.concat([header, warmed]));
      }
    },
  });
  stdin.once("finish", () => {
    options.afterToken?.();
    const body = Buffer.from(
      observed
        .map(({ filename, output, faces }) =>
          inspectionFrame(filename.slice(-3), output, faces),
        )
        .join("\n"),
    );
    const receipt = createHash("sha256");
    if (xe) {
      receipt.update("xelatex-xdv7\0");
      for (const name of names) receipt.update("/tmp/fonts/" + name + "#0\n");
    }
    const digest = receipt
      .update(options.replay ?? defined(writes[1]))
      .update(options.changeCache ? cache : warmed)
      .update(body)
      .digest();
    stdout.emit("data", Buffer.concat([digest, body]));
    child.emit("close", 0, null);
  });
  const kill = vi.fn(() => child.emit("close", null, "SIGKILL"));
  start.mockReturnValueOnce(
    Object.assign(child, { stdin, stdout, stderr: new EventEmitter(), kill }),
  );
  return { warmed, writes, observed, kill };
}
