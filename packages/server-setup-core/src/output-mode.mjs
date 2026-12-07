export const rendererOutputModes = Object.freeze([
  "auto",
  "ext4-volume",
  "project-quota",
  "zfs-quota",
  "btrfs-quota",
  "external-storage",
  "tmpfs",
  "monitoring",
]);

export function rendererOutputMode(value = "auto") {
  if (value === "disk") return "auto";
  if (!rendererOutputModes.includes(value))
    throw new Error(
      `RENDERER_OUTPUT_MODE must be one of ${rendererOutputModes.join(", ")}`,
    );
  return value;
}
