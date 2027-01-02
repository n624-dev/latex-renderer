import { EventEmitter } from "node:events";
import { vi } from "vitest";
import type { runIngressRuntime } from "../../deploy/scripts/ingress-runtime.mjs";
type Host = Parameters<typeof runIngressRuntime>[2];

export function ingressRuntimeHost(inherited = true) {
  const file = {
    dev: 3n,
    ino: 9n,
    uid: 0n,
    gid: 902n,
    nlink: 1n,
    mode: 0o440n,
    isFile: () => true,
  };
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn<(signal: string) => void>(),
  });
  const host = {
    handle: { fd: 17 },
    inherited,
    fstatSync: vi.fn(() => file),
    lstatSync: vi.fn(() => file),
    heldMutationIdentity: vi.fn<() => Promise<typeof file | null>>(() =>
      Promise.resolve(file),
    ),
    execFileSync: vi.fn<Host["execFileSync"]>(() => "ok"),
    spawn: vi.fn<Host["spawn"]>(() => child),
  };
  return { host, file, child };
}
