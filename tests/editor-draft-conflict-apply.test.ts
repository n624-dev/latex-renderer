import { afterEach, describe, expect, it, vi } from "vitest";
import { installDraftRecovery } from "../apps/admin-web/src/editor/draft-recovery.js";
import type { EditorMessage } from "../apps/admin-web/src/editor/messages.js";

interface Draft {
  version: number;
  entrypoint: string;
  files: { path: string }[];
}

class FakeElement extends EventTarget {
  isConnected = true;
  constructor(readonly tag = "button") {
    super();
  }
  matches(selector: string) {
    return selector === this.tag;
  }
  hasAttribute(name: string) {
    return name === "hidden" && this.hidden;
  }
  remove() {
    this.isConnected = false;
  }
  closest() {
    return null;
  }
  querySelector() {
    return null;
  }
  static active: FakeElement | null = null;
  hidden = false;
  disabled = false;
  textContent: string | null = "";
  readonly ownerDocument = {
    get activeElement() {
      return FakeElement.active;
    },
  };
  focus() {
    FakeElement.active = this;
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
}

class FakeDialog extends FakeElement {
  constructor() {
    super("dialog");
  }
  open = false;
  override hasAttribute(name: string) {
    return name === "open" ? this.open : super.hasAttribute(name);
  }
  querySelectorAll() {
    // The conflict dialog contains two read-only previews and action buttons.
    return [];
  }
  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
});
function conflictDialog(
  writeText: (version: number) => Promise<Draft>,
  missing?: { unsaved: string | undefined },
) {
  // The comparison has no date fields. Track the legend observer until close.
  const observed = new Set<FakeElement>();
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe(target: FakeElement) {
        observed.add(target);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  vi.stubGlobal("document", {
    documentElement: new FakeElement("html"),
    createElement: (tag: string) => {
      const element = new FakeElement(tag);
      element.isConnected = false;
      return element;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  let version = 3;
  const element = () => new FakeElement() as unknown as HTMLButtonElement;
  const dialog = new FakeDialog();
  const parts = {
    review: element(),
    saveCopy: element(),
    apply: element(),
    reload: element(),
    diff: element(),
    saveMissingCopy: element(),
    openLatest: element(),
    pathLabel: element(),
    status: element(),
    serverText: element(),
    localText: element(),
  };
  const statuses: (EditorMessage | "error")[] = [];
  const writes: number[] = [];
  const readText = vi.fn((_path: string, read: number) =>
    Promise.resolve(`server ${read}\n`),
  );
  const resolve = vi.fn(() => Promise.resolve());
  installDraftRecovery<Draft>({
    ...parts,
    dialog: dialog as unknown as HTMLDialogElement,
    buffer: () => ({
      path: "main.tex",
      unsaved: missing ? missing.unsaved : "local\n",
    }),
    readDraft: () =>
      Promise.resolve({
        version,
        entrypoint: missing ? "other.tex" : "main.tex",
        files: [{ path: missing ? "other.tex" : "main.tex" }],
      }),
    readText,
    writeText: (_path, written) => {
      writes.push(written);
      return writeText(written);
    },
    resolve,
    describe: (_element, key) => statuses.push(key),
    showError: () => statuses.push("error"),
  });
  return {
    ...parts,
    dialog,
    observed,
    statuses,
    writes,
    readText,
    resolve,
    advance: () => (version += 1),
  };
}

describe("draft conflict dialog Apply", () => {
  it.each([undefined, "local\n"])(
    "opens the latest draft when the file was removed elsewhere (unsaved=%s)",
    async (unsaved) => {
      const f = conflictDialog(() => Promise.reject(new Error("Unexpected")), {
        unsaved,
      });
      f.review.click();
      await settle();
      expect(f.statuses.at(-1)).toBe("conflictFileMissing");
      expect(f.openLatest.hidden).toBe(false);
      // Local edits have to be saved to a copy first.
      expect(f.openLatest.disabled).toBe(unsaved !== undefined);
      expect(f.saveMissingCopy.hidden).toBe(unsaved === undefined);
      if (unsaved !== undefined) return;
      f.openLatest.click();
      await settle();
      expect(f.resolve).toHaveBeenCalledWith(
        expect.objectContaining({ version: 3 }),
        "other.tex",
        "server 3\n",
      );
      expect(f.dialog.open).toBe(false);
    },
  );

  it("keeps the comparison and lets Apply be retried after a transient failure", async () => {
    let fail = true;
    const f = conflictDialog((version) =>
      fail
        ? Promise.reject(new Error("Network unavailable"))
        : Promise.resolve({
            version: version + 1,
            entrypoint: "main.tex",
            files: [],
          }),
    );
    f.review.click();
    await settle();
    expect(f.apply.hidden).toBe(false);
    expect(f.apply.disabled).toBe(false);

    f.apply.click();
    await settle();
    expect(f.statuses.at(-1)).toBe("error");
    expect(f.dialog.open).toBe(true);
    expect(f.observed.has(f.dialog)).toBe(true);
    expect(f.apply.hidden).toBe(false);
    expect(f.apply.disabled).toBe(false);
    expect(f.readText).toHaveBeenCalledTimes(1);

    fail = false;
    f.apply.click();
    await settle();
    expect(f.writes).toEqual([3, 3]);
    expect(f.dialog.open).toBe(false);
    expect(f.observed.size).toBe(0);
    expect(f.resolve).toHaveBeenCalledTimes(1);
  });

  it("asks for a fresh comparison after a version conflict and reloads it in place", async () => {
    const f = conflictDialog(() =>
      Promise.reject(
        Object.assign(new Error("Draft changed"), {
          code: "DRAFT_VERSION_CONFLICT",
        }),
      ),
    );
    f.review.click();
    await settle();
    f.advance();
    f.apply.click();
    await settle();
    expect(f.statuses.at(-1)).toBe("conflictChangedAgain");
    expect(f.dialog.open).toBe(true);
    expect(f.apply.hidden).toBe(true);
    expect(f.reload.hidden).toBe(false);
    // Focus moves from the hidden Apply button to Reload.
    expect(FakeElement.active).toBe(f.reload);
    // The stale comparison cannot be applied.
    f.apply.click();
    await settle();
    expect(f.writes).toEqual([3]);

    f.reload.click();
    await settle();
    expect(f.readText).toHaveBeenLastCalledWith(
      "main.tex",
      4,
      expect.anything(),
    );
    expect(f.serverText.textContent).toContain("server 4");
    expect(f.statuses.at(-1)).toBe("conflictReviewHint");
    expect(f.reload.hidden).toBe(true);
    expect(f.apply.hidden).toBe(false);
    expect(f.apply.disabled).toBe(false);
    expect(FakeElement.active).toBe(f.apply);
    f.apply.click();
    await settle();
    expect(f.writes).toEqual([3, 4]);
  });
});
