import { readdir } from "node:fs/promises";
import { join } from "node:path";

export async function zipIntakeWorkspaces(
  storageRoot: string,
): Promise<string[]> {
  const root = join(storageRoot, ".zip-intake");
  const slots = await readdir(root).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const workspaces = await Promise.all(
    slots
      .filter((slot) => /^\d+$/.test(slot))
      .map(async (slot) => {
        const directory = join(root, slot);
        return (await readdir(directory)).includes("work")
          ? [join(directory, "work")]
          : [];
      }),
  );
  return workspaces.flat();
}
