import { describe, expect, it, vi } from "vitest";
import { installDraftRecovery } from "../apps/admin-web/src/editor/draft-recovery.js";
import type { EditorMessage } from "../apps/admin-web/src/editor/messages.js";

interface Draft {
  version: number;
  entrypoint: string;
  files: { path: string }[];
}

class FakeElement extends EventTarget {
  static active: FakeElement | null = null;
  hidden = false;
  readonly isConnected = true;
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
  closest() {
    return null;
  }
  querySelector() {
    return null;
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
}

class FakeDialog extends FakeElement {
  open = false;
  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  }
}

vi.stubGlobal("document", {
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
  get activeElement() {
    return FakeElement.active;
  },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function conflictDialog(writeText: (version: number) => Promise<Draft>) {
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
    buffer: () => ({ path: "main.tex", unsaved: "local\n" }),
    readDraft: () =>
      Promise.resolve({
        version,
        entrypoint: "main.tex",
        files: [{ path: "main.tex" }],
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
    statuses,
    writes,
    readText,
    resolve,
    advance: () => (version += 1),
  };
}

describe("draft conflict dialog Apply", () => {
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
    expect(f.apply.hidden).toBe(false);
    expect(f.apply.disabled).toBe(false);
    expect(f.readText).toHaveBeenCalledTimes(1);

    fail = false;
    f.apply.click();
    await settle();
    expect(f.writes).toEqual([3, 3]);
    expect(f.dialog.open).toBe(false);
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
