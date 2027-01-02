export function withQuery(
  path: string,
  filters: Readonly<Record<string, string>>,
): string {
  const query = new URLSearchParams(filters).toString();
  return query ? `${path}?${query}` : path;
}
