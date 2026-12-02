import { ReactNode, useEffect, useMemo, useState } from "react";
import type { Ace } from "ace-builds";
import isEqual from "lodash/isEqual";
import { Box, Flex } from "@radix-ui/themes";
import {
  expandSparseToFull,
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
import { getDifferingPaths } from "@/components/Features/jsonDiffPaths";
import useEasedHeight from "@/hooks/useEasedHeight";
import KeptKeysWarning from "@/components/Features/KeptKeysWarning";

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
  const expand = () => {
    const expanded = expandSparseToFull(value, defaultValue ?? "");
    return formatJSON(expanded) ?? expanded;
  };
  const [view, setView] = useState<"sparse" | "full">(
    startFull ? "full" : "sparse",
  );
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
  if (
    wasSparse !== sparse ||
    knownValue !== value ||
    knownDefault !== defaultValue
  ) {
    const nextView =
      sparse && !wasSparse ? (startFull ? "full" : "sparse") : view;
    setWasSparse(sparse);
    setKnownValue(value);
    setKnownDefault(defaultValue);
    setView(nextView);
    if (sparse && nextView === "full") seedFull();
  }
  const full = sparse && view === "full";
  const shown = full ? fullText : value;
  const setShown = full
    ? (text: string) => {
        const patch = stripDefaultsForSparse(text, defaultValue ?? "", pinned);
        setFullText(text);
        setKnownValue(patch);
        setValue(patch);
      }
    : setValue;
  const keptKeys = useMemo(() => {
    const typed = full ? parsePlainJSONObject(fullText) : null;
    const base = parsePlainJSONObject(defaultValue ?? "");
    return typed && base
      ? Object.keys(base).filter((k) => k !== "$extends" && !(k in typed))
      : [];
  }, [full, fullText, defaultValue]);
  // The whole value is reported by its caller, which marks its lines.
  const siblingPaths = useReportedJsonValue(
    sparse ? value : null,
    defaultValue ?? "",
  );
  // In the full value, the lines of what the patch sets (what differs from the
  // default, and the keys it restates) and of where the values beside it
  // differ. The patch alone is already just the changes.
  const patchLines = useMemo(() => {
    const typed = full ? parsePlainJSONObject(fullText) : null;
    const base = parsePlainJSONObject(defaultValue ?? "");
    const patch = parsePlainJSONObject(value) ?? {};
    return typed && base
      ? getJsonPathsLines(fullText, [
          ...getDifferingPaths([base, typed]),
          ...Object.keys(patch)
            .filter((k) => k in base && isEqual(patch[k], base[k]))
            .map((k) => [k]),
          ...(siblingPaths ?? []),
        ])
      : undefined;
  }, [full, fullText, defaultValue, value, siblingPaths]);
  // Full text that isn't an object is stored whole, which Sparse would then
  // show as the patch.
  const switchBlocked =
    full &&
    !parsePlainJSONObject(fullText) &&
    parsePlainJSONObject(defaultValue ?? "")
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

  // Lock scrolling on the underlying page while the fullscreen overlay is open.
  useEffect(() => {
    if (!fullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [fullscreen]);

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
