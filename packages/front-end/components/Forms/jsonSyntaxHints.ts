// The editor's JSON checker reports the first character it can't accept, in
// its parser's terms ("Bad string", "Expected ',' instead of '.'"). This says
// what to change instead. `row` and `column` are 0-based and point at that
// character.
export function describeJsonSyntaxError(
  text: string,
  row: number,
  column: number,
  message: string,
): string {
  const lines = text.split("\n");
  const at = lines[row]?.[column] ?? "";
  const before = [...lines.slice(0, row), (lines[row] ?? "").slice(0, column)]
    .join("\n")
    .trimEnd()
    .slice(-1);

  if ((at === "}" || at === "]") && before === ",") {
    return "Remove the trailing comma";
  }

  const expected = /^Expected '(.)' instead of '(.?)'$/.exec(message);
  if (expected) {
    const [, wanted, got] = expected;
    if (got === "") return "The value ends before it's closed";
    // After a value comes a comma or a closing bracket, so the checker asks
    // for a comma whatever it finds: the next item, or a stray character.
    if (wanted === ",") {
      return /["[{\-\dtfn]/.test(got)
        ? "Add a comma before this"
        : `Remove the '${got}'`;
    }
    return message;
  }

  if (message === "Bad string") {
    const startsValue = before === "" || "{,:[".includes(before);
    if (startsValue && at === "'") return "Use double quotes, not single";
    if (startsValue && /[A-Za-z_$]/.test(at) && "{,".includes(before)) {
      return "Put the key in double quotes";
    }
    return "This string isn't valid";
  }

  return message;
}
