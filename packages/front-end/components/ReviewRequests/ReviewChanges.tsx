import { ReactNode, useMemo, useState } from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import type {
  FeatureInterface,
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
import ValueDisplay from "@/components/Features/ValueDisplay";
import EditableValueFrame from "@/components/Features/EditableValueFrame";
import { fieldTypeLabel } from "@/components/Configs/fieldSchema";
import ConstantValueDisplay, {
  ConstantEnvironmentValues,
} from "@/components/Constants/ConstantValueDisplay";
import { EnvironmentState } from "@/components/Features/EnvironmentStatusCards";
import cornerStyles from "@/components/Features/CornerActions.module.scss";
import { RevisionDiffContent } from "@/components/Reviews/RevisionDiffContent";
import {
  CopyAsButton,
  FormattedChanges,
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
import { alignRules, inEnv } from "./ruleDiff";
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
  humanizeField as humanize,
  keyedDiff,
  keyPath,
  reviewVersions,
  type KeyedRow,
  splitFeatureRef,
} from "./utils";
import styles from "./ReviewChanges.module.scss";

type FieldAnchor = Extract<ReviewAnchor, { type: "field" | "path" }>;

// How many comments sit on a field (Feature Flags) or a path (other types).
function anchoredCount(
  comments: ReviewRequestView["comments"],
  anchor: Extract<ReviewAnchor, { type: "field" | "path" }>,
): number {
  return comments.filter((c) =>
    anchor.type === "field"
      ? c.anchor?.type === "field" && c.anchor.field === anchor.field
      : c.anchor?.type === "path" && c.anchor.path === anchor.path,
  ).length;
}

function sameAnchor(
  a: ReviewAnchor | null,
  b: Extract<ReviewAnchor, { type: "field" | "path" }>,
): boolean {
  return b.type === "field"
    ? a?.type === "field" && a.field === b.field
    : a?.type === "path" && a.path === b.path;
}

function json(v: unknown): string {
  return v === undefined || v === null ? "" : JSON.stringify(v, null, 2);
}

const CHANGE_LABEL = {
  added: "added",
  removed: "removed",
  modified: "changed",
  moved: "moved",
} as const;

export function changeSetDiffs(changes: ChangeSet): DiffItem[] {
  return [
    ...changes.fields.map((f) => ({
      label: humanize(f.field),
      a: json(f.before),
      b: json(f.after),
    })),
    ...changes.lists.map((l) => ({
      label: humanize(l.field),
      a: json(l.removed),
      b: json(l.added),
    })),
    ...changes.rules.map((r) => {
      const envs = r.environments.includes("*")
        ? "All Environments"
        : r.environments.join(", ");
      return {
        label: `Rule ${CHANGE_LABEL[r.change]}${envs ? ` · ${envs}` : ""}`,
        a: json(r.before),
        b: json(r.after),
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

// Fields with a dedicated card; anything else falls back to the JSON diff.
const CARD_FIELDS = new Set(["defaultValue", "environmentsEnabled"]);

const DEFAULT_VALUE = { type: "field", field: "defaultValue" } as const;

// The comment button for a field or path, or nothing for someone who may
// not comment.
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

function FieldDiffs({
  view,
  fields,
  entityName,
  entityNoun,
  anchorOf,
  onComment,
}: {
  view: ReviewRequestView;
  fields: ChangeSet["fields"];
  entityName: string;
  entityNoun: string;
  anchorOf: (field: string) => FieldAnchor;
  onComment: (anchor: ReviewAnchor) => void;
}) {
  if (!fields.length) return null;
  const diffs = fields.map((f) => ({
    item: { label: humanize(f.field), a: json(f.before), b: json(f.after) },
    at: anchorOf(f.field),
  }));
  const byItem = new Map<DiffItem, FieldAnchor>(
    diffs.map((d) => [d.item, d.at]),
  );
  return (
    <Box mx="-4" mt="-2">
      <RevisionDiffContent
        diffs={diffs.map((d) => d.item)}
        entityName={entityName}
        entityNoun={entityNoun.toLowerCase()}
        formats={["json"]}
        showCopyAs={false}
        section={(item) => {
          const at = byItem.get(item);
          if (!at) return {};
          return {
            target:
              at.type === "field" ? `field:${at.field}` : `path:${at.path}`,
            action: commentAside(view, at, item.label.toLowerCase(), onComment),
          };
        }}
      />
    </Box>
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
  const baseVersion = closed ? view.versions.base : null;
  const baseRevisions = useFeatureRevisions(featureId, [baseVersion]);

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

  const base =
    baseVersion !== null
      ? (data.revisions.find((r) => r.version === baseVersion) ??
        baseRevisions.get(baseVersion))
      : undefined;
  if (baseVersion !== null && !base && baseRevisions.isLoading(baseVersion)) {
    return <LoadingSpinner />;
  }
  const beforeRules: FeatureRule[] = base?.rules ?? feature.rules ?? [];
  const afterRules: FeatureRule[] = draft.rules ?? beforeRules;
  const liveOn = (env: string) =>
    base?.environmentsEnabled?.[env] ??
    !!feature.environmentSettings?.[env]?.enabled;
  const draftOn = (env: string) =>
    draft.environmentsEnabled?.[env] ?? liveOn(env);

  const versions = reviewVersions(view);
  const canComment = view.permissions.canComment;
  const envIds = view.liveNow.environments.length
    ? view.liveNow.environments.map((e) => e.id)
    : Object.keys(feature.environmentSettings ?? {});
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);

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
    base?.defaultValue ?? feature.defaultValue,
    false,
    base ?? null,
  );
  const afterSide = side(
    afterRules,
    draft.defaultValue ?? feature.defaultValue,
    !closed,
    draft,
  );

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
              <Flex direction="column" gap="2">
                <PairHead versions={versions} />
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
                          {switched && <StatusPill status="changed" />}
                          {switched &&
                            commentAside(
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
                {!after && (
                  <Pair
                    left={null}
                    right={
                      <Text size="sm" color="text-low">
                        Users get the default value
                        {rows.some((r) => r.status !== "same")
                          ? " · rules below apply once switched on"
                          : ""}
                      </Text>
                    }
                  />
                )}
              </Flex>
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
  const changedEnvs = envs.filter((e) => e.changed);
  const sameEnvs = envs.filter((e) => !e.changed);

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
      {changedEnvs.map((e) => e.node)}
      {!changedEnvs.length && !defaultValue && (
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

// A list's items as the Saved Group page lists them, those a change adds or
// removes first and marked.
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

// A Config's fields as its page's Fields table lists them: the key, and its
// value or type, each marked by what the change does to it.
function ConfigFields({
  rows,
  header,
  render,
  comment,
}: {
  rows: KeyedRow[];
  header: string;
  render: (row: KeyedRow) => ReactNode;
  // A key's comment button, where its change is commented on.
  comment?: (row: KeyedRow) => ReactNode;
}) {
  if (rows.every((row) => row.absent)) {
    return <Text color="text-low">No fields</Text>;
  }
  return (
    <Table variant="ghost">
      <TableHeader>
        {/* Set widths, so a column starts at the same place on both sides. */}
        <TableRow>
          <TableColumnHeader style={{ width: "34%" }}>Key</TableColumnHeader>
          <TableColumnHeader>{header}</TableColumnHeader>
          <TableColumnHeader style={{ width: 124 }} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow
            key={row.key}
            align="start"
            aria-hidden={row.absent || undefined}
          >
            <TableCell>
              <Flex align="center" style={{ minHeight: 32 }}>
                <Box style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  {!row.absent && (
                    <code style={{ color: "var(--slate-12)" }}>{row.key}</code>
                  )}
                </Box>
              </Flex>
            </TableCell>
            <TableCell style={{ overflowWrap: "anywhere" }}>
              {/* The other side's value, unseen, in the same place: the row
                  takes the taller of the two, so later rows stay level. */}
              <Box style={{ display: "grid" }}>
                <Flex
                  align="center"
                  style={{ gridArea: "1 / 1", minHeight: 32, minWidth: 0 }}
                >
                  {!row.absent && (
                    <Box style={{ width: "100%", minWidth: 0 }}>
                      {render(row)}
                    </Box>
                  )}
                </Flex>
                {row.other && (
                  <Box
                    aria-hidden
                    style={{
                      gridArea: "1 / 1",
                      visibility: "hidden",
                      minWidth: 0,
                    }}
                  >
                    {render({ ...row, value: row.other.value })}
                  </Box>
                )}
              </Box>
            </TableCell>
            <TableCell>
              <Flex
                align="center"
                justify="end"
                gap="2"
                style={{ minHeight: 32 }}
              >
                {row.status && <StatusPill status={row.status} />}
                {!row.absent && comment?.(row)}
              </Flex>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// A field's value as the page's Fields table frames it.
function ConfigFieldFrame({ value }: { value: unknown }) {
  return (
    <EditableValueFrame code framed={false} flush>
      {({ actionsOverlay, extraActions }) =>
        typeof value === "string" ? (
          <ValueDisplay
            value={value}
            type="string"
            multiline
            lineHeight={1.3}
            actionsOverlay={actionsOverlay}
            extraActions={extraActions}
          />
        ) : (
          <ValueDisplay
            value={JSON.stringify(value)}
            type="json"
            showFullscreenButton={!!value && typeof value === "object"}
            multiline
            lineHeight={1.3}
            actionsOverlay={actionsOverlay}
            extraActions={extraActions}
          />
        )
      }
    </EditableValueFrame>
  );
}

// A schema's fields by key.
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

// A Condition Group's condition, as its page reads it.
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
  entityName,
  entityNoun,
  anchor,
  onComment,
}: Props) {
  // A card's comments hang off its JSON Pointer in the snapshot.
  const commentOn = (field: string, on: string) => {
    const at = { type: "path", path: `/${field}` } as const;
    return {
      target: `path:${at.path}`,
      anchored: sameAnchor(anchor, at),
      aside: commentAside(view, at, on, onComment),
    };
  };
  const isSavedGroup = view.parent?.type === "saved-group";
  const { data } = useApi<{ savedGroup: SavedGroupInterface }>(
    `/saved-groups/${encodeURIComponent(view.parent?.key ?? "")}`,
    { shouldRun: () => isSavedGroup && !!view.parent?.key },
  );
  const group = data?.savedGroup;
  const versions = reviewVersions(view);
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

  const card = (
    field: string,
    title: string,
    left: ReactNode,
    right: ReactNode,
    // Named as the JSON diff it replaces named it.
    on = "this change",
  ) => {
    const comment = commentOn(field, on);
    return (
      <Box
        key={field}
        data-review-target={comment.target}
        className={clsx(comment.anchored && styles.anchored)}
      >
        <SectionFrame
          title={title}
          actions={
            <>
              <StatusPill status="changed" />
              {comment.aside}
            </>
          }
        >
          <Flex direction="column" gap="2">
            <PairHead versions={versions} />
            <Pair left={left} right={right} />
          </Flex>
        </SectionFrame>
      </Box>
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
    const label = group?.attributeKey ?? humanize(l.field);
    cards.push(
      card(
        l.field,
        l.field === "values" ? "List Items" : humanize(l.field),
        <ListItems
          label={label}
          changed={removed}
          status="removed"
          kept={kept}
        />,
        <ListItems label={label} changed={added} status="new" kept={kept} />,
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
        "Environment overrides",
        side(overrides.before, constantType("before")),
        side(overrides.after, constantType("after")),
        humanize("environmentValues").toLowerCase(),
      ),
    );
  }
  // A key's comment button, on the side its change is read: after, or before
  // for a removed key.
  const keyComment = (field: string, side: "before" | "after") =>
    function KeyComment(row: KeyedRow) {
      if (!row.status || (row.status === "removed") !== (side === "before")) {
        return null;
      }
      const at = { type: "path", path: keyPath(field, row.key) } as const;
      return commentAside(view, at, row.key, onComment);
    };
  const configValues =
    isConfig && value
      ? [parseObject(value.before), parseObject(value.after)]
      : null;
  if (value && configValues?.[0] && configValues[1]) {
    const rows = keyedDiff(configValues[0], configValues[1]);
    cards.push(
      card(
        "value",
        "Fields",
        <ConfigFields
          rows={rows.before}
          header="Value"
          render={(r) => <ConfigFieldFrame value={r.value} />}
          comment={keyComment("value", "before")}
        />,
        <ConfigFields
          rows={rows.after}
          header="Value"
          render={(r) => <ConfigFieldFrame value={r.value} />}
          comment={keyComment("value", "after")}
        />,
        humanize("value").toLowerCase(),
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
    const rows = keyedDiff(schemas[0], schemas[1]);
    const type = (r: KeyedRow) => (
      <code style={{ color: "var(--slate-9)", fontSize: "0.8em" }}>
        {fieldTypeLabel(r.value as SchemaField)}
      </code>
    );
    cards.push(
      card(
        "schema",
        "Schema",
        <ConfigFields
          rows={rows.before}
          header="Type"
          render={type}
          comment={keyComment("schema", "before")}
        />,
        <ConfigFields
          rows={rows.after}
          header="Type"
          render={type}
          comment={keyComment("schema", "after")}
        />,
        humanize("schema").toLowerCase(),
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

  return (
    <>
      {cards}
      <FieldDiffs
        view={view}
        fields={rest}
        entityName={entityName}
        entityNoun={entityNoun}
        anchorOf={(field) => ({ type: "path", path: `/${field}` })}
        onComment={onComment}
      />
      {!cards.length && !rest.length && (
        <Text size="sm" color="text-low">
          No changes.
        </Text>
      )}
    </>
  );
}

// Copies the changes as text or markdown; nothing when there are none.
export function ReviewChangesCopyAs({
  view,
  entityName,
  entityNoun,
}: Pick<Props, "view" | "entityName" | "entityNoun">) {
  const diffs = changeSetDiffs(view.changes).filter((d) => d.a !== d.b);
  if (!diffs.length) return null;
  return (
    <CopyAsButton
      entityName={entityName}
      entityNoun={entityNoun.toLowerCase()}
      diffs={diffs.map((d) => ({ title: d.label, a: d.a, b: d.b }))}
      formattedChanges={
        <FormattedChanges
          diffs={diffs.map((d) => ({
            title: d.label,
            a: d.a,
            b: d.b,
            customRender: null,
          }))}
        />
      }
    />
  );
}

// The host puts ReviewChangesCopyAs beside its heading.
export default function ReviewChanges(props: Props) {
  const { view, entityName, entityNoun } = props;
  if (view.engine !== "feature") return <GenericChanges {...props} />;
  return (
    <>
      <FeatureChanges {...props} />
      <FieldDiffs
        view={view}
        fields={view.changes.fields.filter((f) => !CARD_FIELDS.has(f.field))}
        entityName={entityName}
        entityNoun={entityNoun}
        anchorOf={(field) => ({ type: "field", field })}
        onComment={props.onComment}
      />
    </>
  );
}
