export const EDITOR_LINE_HEIGHT = 19.4;

export function getCodeEditorHeight(
  text: string,
  minLines: number,
  maxLines: number,
): number {
  const lines = text.split("\n").length;
  return Math.round(
    Math.min(Math.max(lines, minLines), maxLines) * EDITOR_LINE_HEIGHT,
  );
}
