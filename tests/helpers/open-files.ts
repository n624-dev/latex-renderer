import { readdir, readlink } from "node:fs/promises";
import { expect, vi } from "vitest";

/** No descriptor below the storage root stays open once requests settle. */
export async function expectNoOpenFiles(root: string): Promise<void> {
  // A file stream opens asynchronously, so let pending opens finish first.
  for (let turn = 0; turn < 5; turn++)
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  await vi.waitFor(async () => {
    const open: string[] = [];
    for (const descriptor of await readdir("/proc/self/fd")) {
      const target = await readlink(`/proc/self/fd/${descriptor}`).catch(
        () => "",
      );
      if (target.startsWith(root)) open.push(target);
    }
    expect(open).toEqual([]);
  });
}
