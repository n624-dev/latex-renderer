import { it, expect, vi } from "vitest";
import type { RendererClient } from "../packages/api-client/src/index.js";
import {
  reviewPersonalFonts,
  type PersonalFontClient,
  type FontReview,
} from "../packages/client-core/src/personal-fonts.js";
import { personalFontMessages } from "../packages/client-core/src/personal-font-messages.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { privatePlan } from "./fixtures/personal-fonts.js";

const input = {
  sourceId: "source_" + "1".repeat(32),
  entrypoint: "hidden.tex",
  engine: "lualatex",
  fontIds: ["font_" + "2".repeat(32)],
};
function setup(locale = "en", view = privatePlan()) {
  type Client = ReturnType<typeof RendererClient.offlinePersonalFonts>;
  const client = {
    preview: vi.fn<Client["preview"]>().mockResolvedValue(view),
    confirm: vi.fn<Client["confirm"]>().mockResolvedValue({
      status: "attempted",
      publication: "unpublished",
    }),
    cancel: vi.fn<Client["cancel"]>().mockResolvedValue({
      status: "cancellation_requested",
    }),
    result: vi.fn<PersonalFontClient["result"]>().mockResolvedValue("unknown"),
  };
  const source = structuredClone(input);
  let screen!: FontReview;
  const close = reviewPersonalFonts(
    client,
    locale,
    () => source,
    (s) => {
      screen = s;
    },
  );
  function action(key: string) {
    const choice = screen.actions.find((a) => a.action === key);
    if (!choice) throw new Error("Unavailable action " + key);
    return choice.run;
  }
  return { client, action, source, view, close, screen: () => screen };
}

it("uses the same fields and actions in every display language", async () => {
  expect(Object.keys(personalFontMessages).sort()).toEqual(
    [...displayLocales].sort(),
  );
  for (const locale of displayLocales) {
    const m = personalFontMessages[locale];
    expect(Object.keys(m)).toEqual(Object.keys(personalFontMessages.en));
    for (const text of Object.values(m)) {
      expect(text.trim()).not.toBe("");
      expect(text).not.toMatch(/[・·]/);
    }
    if (locale !== "en") {
      for (const key of [
        "preview",
        "scope",
        "confirm",
        "result",
        "unknown",
        "committed",
        "expired",
        "stopped",
      ] as const)
        expect(m[key], locale + " " + key).not.toBe(
          personalFontMessages.en[key],
        );
    }
    expect(m.unknown).not.toBe(m.committed);
    const f = setup(locale);
    try {
      expect(f.screen().actions[0]?.label).toBe(m.preview);
      f.action("preview")();
      await vi.waitFor(() =>
        expect(f.screen().actions.map((a) => a.label)).toEqual([
          m.confirm,
          m.cancel,
        ]),
      );
      const output = f.screen().lines.join("\n");
      for (const value of [
        m.scope,
        m.uses,
        m.rights,
        m.engine,
        m.outputs,
        m.selected,
        m.files,
        m.faces,
        m.job,
        m.charged,
        m.expiry,
        m.file,
        m.source,
        m.sourceVersion,
        m.version,
        m.license,
        m.unpack,
        m.original,
        m.output,
        m.index,
        m.family,
        m.style,
        m.weight,
        m.requested,
        m.yes,
        m.no,
        "Example.ttc",
        "2.0-1",
        "1.2",
        "Example License",
        "Debian main",
        "Regular",
        "Bold",
        "400",
        "700",
        "101",
        "202",
        "303",
        "404",
        "LuaLaTeX",
        "PDF",
        "SVG",
      ])
        expect(output).toContain(value);
      expect(output).not.toMatch(/hidden|font_|source_|R{43}|a{64}/);
    } finally {
      f.close();
    }
  }
});

it("expires at the boundary and invalidates changed selections and altered plans", async () => {
  vi.useFakeTimers();
  try {
    for (const change of ["time", "font", "document", "view", "reference"]) {
      const f = setup();
      f.action("preview")();
      await vi.advanceTimersByTimeAsync(0);
      const reference = f.view.reference;
      const confirm = f.action("confirm");
      if (change === "time") await vi.advanceTimersByTimeAsync(60000);
      if (change === "font") f.source.fontIds.push("font_" + "3".repeat(32));
      if (change === "document") f.source.entrypoint = "other.tex";
      if (change === "view") f.view.details.jobBytes++;
      if (change === "reference") f.view.reference = "S".repeat(43);
      confirm();
      f.close();
      expect(f.client.confirm).not.toHaveBeenCalled();
      expect(f.client.cancel).toHaveBeenCalledExactlyOnceWith(reference);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a lost reply unknown, permits lookup after expiry and ignores duplicate actions", async () => {
  const f = setup();
  f.client.confirm.mockRejectedValue(new Error("secret"));
  f.client.result
    .mockRejectedValueOnce(new Error("secret"))
    .mockResolvedValueOnce("committed");
  const preview = f.action("preview");
  preview();
  preview();
  await vi.waitFor(() => f.action("confirm"));
  const confirm = f.action("confirm");
  confirm();
  confirm();
  await vi.waitFor(() => f.action("result"));
  expect(f.client.preview).toHaveBeenCalledTimes(1);
  expect(f.client.confirm).toHaveBeenCalledTimes(1);
  expect(f.client.confirm.mock.calls[0]?.[0]).toBe(f.view);
  expect(f.client.result).not.toHaveBeenCalled();
  const lookup = f.action("result");
  lookup();
  lookup();
  await vi.waitFor(() => f.action("result"));
  expect(f.client.result).toHaveBeenCalledTimes(1);
  expect(f.screen().lines).toEqual([personalFontMessages.en.unknown]);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(f.view.expiresAt + 1);
    f.action("result")();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.screen().lines).toEqual([personalFontMessages.en.committed]);
    expect(f.client.result.mock.calls[1]?.[0]).toBe(f.view);
  } finally {
    vi.useRealTimers();
    f.close();
  }
});

it("cancels only the late preview and never prints errors or unsafe labels", async () => {
  const f = setup();
  const other = setup();
  f.action("preview")();
  other.action("preview")();
  f.action("cancel")();
  await vi.waitFor(() => expect(f.client.cancel).toHaveBeenCalledTimes(1));
  expect(other.client.cancel).not.toHaveBeenCalled();
  other.close();
  f.close();
  for (const scenario of ["lost", "stopped", "unsafe", "third party"]) {
    const g = setup();
    if (scenario === "lost")
      g.client.preview.mockRejectedValue(new Error("secret"));
    if (scenario === "stopped")
      g.client.preview.mockResolvedValue({
        status: "stopped",
        reason: "manual",
      });
    if (scenario === "unsafe")
      for (const file of g.view.details.files)
        file.licenseName = "Bearer secret";
    if (scenario === "third party") g.view.details.thirdPartyRender = true;
    g.action("preview")();
    await vi.waitFor(() =>
      expect(g.screen().lines).toEqual([personalFontMessages.en.stopped]),
    );
    expect(g.screen().actions).toEqual([]);
    g.close();
  }
});
