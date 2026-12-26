interface PackageProcessing {
  requires: "shell_escape" | "separate_program";
  program: string;
  /** A documented way to use the package without the external step. */
  supportedUse: string | null;
  documentation: string;
}

const minted = {
  requires: "shell_escape",
  supportedUse:
    "frozencache=true with a complete highlighting cache supplied in the Source. A missing cache entry is an error.",
  documentation: "https://ctan.org/pkg/minted",
} as const;

// Only packages whose own manual states the external step. renderer/latexmkrc
// starts every engine with -no-shell-escape and defines no rule for a separate
// program. A package missing here has not been checked.
const packages = new Map<string, PackageProcessing>([
  [
    "minted",
    {
      ...minted,
      program: "latexminted (minted 3) or pygmentize (minted 2)",
    },
  ],
  ["minted2", { ...minted, program: "pygmentize" }],
  [
    "svg",
    {
      requires: "shell_escape",
      program: "Inkscape",
      supportedUse:
        "\\includeinkscape with files that Inkscape already exported.",
      documentation: "https://ctan.org/pkg/svg",
    },
  ],
  [
    "gnuplottex",
    {
      requires: "shell_escape",
      program: "gnuplot",
      supportedUse: "The noshell option with graphs generated beforehand.",
      documentation: "https://ctan.org/pkg/gnuplottex",
    },
  ],
  [
    "epstopdf",
    {
      requires: "shell_escape",
      program: "epstopdf",
      supportedUse:
        "Images that need no EPS conversion, such as PDF files converted beforehand.",
      documentation: "https://ctan.org/pkg/epstopdf-pkg",
    },
  ],
  [
    "auto-pst-pdf",
    {
      requires: "shell_escape",
      program: "latex, dvips, ps2pdf and pdfcrop",
      supportedUse: "The off option with figures generated beforehand.",
      documentation: "https://ctan.org/pkg/auto-pst-pdf",
    },
  ],
  [
    "pythontex",
    {
      requires: "separate_program",
      program: "pythontex",
      supportedUse: null,
      documentation: "https://ctan.org/pkg/pythontex",
    },
  ],
]);

/** Compares the documented external step of a package with this Renderer.
 * It does not depend on whether the package is installed, and it cannot see
 * the options or commands which the document uses. */
export function packageExternalProcessing(name: string) {
  const known = packages.get(name);
  if (known === undefined) return { state: "not_checked" as const };
  return {
    state: "depends_on_use" as const,
    normalUse: "unsupported_by_renderer" as const,
    ...known,
    evidence: "package_documentation" as const,
  };
}
