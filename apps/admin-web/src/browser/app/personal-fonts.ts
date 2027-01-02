import { dateHtml, formatDate } from "../format.js";
import {
  reviewPersonalFonts,
  type PersonalFontClient,
} from "@latex-renderer/client-core/personal-fonts";
import { appLanguage } from "./messages.js";
import type { MountFontReview } from "./font-check.js";

// Wired only by offline callers. No session or transport is created here.
export function personalFontPanel(client: PersonalFontClient): MountFontReview {
  return (host, read) => {
    const panel = document.createElement("section");
    panel.className = "stack";
    panel.tabIndex = -1;
    host.append(panel);
    let expiry = "";
    return reviewPersonalFonts(
      client,
      appLanguage(),
      read,
      ({ lines, actions }) => {
        panel.toggleAttribute(
          "data-dated",
          actions.some((item) => item.action === "confirm"),
        );
        panel.replaceChildren();
        for (const line of lines) {
          const row = document.createElement("p");
          row.innerHTML = dateHtml(expiry, () => line);
          panel.append(row);
        }
        expiry = "";
        if (lines.length) panel.focus({ preventScroll: true });
        if (!actions.length) return;
        const controls = document.createElement("div");
        controls.className = "actions";
        for (const { label, run } of actions) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "btn";
          button.textContent = label;
          button.onclick = run;
          controls.append(button);
        }
        panel.append(controls);
      },
      (value) => {
        expiry = formatDate(value, appLanguage());
        return expiry;
      },
    );
  };
}
