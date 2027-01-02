// The checked-in file uses the JSON subset of YAML so disposable runners
// need no package installation. Pass only active reviews to Trivy.
export function activeExceptions({ vulnerabilities }, now = Date.now()) {
  if (!Array.isArray(vulnerabilities))
    throw new Error("Invalid exception list");
  return vulnerabilities.flatMap(
    ({ id, statement, reviewed_at, expired_at }) => {
      const start = Date.parse(reviewed_at);
      const end = Date.parse(expired_at);
      if (
        typeof id !== "string" ||
        !/^(CVE|GHSA|DSA|TEMP)-[a-zA-Z0-9-]+$/.test(id) ||
        typeof statement !== "string" ||
        statement.trim().length <= 20 ||
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        new Date(start).toISOString().slice(0, 10) !== reviewed_at ||
        new Date(end).toISOString().slice(0, 10) !== expired_at ||
        start > now ||
        end <= start ||
        end - start > 90 * 86_400_000
      )
        throw new Error("Invalid review, reason or 90-day exception lifetime");
      return end > now ? [{ id, statement, expired_at }] : [];
    },
  );
}
