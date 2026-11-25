import { ReactNode, useMemo, useState } from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type {
  HoldoutInterface,
  ReviewAnchor,
  SafeRolloutInterface,
} from "shared/validators";
import { filterEnvironmentsByFeature } from "shared/util";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import SectionFrame from "@/components/SectionFrame";
import ForceSummary from "@/components/Features/ForceSummary";
import RuleField from "@/components/Features/RuleField";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import { EnvironmentState } from "@/components/Features/EnvironmentStatusCards";
import { FeaturePageRedesignContext } from "@/components/Features/FeaturePageRedesign";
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
import { alignRules, inEnv } from "./ruleDiff";
import {
  CollapsedEnvs,
  CommentButton,
  Pair,
  PairHead,
  RulePairs,
  StatusPill,
  type RuleSide,
  type Versions,
} from "./RuleCards";
import {
  envToggleField,
  humanizeField as humanize,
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

function versionsOf(view: ReviewRequestView): Versions {
  const published = view.status === "published" || view.status === "merged";
  const discarded = view.status === "discarded";
  // A closed request shows what it changed from its base, not from live.
  const before =
    published || discarded
      ? view.versions.base
      : (view.liveNow.version ?? view.versions.live ?? view.versions.base);
  return {
    before: before !== null ? `v${before}` : "live",
    after: view.versions.draft !== null ? `v${view.versions.draft}` : "draft",
    beforeLabel: published || discarded ? "Before" : "Live now",
    afterLabel: published
      ? "Published"
      : discarded
        ? "Proposed"
        : "After publishing",
  };
}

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
  }>(`/feature/${encodeURIComponent(featureId)}?v=${version}`);
  const allEnvironments = useEnvironments();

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

  // Once published, live is the draft itself, and a discarded draft stops
  // following live: compare both against their base.
  const base =
    draft.status === "published" || draft.status === "discarded"
      ? data.revisions.find((r) => r.version === draft.baseVersion)
      : undefined;
  const beforeRules: FeatureRule[] = base?.rules ?? feature.rules ?? [];
  const afterRules: FeatureRule[] = draft.rules ?? beforeRules;
  const liveOn = (env: string) =>
    base?.environmentsEnabled?.[env] ??
    !!feature.environmentSettings?.[env]?.enabled;
  const draftOn = (env: string) =>
    draft.environmentsEnabled?.[env] ?? liveOn(env);

  const versions = versionsOf(view);
  const canComment = view.permissions.canComment;
  const envIds = view.liveNow.environments.length
    ? view.liveNow.environments.map((e) => e.id)
    : Object.keys(feature.environmentSettings ?? {});
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);

  // Numbered as the Feature Flag page numbers them: by place among all the
  // flag's rules, after its holdout.
  const side = (
    rules: FeatureRule[],
    defaultValue: string,
    isDraft: boolean,
  ): RuleSide => ({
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
  );
  const afterSide = side(
    afterRules,
    draft.defaultValue ?? feature.defaultValue,
    view.status !== "published" &&
      view.status !== "merged" &&
      view.status !== "discarded",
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
    <>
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
    </>
  );
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

const VALUE_LIMIT = 3;
const CHANGED_LIMIT = 8;

// A list's values, those a change adds or removes in its colour.
function ValueBadges({
  values,
  color,
  limit,
}: {
  values: string[];
  color: "gray" | "green" | "red";
  limit: number;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? values : values.slice(0, limit);
  return (
    <>
      {shown.map((v, i) => (
        <Badge key={i} label={v} color={color} variant="soft" />
      ))}
      {values.length > limit && (
        <Link onClick={() => setOpen(!open)}>
          {open
            ? "show less"
            : `+ ${(values.length - limit).toLocaleString()} more`}
        </Link>
      )}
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
  const commentOn = (field: string) => {
    const at = { type: "path", path: `/${field}` } as const;
    return {
      target: `path:${at.path}`,
      anchored: sameAnchor(anchor, at),
      aside: commentAside(view, at, "this change", onComment),
    };
  };
  const isSavedGroup = view.parent?.type === "saved-group";
  const { data } = useApi<{ savedGroup: SavedGroupInterface }>(
    `/saved-groups/${encodeURIComponent(view.parent?.key ?? "")}`,
    { shouldRun: () => isSavedGroup && !!view.parent?.key },
  );
  const group = data?.savedGroup;
  const versions = versionsOf(view);
  const merged = view.status === "merged" || view.status === "published";
  const condition = view.changes.fields.find((f) => f.field === "condition");
  const rest = view.changes.fields.filter((f) => f.field !== "condition");

  const card = (
    field: string,
    title: string,
    left: ReactNode,
    right: ReactNode,
  ) => {
    const comment = commentOn(field);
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
    const values = (side: "before" | "after") => (
      <RuleField label={label} mb="0">
        <Flex align="center" gap="2" wrap="wrap">
          <ValueBadges values={kept} color="gray" limit={VALUE_LIMIT} />
          <ValueBadges
            values={side === "before" ? removed : added}
            color={side === "before" ? "red" : "green"}
            limit={CHANGED_LIMIT}
          />
          {side === "before" && !kept.length && !removed.length && (
            <Text color="text-low">No values</Text>
          )}
        </Flex>
      </RuleField>
    );
    cards.push(
      card(l.field, humanize(l.field), values("before"), values("after")),
    );
  });

  if (condition) {
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    cards.push(
      card(
        "condition",
        "Condition",
        <ConditionDisplay
          condition={text(condition.before)}
          savedGroups={[]}
        />,
        <ConditionDisplay condition={text(condition.after)} savedGroups={[]} />,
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
  // Drawn as the Feature Flag page's redesign draws them, whichever page
  // hosts it.
  return (
    <FeaturePageRedesignContext.Provider value={true}>
      {view.engine === "feature" ? (
        <>
          <FeatureChanges {...props} />
          <FieldDiffs
            view={view}
            fields={view.changes.fields.filter(
              (f) => !CARD_FIELDS.has(f.field),
            )}
            entityName={entityName}
            entityNoun={entityNoun}
            anchorOf={(field) => ({ type: "field", field })}
            onComment={props.onComment}
          />
        </>
      ) : (
        <GenericChanges {...props} />
      )}
    </FeaturePageRedesignContext.Provider>
  );
}
