export const rendererOutputModes: readonly [
  "auto",
  "ext4-volume",
  "project-quota",
  "zfs-quota",
  "btrfs-quota",
  "external-storage",
  "tmpfs",
  "monitoring",
];
export type RendererOutputMode = (typeof rendererOutputModes)[number];
export function rendererOutputMode(value?: unknown): RendererOutputMode;
