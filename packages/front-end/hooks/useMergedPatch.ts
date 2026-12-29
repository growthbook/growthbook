import { useState } from "react";
import { diffMergePatch } from "shared/util";

// Edits a patch through the value it merges to. What the patch set when the
// merged view opened stays set, and keys deleted there are reported.
export default function useMergedPatch(base: unknown) {
  const [pinned, setPinned] = useState<unknown>(null);
  const [removed, setRemoved] = useState<string[][]>([]);

  function toPatch(merged: Record<string, unknown>): Record<string, unknown>;
  function toPatch(merged: unknown): unknown;
  function toPatch(merged: unknown) {
    const result = diffMergePatch(base, merged, pinned);
    setRemoved(result.removed);
    return result.patch;
  }

  return {
    pinned,
    removed,
    // Call when the merged view opens on `own`, or is reseeded from it.
    pin: (own: unknown) => {
      setPinned(own);
      setRemoved([]);
    },
    toPatch,
  };
}
