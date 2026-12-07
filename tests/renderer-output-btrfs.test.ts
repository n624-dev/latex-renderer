import { expect, it } from "vitest";
import {
  btrfsOutputLimit,
  btrfsOutputProfile,
  scopedOutputEffectiveness,
} from "../deploy/scripts/scoped-renderer-storage.mjs";

const identity = {
  uuid: "aabbccdd-1234-1234-1234-123456789abc",
  subvolume: "257",
};
const mounted = {
  quota_override: "0",
  "qgroups/enabled": "1",
  "qgroups/inconsistent": "0",
  "qgroups/mode": "qgroup",
  "qgroups/0_257/limit_flags": "3",
  "qgroups/0_257/max_referenced": "32768",
  "qgroups/0_257/max_exclusive": "16384",
};
const reader = (values: Record<string, string>) => (path: string) => {
  const name = path.slice(`/sys/fs/btrfs/${identity.uuid}/`.length);
  const value = values[name];
  if (value === undefined)
    throw Object.assign(new Error("Missing kernel counter"), {
      code: "ENOENT",
    });
  return `${value}\n`;
};

it("narrows the renderer's allowed ioctl types for Btrfs without changing other calls (mocked profile)", () => {
  const base = {
    defaultAction: "SCMP_ACT_ERRNO",
    syscalls: [{ names: ["read", "ioctl"], action: "SCMP_ACT_ALLOW" }],
  };
  const profile = btrfsOutputProfile(base) as {
    syscalls: {
      names: string[];
      args?: { index: number; value: number; valueTwo: number }[];
    }[];
  };
  expect(base.syscalls[0]?.names).toContain("ioctl");
  expect(profile.syscalls[0]?.names).toEqual(["read"]);
  const rules = profile.syscalls.filter(({ names }) => names.includes("ioctl"));
  expect(rules).toHaveLength(8);
  const allowed = (type: number) =>
    rules.some(({ args }) =>
      args?.some(
        (arg) => arg.index === 1 && ((type << 8) & arg.value) === arg.valueTwo,
      ),
    );
  expect(
    Array.from({ length: 256 }, (_, value) => value).filter(
      (type) => !allowed(type),
    ),
  ).toEqual([0x94]);
  expect(() =>
    btrfsOutputProfile({ ...base, defaultAction: "SCMP_ACT_ALLOW" }),
  ).toThrow("denies unmatched");
});

it.each([
  ["qgroup", 32768n, "btrfs-referenced"],
  ["squota", 16384n, "btrfs-simple"],
] as const)(
  "uses the applicable byte ceiling in %s mode (mocked sysfs)",
  (mode, bytes, accounting) => {
    const limit = btrfsOutputLimit(
      identity,
      reader({ ...mounted, "qgroups/mode": mode }),
    );
    expect(limit).toEqual({ bytes, accounting });
    expect(
      scopedOutputEffectiveness(
        { ...limit, files: null, objects: null },
        Number(bytes),
        20,
      ),
    ).toMatchObject({
      byteLimitEffective: true,
      fileCountLimitEffective: false,
      byteLimitScope: "shared-storage",
    });
  },
);

it.each([
  ["quota_override", "1"],
  ["qgroups/enabled", "0"],
  ["qgroups/inconsistent", "1"],
  ["qgroups/0_257/limit_flags", "2"],
])(
  "rejects an unenforced or unverified Btrfs bound when %s changes (mocked sysfs)",
  (key, value) => {
    expect(() =>
      btrfsOutputLimit(identity, reader({ ...mounted, [key]: value })),
    ).toThrow(/Btrfs output/);
  },
);
