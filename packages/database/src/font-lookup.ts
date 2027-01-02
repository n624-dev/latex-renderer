import type { DatabaseSync } from "node:sqlite";
import {
  fontInspectionSchema,
  fontLookupSchema,
  fontSourceSchema,
  type FontLookup,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  familyItemId,
  fontFamilyGroups,
  maxFamilyMembers,
} from "./font-family.js";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid font source lookup");
}

export function matchesFontLookup(
  lookup: FontLookup,
  names: readonly string[],
  itemId: string,
) {
  const key = fontLookupSchema.parse(lookup);
  let namespace: string;
  switch (key.source) {
    case "google-fonts":
      if (names.length !== 1 || names[0] !== key.family) return false;
      namespace = "google/fonts";
      break;
    case "github-releases":
      namespace = String(key.repositoryId);
      break;
    case "debian-main":
      namespace = key.packageName;
      break;
    case "fontsource":
      namespace = JSON.stringify([key.id, key.subset]);
      break;
  }
  return familyItemId(namespace, names) === itemId;
}

// Use the same ordered registration records before and after retirement.
// A lookup is an integrity check, never a credential or a permission.
function binding(
  db: DatabaseSync,
  id: string,
  key: FontLookup,
  identities: unknown,
) {
  const op = db
    .prepare(
      `SELECT o.pin_json,t.id,t.item_id,t.provider,t.owner_user_id FROM font_update_operations o
    JOIN font_update_targets t ON t.id=o.target_id WHERE o.id=? AND o.status='succeeded'`,
    )
    .get(id);
  check(op && op.provider === key.source);
  const pin = fontSourceSchema.parse(JSON.parse(String(op.pin_json)));
  check(pin.source === key.source && pin.itemId === op.item_id);
  const files = db
    .prepare(
      `SELECT r.position,f.faces_json FROM font_update_registrations r
    JOIN font_versions f ON f.id=r.font_id WHERE r.operation_id=?
    UNION ALL SELECT position,faces_json FROM font_retired_registrations WHERE operation_id=?
    ORDER BY position`,
    )
    .all(id, id);
  const groups = fontFamilyGroups(
    files.map((row, i) => {
      check(row.position === i);
      return {
        faces: fontInspectionSchema.shape.faces.parse(
          JSON.parse(String(row.faces_json)),
        ),
      };
    }),
  );
  const names = groups[0]?.names;
  check(
    groups.length === 1 && names && matchesFontLookup(key, names, pin.itemId),
  );
  check(
    Array.isArray(identities) &&
      identities.length > 0 &&
      identities.length <= maxFamilyMembers,
  );
  const read = db.prepare(
    "SELECT artifact,inspection FROM font_fetch_observations WHERE identity=?",
  );
  let last = "";
  const observations = identities.map((identity: unknown) => {
    check(
      typeof identity === "string" &&
        /^[a-f0-9]{64}$/.test(identity) &&
        identity > last,
    );
    last = identity;
    const row = read.get(identity);
    check(row);
    return [identity, row.artifact, row.inspection];
  });
  return {
    names,
    pin,
    digest: sha256Hex(
      JSON.stringify([
        id,
        op.id,
        op.owner_user_id,
        pin,
        key,
        names,
        observations,
      ]),
    ),
  };
}

export function recordFontLookup(
  db: DatabaseSync,
  id: string,
  lookup: FontLookup,
  observed: ReadonlySet<string>,
) {
  check(db.isTransaction);
  const key = fontLookupSchema.parse(lookup);
  const identities = [...observed].sort();
  const { digest } = binding(db, id, key, identities);
  db.prepare(
    "INSERT INTO font_family_lookups(operation_id,lookup_json,observations_json,binding) VALUES (?,?,?,?)",
  ).run(id, JSON.stringify(key), JSON.stringify(identities), digest);
}

export function readFontLookup(
  db: DatabaseSync,
  id: string,
): FontLookup | undefined {
  return readFontFamilyLookup(db, id)?.key;
}

export function readFontFamilyLookup(db: DatabaseSync, id: string) {
  const row = db
    .prepare(
      "SELECT lookup_json,observations_json,binding FROM font_family_lookups WHERE operation_id=?",
    )
    .get(id);
  if (!row) return;
  const key = fontLookupSchema.parse(JSON.parse(String(row.lookup_json)));
  const observations: unknown = JSON.parse(String(row.observations_json));
  const { names, pin, digest } = binding(db, id, key, observations);
  check(
    row.lookup_json === JSON.stringify(key) &&
      row.observations_json === JSON.stringify(observations) &&
      row.binding === digest,
  );
  return { key, names, pin, digest };
}

export function validateFontLookups(db: DatabaseSync) {
  for (const row of db
    .prepare("SELECT operation_id FROM font_family_lookups")
    .iterate())
    check(readFontLookup(db, String(row.operation_id)));
}
