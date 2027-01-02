export const english = {
  myEdits: "My edits (unsaved)",
  extraFonts: "Additional fonts",
  fontWorksWith: "{font} works only with {engines}.",
  fontLimit: "Select up to 16 items, with at most 64 files and 64 MiB in total.",
  fontRequirement: "Requires LuaLaTeX or XeLaTeX. Variable fonts require LuaLaTeX. Select up to 16 items, with at most 64 files and 64 MiB in total.",
  fontEmpty: "No additional fonts.",
  fontUnavailable: "Unavailable",
  fontUnknown: "Unverified",
  fontMore: "Load more",
  fontLoadError: "Could not load fonts. Try again.",
  fontPrivate: "Private",
  fontShared: "Shared",
  fontConflict: "Duplicate filename or font style.",
  fontPreview: "Save the revision to use these fonts in the next preview.",
  symbols: "Symbols",
  more: "More actions",
  main: "Main",
  appearance: "Appearance",
  view: "View",
  dismiss: "Cancel",
  add: "Add",
  replace: "Replace",
  checking: "Checking",
  checkingErrors: "Checking for errors",
  errorCount: "Errors {count}",
  location: "{path}, line {line}",
  notSaved: "Not saved",
  saveFailed: "Could not save the draft.",
  conflict: "Draft conflict",
  conflictReason: "Another tab or device changed the draft.",
  retained: "Your edits are still here.",
  shifted: "This draft may be newer. Line numbers may differ.",
  revisionHint: "Save this draft as a new revision, separate from autosave.",
  waitingPdf: "Showing the previous PDF until compilation finishes.",
  previousPdf:
    "Compilation failed. Showing the previous PDF (draft {version}).",
  signIn: "Sign in again",
  signedOut: "Session expired.",
  forbidden: "Access denied.",
  recovered: "Reconnected",
  resources: "Waiting for server resources",
  missingMath: "Missing math delimiter",
  checkMath: "Check the $ signs around the formula.",
  missingBrace: "Missing closing brace",
  extraBrace: "Extra closing brace",
  checkBraces: "Check the pairs of braces.",
  missingStart: "Missing document start",
  checkStart: "Check for a missing \\begin{document} or text before it.",
  undefinedCommand: "Undefined command",
  checkCommand: "Check the spelling and required packages.",
  original: "Original message",
  stopped: "TeX stopped after the underlined text.",
  restoreUnsaved: "Restore unsaved edits",
  restoreUnsavedFailed:
    "Could not restore your edits. Try again or save a copy.",
  recoveryFile: "File: {path}",
  discardUnsaved: "Discard unsaved edits",
  reviewConflict: "Review conflicting edits",
  saveUnsavedCopy: "Save a copy",
  openLatestDraft: "Open latest draft",
  currentServerFile: "Server version",
  applyMyEdits: "Apply my edits to this file",
  conflictFileMissing:
    "This file is missing from the current draft. Save a copy to keep your edits.",
  conflictReviewHint:
    "Review the changed lines. Applying replaces this file with your edited copy.",
  conflictChangedAgain:
    "The draft changed again before your edits were applied. Reload the comparison to review the latest version.",
  reloadComparison: "Reload comparison",
  previewReload:
    "Showing PNG after a server update. Save your changes before reloading to restore PDF preview.",
  skipContent: "Skip to content",
  appNavigation: "Application navigation",
  appRender: "Convert to PDF",
  appHistory: "History",
  appProjects: "Projects",
  appEnvironment: "Rendering environment",
  appAdmin: "Administration",
  appLogout: "Sign out",
  themeSystem: "System",
  themeLight: "Light",
  themeDark: "Dark",
  themeLabel: "Theme: {theme}",
  themeLabelAria: "Change theme. Current theme: {theme}",
  back: "Back to project",
  title: "TeX editor",
  language: "Display language",
  file: "Files",
  engine: "Engine",
  template: "Template",
  chooseTemplate: "Choose a template",
  article: "Article",
  report: "Report",
  japaneseDocument: "Japanese document",
  autoCompile: "Auto compile",
  compile: "Compile",
  cancel: "Cancel",
  addFile: "Add text file",
  attachFile: "Attach a file",
  renameFile: "Rename file",
  deleteFile: "Delete file",
  setMain: "Set as main document",
  revisionOutputs: "Outputs for the saved revision",
  saveRevision: "Save a revision",
  loading: "Loading…",
  editorWidth: "Editor width",
  editorView: "Editor view",
  code: "Code",
  errors: "Errors",
  searchReplace: "Search and replace",
  zoom: "Zoom",
  fitWidth: "Fit width",
  format: "Preview format",
  lightweightPng: "PNG (lightweight preview)",
  previousPage: "Previous page",
  nextPage: "Next page",
  downloadPdf: "Save PDF",
  buildLog: "Compile result and log",
  noErrors: "No compile errors.",
  confirmReplace: "Replace the current draft with this revision?",
  mainFile: "{path} (main)",
  stalePdf: "Showing draft {version}. Recent edits are not in this PDF.",
  currentPdf: "PDF for draft {version}",
  saving: "Saving…",
  saved: "Draft saved",
  unsaved: "Unsaved changes",

  attachment: "This file is available to the compiler.",
  queued: "Waiting to compile",
  validating: "Checking input files",
  running: "Compiling",
  succeeded: "Compilation complete",
  failed: "Compilation failed",
  timeout: "Compilation timed out",
  rejected: "Compilation request was rejected",
  canceled: "Compilation canceled",
  expired: "This compile result has expired.",
  lastRead: "Last updated {date}",
    reconnect: "Connection lost. Reconnecting automatically.",
  loadingErrors: "Loading compile errors…",
  errorsForDraft: "Errors in draft {version}",
  checkLog: "Check the compile log for details.",
  staleErrors: "These errors are from an older version of the draft.",
  waitForResult: "Waiting for the compile result.",
  fileName: "Name for the new text file",
  existingFile: "A file with that name already exists.",
  fileExtension: "The file name must end in {extensions}.",
  attachmentPath: "File path in the project",
  replaceFile: "Replace {path}?",
  newName: "New file name",
  confirmDelete: "Delete {path}?",
  revisionName: "Name for this revision",
  revisionSaved: "Revision saved",
  engineSaved:
    "Engine saved. The available document classes and fonts may change.",
  previewPage: "{format} page {page} of {total}",
  previewFallback: "Could not display the PDF. Showing PNG instead.",
  pdfUnavailable: "Could not open the PDF preview.",
  pngUnavailable: "Could not load the PNG preview.",
};

export type EditorMessages = typeof english;
export type EditorMessage = keyof EditorMessages;

export interface EditorCatalog {
  messages: EditorMessages;
  phrases: Record<string, string>;
}

export function formatEditorMessage(
  catalog: EditorCatalog,
  key: EditorMessage,
  args: Readonly<Record<string, string | number>> = {},
  numbers = new Intl.NumberFormat("en"),
): string {
  return catalog.messages[key].replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = args[name];
    return typeof value === "number" ? numbers.format(value) : (value ?? whole);
  });
}

export async function loadEditorCatalog(
  locale: string,
): Promise<EditorCatalog> {
  if (locale === "en") return { messages: english, phrases: {} };
  const name = encodeURIComponent(locale) + ".js";
  const resource =
    new URL(import.meta.url).pathname === "/app/assets/editor.js"
      ? "/app/assets/editor-locales/" + name
      : new URL("./locales/" + name, import.meta.url).href;
  const dictionary = (await import(resource)) as { default: EditorCatalog };
  return dictionary.default;
}
