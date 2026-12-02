// What CodeTextArea's FIVE_LINES_HEIGHT and TEN_LINES_HEIGHT work out to.
const LINE_HEIGHT = 19.4;

// The height of a code editor that fits `text`, kept between `minLines` and
// `maxLines`.
export function getCodeEditorHeight(
  text: string,
  minLines: number,
  maxLines: number,
): number {
  const lines = text.split("\n").length;
  return Math.round(
    Math.min(Math.max(lines, minLines), maxLines) * LINE_HEIGHT,
  );
}
