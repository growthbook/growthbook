import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import type {
  FeatureInterface,
  FeaturePrerequisite,
  FeatureRule,
  SchemaField,
} from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ConstantInterface } from "shared/types/constant";
import type {
  HoldoutInterface,
  RampScheduleInterface,
  ReviewAnchor,
  SafeRolloutInterface,
} from "shared/validators";
import { filterEnvironmentsByFeature } from "shared/util";
import useApi from "@/hooks/useApi";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import { buildRuleRampScheduleMap } from "@/services/rampScheduleHelpers";
import { useEnvironments } from "@/services/features";
import SectionFrame from "@/components/SectionFrame";
import ForceSummary from "@/components/Features/ForceSummary";
import RuleField from "@/components/Features/RuleField";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import { toConditionString } from "@/components/AuditHistoryExplorer/DiffRenderUtils";
import { EmptyValue } from "@/components/DetailsPanelFields";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { fieldTypeLabel } from "@/components/Configs/fieldSchema";
import ConstantValueDisplay, {
  ConstantEnvironmentValues,
} from "@/components/Constants/ConstantValueDisplay";
import { EnvironmentState } from "@/components/Features/EnvironmentStatusCards";
import cornerStyles from "@/components/Features/CornerActions.module.scss";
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
import LoadingSpinner from "@/components/LoadingSpinner";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { alignRules, featureReviewSides, inEnv } from "./ruleDiff";
import {
  CollapsedEnvs,
  CommentButton,
  Pair,
  PairHead,
  RuleConflictGroups,
  RulePairs,
  StatusPill,
  type RuleSide,
} from "./RuleCards";
import {
  envToggleField,
  expandJsonStrings,
  fieldName,
  humanizeField as humanize,
  keyedDiff,
  type KeyedRow,
  reviewVersions,
  splitFeatureRef,
} from "./utils";
import { fieldTitle, metadataRows } from "./fieldChanges";
import {
  FeatureMetadataRow,
  HoldoutValue,
  ValueFrame,
  ReadableValue,
} from "./FieldValues";
import {
  BeforeAfter,
  Bubble,
  Card,
  type CardContext,
  ChangeSection,
  DiffLineSpot,
  KeyedChanges,
  SectionMeta,
  sideLabels,
  Tag,
} from "./ChangeCards";
import {
  anchorCovers,
  type DiffSectionScope,
  homeSpot,
  jsonLinePaths,
  lineAnchor,
  lineSpots,
  sectionTarget,
  type Side,
} from "./diffAnchors";
import styles from "./ReviewChanges.module.scss";

type KeyedStatus = NonNullable<KeyedRow["status"]>;

type FieldAnchor = Extract<ReviewAnchor, { type: "field" | "path" }>;

function anchoredCount(
  comments: ReviewRequestView["comments"],
  anchor: Extract<ReviewAnchor, { type: "field" | "path" }>,
): number {
  return comments.filter((c) => !!c.anchor && anchorCovers(anchor, c.anchor))
    .length;
}

function sameAnchor(
  a: ReviewAnchor | null,
  b: Extract<ReviewAnchor, { type: "field" | "path" }>,
): boolean {
  return !!a && anchorCovers(b, a);
}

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
  anchor: ReviewAnchor | null;
  onComment: (anchor: ReviewAnchor) => void;
};

// Fields with a card of their own above the rules; FeatureFieldCards shows the
// rest below them.
const CARD_FIELDS = new Set([
  "defaultValue",
  "environmentsEnabled",
  "prerequisites",
  "holdout",
]);

const DEFAULT_VALUE = { type: "field", field: "defaultValue" } as const;
const PREREQUISITES = { type: "field", field: "prerequisites" } as const;
const HOLDOUT = { type: "field", field: "holdout" } as const;

function commentAside(
  view: ReviewRequestView,
  at: FieldAnchor,
  on: string,
  onComment: (anchor: ReviewAnchor) => void,
): ReactNode {
  if (!view.permissions.canComment) return null;
  return (
    <CommentButton
      on={on}
      count={anchoredCount(view.comments, at)}
      onClick={() => onComment(at)}
    />
  );
}

// One changed field: its live and draft values side by side, with its comment
// button.
function FieldCard({
  view,
  anchor,
  onComment,
  at,
  on,
  title,
  children,
}: {
  view: ReviewRequestView;
  anchor: ReviewAnchor | null;
  onComment: (anchor: ReviewAnchor) => void;
  at: FieldAnchor;
  on: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Box
      data-review-target={
        at.type === "field" ? `field:${at.field}` : `path:${at.path}`
      }
      className={clsx(sameAnchor(anchor, at) && styles.anchored)}
    >
      <SectionFrame
        title={title}
        className={cornerStyles.hoverActions}
        actions={
          <>
            <StatusPill status="changed" />
            {commentAside(view, at, on, onComment)}
          </>
        }
      >
        <Flex direction="column" gap="2">
          <PairHead versions={reviewVersions(view)} />
          {children}
        </Flex>
      </SectionFrame>
    </Box>
  );
}

// Every other changed field, as a reviewer reads it rather than as JSON.
// Metadata is one card, with a row for each changed key as the Feature Flag
// panel shows it.
function FeatureFieldCards({
  view,
  anchor,
  onComment,
}: Omit<Props, "entityName" | "entityNoun">) {
  return (
    <>
      {view.changes.fields
        .filter((f) => !CARD_FIELDS.has(f.field))
        .map((f) => {
          const card = {
            view,
            anchor,
            onComment,
            at: { type: "field", field: f.field } as const,
            // Named as the JSON diff it replaces named it.
            on: humanize(f.field).toLowerCase(),
          };
          if (f.field !== "metadata") {
            return (
              <FieldCard key={f.field} {...card} title={fieldTitle(f.field)}>
                <Pair
                  left={<ReadableValue field={f.field} value={f.before} />}
                  right={<ReadableValue field={f.field} value={f.after} />}
                />
              </FieldCard>
            );
          }
          const rows = metadataRows(f.before, f.after);
          return (
            <FieldCard key={f.field} {...card} title="Details">
              <Flex direction="column" gap="4">
                {rows.length ? (
                  rows.map((row) => (
                    <Pair
                      key={row}
                      left={
                        <FeatureMetadataRow row={row} metadata={f.before} />
                      }
                      right={
                        <FeatureMetadataRow row={row} metadata={f.after} />
                      }
                    />
                  ))
                ) : (
                  <Pair
                    left={<ValueFrame value={f.before} />}
                    right={<ValueFrame value={f.after} />}
                  />
                )}
              </Flex>
            </FieldCard>
          );
        })}
    </>
  );
}

// As ConditionDisplay takes them; an entry without a Feature Flag id is left out.
function prerequisiteList(v: unknown): FeaturePrerequisite[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((p: unknown) => {
    if (!p || typeof p !== "object" || !("id" in p)) return [];
    if (typeof p.id !== "string") return [];
    const condition = "condition" in p ? p.condition : undefined;
    return [{ id: p.id, condition: toConditionString(condition) ?? "{}" }];
  });
}

function PrerequisiteSet({ value }: { value: unknown }) {
  const list = prerequisiteList(value);
  return list.length ? (
    <ConditionDisplay prerequisites={list} />
  ) : (
    <EmptyValue />
  );
}

// Above Default Value, as on the Feature Flag page. It needs only the change
// itself, so no load or error below can hide it.
function PrerequisitesChange({
  view,
  anchor,
  onComment,
}: Omit<Props, "entityName" | "entityNoun">) {
  const change = view.changes.fields.find((f) => f.field === "prerequisites");
  if (!change) return null;
  return (
    <FieldCard
      view={view}
      anchor={anchor}
      onComment={onComment}
      at={PREREQUISITES}
      on="the prerequisites"
      title="Prerequisites"
    >
      <Pair
        left={<PrerequisiteSet value={change.before} />}
        right={<PrerequisiteSet value={change.after} />}
      />
    </FieldCard>
  );
}

function FeatureChanges({
  view,
  anchor,
  onComment,
}: Omit<Props, "entityName" | "entityNoun">) {
  const { featureId, version } = splitFeatureRef(view.ref);
  const { data, error, mutate } = useApi<{
    feature: FeatureInterface | null;
    revisions: FeatureRevisionInterface[];
    experiments?: ExperimentInterfaceStringDates[];
    safeRollouts?: SafeRolloutInterface[];
    holdout?: HoldoutInterface;
    rampSchedules?: RampScheduleInterface[];
  }>(`/feature/${encodeURIComponent(featureId)}?v=${version}`);
  const allEnvironments = useEnvironments();
  // Once published, live is the draft itself, and a discarded draft stops
  // following live: both are compared against their base revision.
  const closed =
    view.status === "published" ||
    view.status === "merged" ||
    view.status === "discarded";
  const baseVersion = view.versions.base;
  // Live comes with the feature it belongs to, in the same response.
  const pastRevisions = useFeatureRevisions(featureId, [baseVersion]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    view.comments.forEach((c) => {
      if (c.anchor?.type !== "rule" || c.anchorMissing) return;
      const id = c.anchor.ruleId;
      m.set(id, (m.get(id) ?? 0) + 1);
    });
    return m;
  }, [view.comments]);
  const experimentsMap = useMemo(
    () => new Map((data?.experiments ?? []).map((e) => [e.id, e])),
    [data?.experiments],
  );
  const safeRolloutsMap = useMemo(
    () => new Map((data?.safeRollouts ?? []).map((r) => [r.id, r])),
    [data?.safeRollouts],
  );

  if (error) {
    return (
      <Text size="sm" color="text-low">
        Could not load rules: {error.message}
      </Text>
    );
  }
  const feature = data?.feature;
  const draft = data?.revisions.find((r) => r.version === version);
  if (!data) return <LoadingSpinner />;
  if (!feature || !draft) {
    return (
      <Text size="sm" color="text-low">
        This revision is no longer available.
      </Text>
    );
  }

  const revisionAt = (v: number | null) =>
    v === null
      ? null
      : (data.revisions.find((r) => r.version === v) ??
        pastRevisions.get(v) ??
        null);
  const base = revisionAt(baseVersion);
  // An open draft merges over live, as publishing does.
  const live = closed ? null : revisionAt(feature.version);
  if (baseVersion !== null && !base && pastRevisions.isLoading(baseVersion)) {
    return <LoadingSpinner />;
  }
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);
  const sides = featureReviewSides({
    closed,
    feature,
    draft,
    base,
    live,
    environmentIds: environments.map((e) => e.id),
  });
  const beforeRules = sides.before.rules;
  const afterRules = sides.after.rules;
  const liveOn = sides.before.enabled;
  const draftOn = sides.after.enabled;

  const versions = reviewVersions(view);
  const canComment = view.permissions.canComment;
  const envIds = view.liveNow.environments.length
    ? view.liveNow.environments.map((e) => e.id)
    : Object.keys(feature.environmentSettings ?? {});

  // Numbered as the Feature Flag page numbers them: by place among all the
  // flag's rules, after its holdout.
  // Each side's ramps and schedules, the draft's own steps merged into its
  // side while it is open.
  const liveSchedules = buildRuleRampScheduleMap({
    rampSchedules: data.rampSchedules,
  });
  const draftSchedules = closed
    ? liveSchedules
    : buildRuleRampScheduleMap({
        rampSchedules: data.rampSchedules,
        draftRevision: draft,
      });
  const side = (
    rules: FeatureRule[],
    defaultValue: string,
    isDraft: boolean,
    revision: FeatureRevisionInterface | null,
  ): RuleSide => ({
    revision,
    rampSchedule: (id) => (isDraft ? draftSchedules : liveSchedules).get(id),
    feature: { ...feature, defaultValue, rules },
    no: (id) => {
      const i = rules.findIndex((r) => r.id === id);
      return i < 0 ? null : i + (data.holdout ? 2 : 1);
    },
    isDraft,
  });
  const beforeSide = side(
    beforeRules,
    sides.before.defaultValue,
    false,
    closed ? base : null,
  );
  const afterSide = side(afterRules, sides.after.defaultValue, !closed, draft);

  const envs = envIds.map((env) => {
    const rows = alignRules(
      beforeRules.filter((r) => inEnv(r, env)),
      afterRules.filter((r) => inEnv(r, env)),
    );
    const before = liveOn(env);
    const after = draftOn(env);
    const switched = before !== after;
    const changed = switched || rows.some((r) => r.status !== "same");
    const count = rows.filter((r) => r.after).length;
    const toggled: FieldAnchor = {
      type: "field",
      field: envToggleField(env),
    };
    return {
      env,
      changed,
      node: (
        <Box key={env} data-review-target={`env:${env}`}>
          <SectionFrame
            title={env}
            titleAddon={
              <Flex align="center" gap="3">
                <Badge
                  label={changed ? "Changed" : "Not changed"}
                  color={changed ? "orange" : "gray"}
                  size="xs"
                  radius="small"
                />
                <Text color="text-low">
                  {count} rule{count === 1 ? "" : "s"}
                </Text>
              </Flex>
            }
          >
            <Flex direction="column" gap="5">
              <PairHead versions={versions} />
              {switched && (
                <Box className={styles.change}>
                  <Pair
                    left={
                      <RuleField label="Environment" mb="0">
                        <EnvironmentState enabled={before} />
                      </RuleField>
                    }
                    right={
                      <Box
                        data-review-target={`field:${toggled.field}`}
                        className={clsx(
                          sameAnchor(anchor, toggled) && styles.anchored,
                        )}
                      >
                        <RuleField label="Environment" mb="0">
                          <Flex align="center" gap="2">
                            <EnvironmentState enabled={after} />
                            <StatusPill status="changed" />
                            {commentAside(
                              view,
                              toggled,
                              `${env} switched ${after ? "on" : "off"}`,
                              onComment,
                            )}
                          </Flex>
                        </RuleField>
                      </Box>
                    }
                  />
                </Box>
              )}
              <RulePairs
                rows={rows}
                ctx={{
                  env,
                  environments,
                  experimentsMap,
                  safeRolloutsMap,
                  before: beforeSide,
                  after: afterSide,
                  holdoutAbove: !!data.holdout,
                  mutate: () => void mutate(),
                }}
                versions={versions}
                commentCount={(id) => counts.get(id) ?? 0}
                onComment={
                  canComment
                    ? (ruleId) => onComment({ type: "rule", env, ruleId })
                    : undefined
                }
                anchorRuleId={anchor?.type === "rule" ? anchor.ruleId : null}
              />
            </Flex>
          </SectionFrame>
        </Box>
      ),
    };
  });

  const defaultValue = view.changes.fields.find(
    (f) => f.field === "defaultValue",
  );
  const holdout = view.changes.fields.find((f) => f.field === "holdout");
  const changedEnvs = envs.filter((e) => e.changed);
  const sameEnvs = envs.filter((e) => !e.changed);
  // Its own card above says what changed.
  const prerequisitesChanged = view.changes.fields.some(
    (f) => f.field === "prerequisites",
  );

  return (
    <RuleConflictGroups before={beforeRules} after={afterRules}>
      {defaultValue && (
        <Box
          data-review-target="field:defaultValue"
          className={clsx(sameAnchor(anchor, DEFAULT_VALUE) && styles.anchored)}
        >
          <SectionFrame
            title="Default Value"
            className={cornerStyles.hoverActions}
            actions={
              <>
                <StatusPill status="changed" />
                {commentAside(
                  view,
                  DEFAULT_VALUE,
                  "the default value",
                  onComment,
                )}
              </>
            }
          >
            <Flex direction="column" gap="2">
              <PairHead versions={versions} />
              <Pair
                left={
                  <ForceSummary
                    label={null}
                    value={String(defaultValue.before ?? "")}
                    feature={beforeSide.feature}
                    isDefault
                  />
                }
                right={
                  <ForceSummary
                    label={null}
                    value={String(defaultValue.after ?? "")}
                    feature={afterSide.feature}
                    isDefault
                  />
                }
              />
            </Flex>
          </SectionFrame>
        </Box>
      )}
      {holdout && (
        <FieldCard
          view={view}
          anchor={anchor}
          onComment={onComment}
          at={HOLDOUT}
          on="the holdout"
          title="Holdout"
        >
          <Pair
            left={
              <HoldoutValue
                value={holdout.before}
                feature={beforeSide.feature}
              />
            }
            right={
              <HoldoutValue value={holdout.after} feature={afterSide.feature} />
            }
          />
        </FieldCard>
      )}
      {changedEnvs.map((e) => e.node)}
      {!changedEnvs.length &&
        !defaultValue &&
        !holdout &&
        !prerequisitesChanged && (
          <Text as="div" size="sm" color="text-low" mb="2">
            No rule or environment changes.
          </Text>
        )}
      <CollapsedEnvs count={sameEnvs.length}>
        {sameEnvs.map((e) => e.node)}
      </CollapsedEnvs>
    </RuleConflictGroups>
  );
}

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

function GenericChanges({
  view,
  onComment,
}: Omit<Props, "entityName" | "entityNoun" | "anchor">) {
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
    return (
      <ChangeSection
        key={field}
        id={`path:${at.path}`}
        label={title}
        anchor={at}
      >
        <div data-review-target={`path:${at.path}`}>
          <Card
            head={
              <>
                <b>{summary}</b>
                <Tag tone="changed">Changed</Tag>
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
        .join(", ") || "changed";
    cards.push(
      card(
        "value",
        "Fields",
        null,
        null,
        humanize("value").toLowerCase(),
        fieldSummary.charAt(0).toUpperCase() + fieldSummary.slice(1),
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

// Line numbers as wide as their digits, not the viewer's 50px apiece.
const CODE_DIFF_STYLES = {
  contentText: { wordBreak: "break-all" as const },
  gutter: { minWidth: 0, padding: "0 6px" },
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
    return {
      spots,
      all: [...spots.L.values(), ...spots.R.values()],
      paths: { L: jsonLinePaths(a), R: jsonLinePaths(b) },
    };
  }, [scope, a, b]);
  const { view, onComment } = ctx;
  const lineCell = useCallback(
    (side: Side, line: number) => {
      const path = lines.paths[side][line - 1];
      if (path === undefined) return null;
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
    [lines, scope, label, view, onComment],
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

// The host puts ReviewChangesCopyAs beside its heading.
export default function ReviewChanges(props: Props) {
  if (props.view.engine !== "feature") return <GenericChanges {...props} />;
  return (
    <>
      <PrerequisitesChange {...props} />
      <FeatureChanges {...props} />
      <FeatureFieldCards {...props} />
    </>
  );
}
