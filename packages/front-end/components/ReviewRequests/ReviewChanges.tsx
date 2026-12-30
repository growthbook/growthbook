import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import type { SchemaField } from "shared/types/feature";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ConstantInterface } from "shared/types/constant";
import type { ConfigInterface } from "shared/types/config";
import { parsePlainJSONObject } from "shared/util";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import ValueDisplay from "@/components/Features/ValueDisplay";
import ConstantValueDisplay from "@/components/Constants/ConstantValueDisplay";
import { renderConfigInvariants } from "@/components/Constants/ConstantDiffRenders";
import {
  CopyDiffButton,
  ExpandableDiff,
} from "@/components/Reviews/Feature/RevisionDiffUtils";
import type { DiffItem } from "@/components/Revision/useRevisionDiff";
import type {
  ChangeSet,
  ReviewRequestView,
} from "@/components/Notifications/types";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import {
  schemaFieldPath,
  schemaFields,
  SchemaFieldValue,
} from "./SchemaFields";
import {
  expandJsonStrings,
  humanizeField as humanize,
  rampField,
  sideLabels,
} from "./utils";
import { fieldTitle, isRecord, presenceTone } from "./fieldChanges";
import { useFeatureSides, useReviewRampDiffs } from "./useReviewFeature";
import NoChanges from "./NoChanges";
import SdkConnectionChanges from "./SdkConnectionChanges";
import { ValueFrame, ReadableValue } from "./FieldValues";
import {
  BeforeAfter,
  Bubble,
  Card,
  type CardContext,
  ChangeSection,
  CardTitle,
  keyStatus,
  DiffLineSpot,
  KeyedChanges,
  ListChange,
  useRuleSectionLabels,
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
): (DiffItem & { scope: DiffSectionScope | null })[] {
  const order = (rules: { id: string; description: string }[]) =>
    json(
      rules.map((r) => (r.description ? `${r.description} (${r.id})` : r.id)),
    );
  return [
    ...changes.fields.map((f) => ({
      label: fieldTitle(f.field),
      a: json(f.before),
      b: json(f.after),
      scope: { kind: "path", field: f.field } as const,
    })),
    ...changes.lists.map((l) => ({
      label: fieldTitle(l.field),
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
    ...(changes.ruleOrder
      ? [
          {
            label: "Rule Order",
            a: order(changes.ruleOrder.before),
            b: order(changes.ruleOrder.after),
            scope: null,
          },
        ]
      : []),
  ];
}

type Props = {
  view: ReviewRequestView;
  entityName: string;
  entityNoun: string;
  onComment?: (anchor: ReviewAnchor) => void;
};

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function stringRecord(v: unknown): [string, string][] {
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).map(([k, x]) => [k, text(x)]);
}

function counts(...parts: [number, string][]): string | undefined {
  return (
    parts
      .filter(([n]) => n)
      .map(([n, verb]) => `${n} ${verb}`)
      .join(", ") || undefined
  );
}

function SavedGroupCondition({ condition }: { condition: string }) {
  return condition && condition !== "{}" ? (
    <ConditionDisplay condition={condition} savedGroups={[]} />
  ) : (
    <Text color="text-low">Everyone</Text>
  );
}

export default function ReviewChanges({
  view,
  onComment,
}: Pick<Props, "view" | "onComment">) {
  const { type: parentType } = view.parent;
  const parentKey = encodeURIComponent(view.parent.key);
  const { data } = useApi<{ savedGroup: SavedGroupInterface }>(
    `/saved-groups/${parentKey}`,
    { shouldRun: () => parentType === "saved-group" },
  );
  const group = data?.savedGroup;
  const merged = view.status === "merged" || view.status === "published";
  const isConstant = parentType === "constant";
  const isConfig = parentType === "config";
  const isSdkConnection = parentType === "sdk-connection";
  const { data: constantData } = useApi<{ constant: ConstantInterface }>(
    `/constants/${parentKey}`,
    { shouldRun: () => isConstant },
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
    ...(isSdkConnection ? ["sdkConnection", "sdkWebhooks"] : []),
  ]);
  const rest = view.changes.fields.filter((f) => !carded.has(f.field));

  const card = ({
    field,
    title,
    // Named as the JSON diff it replaces named it.
    on = "this change",
    summary = title,
    ...change
  }: {
    field: string;
    title: string;
    on?: string;
    summary?: string;
  } & (
    | { before: ReactNode; after: ReactNode }
    // When the change reads better line by line than as two sides.
    | { body: ReactNode }
  )) => {
    const at = { type: "path", path: `/${field}` } as const;
    const changed = view.changes.fields.find((f) => f.field === field);
    const tone = changed && presenceTone(changed.before, changed.after);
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
                <CardTitle title={summary} tone={tone} />
                <span style={{ marginLeft: "auto" }}>
                  <Bubble ctx={{ view, onComment }} anchor={at} on={on} />
                </span>
              </>
            }
          >
            {"body" in change ? (
              change.body
            ) : (
              <BeforeAfter
                view={view}
                before={change.before}
                after={change.after}
              />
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
    // own name.
    const label =
      l.field === "values"
        ? (group?.attributeKey ?? humanize(l.field))
        : fieldTitle(l.field);
    cards.push(
      card({
        field: l.field,
        title: l.field === "values" ? "List Items" : fieldTitle(l.field),
        body: (
          <Box p="3">
            <ListChange
              field={l.field}
              label={label}
              added={added}
              removed={removed}
              kept={kept}
            />
          </Box>
        ),
        summary: counts([added.length, "added"], [removed.length, "removed"]),
      }),
    );
  });

  const value = field("value");
  if (isConstant && value) {
    cards.push(
      card({
        field: "value",
        title: "Value",
        before: (
          <ConstantValueDisplay
            value={text(value.before)}
            type={constantType("before")}
          />
        ),
        after: (
          <ConstantValueDisplay
            value={text(value.after)}
            type={constantType("after")}
          />
        ),
        on: "value",
      }),
    );
  }
  const overrides = field("environmentValues");
  if (isConstant && overrides) {
    const before = Object.fromEntries(stringRecord(overrides.before));
    const after = Object.fromEntries(stringRecord(overrides.after));
    const count = (status: ReturnType<typeof keyStatus>) =>
      Object.keys({ ...before, ...after }).filter(
        (k) => keyStatus(before, after, k) === status,
      ).length;
    cards.push(
      card({
        field: "environmentValues",
        title: "Environment Overrides",
        on: "environment values",
        summary: counts(
          [count("new"), "added"],
          [count("changed"), "changed"],
          [count("removed"), "removed"],
        ),
        body: (
          <KeyedChanges
            before={before}
            after={after}
            field="environmentValues"
            noun="environment"
            render={(v) => (
              <ConstantValueDisplay
                value={text(v)}
                type={constantType("after")}
              />
            )}
            ctx={{ view, onComment }}
          />
        ),
      }),
    );
  }
  const configValues =
    isConfig && value
      ? [
          parsePlainJSONObject(text(value.before)),
          parsePlainJSONObject(text(value.after)),
        ]
      : null;
  if (value && configValues?.[0] && configValues[1]) {
    const [before, after] = configValues;
    const count = (status: ReturnType<typeof keyStatus>) =>
      Object.keys({ ...before, ...after }).filter(
        (k) => keyStatus(before, after, k) === status,
      ).length;
    cards.push(
      card({
        field: "value",
        title: "Fields",
        on: "value",
        summary: counts(
          [count("new"), "added"],
          [count("changed"), "changed"],
          [count("removed"), "removed"],
        ),
        body: (
          <KeyedChanges
            before={before}
            after={after}
            field="value"
            render={(v) => <ValueFrame value={v} />}
            ctx={{ view, onComment }}
          />
        ),
      }),
    );
  } else if (isConfig && value) {
    const raw = (v: unknown) =>
      text(v) ? (
        <ValueDisplay value={text(v)} type="json" />
      ) : (
        <Text color="text-low">
          <em>(empty)</em>
        </Text>
      );
    cards.push(
      card({
        field: "value",
        title: "Value",
        before: raw(value.before),
        after: raw(value.after),
        on: "value",
      }),
    );
  }
  const schema = field("schema");
  if (isConfig && schema) {
    const extraKeys = (v: unknown) =>
      isRecord(v) && v.additionalProperties === true;
    const fieldsBefore = schemaFields(schema.before);
    const fieldsAfter = schemaFields(schema.after);
    const was = extraKeys(schema.before);
    const now = extraKeys(schema.after);
    const schemaOf = (v: unknown) =>
      ({ schema: isRecord(v) ? v : undefined }) as Partial<ConfigInterface>;
    const invariants = renderConfigInvariants(
      schemaOf(schema.before),
      schemaOf(schema.after),
    );
    // A Config's own schema lists only the fields it adds to its bases, so
    // none before and an empty one after say the same thing.
    const same =
      !Object.keys(fieldsBefore).length &&
      !Object.keys(fieldsAfter).length &&
      was === now &&
      !invariants;
    if (!same) {
      cards.push(
        card({
          field: "schema",
          title: "Schema",
          on: "schema",
          body: (
            <>
              <KeyedChanges
                before={fieldsBefore}
                after={fieldsAfter}
                field="schema"
                pathOf={schemaFieldPath("/schema", schema.before, schema.after)}
                noun="field"
                render={(v, other) => (
                  <SchemaFieldValue
                    field={v as SchemaField}
                    other={other as SchemaField | undefined}
                  />
                )}
                ctx={{ view, onComment }}
              />
              {was !== now && (
                <BeforeAfter
                  label="Other fields"
                  view={view}
                  before={was ? "Allowed" : "Not allowed"}
                  after={now ? "Allowed" : "Not allowed"}
                />
              )}
              {invariants && (
                <Box px="3" py="2">
                  <Text as="div" weight="semibold" mb="1">
                    Validation rules
                  </Text>
                  {invariants}
                </Box>
              )}
            </>
          ),
        }),
      );
    }
  }

  if (condition) {
    cards.push(
      card({
        field: "condition",
        title: "Condition",
        body: (
          <BeforeAfter
            label="Targeting"
            view={view}
            conditions={[condition.before, condition.after]}
            before={<SavedGroupCondition condition={text(condition.before)} />}
            after={<SavedGroupCondition condition={text(condition.after)} />}
          />
        ),
      }),
    );
  }

  if (isSdkConnection) {
    cards.push(
      <SdkConnectionChanges key="sdk-connection" ctx={{ view, onComment }} />,
    );
  }

  // Every other field, as a reviewer reads it rather than as JSON.
  rest.forEach((f) =>
    cards.push(
      card({
        field: f.field,
        title: fieldTitle(f.field),
        before: <ReadableValue field={f.field} value={f.before} />,
        after: <ReadableValue field={f.field} value={f.after} />,
        on: humanize(f.field).toLowerCase(),
      }),
    ),
  );

  return cards.length ? <>{cards}</> : <NoChanges view={view} />;
}

function useCodeDiffs(view: ReviewRequestView) {
  const environments = useEnvironments();
  const ramps = useReviewRampDiffs(view);
  return [
    ...changeSetDiffs(view.changes, { firstEnv: environments[0]?.id ?? "" }),
    ...ramps.map((d) => ({
      label: d.title,
      a: d.a,
      b: d.b,
      scope: { kind: "path", field: rampField(d.key ?? "") } as const,
    })),
  ].filter((d) => d.a !== d.b);
}

export function ReviewCopyDiff({
  view,
  entityName,
  entityNoun,
}: Pick<Props, "view" | "entityName" | "entityNoun">) {
  const diffs = useCodeDiffs(view);
  if (!diffs.length) return null;
  return (
    <CopyDiffButton
      variant="ghost"
      size="sm"
      entityName={entityName}
      entityNoun={entityNoun}
      diffs={diffs.map((d) => ({ title: d.label, a: d.a, b: d.b }))}
      sides={sideLabels(view)}
    />
  );
}

// Each change as the code it changes, for reviewers who read diffs. Its
// lines take comments as the cards do, on the same anchors.
export function FeatureCodeChangeSections({
  view,
  onComment,
}: {
  view: ReviewRequestView;
  onComment?: (anchor: ReviewAnchor) => void;
}) {
  const rules = useRuleSectionLabels(view);
  const loaded = useFeatureSides(view);
  if ("loading" in loaded) return <LoadingSpinner />;
  return (
    <CodeChangeSections
      error={"error" in loaded ? loaded.error : null}
      view={view}
      onComment={onComment}
      labelFor={(scope) =>
        scope?.kind === "rule" ? rules.get(scope.ruleId) : undefined
      }
    />
  );
}

export function CodeChangeSections({
  view,
  onComment,
  labelFor,
  error = null,
}: {
  view: ReviewRequestView;
  onComment?: (anchor: ReviewAnchor) => void;
  // Names as the cards give them, where they know better.
  labelFor?: (scope: DiffSectionScope | null) => string | undefined;
  // Some changes couldn't load, so those shown may not be all of them.
  error?: string | null;
}) {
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
  const diffs = useCodeDiffs(view);
  if (!diffs.length && !error) return <NoChanges view={view} />;
  return (
    <Flex ref={setColumn} direction="column">
      {error && (
        <Callout status="error" mt="4">
          {error}
        </Callout>
      )}
      {diffs.map((d, i) => (
        <ChangeSection
          key={`${i}:${d.label}`}
          id={`code:${i}`}
          label={labelFor?.(d.scope) ?? d.label}
        >
          <CodeSection diff={d} ctx={{ view, onComment }} narrow={narrow} />
        </ChangeSection>
      ))}
    </Flex>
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
  diff,
  ctx,
  narrow,
}: {
  diff: DiffItem & { scope: DiffSectionScope | null };
  ctx: CardContext;
  narrow: boolean;
}) {
  const { a, b, scope, label } = diff;
  const sides = sideLabels(ctx.view);
  const lines = useMemo(() => {
    const spots = scope
      ? lineSpots(scope, a, b)
      : { L: new Map(), R: new Map() };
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
      if (!scope || path === undefined) return null;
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
  const wrapper = scope && sectionTarget(scope);
  return (
    <div
      data-review-rule={wrapper?.rule ?? undefined}
      data-review-target={wrapper?.target ?? undefined}
    >
      <ExpandableDiff
        title={label}
        headless
        a={a}
        b={b}
        splitView={!narrow}
        // One column holds both sides, so its title names both.
        leftTitle={narrow ? `${sides.before} → ${sides.after}` : sides.before}
        rightTitle={narrow ? undefined : sides.after}
        lineCell={scope ? lineCell : undefined}
        alwaysShowLines={commentedLines}
        styles={CODE_DIFF_STYLES}
      />
    </div>
  );
}
