export interface UnsavedFile {
  path: string;
  version: number;
  text: string;
}

export function unsavedFileStorage(userId?: string, projectId?: string) {
  const key =
    typeof userId === "string" && userId && projectId
      ? `latex-renderer:editor:unsaved:${JSON.stringify([userId, projectId])}`
      : undefined;
  return {
    read(): UnsavedFile | undefined {
      if (!key) return;
      try {
        const value = JSON.parse(
          sessionStorage.getItem(key) ?? "null",
        ) as Partial<UnsavedFile> | null;
        if (
          value &&
          typeof value.path === "string" &&
          typeof value.version === "number" &&
          Number.isSafeInteger(value.version) &&
          typeof value.text === "string"
        )
          return { path: value.path, version: value.version, text: value.text };
      } catch {
        // The browser may block access to storage.
      }
    },
    remember(file: UnsavedFile) {
      if (!key) return;
      try {
        sessionStorage.setItem(key, JSON.stringify(file));
      } catch {
        // Keep editing and saving if storage is blocked or full.
      }
    },
    clear() {
      if (!key) return;
      try {
        sessionStorage.removeItem(key);
      } catch {
        // Storage may be unavailable even after a successful save.
      }
    },
  };
}
