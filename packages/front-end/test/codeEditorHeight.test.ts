import { getCodeEditorHeight } from "@/components/Forms/codeEditorHeight";

describe("getCodeEditorHeight", () => {
  const lines = (n: number) => Array.from({ length: n }, () => "x").join("\n");

  it("fits the text between the bounds", () => {
    expect(getCodeEditorHeight(lines(5), 3, 10)).toBe(97);
    expect(getCodeEditorHeight(lines(8), 3, 10)).toBe(155);
  });

  it("stops at the fewest and the most lines", () => {
    expect(getCodeEditorHeight("{}", 3, 10)).toBe(58);
    expect(getCodeEditorHeight(lines(40), 3, 10)).toBe(194);
  });
});
