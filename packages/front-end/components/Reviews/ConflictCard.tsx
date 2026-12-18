import { ReactNode } from "react";
import startCase from "lodash/startCase";
import { datetime } from "shared/dates";
import { DiffMethod } from "react-diff-viewer-continued";
import { Box, Flex } from "@radix-ui/themes";
import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { MergeStrategy } from "shared/util";
import Button from "@/ui/Button";
import RadioCards from "@/ui/RadioCards";
import Text from "@/ui/Text";
import SegmentedControl from "@/ui/SegmentedControl";
import LazyDiffViewer from "@/components/AuditHistoryExplorer/LazyDiffViewer";
import { COMPACT_DIFF_STYLES } from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";
import {
  Card,
  type Experiments,
  GENERAL_LABEL,
  GeneralValue,
  RuleConflictSide,
  ruleTitle,
  Tag,
} from "@/components/ReviewRequests/ChangeCards";
import ListItems from "@/components/ReviewRequests/ListItems";
import styles from "./ConflictCard.module.scss";

function conflictText(value: unknown): string {
  if ((value ?? null) === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

const isStructured = (v: unknown) =>
  (typeof v === "object" && v !== null && !Array.isArray(v)) ||
  (Array.isArray(v) && v.some((x) => typeof x === "object" && x !== null));

const isJsonText = (v: unknown) => {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
};

const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

// What a Feature Flag's rule conflicts read their values against.
export type RuleConflictContext = {
  feature: FeatureInterface;
  experiments: Experiments;
};

// One rule of a Feature Flag; its order is a list of ids.
const isRuleConflict = (field: string) =>
  field.startsWith("rules.") && field !== "rules.order";

const asRule = (v: unknown): FeatureRule | null =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as FeatureRule)
    : null;

type ConflictValues = {
  field: string;
  base: unknown;
  live: unknown;
  draft: unknown;
};

// Readable as changes, not only as a raw diff.
export function readsAsChanges(
  { field, base, live, draft }: ConflictValues,
  rules?: RuleConflictContext,
): boolean {
  return (
    (!!rules && isRuleConflict(field)) ||
    [base, live, draft].every((v) => !isStructured(v) && !isJsonText(v))
  );
}

// What one side did to the value both started from.
function SideChange({
  field,
  base,
  value,
  raw,
  rules,
}: {
  field: string;
  base: unknown;
  value: unknown;
  raw: boolean;
  rules?: RuleConflictContext;
}) {
  if (!raw && rules && isRuleConflict(field)) {
    return (
      <RuleConflictSide
        base={asRule(base)}
        rule={asRule(value)}
        feature={rules.feature}
        experiments={rules.experiments}
      />
    );
  }
  if (!raw && isStringList(base) && isStringList(value)) {
    const was = new Set(base);
    const now = new Set(value);
    return (
      <ListItems
        added={value.filter((v) => !was.has(v))}
        removed={base.filter((v) => !now.has(v))}
        kept={value.filter((v) => was.has(v))}
      />
    );
  }
  if (!raw) return <GeneralValue field={field} before={base} after={value} />;
  return (
    <div className="diff-wrapper" style={{ width: "100%" }}>
      <LazyDiffViewer
        oldValue={conflictText(base)}
        newValue={conflictText(value)}
        compareMethod={DiffMethod.LINES}
        styles={COMPACT_DIFF_STYLES}
        splitView={false}
      />
    </div>
  );
}

// One setting both live and the draft changed: which to keep.
export default function ConflictCard({
  title,
  field,
  raw,
  base,
  live,
  draft,
  choice,
  setChoice,
  liveMeta,
  draftMeta,
  rules,
}: {
  title: string;
  // The setting's key, which picks how its values read.
  field: string;
  raw: boolean;
  base: unknown;
  live: unknown;
  draft: unknown;
  // "discard" keeps live; "overwrite" keeps the draft.
  choice: MergeStrategy;
  setChoice: (choice: MergeStrategy) => void;
  // Who changed it and when, where known.
  liveMeta?: ReactNode;
  draftMeta?: ReactNode;
  // A Feature Flag's, for reading its rule conflicts as its review does.
  rules?: RuleConflictContext;
}) {
  const showRaw = raw || !readsAsChanges({ field, base, live, draft }, rules);
  const option = (meta: ReactNode, value: unknown) => (
    <Flex direction="column" gap="2" mt="1">
      {meta && (
        <Text size="sm" color="text-low">
          {meta}
        </Text>
      )}
      <SideChange
        field={field}
        base={base}
        value={value}
        raw={showRaw}
        rules={rules}
      />
    </Flex>
  );
  return (
    <Card
      head={
        <>
          <b>{title}</b>
          {choice ? (
            <Tag tone="new">
              {choice === "discard" ? "Keeping live" : "Keeping your draft"}
            </Tag>
          ) : (
            <Tag tone="removed">Conflict</Tag>
          )}
        </>
      }
    >
      <Box p="3" className={styles.choices}>
        <RadioCards
          columns={{ initial: "1", md: "2" }}
          width="100%"
          labelSize="md"
          truncateDescription={false}
          value={choice}
          setValue={(v) => setChoice(v as MergeStrategy)}
          options={[
            {
              value: "discard",
              label: "Keep live",
              description: option(liveMeta, live),
            },
            {
              value: "overwrite",
              label: "Keep your draft",
              description: option(draftMeta, draft),
            },
          ]}
        />
      </Box>
    </Card>
  );
}

// A Feature Flag conflict's name, as its review names the setting.
export function featureConflictTitle(
  conflict: {
    name: string;
    key: string;
    base: string;
    live: string;
    revision: string;
  },
  experiments: Experiments,
): string {
  if (isRuleConflict(conflict.key)) {
    const { base, live, draft } = featureConflictValues(conflict);
    const rule = asRule(draft) ?? asRule(live) ?? asRule(base);
    if (rule) return ruleTitle(rule, experiments);
  }
  const name = conflict.name;
  const metadata = name.match(/^Metadata - (.+)$/);
  if (metadata) return GENERAL_LABEL[metadata[1]] ?? startCase(metadata[1]);
  const env = name.match(/^Env Enabled - (.+)$/);
  if (env) return `Enabled in ${env[1]}`;
  return name.replace(/^Rule – /, "Rule: ");
}

export function RevisionMeta({
  label,
  by,
  date,
}: {
  label: string;
  by?: ReactNode;
  date: Date | string;
}) {
  return (
    <>
      {label}
      {by && <> · {by}</>} · {datetime(date)}
    </>
  );
}

export function ConflictIntro({
  count,
  keepAll,
  raw,
  setRaw,
}: {
  count: number;
  keepAll: (choice: MergeStrategy) => void;
  // Left out when every conflict only has a raw diff.
  raw?: boolean;
  setRaw?: (raw: boolean) => void;
}) {
  return (
    <Flex align="center" justify="between" gap="3" wrap="wrap" mb="4">
      <Text color="text-mid">
        Live and this draft both changed{" "}
        {count === 1 ? "this setting" : `these ${count} settings`}: choose which
        version to keep
      </Text>
      <Flex gap="3" align="center">
        {count > 1 && (
          <Flex gap="2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => keepAll("discard")}
            >
              Keep all live
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => keepAll("overwrite")}
            >
              Keep all mine
            </Button>
          </Flex>
        )}
        {setRaw && (
          <SegmentedControl
            aria-label="Show values as"
            value={raw ? "json" : "formatted"}
            setValue={(v) => setRaw(v === "json")}
            options={[
              { value: "formatted", label: "Changes" },
              { value: "json", label: "Raw diff" },
            ]}
          />
        )}
      </Flex>
    </Flex>
  );
}

// A Feature Flag conflict's sides as values; all but the default value are
// stored as JSON text.
export function featureConflictValues(c: {
  key: string;
  base: string;
  live: string;
  revision: string;
}): ConflictValues {
  const parse = (v: string): unknown => {
    if (c.key === "defaultValue") return v;
    try {
      return v === "" || v === undefined ? null : JSON.parse(v);
    } catch {
      return v;
    }
  };
  const field = c.key.startsWith("metadata.")
    ? c.key.slice("metadata.".length)
    : c.key.startsWith("environmentsEnabled.")
      ? "enabled"
      : c.key;
  return {
    field,
    base: parse(c.base),
    live: parse(c.live),
    draft: parse(c.revision),
  };
}
