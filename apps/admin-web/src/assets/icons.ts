import { readFileSync } from "node:fs";

export const iconNames = {
  expand: "chevron-down",
  disclose: "chevron-right",
  close: "x",
  back: "arrow-left",
  next: "arrow-right",
  menu: "menu",
  more: "ellipsis",
  copy: "copy",
  eye: "eye",
  eyeOff: "eye-off",
  add: "plus",
  account: "user",
  success: "circle-check",
  failure: "circle-x",
  warning: "triangle-alert",
  partial: "circle-alert",
  info: "info",
  processing: "loader-circle",
  waiting: "clock",
  stopped: "circle-minus",
  convert: "file-symlink",
  history: "history",
  projects: "folder",
  environment: "box",
  fonts: "type",
  storage: "database",
  administration: "panel-left",
  logout: "log-out",
  dashboard: "layout-grid",
  jobs: "list",
  sources: "file",
  render: "layers",
  users: "users",
  accounts: "id-card",
  keys: "key",
  updates: "refresh-cw",
  system: "server",
  settings: "sliders-horizontal",
  backups: "archive",
  audit: "clipboard-list",
  docs: "code-xml",
} as const;
export type IconMeaning = keyof typeof iconNames;
const directory = new URL("../../icon-assets/", import.meta.url);
const cache = new Map<IconMeaning, string>();

function source(meaning: IconMeaning): string {
  let svg = cache.get(meaning);
  if (!svg) {
    svg = readFileSync(new URL(iconNames[meaning] + ".svg", directory), "utf8");
    cache.set(meaning, svg);
  }
  return svg;
}
export function icon(meaning: IconMeaning) {
  return source(meaning)
    .replace("<svg", '<svg aria-hidden="true"')
    .replace('class="lucide ', 'class="i lucide ');
}

export const publicIcons = [
  {
    path: "assets/icons/Lucide-LICENSE.txt",
    type: "text/plain",
    content: readFileSync(new URL("Lucide-LICENSE.txt", directory), "utf8"),
  },
  {
    path: "assets/icons/chevron.svg",
    type: "image/svg+xml",
    content: source("expand").replace("currentColor", "#808080"),
  },
];
