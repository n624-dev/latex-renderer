export const own = {
  id: "font_" + "a".repeat(32),
  filename: "Sample.ttf",
  family: "Sample",
  version: "v2",
  scope: "private",
  licenseName: "Example",
  size: 1200,
  state: "ready",
  engines: ["lualatex"],
  faces: [{ family: "Sample", style: "Bold", index: 0 }],
};
export const shared = {
  ...own,
  id: "font_" + "b".repeat(32),
  scope: "shared",
  engines: ["xelatex", "lualatex"],
  filename: "Shared.otf",
  family: "Shared",
  faces: [{ family: "Shared", style: "Regular", index: 0 }],
};

export const fontPage = {
  items: [own, shared],
  hasMore: false,
  nextCursor: null,
};
