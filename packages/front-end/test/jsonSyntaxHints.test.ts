import { describeJsonSyntaxError } from "@/components/Forms/jsonSyntaxHints";

// Where the editor's checker stops, and what it says there.
const at = (text: string, find: string, message: string) => {
  const index = text.indexOf(find);
  const before = text.slice(0, index).split("\n");
  return describeJsonSyntaxError(
    text,
    before.length - 1,
    before[before.length - 1].length,
    message,
  );
};

describe("describeJsonSyntaxError", () => {
  it("names a trailing comma, in an object or an array", () => {
    expect(at('{\n  "a": 1,\n}', "}", "Bad string")).toBe(
      "Remove the trailing comma",
    );
    expect(at("[1, 2,\n]", "]", "Unexpected ']'")).toBe(
      "Remove the trailing comma",
    );
  });

  it("asks for a stray character to go, not for a comma", () => {
    expect(at('{ "a": 0.5. }', ". }", "Expected ',' instead of '.'")).toBe(
      "Remove the '.'",
    );
  });

  it("asks for the comma an item is missing", () => {
    expect(
      at('{\n  "a": 1\n  "b": 2\n}', '"b"', "Expected ',' instead of '\"'"),
    ).toBe("Add a comma before this");
  });

  it("says when the value is cut short", () => {
    expect(
      describeJsonSyntaxError('{ "a": 1', 0, 8, "Expected ',' instead of ''"),
    ).toBe("The value ends before it's closed");
  });

  it("says how a key or string should be quoted", () => {
    expect(at("{ a: 1 }", "a", "Bad string")).toBe(
      "Put the key in double quotes",
    );
    expect(at("{ 'a': 1 }", "'", "Bad string")).toBe(
      "Use double quotes, not single",
    );
    expect(at('{ "a": "b\\x" }', "x", "Bad string")).toBe(
      "This string isn't valid",
    );
  });

  it("leaves a message that already says what's wrong", () => {
    expect(at('{ "a" 1 }', "1", "Expected ':' instead of '1'")).toBe(
      "Expected ':' instead of '1'",
    );
    expect(at('{ "a": 1x }', "x", "Bad number")).toBe("Bad number");
  });

  it("gives its own wording back unchanged", () => {
    const text = '{\n  "a": 1,\n}';
    expect(at(text, "}", "Remove the trailing comma")).toBe(
      "Remove the trailing comma",
    );
    expect(at('{ "a": 0.5. }', ". }", "Remove the '.'")).toBe("Remove the '.'");
  });
});
