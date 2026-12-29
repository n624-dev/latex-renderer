import { performance } from "node:perf_hooks";
import { isTexPackageName } from "./base-tex-inventory.mjs";
import { readTexFile } from "./public-feed.mjs";
import { reviewedTexFixes, validTexFix } from "./tex-upstream.mjs";
import { verifyTexDatabase } from "./verify-tex-upstream.mjs";

const day = 86400000;
const expectedRelease = 2026;

function withReviewedFixes(packages) {
  const byName = new Map();
  for (const row of reviewedTexFixes()) {
    if (!isTexPackageName(row?.name)) continue;
    const { name, revision, issue, reference } = row;
    if (!byName.has(name)) byName.set(name, []);
    if (validTexFix(row)) byName.get(name).push({ revision, issue, reference });
  }
  if (!byName.size) return packages;
  return packages.map((pkg) => {
    const rows = byName.get(pkg.name);
    // A reviewed package without a matching statement is unconfirmed.
    return rows
      ? { ...pkg, fixes: rows.filter((row) => row.revision === pkg.revision) }
      : pkg;
  });
}

// At most 14 checksum probes and three follow-up GETs. Reserve 30 seconds
// for the two bounded GnuPG calls and parsing within the overall budget.
export async function collectTexUpstream() {
  const deadline = performance.now() + 120000;
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  let archiveDate = null;
  function report(status, details = {}) {
    return {
      source: "texlive",
      checkedAt: new Date().toISOString(),
      archiveDate,
      status,
      ...details,
    };
  }
  const timeout = () => report("unavailable", { reason: "timeout" });
  for (let offset = 0; offset < 14; offset++) {
    const date = new Date(today - offset * day).toISOString().slice(0, 10);
    if (!/^202[67]-/.test(date)) break;
    const input = {};
    for (const part of ["checksum", "signature", "publicKey", "database"]) {
      const remaining = Math.floor(deadline - 30000 - performance.now());
      if (remaining <= 0) return timeout();
      let result;
      try {
        result = await readTexFile(
          date,
          part,
          Math.min(remaining, part === "database" ? 60000 : 10000),
        );
      } catch {
        return report("invalid");
      }
      if (performance.now() >= deadline - 30000) return timeout();
      // Only an absent initial probe permits trying another date.
      if (part === "checksum" && result.reason === "absent") break;
      archiveDate = date;
      if (result.status === "invalid") return report("invalid");
      if (result.reason === "rate-limit")
        return report("rate-limited", { retryAfterMs: result.retryAfterMs });
      if (result.status !== "ok")
        return report("unavailable", { reason: result.reason });
      input[part] = result.data;
    }
    if (!archiveDate) continue;
    const fetchedAt = new Date().toISOString();
    let verified;
    try {
      verified = verifyTexDatabase({ ...input, expectedRelease });
    } catch {
      return report("invalid");
    }
    if (performance.now() >= deadline) return timeout();
    const {
      signedAt,
      metadata: { packages: verifiedPackages, ...identity },
    } = verified;
    const now = Date.now();
    const age = now - Date.parse(signedAt);
    if (!Number.isFinite(age) || age < 0) return report("invalid");
    const provenance = { fetchedAt, signedAt, ...identity };
    if (age > 3 * day || now - Date.parse(date) >= 3 * day)
      return report("stale", provenance);
    const packages = withReviewedFixes(verifiedPackages);
    return report("ok", {
      ...provenance,
      upstream: {
        amd64: { architecture: "amd64", packages },
        arm64: { architecture: "arm64", packages },
      },
    });
  }
  return report("unavailable", { reason: "absent" });
}
