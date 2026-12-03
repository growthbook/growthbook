import { ReactNode, useEffect, useMemo, useState } from "react";
import type { Ace } from "ace-builds";
import { Box, Flex } from "@radix-ui/themes";
import { CONSTANT_EXTENDS_KEY } from "shared/constants";
import isEqual from "lodash/isEqual";
import {
  expandSparseToFull,
  parseLooseJSON,
  parsePlainJSONObject,
  stripDefaultsForSparse,
} from "shared/util";
import Text from "@/ui/Text";
import CodeTextArea, {
  LineMark,
  TEN_LINES_HEIGHT,
} from "@/components/Forms/CodeTextArea";
import Button from "@/ui/Button";
import {
  SparseFullControl,
  SparsePatchBar,
  SparsePatchIndicator,
} from "@/components/Features/SparsePatchToggle";
import { useReportedJsonValue } from "@/components/Features/ValueDiffContext";
import FormatJsonAction from "@/components/Features/FormatJsonAction";
import { formatJSON } from "@/services/features";
import { getJsonPathsLines } from "@/components/Features/jsonFieldLines";
import {
  getDifferingPaths,
  getRestatedKeys,
} from "@/components/Features/jsonDiffPaths";
import useEasedHeight from "@/hooks/useEasedHeight";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import KeptKeysWarning from "@/components/Features/KeptKeysWarning";

// Whether `value` is what repairing the loose JSON in `text` gives.
function isRepairOf(text: string, value: string): boolean {
  if (parsePlainJSONObject(text)) return false;
  try {
    return isEqual(parseLooseJSON(text), JSON.parse(value));
  } catch {
    return false;
  }
}

// One editor serves a value whether or not it's a sparse patch, so turning
// sparse on or off keeps the bar and the cursor in place. Whichever view is
// edited, only the difference from the default is stored.
export default function SparseValueEditor({
  value,
  setValue,
  sparse = true,
  defaultValue,
  label,
  placeholder,
  disabled = false,
  defaultHeight,
  condensed = false,
  startFull = false,
  barStart,
  actions,
  onEditorLoad,
  helpText,
  highlightLines,
  lineMarks,
  autoFocus,
}: {
  value: string;
  setValue: (v: string) => void;
  // False while the value is the whole value, and only the switch is offered.
  sparse?: boolean;
  // Feature default value the patch is merged onto.
  defaultValue?: string;
  label?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  defaultHeight?: number;
  // Tighter layout for embedded contexts like ramp step editors: a shorter
  // default editor height.
  condensed?: boolean;
  // Opens showing the full value, for a value that's being created.
  startFull?: boolean;
  // The left of the bar, opposite Sparse and Full: the sparse switch. Without
  // one, the bar just says the value is a sparse patch.
  barStart?: ReactNode;
  // More `EditorAction`s, before Format JSON.
  actions?: ReactNode;
  // Exposes the Ace editor so a parent's constant picker can insert at the
  // cursor.
  onEditorLoad?: (editor: Ace.Editor) => void;
  helpText?: ReactNode;
  highlightLines?: number[];
  lineMarks?: LineMark[];
  autoFocus?: boolean;
}) {
  const def = defaultValue ?? "";
  const expand = () => {
    const expanded = expandSparseToFull(value, def);
    return formatJSON(expanded) ?? expanded;
  };
  const initialView = startFull ? "full" : "sparse";
  const [view, setView] = useState<"sparse" | "full">(initialView);
  const patchKeys = () => Object.keys(parsePlainJSONObject(value) ?? {});
  // The full value as typed, of which `value` keeps the difference.
  const [fullText, setFullText] = useState(() => (startFull ? expand() : ""));
  // What the patch set when the full value was seeded. Those keys stay set
  // even where they match the default, which can change.
  const [pinned, setPinned] = useState(() => (startFull ? patchKeys() : []));
  const seedFull = () => {
    setFullText(expand());
    setPinned(patchKeys());
  };
  // Turning sparse on opens the view a new editor would.
  const [wasSparse, setWasSparse] = useState(sparse);
  // The value and default as this editor last knew them. One that arrives
  // from outside (a repair on save, say) replaces the full text too, so it's
  // seen before it's saved.
  const [knownValue, setKnownValue] = useState(value);
  const [knownDefault, setKnownDefault] = useState(defaultValue);
  // Full text that isn't an object is stored whole, so its repair arrives
  // whole: the full value, of which only the difference is kept.
  const [repairedPatch, setRepairedPatch] = useState<string | null>(null);
  if (
    wasSparse !== sparse ||
    knownValue !== value ||
    knownDefault !== defaultValue
  ) {
    const nextView = sparse && !wasSparse ? initialView : view;
    const repaired =
      wasSparse && sparse && view === "full" && isRepairOf(knownValue, value);
    const patch = repaired ? stripDefaultsForSparse(value, def, pinned) : null;
    setWasSparse(sparse);
    setKnownValue(value);
    setKnownDefault(defaultValue);
    setView(nextView);
    setRepairedPatch(patch === value ? null : patch);
    if (repaired) {
      setFullText(formatJSON(value) ?? value);
    } else if (value !== repairedPatch && sparse && nextView === "full") {
      seedFull();
    }
  }
  useEffect(() => {
    if (repairedPatch !== null) setValue(repairedPatch);
  }, [repairedPatch, setValue]);
  const full = sparse && view === "full";
  const shown = full ? fullText : value;
  const setShown = full
    ? (text: string) => {
        const patch = stripDefaultsForSparse(text, def, pinned);
        setFullText(text);
        setKnownValue(patch);
        setRepairedPatch(null);
        setValue(patch);
      }
    : setValue;
  const base = useMemo(() => parsePlainJSONObject(def), [def]);
  const typed = useMemo(
    () => (full ? parsePlainJSONObject(fullText) : null),
    [full, fullText],
  );
  const keptKeys = useMemo(
    () =>
      typed && base
        ? Object.keys(base).filter(
            (k) => k !== CONSTANT_EXTENDS_KEY && !(k in typed),
          )
        : [],
    [typed, base],
  );
  // The whole value is reported by its caller, which marks its lines.
  const siblingPaths = useReportedJsonValue(sparse ? value : null, def);
  // In the full value, the lines of what the patch sets (what differs from the
  // default, and the keys it restates) and of where the values beside it
  // differ. The patch alone is already just the changes.
  const patchLines = useMemo(() => {
    const patch = parsePlainJSONObject(value) ?? {};
    return typed && base
      ? getJsonPathsLines(fullText, [
          ...getDifferingPaths([base, typed]),
          ...getRestatedKeys(base, patch),
          ...(siblingPaths ?? []),
        ])
      : undefined;
  }, [typed, base, fullText, value, siblingPaths]);
  // Full text that isn't an object is stored whole, which Sparse would then
  // show as the patch.
  const switchBlocked =
    full && !typed && base
      ? "Make the value a valid JSON object to switch views."
      : undefined;
  const [fullscreen, setFullscreen] = useState(false);

  // Sparse patches are small, so default to ~half the normal editor height
  // (or shorter still when condensed); the full value gets twice that. A
  // caller-provided height is an explicit override — respect it as-is.
  const sparseHeight = condensed ? 64 : Math.round(TEN_LINES_HEIGHT / 2);
  const height =
    defaultHeight ??
    (!sparse ? TEN_LINES_HEIGHT : full ? sparseHeight * 2 : sparseHeight);
  const box = useEasedHeight<HTMLDivElement>(view);

  // Escape exits fullscreen (mirrors CodeTextArea's behavior).
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setFullscreen(false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  useBodyScrollLock(fullscreen);

  const indicator = sparse ? <SparsePatchIndicator /> : null;
  // Leaving sparse mode would close the overlay.
  const status = fullscreen ? indicator : (barStart ?? indicator);
  const bar =
    status || sparse ? (
      <SparsePatchBar status={status} legend={!!patchLines?.length}>
        {sparse ? (
          <SparseFullControl
            full={view === "full"}
            blocked={switchBlocked}
            setFull={(next) => {
              if (next) seedFull();
              setView(next ? "full" : "sparse");
            }}
          />
        ) : null}
      </SparsePatchBar>
    ) : undefined;

  return (
    <div
      ref={box}
      style={
        fullscreen
          ? {
              position: "fixed",
              inset: 0,
              zIndex: 1050,
              backgroundColor: "var(--color-surface-solid)",
              padding: "1rem",
              display: "flex",
              flexDirection: "column",
            }
          : undefined
      }
    >
      {fullscreen ? (
        <Flex align="center" gap="3" mb="2">
          {label ? <Text weight="semibold">{label}</Text> : null}
          <Box ml="auto">
            <Button
              type="button"
              size="sm"
              color="gray"
              variant="ghost"
              onClick={() => setFullscreen(false)}
            >
              Exit full screen (ESC)
            </Button>
          </Box>
        </Flex>
      ) : null}
      <Box style={fullscreen ? { flex: 1, minHeight: 0 } : undefined}>
        <CodeTextArea
          language="json"
          value={shown}
          setValue={setShown}
          helpText={fullscreen ? undefined : helpText}
          actions={
            disabled ? null : (
              <>
                {actions}
                <FormatJsonAction value={shown} setValue={setShown} />
              </>
            )
          }
          placeholder={placeholder}
          disabled={disabled}
          resizable={!fullscreen}
          fullHeight={fullscreen}
          defaultHeight={height}
          slimGutter
          showCopyButton={true}
          showFullscreenButton={!fullscreen}
          onRequestFullscreen={() => setFullscreen(true)}
          onEditorLoad={onEditorLoad}
          matchValueDisplay
          header={bar}
          historyKey={sparse ? view : "whole"}
          highlightLines={patchLines ?? highlightLines}
          lineMarks={lineMarks}
          autoFocus={autoFocus}
        />
        <KeptKeysWarning
          patch="A sparse patch"
          source="default value"
          keys={keptKeys}
        />
      </Box>
    </div>
  );
}
