import { ReactNode, useMemo } from "react";
import { Box } from "@radix-ui/themes";
import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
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
import { alignRules, inEnv } from "./ruleDiff";
import {
  CardShell,
  CollapsedEnvs,
  EnvCard,
  EnvState,
  Pair,
  PairHead,
  parseTargeting,
  RulePairs,
  ServeValue,
  TargetingRows,
  ValueChips,
  type Versions,
} from "./RuleCards";
import { splitFeatureRef } from "./utils";
import styles from "./ReviewChanges.module.scss";

function humanize(field: string): string {
  const spaced = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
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
  const before = published
    ? view.versions.base
    : (view.liveNow.version ?? view.versions.live ?? view.versions.base);
  return {
    before: before !== null ? `v${before}` : "live",
    after: view.versions.draft !== null ? `v${view.versions.draft}` : "draft",
    beforeLabel: published ? "Before" : "Live now",
    afterLabel: published ? "Published" : "After publishing",
  };
}

// Fields with a dedicated card; anything else falls back to the JSON diff.
const CARD_FIELDS = new Set(["defaultValue", "environmentsEnabled"]);

function FieldDiffs({
  fields,
  entityName,
  entityNoun,
}: {
  fields: ChangeSet["fields"];
  entityName: string;
  entityNoun: string;
}) {
  if (!fields.length) return null;
  return (
    <Box mx="-4" mt="-2">
      <RevisionDiffContent
        diffs={fields.map((f) => ({
          label: humanize(f.field),
          a: json(f.before),
          b: json(f.after),
        }))}
        entityName={entityName}
        entityNoun={entityNoun.toLowerCase()}
        formats={["json"]}
        showCopyAs={false}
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
  const { data, error } = useApi<{
    feature: FeatureInterface | null;
    revisions: FeatureRevisionInterface[];
  }>(`/feature/${encodeURIComponent(featureId)}?v=${version}`);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    view.comments.forEach((c) => {
      if (c.anchor?.type !== "rule" || c.anchorMissing) return;
      const id = c.anchor.ruleId;
      m.set(id, (m.get(id) ?? 0) + 1);
    });
    return m;
  }, [view.comments]);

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

  // Once published, live is the draft itself: compare against its base.
  const base =
    draft.status === "published"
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
  const envIds = view.liveNow.environments.length
    ? view.liveNow.environments.map((e) => e.id)
    : Object.keys(feature.environmentSettings ?? {});

  const envs = envIds.map((env) => {
    const rows = alignRules(
      beforeRules.filter((r) => inEnv(r, env)),
      afterRules.filter((r) => inEnv(r, env)),
    );
    const before = liveOn(env);
    const after = draftOn(env);
    const changed = before !== after || rows.some((r) => r.status !== "same");
    const count = rows.filter((r) => r.after).length;
    return {
      env,
      changed,
      node: (
        <EnvCard
          key={env}
          name={env}
          target={`env:${env}`}
          changed={changed}
          count={`${count} rule${count === 1 ? "" : "s"}`}
        >
          <PairHead versions={versions} />
          <Pair
            left={<EnvState on={before} />}
            right={
              <EnvState
                on={after}
                changed={before !== after}
                pendingRules={rows.some((r) => r.status !== "same")}
              />
            }
          />
          <RulePairs
            rows={rows}
            valueType={feature.valueType}
            versions={versions}
            commentCount={(id) => counts.get(id) ?? 0}
            onComment={(ruleId) => onComment({ type: "rule", env, ruleId })}
            anchorRuleId={anchor?.type === "rule" ? anchor.ruleId : null}
          />
        </EnvCard>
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
        <EnvCard name="Default value" target="field:defaultValue" changed>
          <PairHead versions={versions} />
          <Pair
            left={
              <CardShell title="Default value" status="changed" side="before">
                <ServeRow
                  value={String(defaultValue.before ?? "")}
                  valueType={feature.valueType}
                />
              </CardShell>
            }
            right={
              <CardShell title="Default value" status="changed" side="after">
                <ServeRow
                  value={String(defaultValue.after ?? "")}
                  valueType={feature.valueType}
                />
              </CardShell>
            }
          />
        </EnvCard>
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

function ServeRow({ value, valueType }: { value: string; valueType?: string }) {
  return (
    <div className={styles.frow}>
      <span className={styles.kw}>SERVE</span>
      <ServeValue value={value} valueType={valueType} />
    </div>
  );
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

function GenericChanges({
  view,
  entityName,
  entityNoun,
}: Omit<Props, "anchor" | "onComment">) {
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

  const cards: ReactNode[] = [];
  view.changes.lists.forEach((l) => {
    const removed = strings(l.removed);
    const added = strings(l.added);
    const gone = new Set(removed);
    const fresh = new Set(added);
    // Once merged the group already holds the draft's values.
    const live = l.field === "values" && group ? strings(group.values) : [];
    const kept = live.filter((v) => !gone.has(v) && !(merged && fresh.has(v)));
    const title = group?.attributeKey
      ? `List · ${group.attributeKey}`
      : humanize(l.field);
    const row = (side: "before" | "after") => (
      <div className={styles.frow}>
        <span className={styles.kw}>VALUES</span>
        <div className={styles.crow}>
          <ValueChips
            values={[
              ...kept.map((value) => ({ value, mark: "same" as const })),
              ...(side === "before" ? removed : added).map((value) => ({
                value,
                mark:
                  side === "before" ? ("removed" as const) : ("added" as const),
              })),
            ]}
          />
          {side === "before" && !kept.length && !removed.length && (
            <span className={styles.noTargeting}>No values</span>
          )}
        </div>
      </div>
    );
    cards.push(
      <EnvCard key={l.field} name={humanize(l.field)} changed>
        <PairHead versions={versions} />
        <Pair
          left={
            <CardShell title={title} status="changed" side="before">
              {row("before")}
            </CardShell>
          }
          right={
            <CardShell title={title} status="changed" side="after">
              {row("after")}
            </CardShell>
          }
        />
      </EnvCard>,
    );
  });

  if (condition) {
    const before = parseTargeting({
      condition: typeof condition.before === "string" ? condition.before : "",
    });
    const after = parseTargeting({
      condition: typeof condition.after === "string" ? condition.after : "",
    });
    cards.push(
      <EnvCard key="condition" name="Condition" changed>
        <PairHead versions={versions} />
        <Pair
          left={
            <CardShell title="Condition" status="changed" side="before">
              <TargetingRows mine={before} other={after} side="before" />
            </CardShell>
          }
          right={
            <CardShell title="Condition" status="changed" side="after">
              <TargetingRows mine={after} other={before} side="after" />
            </CardShell>
          }
        />
      </EnvCard>,
    );
  }

  return (
    <>
      {cards}
      <FieldDiffs
        fields={rest}
        entityName={entityName}
        entityNoun={entityNoun}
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
  return (
    <Box>
      {view.engine === "feature" ? (
        <>
          <FeatureChanges {...props} />
          <FieldDiffs
            fields={view.changes.fields.filter(
              (f) => !CARD_FIELDS.has(f.field),
            )}
            entityName={entityName}
            entityNoun={entityNoun}
          />
        </>
      ) : (
        <GenericChanges {...props} />
      )}
    </Box>
  );
}
