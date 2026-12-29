import { useState } from "react";

// Says why a field refused entered text for not matching its `pattern`, from
// the refusal until the text is fixed or cleared, or a value is picked.
export function usePatternHint(
  pattern: string | undefined,
  message = "Not a valid value",
) {
  const [refused, setRefused] = useState(false);
  const fits = (text: string) =>
    !pattern || !text || new RegExp(pattern).test(text);
  return {
    fits,
    hint: refused ? message : null,
    // The entries that fit; any that don't show the hint.
    keep: (entries: string[]) => {
      const kept = entries.filter(fits);
      setRefused(kept.length < entries.length);
      return kept;
    },
    typed: (text: string) => {
      if (fits(text)) setRefused(false);
    },
    clear: () => setRefused(false),
  };
}
