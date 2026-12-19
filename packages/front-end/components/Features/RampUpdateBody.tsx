import isEqual from "lodash/isEqual";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowRight } from "react-icons/pi";
import { datetime } from "shared/dates";
import type {
  FeatureRulePatch,
  RampScheduleInterface,
  RampStep,
  ExperimentHealthAction,
  RampMonitoringConfig,
  RampStepAction,
  RevisionRampAction,
} from "shared/validators";
import { DEFAULT_NO_TRAFFIC_GRACE_PERIOD_HOURS } from "shared/validators";
import {
  previewRampUpdate,
  rampDetachResult,
  type RampUpdateField,
} from "shared/util";
import type { FeatureRule } from "shared/types/feature";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import { formatStepGateInline } from "@/components/RampSchedule/RampTimeline";
import { coveragePercentFormatter } from "@/services/utils";

// Where a setting sits in the schedule's raw diff, as a JSON Pointer.
type At = { at: string };

export type Change = At & {
  label: string;
  before: string;
  after: string;
  // Set on changes to the rule state the ramp builds on.
  ruleField?: keyof FeatureRulePatch;
  // Marked within its words, as items added and removed, or part by part;
  // otherwise it reads as old → new.
  marks?:
    | "words"
    | { before: string[]; after: string[] }
    | { parts: StepPart[] }
    | { monitoring: [MonitoringLines | null, MonitoringLines | null] };
};

// Settings as [label, value] in a fixed order, so each lines up with its
// counterpart.
export type MonitoringLines = {
  settings: [string, string][];
  guardrails: string[];
  signals: string[];
};

// A setting of a step that the draft changes, or of a step it adds or removes.
type StepPart = { label: string; before: string; after: string };

const when = (d: Date | string | null | undefined, none: string) =>
  d ? datetime(d) : none;

const ruleCoverage = (actions: RampStepAction[] | undefined, ruleId: string) =>
  actions?.find((a) => a.patch.ruleId === ruleId)?.patch.coverage;

type StepInfo = {
  traffic: number | null;
  interval: number | null;
  monitored: boolean;
  approval: boolean;
  minSampleSize: number | null;
  approvalNotes: string | null;
  // Settings besides traffic the step changes, each with its value.
  other: Map<string, string>;
};

const OTHER_LABELS: Partial<Record<keyof FeatureRulePatch, string>> = {
  condition: "targeting",
  savedGroups: "Saved Groups",
  prerequisites: "prerequisites",
  environments: "environments",
  allEnvironments: "environments",
  force: "value",
  enabled: "enabled",
};

// What a patch sets besides traffic, by label, each with its value.
function othersOf(patch: FeatureRulePatch | undefined): Map<string, string> {
  const other = new Map<string, string>();
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (k === "ruleId" || k === "coverage") continue;
    const label = OTHER_LABELS[k as keyof FeatureRulePatch] ?? k;
    other.set(label, (other.get(label) ?? "") + JSON.stringify(v));
  }
  return other;
}

// Steps only carry what they change; traffic carries over from earlier ones.
function stepInfos(steps: RampStep[], ruleId: string): StepInfo[] {
  let traffic: number | null = null;
  return steps.map((s) => {
    const patch = s.actions.find((a) => a.patch.ruleId === ruleId)?.patch;
    traffic = patch?.coverage ?? traffic;
    const other = othersOf(patch);
    return {
      traffic,
      interval: s.interval,
      monitored: !!s.monitored,
      approval: !!s.holdConditions?.requiresApproval,
      minSampleSize: s.holdConditions?.minSampleSize ?? null,
      approvalNotes: s.approvalNotes || null,
      other,
    };
  });
}

const pct = (v: number | null) =>
  v === null ? "?" : coveragePercentFormatter.format(v);

function stepText(s: StepInfo): string {
  return [
    pct(s.traffic),
    s.interval === null ? null : `hold ${formatStepGateInline(s.interval)}`,
    s.approval ? "needs approval" : null,
    s.monitored ? "monitored" : null,
    s.other.size ? `also changes ${[...s.other.keys()].join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const yesNo = (v: boolean) => (v ? "Yes" : "No");

// While active and locked, the schedule blocks other publishes to the feature.
const locked = (s: Pick<RampShape, "lockdownConfig">) =>
  s.lockdownConfig?.mode === "locked";

// `edited` names the settings in "Also changes" whose values differ from the
// other side's.
function stepSettings(
  s: StepInfo,
  edited: Set<string> = new Set(),
): [string, string][] {
  return [
    ["Traffic", pct(s.traffic)],
    ["Hold", s.interval === null ? "None" : formatStepGateInline(s.interval)],
    ["Needs approval", yesNo(s.approval)],
    ["Approval notes", s.approvalNotes ?? "None"],
    ["Monitored", yesNo(s.monitored)],
    [
      "Min sample size",
      s.minSampleSize === null ? "None" : s.minSampleSize.toLocaleString(),
    ],
    ["Also changes", othersText(s.other, edited)],
  ];
}

const othersText = (m: Map<string, string>, edited = new Set<string>()) =>
  [...m.keys()].map((l) => (edited.has(l) ? `${l} (edited)` : l)).join(", ") ||
  "Nothing";

// What both sides set, to different values.
const editedOthers = (a: Map<string, string>, b: Map<string, string>) =>
  new Set([...b].flatMap(([l, v]) => (a.has(l) && a.get(l) !== v ? [l] : [])));

const UNSET = ["No", "None", "Nothing"];

// Each step, then the end, a row of its settings; `all` keeps the steps and
// settings that don't change, otherwise only what does.
export function stepChanges(
  before: RampShape,
  after: RampShape,
  ruleId: string,
  all: boolean,
): Change[] {
  const was = stepInfos(before.steps, ruleId);
  const now = stepInfos(after.steps, ruleId);
  // Settings no step sets, on either side, would only repeat their default.
  const used = new Set(
    [...was, ...now].flatMap((st) =>
      stepSettings(st)
        .filter(([, v]) => !UNSET.includes(v))
        .map(([label]) => label),
    ),
  );
  const out: Change[] = [];
  for (let i = 0; i < Math.max(was.length, now.length); i++) {
    const b = was[i] ? stepText(was[i]) : "";
    const a = now[i] ? stepText(now[i]) : "";
    const edited =
      was[i] && now[i]
        ? editedOthers(was[i].other, now[i].other)
        : new Set<string>();
    const pb = was[i] ? stepSettings(was[i]) : null;
    const pa = now[i] ? stepSettings(now[i], edited) : null;
    if (isEqual(pb, pa) && !all) continue;
    const parts = (pb ?? pa)!
      .map(([label, v], k) => ({
        label,
        before: pb ? v : (pa?.[k][1] ?? v),
        after: pa ? pa[k][1] : v,
      }))
      .filter((p) =>
        pb && pa
          ? p.before !== p.after || (all && used.has(p.label))
          : !UNSET.includes(p.after),
      );
    out.push({
      label: `Step ${i + 1}`,
      at: `/steps/${i}`,
      before: b,
      after: a,
      marks: { parts },
    });
  }
  const endPatch = (s: RampShape) =>
    s.endActions?.find((a) => a.patch.ruleId === ruleId)?.patch;
  const endBefore = patchText("coverage", endPatch(before)?.coverage);
  const endAfter = patchText("coverage", endPatch(after)?.coverage);
  const othersBefore = othersOf(endPatch(before));
  const othersAfter = othersOf(endPatch(after));
  const alsoBefore = othersText(othersBefore);
  const alsoAfter = othersText(
    othersAfter,
    editedOthers(othersBefore, othersAfter),
  );
  if (endBefore !== endAfter || alsoBefore !== alsoAfter || all) {
    out.push({
      label: "End",
      at: "/endActions",
      before: [endBefore, othersBefore.size ? `also ${alsoBefore}` : null]
        .filter(Boolean)
        .join(" · "),
      after: [endAfter, othersAfter.size ? `also ${alsoAfter}` : null]
        .filter(Boolean)
        .join(" · "),
      marks: {
        parts: [
          { label: "Traffic", before: endBefore, after: endAfter },
          ...(othersBefore.size || othersAfter.size
            ? [{ label: "Also changes", before: alsoBefore, after: alsoAfter }]
            : []),
        ],
      },
    });
  }
  return out;
}

const HEALTH_VERBS: Record<ExperimentHealthAction, string> = {
  rollback: "Roll back",
  hold: "Hold",
  warn: "Warn",
};

function every(minutes: number): string {
  if (minutes === 1) return "every minute";
  if (minutes % 60) return `every ${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "every hour" : `every ${hours} hours`;
}

function monitoringLines(
  config: RampMonitoringConfig | null | undefined,
  names: RampNames,
): MonitoringLines | null {
  if (!config) return null;
  const manual =
    (config.monitoringMode ??
      (config.autoUpdate === false ? "manual" : "auto")) === "manual";
  const verb = (a: ExperimentHealthAction | undefined) =>
    HEALTH_VERBS[a ?? "hold"];
  const grace =
    config.noTrafficGracePeriodHours ?? DEFAULT_NO_TRAFFIC_GRACE_PERIOD_HOURS;
  return {
    settings: [
      ["Data Source", names.datasource(config.datasourceId)],
      [
        "Exposure query",
        names.exposureQuery(config.datasourceId, config.exposureQueryId),
      ],
      ...(config.exposureQueryIdentifierType
        ? [
            ["Identifier type", config.exposureQueryIdentifierType] as [
              string,
              string,
            ],
          ]
        : []),
      [
        "Updates",
        manual
          ? "Manual"
          : `Automatic${config.updateScheduleMinutes ? `, ${every(config.updateScheduleMinutes)}` : ""}`,
      ],
      ["SRM", verb(config.srmAction)],
      ["No traffic", `${verb(config.noTrafficAction)} after ${grace}h`],
      ["Multiple exposures", verb(config.multipleExposureAction)],
    ],
    guardrails: config.guardrailMetricIds.map(names.metric),
    signals: (config.signalMetricIds ?? []).map(names.metric),
  };
}

function monitoringText(lines: MonitoringLines | null): string {
  if (!lines) return "Off";
  return [
    `Guardrails: ${lines.guardrails.join(", ")}`,
    lines.signals.length ? `Signals: ${lines.signals.join(", ")}` : null,
    ...lines.settings.map(([label, value]) => `${label}: ${value}`),
  ]
    .filter(Boolean)
    .join("; ");
}

export type SummaryRow = At & {
  label: string;
  text: string;
  monitoring?: MonitoringLines | null;
};

// The schedule at a glance, as it will run once published.
export function scheduleSummary(
  after: RampShape,
  ruleId: string,
  names: RampNames,
): SummaryRow[] {
  const steps = stepInfos(after.steps, ruleId);
  const end = ruleCoverage(after.endActions, ruleId);
  const count = (n: number, what: string) => (n ? `${n} ${what}` : null);
  const other = steps.filter((s) => s.other.size).length;
  const approvals = steps.filter((s) => s.approval).length;
  const rows: SummaryRow[] = [
    {
      label: "Starts",
      at: "/startDate",
      text: [
        when(after.startDate, "On publish"),
        after.requiresStartApproval ? "after approval" : null,
      ]
        .filter(Boolean)
        .join(", "),
    },
  ];
  if (steps.length) {
    rows.push(
      {
        label: "Traffic",
        at: "/steps",
        text: [
          ...steps.map((s) => pct(s.traffic)),
          ...(end !== undefined ? [pct(end)] : []),
        ].join(" → "),
      },
      {
        label: "Steps",
        at: "/steps",
        text: [
          `${steps.length} step${steps.length === 1 ? "" : "s"}`,
          count(steps.filter((s) => s.monitored).length, "monitored"),
          count(approvals, `need${approvals === 1 ? "s" : ""} approval`),
          count(other, `change${other === 1 ? "s" : ""} more than traffic`),
        ]
          .filter(Boolean)
          .join(" · "),
      },
    );
  }
  if (after.cutoffDate) {
    rows.push({
      label: "Ends",
      at: "/cutoffDate",
      text: datetime(after.cutoffDate),
    });
  }
  if (locked(after)) {
    rows.push({ label: "Lock feature", at: "/lockFeature", text: "Yes" });
  }
  const monitoring = monitoringLines(after.monitoringConfig, names);
  rows.push({
    label: "Monitoring",
    at: "/monitoringConfig",
    text: monitoringText(monitoring),
    monitoring,
  });
  return rows;
}

const START_LABELS: Partial<Record<keyof FeatureRulePatch, string>> = {
  coverage: "Traffic before step 1",
  condition: "Ramp targeting",
  savedGroups: "Ramp Saved Groups",
  prerequisites: "Ramp prerequisites",
  force: "Ramp serves",
  enabled: "Enabled if rolled back",
};

function environmentsText(p: FeatureRulePatch | undefined): string {
  if (p?.allEnvironments) return "All Environments";
  return p?.environments?.length
    ? p.environments.join(", ")
    : "No environments";
}

function patchText(key: keyof FeatureRulePatch, v: unknown): string {
  if ((v ?? null) === null) return "None";
  if (key === "coverage" && typeof v === "number") {
    return coveragePercentFormatter.format(v);
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.length ? `${v.length} set` : "None";
  if (typeof v === "string") return v === "{}" ? "Everyone" : v;
  return JSON.stringify(v);
}

// The rule state every step builds on, and that a full rollback restores.
function startStateChanges(
  before: FeatureRulePatch | undefined,
  after: FeatureRulePatch | undefined,
  at: string,
): Change[] {
  const out: Change[] = [];
  if (environmentsText(before) !== environmentsText(after)) {
    out.push({
      label: "Ramp runs in",
      at: `${at}/environments`,
      before: environmentsText(before),
      after: environmentsText(after),
      ruleField: "environments",
      ...(!before?.allEnvironments && !after?.allEnvironments
        ? {
            marks: {
              before: before?.environments ?? [],
              after: after?.environments ?? [],
            },
          }
        : {}),
    });
  }
  (Object.keys(START_LABELS) as (keyof FeatureRulePatch)[]).forEach((k) => {
    if (isEqual(before?.[k] ?? null, after?.[k] ?? null)) return;
    out.push({
      label: START_LABELS[k]!,
      at: `${at}/${k}`,
      before: patchText(k, before?.[k]),
      after: patchText(k, after?.[k]),
      ruleField: k,
      ...(k === "condition" ? { marks: "words" as const } : {}),
    });
  });
  return out;
}

const blank = (v: unknown) =>
  (v ?? null) === null ||
  v === "" ||
  v === "{}" ||
  (Array.isArray(v) && v.length === 0)
    ? null
    : v;

function ruleFieldValue(rule: FeatureRule, k: keyof FeatureRulePatch): unknown {
  if (k === "environments" || k === "allEnvironments") {
    // A rule with no list serves every environment.
    return environmentsText({
      ruleId: rule.id,
      allEnvironments:
        rule.environments === undefined ? true : rule.allEnvironments,
      environments: rule.environments,
    });
  }
  if (k === "force") return "value" in rule ? rule.value : undefined;
  return (rule as Record<string, unknown>)[k];
}

function startFieldValue(p: FeatureRulePatch, k: keyof FeatureRulePatch) {
  return k === "environments" || k === "allEnvironments"
    ? environmentsText(p)
    : p[k];
}

const startPatch = (s: RampShape, ruleId: string) =>
  s.startActions?.find((a) => a.patch.ruleId === ruleId)?.patch;

function startPatchAt(before: RampShape, after: RampShape, ruleId: string) {
  const at = (s: RampShape) =>
    s.startActions?.findIndex((a) => a.patch.ruleId === ruleId) ?? -1;
  const i = at(after) >= 0 ? at(after) : at(before);
  return i >= 0 ? `/startActions/${i}/patch` : "/startActions";
}

// The ramp only takes on what its rule now says: nothing about the schedule
// itself changes.
export function followsRuleEdit(
  changes: Change[],
  after: RampShape,
  ruleId: string,
  rule: FeatureRule | null | undefined,
): boolean {
  const start = startPatch(after, ruleId);
  return (
    !!rule &&
    !!start &&
    changes.length > 0 &&
    changes.every(
      (c) =>
        !!c.ruleField &&
        isEqual(
          blank(startFieldValue(start, c.ruleField)),
          blank(ruleFieldValue(rule, c.ruleField)),
        ),
    )
  );
}

export function scheduleChanges(
  before: RampShape,
  after: RampShape,
  ruleId: string,
  names: RampNames,
): Change[] {
  const out: Change[] = [];
  if (after.name !== before.name) {
    out.push({
      label: "Name",
      at: "/name",
      before: before.name,
      after: after.name,
      marks: "words",
    });
  }
  if (when(after.startDate, "") !== when(before.startDate, "")) {
    out.push({
      label: "Starts",
      at: "/startDate",
      before: when(before.startDate, "On publish"),
      after: when(after.startDate, "On publish"),
    });
  }
  if (when(after.cutoffDate, "") !== when(before.cutoffDate, "")) {
    out.push({
      label: "Ends",
      at: "/cutoffDate",
      before: when(before.cutoffDate, "No end date"),
      after: when(after.cutoffDate, "No end date"),
    });
  }
  if (!!after.requiresStartApproval !== !!before.requiresStartApproval) {
    const text = (v: unknown) => (v ? "Required" : "Not required");
    out.push({
      label: "Approval to start",
      at: "/requiresStartApproval",
      before: text(before.requiresStartApproval),
      after: text(after.requiresStartApproval),
    });
  }
  if (locked(after) !== locked(before)) {
    out.push({
      label: "Lock feature",
      at: "/lockFeature",
      before: yesNo(locked(before)),
      after: yesNo(locked(after)),
    });
  }
  out.push(...stepChanges(before, after, ruleId, false));
  out.push(
    ...startStateChanges(
      startPatch(before, ruleId),
      startPatch(after, ruleId),
      startPatchAt(before, after, ruleId),
    ),
  );
  if (
    !isEqual(after.monitoringConfig ?? null, before.monitoringConfig ?? null)
  ) {
    const was = monitoringLines(before.monitoringConfig, names);
    const now = monitoringLines(after.monitoringConfig, names);
    out.push({
      label: "Monitoring",
      at: "/monitoringConfig",
      before: monitoringText(was),
      after: monitoringText(now),
      marks: { monitoring: [was, now] },
    });
  }
  return out;
}

export type RampNames = {
  metric: (id: string) => string;
  datasource: (id: string) => string;
  exposureQuery: (datasourceId: string, id: string) => string;
};

export function useRampNames(): RampNames {
  const { getExperimentMetricById, getMetricGroupById, getDatasourceById } =
    useDefinitions();
  return {
    metric: (id) =>
      getExperimentMetricById(id)?.name ?? getMetricGroupById(id)?.name ?? id,
    datasource: (id) => getDatasourceById(id)?.name ?? id,
    exposureQuery: (datasourceId, id) =>
      getDatasourceById(datasourceId)?.settings?.queries?.exposure?.find(
        (q) => q.id === id,
      )?.name ?? id,
  };
}

export default function RampUpdateBody({
  change,
  ruleLabel,
}: {
  change: RampChange;
  ruleLabel: string;
}) {
  const names = useRampNames();
  const { before, after } = change;
  const changes =
    before && after
      ? scheduleChanges(before, after, change.ruleId, names)
      : null;
  return (
    <Flex direction="column" gap="2">
      <Text size="sm" color="text-mid">
        Controls {ruleLabel}
      </Text>
      {change.error ? (
        <HelperText status="error" size="sm">
          Publishing skips this update: {change.error}
        </HelperText>
      ) : changes === null ? (
        <HelperText status="warning" size="sm">
          The current schedule couldn&apos;t be loaded to compare
        </HelperText>
      ) : changes.length ? (
        changes.map((c) => (
          <Flex key={c.label} gap="3" align="baseline" wrap="wrap">
            <Box minWidth="160px">
              <Text size="sm" color="text-low">
                {c.label}
              </Text>
            </Box>
            <Flex gap="2" align="center" wrap="wrap">
              <Text size="sm" color="text-low">
                <s>{c.before || "Not in schedule"}</s>
              </Text>
              <PiArrowRight aria-hidden />
              <Text size="sm">{c.after || "Removed"}</Text>
            </Flex>
          </Flex>
        ))
      ) : (
        <Text size="sm" color="text-low">
          No schedule settings change
        </Text>
      )}
    </Flex>
  );
}

export function runsInNoEnvironments(after: RampShape, ruleId: string) {
  const start = startPatch(after, ruleId);
  return !!start && environmentsText(start) === "No environments";
}

const FOLLOWED_NAMES: Partial<Record<keyof FeatureRulePatch, string>> = {
  environments: "environments",
  coverage: "starting traffic",
  condition: "targeting",
  savedGroups: "Saved Groups",
  prerequisites: "prerequisites",
  force: "value",
  enabled: "enabled state",
};

// What a ramp took on from its rule, as a phrase: "environments and value".
export function followedFields(changes: Change[]): string {
  const names = [
    ...new Set(
      changes.map((c) => (c.ruleField && FOLLOWED_NAMES[c.ruleField]) || ""),
    ),
  ].filter(Boolean);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "settings");
}

// A schedule's settings in one order, without the nulls it may store or not.
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v === null || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter((e) => e[1] !== null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, x]) => [k, canonical(x)]),
  );
}

const iso = (d: Date | string | null | undefined) =>
  d ? new Date(d).toISOString() : null;

function rampJson(s: RampShape | null): string {
  if (!s) return "";
  const top = {
    name: s.name,
    rules: s.targets.map((t) =>
      t.environment ? `${t.ruleId} (${t.environment})` : t.ruleId,
    ),
    startDate: iso(s.startDate),
    cutoffDate: iso(s.cutoffDate),
    requiresStartApproval: !!s.requiresStartApproval,
    lockFeature: locked(s),
    startActions: canonical(s.startActions ?? []),
    steps: canonical(s.steps),
    endActions: canonical(s.endActions ?? []),
    monitoringConfig: canonical(s.monitoringConfig ?? null),
  };
  return JSON.stringify(top, null, 2);
}

// The schedule as stored and as publishing leaves it, for a raw diff.
export function rampConfigSides(change: RampChange): { a: string; b: string } {
  return { a: rampJson(change.before), b: rampJson(change.after) };
}

// The settings a review compares, of a stored schedule or a draft's.
export type RampShape = Pick<
  RampScheduleInterface,
  | "name"
  | "targets"
  | "startActions"
  | "steps"
  | "endActions"
  | "startDate"
  | "cutoffDate"
  | "requiresStartApproval"
  | "monitoringConfig"
  | "lockdownConfig"
>;

export type RampChange = {
  kind: "create" | "update" | "detach";
  ruleId: string;
  // As stored; null for a new one, or one that isn't loaded.
  before: RampScheduleInterface | null;
  // As publishing leaves it, or as the draft asked when publishing skips it;
  // null once deleted, or when it can't be told.
  after: RampShape | null;
  // Given by the draft but not taken, given the schedule's state.
  ignored: RampUpdateField[];
  // Why publishing skips the change.
  error: string | null;
  // The draft gives no steps or starting state of its own, so publishing
  // takes them from a template or the rule.
  filledOnPublish: ("steps" | "startActions")[];
};

const toDate = (v: string | null | undefined) => (v ? new Date(v) : null);

// What a draft's ramp action does to the feature's schedules once published.
export function rampChange(
  action: RevisionRampAction,
  schedules: RampScheduleInterface[],
  featureId: string,
): RampChange {
  const base = { ruleId: action.ruleId, ignored: [], error: null };
  if (action.mode === "create") {
    return {
      ...base,
      kind: "create",
      before: null,
      after: {
        name: action.name ?? "Ramp schedule",
        targets: [
          {
            id: "t1",
            entityType: "feature",
            entityId: featureId,
            ruleId: action.ruleId,
            environment: action.environment ?? null,
            status: "active",
          },
        ],
        startActions: action.startActions ?? [],
        steps: action.steps,
        endActions: action.endActions,
        startDate: toDate(action.startDate),
        cutoffDate: toDate(action.cutoffDate),
        requiresStartApproval: !!action.requiresStartApproval,
        monitoringConfig: action.monitoringConfig ?? null,
        lockdownConfig: action.lockdownConfig ?? undefined,
      },
      filledOnPublish: [
        ...(action.steps.length || !action.templateId
          ? []
          : ["steps" as const]),
        ...(action.startActions?.length ? [] : ["startActions" as const]),
      ],
    };
  }
  const before = schedules.find((r) => r.id === action.rampScheduleId) ?? null;
  if (action.mode === "detach") {
    const result = before ? rampDetachResult(before, featureId, action) : null;
    return {
      ...base,
      kind: "detach",
      before,
      after:
        !before || result?.kind === "deleted"
          ? null
          : result?.kind === "detached"
            ? { ...before, targets: result.targets }
            : before,
      filledOnPublish: [],
    };
  }
  const preview = before ? previewRampUpdate(before, action) : null;
  return {
    ...base,
    kind: "update",
    before,
    after: preview?.attempted ?? preview?.schedule ?? null,
    ignored: preview?.ignored ?? [],
    error: preview?.error ?? null,
    filledOnPublish: action.templateId && !action.steps.length ? ["steps"] : [],
  };
}
