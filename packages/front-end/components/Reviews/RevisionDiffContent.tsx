import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import {
  ExpandableDiff,
  DiffCommentsProps,
  DiffFormatToggle,
  CopyDiffButton,
  useDiffFormat,
  stringifyForRawDiff,
  type DiffFormat,
} from "@/components/Reviews/Feature/RevisionDiffUtils";
import { capitalizeFirstLetter } from "@/services/utils";
import { COMPACT_DIFF_STYLES } from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";
import { DiffItem } from "@/components/Revision/useRevisionDiff";
import { diffSectionAnchorKey } from "@/components/Revision/RevisionDiff";

// Generic clone of the feature flow's Changes-tab diff chrome
// (components/Reviews/Feature/RevisionDiffUtils.tsx `DiffContent`): a
// JSON/raw format toggle + Copy diff over the JSON diff list. The feature
// `DiffContent` is typed around FeatureRevisionInterface (required `feature`,
// `FeatureRevisionDiff[]`, feature notes + ramp/action supplemental diffs), so
// it's cloned here adapted to the generic revision `DiffItem` shape rather than
// generalized in place — the feature side stays untouched. The diff ITEMS stay
// entity-specific (each side's own diff hook); only the rendering chrome is
// shared. Reuses the feature's DiffFormatToggle / ExpandableDiff / CopyDiffButton.
export function RevisionDiffContent({
  diffs,
  diffComments,
  raw,
  entityName,
  entityNoun = "revision",
  formats = ["json", "raw"],
  showCopyDiff = true,
}: {
  diffs: DiffItem[];
  // Gutter comment wiring for the JSON diffs (see ExpandableDiff).
  diffComments?: DiffCommentsProps;
  // Whole before/after of the entity, powering the "Raw JSON" view.
  raw?: { before: unknown; after: unknown; title?: string };
  // Entity display name, used in the copied diff.
  entityName: string;
  // Noun for the copied diff's heading ("Changes to <noun> …").
  entityNoun?: string;
  // Which view formats to offer (defaults to JSON + Raw, matching the feature
  // Changes tab; the Conversation tab renders the formatted summary itself).
  formats?: DiffFormat[];
  showCopyDiff?: boolean;
}) {
  const [format, setFormat] = useDiffFormat();
  const allowed = formats;
  // Clamp the shared preference into this surface's formats; fall back from
  // "raw" when no whole-shape data was supplied.
  let effective: DiffFormat = allowed.includes(format)
    ? format
    : allowed.includes("json")
      ? "json"
      : allowed[0];
  if (effective === "raw" && !raw) {
    effective = allowed.includes("json") ? "json" : allowed[0];
  }

  const diffsWithChanges = diffs.filter((d) => d.a !== d.b);

  if (diffsWithChanges.length === 0) {
    return (
      <Box p="4">
        <Text color="text-low">No changes between these revisions.</Text>
      </Box>
    );
  }

  return (
    <Box p="4">
      {(allowed.filter((f) => f !== "raw" || !!raw).length >= 2 ||
        showCopyDiff) && (
        <Flex align="center" justify="between" gap="2" wrap="wrap" mb="3">
          <DiffFormatToggle
            value={effective}
            setValue={setFormat}
            showRaw={!!raw}
            options={allowed}
          />
          {showCopyDiff && (
            <Box ml="auto">
              <CopyDiffButton
                entityName={entityName}
                entityNoun={entityNoun}
                diffs={diffsWithChanges.map((d) => ({
                  title: d.label,
                  a: d.a,
                  b: d.b,
                }))}
              />
            </Box>
          )}
        </Flex>
      )}

      {effective === "raw" && raw ? (
        <ExpandableDiff
          title={raw.title ?? `${capitalizeFirstLetter(entityNoun)} revision`}
          a={stringifyForRawDiff(raw.before)}
          b={stringifyForRawDiff(raw.after)}
          defaultOpen={true}
          styles={COMPACT_DIFF_STYLES}
          anchorKey="raw"
          comments={diffComments}
        />
      ) : (
        <Flex direction="column">
          {diffsWithChanges.map((d, i) => (
            <ExpandableDiff
              key={i}
              title={d.label}
              a={d.a}
              b={d.b}
              defaultOpen={true}
              styles={COMPACT_DIFF_STYLES}
              anchorKey={
                diffComments ? diffSectionAnchorKey(d.label) : undefined
              }
              comments={diffComments}
            />
          ))}
        </Flex>
      )}
    </Box>
  );
}
