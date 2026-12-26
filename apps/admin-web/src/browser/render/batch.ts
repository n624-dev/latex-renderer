export async function runBoundedBatch<T>(
  items: readonly T[],
  limit: number,
  operation: (item: T, index: number) => Promise<void>,
  releaseSlot?: (item: T) => boolean,
): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Concurrency limit must be a positive integer");
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      await operation(item, index);
      if (releaseSlot && !releaseSlot(item)) return;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
}
