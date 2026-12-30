import {
  FeatureInterface,
  FeatureTestResult,
  FeatureValueType,
} from "shared/types/feature";
import React, {
  CSSProperties,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PiCheck, PiCopy } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { parsePlainJSONObject } from "shared/util";
import InlineCode, {
  LinkifyConfig,
} from "@/components/SyntaxHighlighting/InlineCode";
import VirtualizedCode, {
  isLongCode,
  RenderInFullContext,
} from "@/components/SyntaxHighlighting/VirtualizedCode";
import { useConstantLinkify } from "@/components/Constants/useConstantLinkify";
import styles from "@/components/Archetype/ArchetypeResults.module.scss";
import Link from "@/ui/Link";
import { Popover } from "@/ui/Popover";
import { parseFeatureResult } from "@/hooks/useArchetype";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import Button from "@/ui/Button";
import ScrollArea from "@/ui/ScrollArea";
import Text from "@/ui/Text";
import CornerActions, {
  ActionsOverlay,
  CopyCornerButton,
  FullscreenCornerButton,
} from "./CornerActions";
import { useValueDiff } from "./ValueDiffContext";
import { getDifferingPaths, getRestatedKeys } from "./jsonDiffPaths";
import { formatJsonValue, getJsonPathsLines } from "./jsonFieldLines";

// For sparse JSON rules, the stored `value` is only the patch. We display the
// fully expanded value (default merged with the patch) and mark what the rule
// sets in it. Returns null when the value isn't a plain object
// (sparse is then a no-op and the value renders normally).
function getSparseMerge(
  value: string,
  defaultValue: string | undefined,
): { merged: Record<string, unknown>; patchPaths: string[][] } | null {
  const patch = parsePlainJSONObject(value);
  if (!patch) return null;
  const defaultObj = parsePlainJSONObject(defaultValue ?? "") ?? {};
  const merged = { ...defaultObj, ...patch };
  return {
    merged,
    patchPaths: [
      ...getDifferingPaths([defaultObj, merged]),
      ...getRestatedKeys(defaultObj, patch),
    ],
  };
}

function parseJsonArray(value: string): unknown[] | null {
  if (!value.trimStart().startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// A value as one of several in a list, kept short.
const BOOLEAN_ON = "var(--green-9)";
const BOOLEAN_OFF = "var(--gray-7)";

export const BOOLEAN_DOT_PX = { sm: 8, md: 10 } as const;

// A boolean's dot: true, false, or true for only some users. Empty is
// nothing served at all.
export function BooleanDot({
  fill,
  size = "md",
}: {
  fill: "on" | "off" | "split" | "empty";
  size?: keyof typeof BOOLEAN_DOT_PX;
}) {
  const diameter = BOOLEAN_DOT_PX[size];
  return (
    <span
      style={{
        flexShrink: 0,
        alignSelf: "center",
        boxSizing: "border-box",
        height: diameter,
        width: diameter,
        borderRadius: "50%",
        border: fill === "empty" ? "1.5px solid var(--gray-8)" : undefined,
        background:
          fill === "split"
            ? `linear-gradient(90deg, ${BOOLEAN_ON} 50%, ${BOOLEAN_OFF} 50%)`
            : fill === "on"
              ? BOOLEAN_ON
              : fill === "off"
                ? BOOLEAN_OFF
                : undefined,
      }}
    />
  );
}

// Longer than any line a clamped value has room for.
const MAX_CLAMPED_LINE_LENGTH = 200;

export const LISTED_VALUE_STYLE: CSSProperties = {
  maxHeight: 100,
  overflowY: "auto",
  maxWidth: "100%",
};

// Lines shown around the changed ones when a box fits to them.
const FOCUS_CONTEXT = 2;

export default function ValueDisplay({
  value,
  type,
  full = true,
  additionalStyle = {},
  fullStyle = { maxHeight: 150, overflowY: "auto", maxWidth: "100%" },
  fullClassName = "",
  showFullscreenButton: _showFullscreenButton = false,
  showCopyButton = true,
  copyButtonClassName,
  isFullscreen = false,
  actionsOverlay,
  sparse = false,
  defaultValue,
  fullscreenHeader = "Feature Value",
  linkify,
  lineHeight,
  monochrome,
  split = false,
  size = "md",
  extraActions,
  multiline = false,
  focusChanges = false,
  maxLines,
}: {
  value: string;
  type: FeatureValueType;
  // A boolean's; "sm" suits a tooltip.
  size?: "sm" | "md";
  full?: boolean;
  additionalStyle?: CSSProperties;
  fullStyle?: CSSProperties;
  fullClassName?: string;
  showFullscreenButton?: boolean;
  showCopyButton?: boolean;
  // Optional class on the copy button — lets a caller fade/reveal it (e.g. on
  // row hover) without affecting other ValueDisplay usages.
  copyButtonClassName?: string;
  isFullscreen?: boolean;
  actionsOverlay?: ActionsOverlay;
  // Header for the fullscreen modal (e.g. "Constant Value" when reused outside features).
  fullscreenHeader?: string;
  // When true (JSON rules flagged sparse), `value` is a partial patch. We show
  // the expanded value (default + patch) with the patched keys in bold.
  sparse?: boolean;
  // The feature's default value, used to expand a sparse patch.
  defaultValue?: string;
  // Overrides the default constant linkify (matching `@const:` references render
  // as links to the referenced constant). Rarely needed — pass to customize or,
  // with a no-op getHref, effectively disable linking.
  linkify?: LinkifyConfig;
  // Override the rendered code line height (passed through to InlineCode).
  lineHeight?: number;
  monochrome?: boolean;
  // A boolean served to only some users: its dot is half filled.
  split?: boolean;
  // More buttons in the same row as copy and fullscreen, after them.
  extraActions?: ReactNode;
  // Every object and array on its own lines, however short.
  multiline?: boolean;
  // The box fits the lines that differ, with a little context around them,
  // up to its usual cap, and opens on them.
  focusChanges?: boolean;
  // Cut off with an ellipsis after this many lines, instead of scrolling.
  maxLines?: number;
}) {
  // Link `@const:` references to their constant by default on every surface that
  // renders a value, unless the caller supplies its own linkify config.
  const constantLinkify = useConstantLinkify();
  const resolvedLinkify = linkify ?? constantLinkify;

  const [modalOpen, setModalOpen] = useState(false);
  const { performCopy, copySuccess } = useCopyToClipboard({
    timeout: 800,
  });
  const sparseMerge = useMemo(
    () =>
      sparse && type === "json" ? getSparseMerge(value, defaultValue) : null,
    [sparse, type, value, defaultValue],
  );
  // Beside other values (an experiment's variations), what differs between
  // them is tinted instead.
  const shown = useMemo(() => {
    if (type !== "json") return null;
    if (sparseMerge) return sparseMerge.merged;
    const list = parseJsonArray(value);
    return list ?? parsePlainJSONObject(value);
  }, [type, sparseMerge, value]);
  const differingPaths = useValueDiff(isFullscreen ? null : shown);
  // Marked or tinted keys each keep their own lines.
  const keysOnOwnLines = !!sparseMerge || !!differingPaths?.length;
  const formatted = useMemo(() => {
    if (type === "boolean") return value;
    if (type === "number") return value || "null";
    if (type === "string") return '"' + value + '"';
    try {
      // Sparse rules display the expanded (merged) value, not the raw patch.
      const json = sparseMerge?.merged ?? JSON.parse(value);
      return multiline
        ? JSON.stringify(json, null, 2)
        : formatJsonValue(json, { keysOnOwnLines });
    } catch (e) {
      return value;
    }
  }, [value, type, sparseMerge, keysOnOwnLines, multiline]);

  // Long values highlight only the visible lines, inside a box that scrolls
  // even when the caller set no height limit
  const renderInFull = useContext(RenderInFullContext);
  const virtualize = useMemo(
    () => !renderInFull && isLongCode(formatted),
    [renderInFull, formatted],
  );
  const boxStyle =
    virtualize &&
    fullStyle.maxHeight === undefined &&
    fullStyle.height === undefined
      ? { ...fullStyle, maxHeight: "70vh", overflowY: "auto" as const }
      : fullStyle;

  // 1-based line numbers that differ: what a sparse value changes in the
  // default, and where the values beside it part from it.
  const highlightLines = useMemo(
    () =>
      getJsonPathsLines(formatted, [
        ...(sparseMerge?.patchPaths ?? []),
        ...(differingPaths ?? []),
      ]),
    [sparseMerge, differingPaths, formatted],
  );

  // The first emphasized line can sit far down a tall object that's clipped by
  // the fixed-height scroll box. When it's out of view, scroll it near the top
  // (with a line of padding above). The content is a lazily-loaded syntax
  // highlighter, so poll on animation frames until it has rendered enough to be
  // scrollable, scroll once, then stop (bounded so a short, non-scrollable value
  // doesn't poll forever).
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!highlightLines.length) return;
    const el = scrollBoxRef.current;
    if (!el) return;
    const firstHighlighted = Math.min(...highlightLines);
    const totalLines = formatted.split("\n").length;
    let raf = 0;
    let attempts = 0;
    const tryScroll = () => {
      const rendered = el.querySelector("code")?.children;
      if (
        focusChanges &&
        el.scrollHeight > 0 &&
        rendered?.length === totalLines
      ) {
        const sorted = [...highlightLines].sort((a, b) => a - b);
        const from = Math.max(1, sorted[0] - FOCUS_CONTEXT);
        const to = Math.min(
          totalLines,
          sorted[sorted.length - 1] + FOCUS_CONTEXT,
        );
        const origin = el.getBoundingClientRect().top - el.scrollTop;
        const row = (n: number) => rendered[n - 1].getBoundingClientRect();
        const start = from === 1 ? 0 : row(from).top - origin;
        const end =
          to === totalLines ? el.scrollHeight : row(to).bottom - origin;
        const root = el.closest(".rt-ScrollAreaRoot");
        const cap = root ? parseFloat(getComputedStyle(root).maxHeight) : NaN;
        el.style.maxHeight = `${Math.ceil(
          Number.isNaN(cap) ? end - start : Math.min(end - start, cap),
        )}px`;
        el.scrollTop = start;
        return;
      }
      if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) {
        // Measured where the highlighter renders a row per line, since a
        // wrapped line is taller than the rest.
        const rows = el.querySelector("code")?.children;
        const line = rows?.[firstHighlighted - 1];
        if (line instanceof HTMLElement && rows?.length === totalLines) {
          const top =
            line.getBoundingClientRect().top -
            el.getBoundingClientRect().top +
            el.scrollTop;
          if (top + line.offsetHeight <= el.clientHeight) return;
          const above = rows[firstHighlighted - 2];
          el.scrollTop = Math.max(
            0,
            top - (above instanceof HTMLElement ? above.offsetHeight : 0),
          );
          return;
        }
        const rowHeight = el.scrollHeight / totalLines;
        if (firstHighlighted * rowHeight <= el.clientHeight) return;
        const targetLine = Math.max(0, firstHighlighted - 2); // 0-based, minus a line of padding
        el.scrollTop = targetLine * rowHeight;
        return;
      }
      if (++attempts < 90) raf = requestAnimationFrame(tryScroll);
    };
    raf = requestAnimationFrame(tryScroll);
    return () => cancelAnimationFrame(raf);
  }, [highlightLines, formatted, focusChanges]);

  const showFullscreenButton = _showFullscreenButton && type === "json";

  if (type === "boolean") {
    const on = !(value === "false" || value === "null" || !value);
    return (
      <Flex
        as="span"
        display="inline-flex"
        align="center"
        gap="1"
        wrap="nowrap"
      >
        <BooleanDot fill={split ? "split" : on ? "on" : "off"} size={size} />
        <span
          style={{
            color: on ? "var(--green-11)" : "var(--color-text-low)",
            fontSize:
              size === "sm" ? "var(--font-size-1)" : "var(--font-size-2)",
          }}
        >
          <Text mono size="inherit" weight="semibold">
            {on ? "true" : "false"}
          </Text>
        </span>
      </Flex>
    );
  }

  if (!full) {
    return (
      <div
        style={{
          textOverflow: "ellipsis",
          overflow: "hidden",
          maxWidth: "180px",
          whiteSpace: "nowrap",
          ...additionalStyle,
        }}
        className="text-muted"
      >
        {formatted}
      </div>
    );
  }

  if (maxLines) {
    return (
      <InlineCode
        language="json"
        code={formatted.slice(0, maxLines * MAX_CLAMPED_LINE_LENGTH)}
        linkify={resolvedLinkify}
        lineHeight={lineHeight}
        monochrome={monochrome}
        maxLines={maxLines}
      />
    );
  }

  return (
    <>
      <CornerActions
        // Only the lines near the viewport render when it's long, so it can't
        // hug its widest line without a long one widening it mid-scroll: it
        // takes the full width instead.
        overlay={
          virtualize && actionsOverlay?.inline
            ? { ...actionsOverlay, inline: false }
            : actionsOverlay
        }
        oneLine={!formatted.includes("\n")}
        actions={
          isFullscreen ? null : (
            <>
              {showCopyButton && (type === "json" || type === "string") ? (
                <CopyCornerButton
                  copied={copySuccess}
                  onCopy={() => performCopy(sparseMerge ? formatted : value)}
                  className={copyButtonClassName}
                />
              ) : null}
              {showFullscreenButton && (
                <FullscreenCornerButton onClick={() => setModalOpen(true)} />
              )}
              {extraActions}
            </>
          )
        }
      >
        {/* The gutter keeps highlighted lines clear of the scrollbar. */}
        <ScrollArea
          ref={scrollBoxRef}
          gutter
          edgeCue="fade"
          className={fullClassName}
          style={{
            // A container can raise it with --value-max-height.
            maxHeight:
              boxStyle.maxHeight === undefined
                ? undefined
                : `var(--value-max-height, ${
                    typeof boxStyle.maxHeight === "number"
                      ? `${boxStyle.maxHeight}px`
                      : boxStyle.maxHeight
                  })`,
            minHeight: boxStyle.minHeight,
            height: boxStyle.height,
            maxWidth: boxStyle.maxWidth,
          }}
        >
          {virtualize ? (
            <VirtualizedCode
              scrollRef={scrollBoxRef}
              language="json"
              code={formatted}
              highlightLines={highlightLines}
              linkify={resolvedLinkify}
              lineHeight={lineHeight}
              monochrome={monochrome}
            />
          ) : (
            <InlineCode
              language="json"
              code={formatted}
              highlightLines={highlightLines}
              linkify={resolvedLinkify}
              lineHeight={lineHeight}
              monochrome={monochrome}
            />
          )}
        </ScrollArea>
      </CornerActions>
      {modalOpen && (
        <ModalStandard
          header={fullscreenHeader}
          open={modalOpen}
          close={() => setModalOpen(false)}
          trackingEventModalType=""
          size="fill"
          secondaryAction={
            copySuccess ? (
              <Button style={{ width: 100 }} icon={<PiCheck />} color="gray">
                Copied
              </Button>
            ) : (
              <Button
                style={{ width: 100 }}
                icon={<PiCopy />}
                onClick={() => {
                  if (!copySuccess)
                    performCopy(sparseMerge ? formatted : value);
                }}
              >
                Copy
              </Button>
            )
          }
          closeCta="Close"
        >
          <ValueDisplay
            value={value}
            type={type}
            full={true}
            fullStyle={{ minHeight: 400, maxWidth: "100%" }}
            isFullscreen={true}
            sparse={sparse}
            defaultValue={defaultValue}
            linkify={resolvedLinkify}
            lineHeight={lineHeight}
            multiline={multiline}
          />
        </ModalStandard>
      )}
    </>
  );
}

export function ArchetypeValueDisplay({
  result,
  feature,
  showDetails = false,
}: {
  result: FeatureTestResult;
  feature: { valueType: FeatureInterface["valueType"] };
  // Inline, instead of behind the cell's Details link.
  showDetails?: boolean;
}) {
  const { matchedRuleName, brief, debugLog } = parseFeatureResult(result);
  // The default-value line ends the log; it isn't a numbered rule.
  const endsWithDefault = result?.result?.source === "defaultValue";
  const details = (
    <Flex direction="column" gap="2">
      {!result.enabled ? (
        <Text size="sm" color="text-mid">
          Feature disabled for this environment
        </Text>
      ) : (
        <Box>
          <Text as="div" size="sm" color="text-mid">
            Matched rule
          </Text>
          <Text as="div" size="sm" weight="medium">
            {matchedRuleName || "None"}
          </Text>
        </Box>
      )}
      {debugLog.length > 0 && (
        <Flex direction="column" gap="1">
          {debugLog.map((log, i) => {
            const numbered = !(endsWithDefault && i === debugLog.length - 1);
            return (
              <Flex key={i} align="start" gap="2">
                {numbered && <span className={styles.logStep}>{i + 1}</span>}
                <Text size="sm">{log}</Text>
              </Flex>
            );
          })}
        </Flex>
      )}
    </Flex>
  );
  return (
    <div className="text-left">
      {result.enabled ? (
        <ValueDisplay
          value={
            typeof result.result?.value === "string"
              ? result.result.value
              : JSON.stringify(result.result?.value ?? null)
          }
          type={feature.valueType}
          full={true}
          showCopyButton={false}
        />
      ) : (
        <Text color="text-low">disabled</Text>
      )}
      {showDetails ? (
        <Box
          mt="2"
          p="2"
          style={{
            background: "var(--gray-a2)",
            boxShadow: "inset 2px 0 0 var(--violet-a6)",
            borderRadius: "var(--radius-2)",
          }}
        >
          {details}
        </Box>
      ) : (
        <Flex align="center" gapX="3" gapY="1" wrap="wrap">
          {brief && (
            <Text size="sm" color="text-mid">
              {brief}
            </Text>
          )}
          <span className={styles.revealOnCellHover}>
            <Popover
              side="bottom"
              align="start"
              triggerAsChild
              trigger={<Link size="sm">Details</Link>}
              content={
                <Box style={{ maxWidth: "min(92vw, 360px)" }}>{details}</Box>
              }
            />
          </span>
        </Flex>
      )}
    </div>
  );
}
