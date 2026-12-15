import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import type { SchemaField } from "shared/types/feature";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ConstantInterface } from "shared/types/constant";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { fieldTypeLabel } from "@/components/Configs/fieldSchema";
import ConstantValueDisplay, {
  ConstantEnvironmentValues,
} from "@/components/Constants/ConstantValueDisplay";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  CopyAsButton,
  ExpandableDiff,
} from "@/components/Reviews/Feature/RevisionDiffUtils";
import type { DiffItem } from "@/components/Revision/useRevisionDiff";
import type {
  ChangeSet,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { StatusPill } from "./RuleCards";
import {
  expandJsonStrings,
  fieldName,
  humanizeField as humanize,
  keyedDiff,
  type KeyedRow,
} from "./utils";
import { fieldTitle, presenceTone } from "./fieldChanges";
import { ValueFrame, ReadableValue } from "./FieldValues";
import {
  BeforeAfter,
  Bubble,
  Card,
  type CardContext,
  ChangeSection,
  ChangeTag,
  DiffLineSpot,
  KeyedChanges,
  SectionMeta,
  sideLabels,
} from "./ChangeCards";
import {
  type DiffSectionScope,
  homeSpot,
  jsonLinePaths,
  lineAnchor,
  lineSpots,
  sectionTarget,
  type Side,
} from "./diffAnchors";

type KeyedStatus = NonNullable<KeyedRow["status"]>;

function json(v: unknown): string {
  return v === undefined || v === null
    ? ""
    : JSON.stringify(expandJsonStrings(v), null, 2);
}

const CHANGE_LABEL = {
  added: "added",
  removed: "removed",
  modified: "changed",
  moved: "moved",
} as const;

// Each change as JSON, with what a comment on one of its lines is about. A
// rule in every environment is commented on in the first.
export function changeSetDiffs(
  changes: ChangeSet,
  { firstEnv = "" }: { firstEnv?: string } = {},
): (DiffItem & { scope: DiffSectionScope })[] {
  return [
    ...changes.fields.map((f) => ({
      label: fieldName(f.field),
      a: json(f.before),
      b: json(f.after),
      scope: { kind: "path", field: f.field } as const,
    })),
    ...changes.lists.map((l) => ({
      label: humanize(l.field),
      a: json(l.removed),
      b: json(l.added),
      scope: { kind: "list", field: l.field } as const,
    })),
    ...changes.rules.map((r) => {
      const all = r.environments.includes("*");
      const envs = all ? "All Environments" : r.environments.join(", ");
      return {
        label: `Rule ${CHANGE_LABEL[r.change]}${envs ? ` · ${envs}` : ""}`,
        a: json(r.before),
        b: json(r.after),
        scope: {
          kind: "rule",
          ruleId: r.ruleId,
          env: (all ? firstEnv : r.environments[0]) || firstEnv,
        } as const,
      };
    }),
  ];
}

type Props = {
  view: ReviewRequestView;
  entityName: string;
  entityNoun: string;
  onComment: (anchor: ReviewAnchor) => void;
};

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

const KEPT_LIMIT = 3;

function ListItems({
  label,
  changed,
  status,
  kept,
}: {
  label: string;
  changed: string[];
  status: "new" | "removed";
  kept: string[];
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? kept : kept.slice(0, KEPT_LIMIT);
  return (
    <Table variant="list" stickyHeader={false}>
      <TableHeader>
        <TableRow>
          <TableColumnHeader>{label}</TableColumnHeader>
        </TableRow>
      </TableHeader>
      <TableBody>
        {changed.map((v) => (
          <TableRow key={`${status}:${v}`}>
            <TableCell>
              <Flex align="center" justify="between" gap="2">
                <span>{v}</span>
                <StatusPill status={status} />
              </Flex>
            </TableCell>
          </TableRow>
        ))}
        {shown.map((v) => (
          <TableRow key={v}>
            <TableCell>{v}</TableCell>
          </TableRow>
        ))}
        {kept.length > KEPT_LIMIT && (
          <TableRow>
            <TableCell>
              <Link onClick={() => setOpen(!open)}>
                {open
                  ? "Show less"
                  : `+ ${(kept.length - KEPT_LIMIT).toLocaleString()} more`}
              </Link>
            </TableCell>
          </TableRow>
        )}
        {!changed.length && !kept.length && (
          <TableRow>
            <TableCell>
              <Text color="text-low">No items</Text>
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function stringRecord(v: unknown): [string, string][] {
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).map(([k, x]) => [k, text(x)]);
}

function parseObject(v: unknown): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text(v));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function schemaFields(v: unknown): Record<string, SchemaField> | null {
  if (!v || typeof v !== "object" || !("fields" in v)) return null;
  const fields = (v as { fields: unknown }).fields;
  if (!Array.isArray(fields)) return null;
  const out: Record<string, SchemaField> = {};
  for (const f of fields as SchemaField[]) {
    if (f && typeof f.key === "string") out[f.key] = f;
  }
  return out;
}

function ConditionIf({ condition }: { condition: string }) {
  return (
    <>
      <Text as="div" weight="semibold" mb="3">
        Include all users who match:
      </Text>
      <Flex direction="row" gap="2">
        <Text weight="medium">IF</Text>
        <Box flexGrow="1" minWidth="0">
          <ConditionDisplay condition={condition} savedGroups={[]} />
        </Box>
      </Flex>
    </>
  );
}

// A Saved Group's, Constant's or Config's changes; the host puts
// ReviewChangesCopyAs beside its heading.
export default function ReviewChanges({
  view,
  onComment,
}: Pick<Props, "view" | "onComment">) {
  const isSavedGroup = view.parent?.type === "saved-group";
  const { data } = useApi<{ savedGroup: SavedGroupInterface }>(
    `/saved-groups/${encodeURIComponent(view.parent?.key ?? "")}`,
    { shouldRun: () => isSavedGroup && !!view.parent?.key },
  );
  const group = data?.savedGroup;
  const { getProjectById } = useDefinitions();
  const merged = view.status === "merged" || view.status === "published";
  const isConstant = view.parent?.type === "constant";
  const isConfig = view.parent?.type === "config";
  const { data: constantData } = useApi<{ constant: ConstantInterface }>(
    `/constants/${encodeURIComponent(view.parent?.key ?? "")}`,
    { shouldRun: () => isConstant && !!view.parent?.key },
  );
  const field = (name: string) =>
    view.changes.fields.find((f) => f.field === name);
  const condition = field("condition");
  const constantType = (
    side: "before" | "after",
  ): ConstantInterface["type"] => {
    const changed = field("type")?.[side];
    return changed === "string" || changed === "json"
      ? changed
      : (constantData?.constant.type ?? "string");
  };
  // Shown as their pages show them; anything else falls back to the JSON diff.
  const carded = new Set([
    "condition",
    ...(isConstant ? ["value", "environmentValues"] : []),
    ...(isConfig ? ["value", "schema"] : []),
  ]);
  const rest = view.changes.fields.filter((f) => !carded.has(f.field));

  const sides = sideLabels(view);
  const card = (
    field: string,
    title: string,
    left: ReactNode,
    right: ReactNode,
    // Named as the JSON diff it replaces named it.
    on = "this change",
    summary = "Changed",
    // In place of the two sides, when the change reads better line by line.
    body?: ReactNode,
  ) => {
    const at = { type: "path", path: `/${field}` } as const;
    const change = view.changes.fields.find((f) => f.field === field);
    const tone = change && presenceTone(change.before, change.after);
    return (
      <ChangeSection
        key={field}
        id={`path:${at.path}`}
        label={title}
        anchor={at}
      >
        <div data-review-target={`path:${at.path}`}>
          <Card
            tone={tone}
            head={
              <>
                <b>{summary}</b>
                <ChangeTag tone={tone} />
                <span style={{ marginLeft: "auto" }}>
                  <Bubble ctx={{ view, onComment }} anchor={at} on={on} />
                </span>
              </>
            }
          >
            {body ?? (
              <BeforeAfter versions={sides} before={left} after={right} />
            )}
          </Card>
        </div>
      </ChangeSection>
    );
  };

  const cards: ReactNode[] = [];
  view.changes.lists.forEach((l) => {
    const removed = strings(l.removed);
    const added = strings(l.added);
    const gone = new Set(removed);
    const fresh = new Set(added);
    // Once merged the group already holds the draft's values.
    const live = l.field === "values" && group ? strings(group.values) : [];
    const kept = live.filter((v) => !gone.has(v) && !(merged && fresh.has(v)));
    // A Saved Group's items sit under its attribute; any other list under its
    // own name, and Projects by name, not by id.
    const label =
      l.field === "values"
        ? (group?.attributeKey ?? humanize(l.field))
        : fieldTitle(l.field);
    const shown = (items: string[]) =>
      l.field === "projects"
        ? items.map((id) => getProjectById(id)?.name ?? id)
        : items;
    cards.push(
      card(
        l.field,
        l.field === "values" ? "List Items" : fieldTitle(l.field),
        <ListItems
          label={label}
          changed={shown(removed)}
          status="removed"
          kept={shown(kept)}
        />,
        <ListItems
          label={label}
          changed={shown(added)}
          status="new"
          kept={shown(kept)}
        />,
        undefined,
        [
          added.length && `${added.length} added`,
          removed.length && `${removed.length} removed`,
        ]
          .filter(Boolean)
          .join(", ") || "Changed",
      ),
    );
  });

  const value = field("value");
  if (isConstant && value) {
    cards.push(
      card(
        "value",
        "Value",
        <ConstantValueDisplay
          value={text(value.before)}
          type={constantType("before")}
        />,
        <ConstantValueDisplay
          value={text(value.after)}
          type={constantType("after")}
        />,
        humanize("value").toLowerCase(),
      ),
    );
  }
  const overrides = field("environmentValues");
  if (isConstant && overrides) {
    const side = (v: unknown, type: ConstantInterface["type"]) => {
      const values = stringRecord(v);
      return values.length ? (
        <ConstantEnvironmentValues values={values} type={type} />
      ) : (
        <Text color="text-low">No overrides</Text>
      );
    };
    cards.push(
      card(
        "environmentValues",
        "Environment Overrides",
        side(overrides.before, constantType("before")),
        side(overrides.after, constantType("after")),
        humanize("environmentValues").toLowerCase(),
      ),
    );
  }
  const configValues =
    isConfig && value
      ? [parseObject(value.before), parseObject(value.after)]
      : null;
  if (value && configValues?.[0] && configValues[1]) {
    const rows = keyedDiff(configValues[0], configValues[1]);
    const counts = (status: KeyedStatus, verb: string) => {
      const n = rows.after.filter((r) => r.status === status).length;
      return n ? `${n} ${verb}` : "";
    };
    const fieldSummary =
      [
        counts("new", "added"),
        counts("changed", "changed"),
        counts("removed", "removed"),
      ]
        .filter(Boolean)
        .join(", ") || "Changed";
    cards.push(
      card(
        "value",
        "Fields",
        null,
        null,
        humanize("value").toLowerCase(),
        fieldSummary,
        <KeyedChanges
          before={configValues[0]}
          after={configValues[1]}
          field="value"
          render={(v) => <ValueFrame value={v} />}
          ctx={{ view, onComment }}
          versions={sides}
        />,
      ),
    );
  } else if (isConfig && value) {
    const raw = (v: unknown) =>
      text(v) ? (
        <ValueDisplay value={text(v)} type="json" showFullscreenButton />
      ) : (
        <Text color="text-low">
          <em>(empty)</em>
        </Text>
      );
    cards.push(
      card(
        "value",
        "Value",
        raw(value.before),
        raw(value.after),
        humanize("value").toLowerCase(),
      ),
    );
  }
  const schema = field("schema");
  const schemas =
    isConfig && schema
      ? [schemaFields(schema.before) ?? {}, schemaFields(schema.after) ?? {}]
      : null;
  if (
    schema &&
    schemas &&
    (schemaFields(schema.before) || schemaFields(schema.after))
  ) {
    const type = (v: unknown) => (
      <code style={{ color: "var(--slate-9)", fontSize: "0.8em" }}>
        {fieldTypeLabel(v as SchemaField)}
      </code>
    );
    cards.push(
      card(
        "schema",
        "Schema",
        null,
        null,
        humanize("schema").toLowerCase(),
        "Changed",
        <KeyedChanges
          before={schemas[0]}
          after={schemas[1]}
          field="schema"
          render={type}
          ctx={{ view, onComment }}
          versions={sides}
        />,
      ),
    );
  }

  if (condition) {
    cards.push(
      card(
        "condition",
        "Condition",
        <ConditionIf condition={text(condition.before)} />,
        <ConditionIf condition={text(condition.after)} />,
      ),
    );
  }

  // Every other field, as a reviewer reads it rather than as JSON.
  rest.forEach((f) =>
    cards.push(
      card(
        f.field,
        fieldTitle(f.field),
        <ReadableValue field={f.field} value={f.before} />,
        <ReadableValue field={f.field} value={f.after} />,
        humanize(f.field).toLowerCase(),
      ),
    ),
  );

  return (
    <>
      {cards}
      {!cards.length && (
        <Text size="sm" color="text-low">
          No changes.
        </Text>
      )}
    </>
  );
}

export function ReviewChangesCopyAs({
  view,
  entityName,
  entityNoun,
  size,
  variant,
}: Pick<Props, "view" | "entityName" | "entityNoun"> & {
  size?: "sm" | "md";
  variant?: "outline" | "ghost";
}) {
  const diffs = changeSetDiffs(view.changes).filter((d) => d.a !== d.b);
  if (!diffs.length) return null;
  return (
    <CopyAsButton
      size={size}
      variant={variant}
      entityName={entityName}
      entityNoun={entityNoun}
      diffs={diffs.map((d) => ({ title: d.label, a: d.a, b: d.b }))}
      formats={["minimal-json", "full-json", "llm"]}
    />
  );
}

// Each change as the code it changes, for reviewers who read diffs. Its
// lines take comments as the cards do, on the same anchors.
export function CodeChangeSections({
  view,
  onComment,
}: {
  view: ReviewRequestView;
  onComment?: (anchor: ReviewAnchor) => void;
}) {
  const sides = sideLabels(view);
  const environments = useEnvironments();
  // Side by side only once the column leaves each half room for a line.
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(true);
  useEffect(() => {
    if (!column) return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < SPLIT_DIFF_MIN_WIDTH),
    );
    observer.observe(column);
    return () => observer.disconnect();
  }, [column]);
  const diffs = changeSetDiffs(view.changes, {
    firstEnv: environments[0]?.id ?? "",
  }).filter((d) => d.a !== d.b);
  return (
    <div ref={setColumn} style={{ display: "flex", flexDirection: "column" }}>
      {diffs.map((d, i) => (
        <ChangeSection
          key={`${i}:${d.label}`}
          id={`code:${i}`}
          label={d.label}
          titled={false}
        >
          <CodeSection
            id={`code:${i}`}
            diff={d}
            ctx={{ view, onComment }}
            narrow={narrow}
            sides={sides}
          />
        </ChangeSection>
      ))}
    </div>
  );
}

const SPLIT_DIFF_MIN_WIDTH = 760;

// Compact type, and line numbers as wide as their digits, not the viewer's
// 50px apiece. Cell padding is in .gb-diff-line-cells, which outranks the
// diffs' shared !important padding.
const CODE_DIFF_TEXT = { fontSize: "12px", lineHeight: "18px" };
const CODE_DIFF_STYLES = {
  diffContainer: { pre: CODE_DIFF_TEXT },
  line: CODE_DIFF_TEXT,
  contentText: { ...CODE_DIFF_TEXT, wordBreak: "break-all" as const },
  gutter: { ...CODE_DIFF_TEXT, minWidth: 0 },
  emptyGutter: { minWidth: 0 },
  marker: CODE_DIFF_TEXT,
  codeFold: { ...CODE_DIFF_TEXT, height: "auto" },
  codeFoldGutter: { minWidth: 0 },
  // Inline, so a changed word doesn't make its line taller than the rest.
  wordDiff: { display: "inline", padding: "0 2px" },
  titleBlock: { padding: "4px 8px", pre: CODE_DIFF_TEXT },
};

function CodeSection({
  id,
  diff,
  ctx,
  narrow,
  sides,
}: {
  id: string;
  diff: DiffItem & { scope: DiffSectionScope };
  ctx: CardContext;
  narrow: boolean;
  sides: { before: string; after: string };
}) {
  const { a, b, scope, label } = diff;
  const lines = useMemo(() => {
    const spots = lineSpots(scope, a, b);
    const paths = { L: jsonLinePaths(a), R: jsonLinePaths(b) };
    return {
      spots,
      all: [...spots.L.values(), ...spots.R.values()],
      paths,
      after: new Set(paths.R),
    };
  }, [scope, a, b]);
  const { view, onComment } = ctx;
  const lineCell = useCallback(
    (side: Side, line: number) => {
      const path = lines.paths[side][line - 1];
      if (path === undefined) return null;
      // Stacked, a removed line and the line that replaced it are one change:
      // only the replacement takes comments.
      if (narrow && side === "L" && lines.after.has(path)) return null;
      return (
        <DiffLineSpot
          ctx={{ view, onComment }}
          spot={lines.spots[side].get(line) ?? null}
          spots={lines.all}
          anchor={lineAnchor(scope, path)}
          on={`line ${line} of ${label.toLowerCase()}`}
        />
      );
    },
    [lines, scope, label, view, onComment, narrow],
  );
  // Lines holding comments stay out of folded runs, so the comments show.
  const commentedLines = useMemo(() => {
    const homes = new Set(
      view.comments.flatMap((c) =>
        c.anchor ? [homeSpot(lines.all, c.anchor)] : [],
      ),
    );
    return (["L", "R"] as const).flatMap((side) =>
      [...lines.spots[side]]
        .filter(([, spot]) => homes.has(spot))
        .map(([line]) => `${side}-${line}`),
    );
  }, [view.comments, lines]);
  const wrapper = sectionTarget(scope);
  return (
    <div
      data-review-rule={wrapper.rule ?? undefined}
      data-review-target={wrapper.target ?? undefined}
    >
      <ExpandableDiff
        title={label}
        subtitle={<SectionMeta id={id} />}
        asHeading
        a={a}
        b={b}
        defaultOpen
        splitView={!narrow}
        // One column holds both sides, so its title names both.
        leftTitle={narrow ? `${sides.before} → ${sides.after}` : sides.before}
        rightTitle={narrow ? undefined : sides.after}
        lineCell={lineCell}
        alwaysShowLines={commentedLines}
        styles={CODE_DIFF_STYLES}
      />
    </div>
  );
}
