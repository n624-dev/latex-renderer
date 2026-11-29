export function unifiedDiff(original: string, updated: string): string {
  if (original === updated) return "";
  const before = original.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const after = updated.match(/[^\n]*\n|[^\n]+/g) ?? [];
  let start = 0;
  while (
    start < Math.min(before.length, after.length) &&
    before[start] === after[start]
  )
    start++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > start &&
    afterEnd > start &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd--;
    afterEnd--;
  }

  const beforeCount = beforeEnd - start;
  const afterCount = afterEnd - start;
  const lines = [
    `@@ -${beforeCount ? start + 1 : start},${beforeCount} +${afterCount ? start + 1 : start},${afterCount} @@\n`,
  ];
  const append = (prefix: string, line: string) => {
    lines.push(prefix + line);
    if (!line.endsWith("\n")) lines.push("\n\\ No newline at end of file\n");
  };

  // Match interior context within a fixed work budget. Above it, the hunk is
  // an exact replacement of the range between the common prefix and suffix.
  const width = afterCount + 1;
  const cells = (beforeCount + 1) * width;
  if (beforeCount === 0 || afterCount === 0 || cells > 250_000) {
    for (let i = start; i < beforeEnd; i++) append("-", before[i]!);
    for (let i = start; i < afterEnd; i++) append("+", after[i]!);
  } else {
    const lengths = new Uint32Array(cells);
    for (let i = beforeCount - 1; i >= 0; i--)
      for (let j = afterCount - 1; j >= 0; j--) {
        const cell = i * width + j;
        lengths[cell] =
          before[start + i] === after[start + j]
            ? lengths[cell + width + 1]! + 1
            : Math.max(lengths[cell + width]!, lengths[cell + 1]!);
      }
    let i = 0;
    let j = 0;
    while (i < beforeCount || j < afterCount) {
      const cell = i * width + j;
      if (
        i < beforeCount &&
        j < afterCount &&
        before[start + i] === after[start + j]
      ) {
        append(" ", before[start + i++]!);
        j++;
      } else if (
        i < beforeCount &&
        (j === afterCount || lengths[cell + width]! >= lengths[cell + 1]!)
      ) {
        append("-", before[start + i++]!);
      } else {
        append("+", after[start + j++]!);
      }
    }
  }
  return lines.join("");
}
