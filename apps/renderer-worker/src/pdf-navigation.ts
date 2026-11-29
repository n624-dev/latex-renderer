const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const reference = (value: unknown): value is string =>
  typeof value === "string" && /^\d+ \d+ R$/.test(value);
const named = (value: unknown): value is string =>
  typeof value === "string" && /^(?:\/|[ubn]:)/.test(value);
const destinationSizes = new Map([
  ["/XYZ", 5],
  ["/Fit", 2],
  ["/FitH", 3],
  ["/FitV", 3],
  ["/FitR", 6],
  ["/FitB", 2],
  ["/FitBH", 3],
  ["/FitBV", 3],
]);

export function readPdfNavigation(text: string) {
  let data;
  try {
    data = record(JSON.parse(text));
  } catch {
    return undefined;
  }
  const objects = record(array(data?.qpdf)[1]);
  if (
    data?.version !== 2 ||
    !objects ||
    !Array.isArray(data.pages) ||
    !Array.isArray(data.outlines)
  )
    return undefined;

  const dereference = (value: unknown) =>
    reference(value) ? record(objects[`obj:${value}`])?.value : value;
  const dictionary = (value: unknown) => record(dereference(value));
  const catalog = dictionary(record(record(objects.trailer)?.value)?.["/Root"]);
  if (!catalog) return undefined;

  const pages = new Map<string, number>();
  for (const entry of data.pages as unknown[]) {
    const page = record(entry);
    if (!reference(page?.object) || typeof page.pageposfrom1 !== "number")
      return undefined;
    pages.set(page.object, page.pageposfrom1);
  }
  const destinations = new Map(
    Object.entries(dictionary(catalog["/Dests"]) ?? {}),
  );
  const nodes = [dictionary(catalog["/Names"])?.["/Dests"]];
  const seen = new Set<object>();
  const treeEntries = (value: unknown) => {
    const entries = array(dereference(value));
    if (seen.has(entries)) return [];
    seen.add(entries);
    return entries;
  };
  while (nodes.length) {
    const node = dictionary(nodes.pop());
    if (!node || seen.has(node)) continue;
    seen.add(node);
    for (const child of treeEntries(node["/Kids"])) nodes.push(child);
    const pairs = treeEntries(node["/Names"]);
    for (let i = 0; i < pairs.length; i += 2) {
      const name = dereference(pairs[i]);
      if (named(name)) destinations.set(name, pairs[i + 1]);
    }
  }

  const broken = (
    reason:
      "missing_named_destination" | "missing_page" | "invalid_destination",
  ) => ({ status: "broken", reason }) as const;
  const explicitDestination = (value: unknown) => {
    const dest = array(dereference(record(value)?.["/D"] ?? value));
    const mode = dereference(dest[1]);
    if (typeof mode !== "string" || destinationSizes.get(mode) !== dest.length)
      return broken("invalid_destination");
    const page = typeof dest[0] === "string" ? pages.get(dest[0]) : undefined;
    return page === undefined
      ? broken("missing_page")
      : { status: "resolved" as const, page };
  };
  const localDestination = (item: Record<string, unknown>) => {
    const action = dictionary(item["/A"]);
    if (!("/Dest" in item) && dereference(action?.["/S"]) !== "/GoTo")
      return null;
    const dest = dereference("/Dest" in item ? item["/Dest"] : action?.["/D"]);
    if (!named(dest)) return explicitDestination(dest);
    return destinations.has(dest)
      ? explicitDestination(dereference(destinations.get(dest)))
      : broken("missing_named_destination");
  };

  const outlines: {
    outline: number;
    depth: number;
    title: string;
    destination: ReturnType<typeof localDestination>;
  }[] = [];
  let incompleteOutlines = false;
  const pending = (data.outlines as unknown[])
    .map((item) => ({ item, depth: 0 }))
    .reverse();
  while (pending.length) {
    const next = pending.pop();
    if (!next) break;
    const { item, depth } = next;
    const entry = record(item);
    const source = dictionary(entry?.object);
    if (!source || typeof entry?.title !== "string") return undefined;
    const children = array(entry.kids);
    if (!children.length && source["/First"] != null) incompleteOutlines = true;
    for (let i = children.length - 1; i >= 0; i--)
      pending.push({ item: children[i], depth: depth + 1 });
    outlines.push({
      outline: outlines.length + 1,
      depth,
      title: entry.title,
      destination: localDestination(source),
    });
  }

  function* links() {
    for (const { outline, destination } of outlines) {
      if (destination)
        yield { source: "outline", outline, destination } as const;
    }
    // A malformed document can share one annotation array across many pages.
    const cached = new Map<
      unknown[],
      {
        annotation: number;
        destination: NonNullable<ReturnType<typeof localDestination>>;
      }[]
    >();
    for (const [object, page] of pages) {
      const annotations = dereference(dictionary(object)?.["/Annots"]);
      if (!Array.isArray(annotations)) continue;
      let internal = cached.get(annotations);
      if (!internal) {
        internal = [];
        for (const [index, value] of annotations.entries()) {
          const item = dictionary(value);
          if (item && dereference(item["/Subtype"]) === "/Link") {
            const destination = localDestination(item);
            if (destination)
              internal.push({ annotation: index + 1, destination });
          }
        }
        cached.set(annotations, internal);
      }
      for (const item of internal)
        yield { source: "link", page, ...item } as const;
    }
    for (const [name, value] of destinations) {
      yield {
        source: "named_destination",
        name: name.replace(/^u:|^\//, ""),
        destination: explicitDestination(dereference(value)),
      } as const;
    }
  }
  return { outlines, incompleteOutlines, internalDestinations: links() };
}
