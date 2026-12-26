import { RangeSet, type Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  GutterMarker,
  lineNumberMarkers,
} from "@codemirror/view";
import type { StructuredErrors } from "@latex-renderer/contracts";

class ErrorMarker extends GutterMarker {
  override elementClass = "editor-error-number";
}
const marker = new ErrorMarker();
const highlight = Decoration.line({ class: "editor-error-line" });

export function errorLines(
  doc: Text,
  path: string,
  errors: StructuredErrors["errors"],
) {
  const positions = new Set<number>();
  for (const error of errors) {
    const line = error.line;
    if (
      error.file.replace(/^\.\//, "") === path &&
      line &&
      Number.isSafeInteger(line) &&
      line > 0 &&
      line <= doc.lines
    )
      positions.add(doc.line(line).from);
  }
  const starts = Array.from(positions);
  return [
    EditorView.decorations.of(
      Decoration.set(
        starts.map((start) => highlight.range(start)),
        true,
      ),
    ),
    lineNumberMarkers.of(
      RangeSet.of(
        starts.map((start) => marker.range(start)),
        true,
      ),
    ),
  ];
}
