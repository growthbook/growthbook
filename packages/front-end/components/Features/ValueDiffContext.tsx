import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import isEqual from "lodash/isEqual";
import { parsePlainJSONObject } from "shared/util";
import { getDifferingPaths } from "./jsonDiffPaths";
import { getJsonPathsLines } from "./jsonFieldLines";

// An object or an array: values compared key by key, or entry by entry.
type ShownObject = Record<string, unknown> | unknown[];

// Edited text longer than this isn't compared: parsing and comparing it on
// every keystroke makes typing lag.
const MAX_COMPARED_LENGTH = 200_000;
// Reported in place of such a value. Comparing only the others would mark the
// wrong fields, so it turns comparison off for the whole set.
const TOO_LARGE = "too large";
type Shown = ShownObject | typeof TOO_LARGE;

const ValueDiffContext = createContext<{
  report: (id: string, value: Shown | null) => void;
  differingPaths: string[][] | null;
} | null>(null);

// The paths where the values differ, each as deep as the difference goes: null
// when there's nothing to compare.
function getDifferences(values: Record<string, Shown>): string[][] | null {
  const all = Object.values(values);
  if (all.length < 2) return null;
  const shown = all.filter((v): v is ShownObject => v !== TOO_LARGE);
  if (shown.length < all.length) return null;
  const paths = getDifferingPaths(shown);
  const keys = new Set(shown.flatMap((v) => Object.keys(v)));
  // Marking every field whole says nothing: none is the same in every value.
  return paths.length === keys.size && paths.every((path) => path.length === 1)
    ? []
    : paths;
}

// Wraps values shown side by side, like an experiment's variations, so each
// can mark where they differ.
export function ValueDiffProvider({ children }: { children: ReactNode }) {
  const [{ differingPaths }, setState] = useState<{
    values: Record<string, Shown>;
    differingPaths: string[][] | null;
  }>({ values: {}, differingPaths: null });
  const report = useCallback((id: string, value: Shown | null) => {
    setState((prev) => {
      let values = prev.values;
      if (value === null) {
        if (!(id in values)) return prev;
        values = { ...values };
        delete values[id];
      } else {
        if (values[id] === value) return prev;
        values = { ...values, [id]: value };
      }
      const next = getDifferences(values);
      // Same paths, same array: a keystroke that moves no difference
      // re-renders nothing that reads the context.
      return {
        values,
        differingPaths: isEqual(prev.differingPaths, next)
          ? prev.differingPaths
          : next,
      };
    });
  }, []);
  const context = useMemo(
    () => ({ report, differingPaths }),
    [report, differingPaths],
  );
  return (
    <ValueDiffContext.Provider value={context}>
      {children}
    </ValueDiffContext.Provider>
  );
}

// Reports the object a value display shows, and returns the paths where the
// values in the same provider differ: null outside one.
export function useValueDiff(shown: Shown | null): string[][] | null {
  const context = useContext(ValueDiffContext);
  const report = context?.report;
  const id = useId();
  // Replaced in one step: taking the old value out first would hand every
  // reader new paths on each keystroke.
  useEffect(() => {
    report?.(id, shown);
  }, [report, id, shown]);
  useEffect(() => () => report?.(id, null), [report, id]);
  return context?.differingPaths ?? null;
}

// Reports a JSON value being edited, for the values beside it to compare
// against, and returns the paths where they differ. `sparseBase` is the value
// a sparse patch merges onto; null when the text is the whole value. Null text
// reports nothing.
export function useReportedJsonValue(
  text: string | null,
  sparseBase: string | null,
): string[][] | null {
  // Nothing compares outside a provider, so skip the parse.
  const comparing = useContext(ValueDiffContext) !== null;
  const shown = useMemo((): Shown | null => {
    if (!comparing || text === null) return null;
    if (text.length > MAX_COMPARED_LENGTH) return TOO_LARGE;
    const value = parsePlainJSONObject(text);
    if (!value || sparseBase === null) return value;
    return { ...(parsePlainJSONObject(sparseBase) ?? {}), ...value };
  }, [comparing, text, sparseBase]);
  return useValueDiff(shown);
}

// For a whole-value JSON editor: the lines of its text that differ from the
// other values in the same provider.
export function useEditorDiffLines(text: string | null): number[] {
  const differingPaths = useReportedJsonValue(text, null);
  return useMemo(
    () =>
      text !== null && differingPaths
        ? getJsonPathsLines(text, differingPaths)
        : [],
    [text, differingPaths],
  );
}
