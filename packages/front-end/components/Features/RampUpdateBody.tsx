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
  RampStartPatch,
  RampStepAction,
  RevisionRampAction,
} from "shared/validators";
import { DEFAULT_NO_TRAFFIC_GRACE_PERIOD_HOURS } from "shared/validators";
import {
  previewRampUpdate,
  rampDetachResult,
  type RampUpdateField,
} from "shared/util";
import type {
  FeaturePrerequisite,
  FeatureRule,
  SavedGroupTargeting,
} from "shared/types/feature";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import { inEveryEnv } from "@/components/ReviewRequests/ruleDiff";
import { useDefinitions } from "@/services/DefinitionsContext";
import { coveragePercentFormatter } from "@/services/utils";

// Where a setting sits in the schedule's raw diff, as a JSON Pointer.
type At = { at: string };

export type Change = At & {
  label: string;
  before: string;
  after: string;
  // Set on changes to the rule state the ramp builds on.
  ruleField?: StartField;
  // Marked within its words, as items added and removed, or part by part;
  // otherwise it reads as old → new.
  marks?:
    | "words"
    | { before: string[]; after: string[] }
    | { parts: StepPart[] }
    | { monitoring: [MonitoringLines | null, MonitoringLines | null] };
  // Drawn as a rule's targeting is, in place of the text.
  targeting?: TargetingSides;
  // A step listed for context: neither side differs.
  same?: boolean;
};

export type RampTargeting = Partial<
  Pick<FeatureRule, "condition" | "savedGroups" | "prerequisites">
>;
type TargetingSides = [RampTargeting | undefined, RampTargeting | undefined];

// Settings as [label, value] in a fixed order, so each lines up with its
// counterpart.
export type MonitoringLines = {
  settings: [string, string][];
  guardrails: string[];
  signals: string[];
};

// A setting of a step that the draft changes, or of a step it adds or removes.
type StepPart = {
  label: string;
  // Null on a side whose step leaves the setting alone.
  before: string | null;
  after: string | null;
  same: boolean;
  targeting?: TargetingSides;
};

const when = (d: Date | string | null | undefined, none: string) =>
  d ? datetime(d) : none;

// What a rule ends up with once the server applies a patch's value: cleared
// traffic is all of it, and a rule with no enabled state serves nobody.
function applied(k: StartField, v: unknown): unknown {
  if (k === "coverage") return v ?? 1;
  if (k === "enabled") return !!v;
  return v;
}

const trafficOf = (patch: FeatureRulePatch | undefined) =>
  patch?.coverage === undefined ? undefined : (patch.coverage ?? 1);

const patchFor = (actions: RampStepAction[] | undefined, ruleId: string) =>
  actions?.find((a) => a.patch.ruleId === ruleId)?.patch;

type StepInfo = {
  traffic: number | null;
  interval: number | null;
  monitored: boolean;
  approval: boolean;
  minSampleSize: number | null;
  approvalNotes: string | null;
  // Settings besides traffic the step changes, each with its value.
  other: Settings;
};

type PatchField = Exclude<
  keyof RampStartPatch,
  "ruleId" | "coverage" | "allEnvironments"
>;

// Everything a ramp can set on its rule besides traffic. A new kind of
// setting won't compile until it's named here.
const PATCH_NAMES: Record<PatchField, string> = {
  environments: "environments",
  condition: "targeting",
  savedGroups: "Saved Groups",
  prerequisites: "prerequisites",
  force: "value",
  enabled: "enabled",
  hashAttribute: "assignment attribute",
  seed: "hash seed",
  hashVersion: "hash version",
};
const PATCH_FIELDS = Object.keys(PATCH_NAMES) as PatchField[];

// Whether a patch changes a setting, as the server applies it: a null clears
// most of them, but scopes no environments and picks no hashing.
function sets(patch: RampStartPatch, k: StartField): boolean {
  if (k === "environments") {
    return !!patch.allEnvironments || Array.isArray(patch.environments);
  }
  if (k === "hashAttribute" || k === "seed" || k === "hashVersion") {
    return !!patch[k];
  }
  return patch[k] !== undefined;
}

function targetingOf(k: StartField, v: unknown): RampTargeting | undefined {
  const shown =
    k === "condition" || k === "savedGroups" || k === "prerequisites";
  return shown && blank(v) !== null ? { [k]: v } : undefined;
}

// What a patch sets besides traffic, by name, each with its value.
function othersOf(
  patch: RampStartPatch | undefined,
  names: RampNames,
): Settings {
  if (!patch) return new Map();
  return new Map(
    PATCH_FIELDS.filter((k) => sets(patch, k)).map((k) => {
      const v = startFieldValue(patch, k);
      return [
        titled(PATCH_NAMES[k]),
        {
          text: k === "environments" ? String(v) : patchText(k, v, names),
          set: true,
          raw: v,
          targeting: targetingOf(k, v),
        },
      ];
    }),
  );
}

// Steps only carry what they change; traffic carries over from earlier ones.
function stepInfos(
  steps: RampStep[],
  ruleId: string,
  names: RampNames,
): StepInfo[] {
  let traffic: number | null = null;
  return steps.map((s) => {
    const patch = patchFor(s.actions, ruleId);
    traffic = trafficOf(patch) ?? traffic;
    const other = othersOf(patch, names);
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

// Exact, so two holds that differ never read alike.
export function holdText(seconds: number): string {
  let left = seconds;
  const parts = (
    [
      [86400, "d"],
      [3600, "h"],
      [60, "m"],
    ] as const
  ).flatMap(([size, unit]) => {
    const n = Math.floor(left / size);
    left -= n * size;
    return n ? [`${n}${unit}`] : [];
  });
  if (left || !parts.length) parts.push(`${left}s`);
  return parts.join(" ");
}

function stepText(s: StepInfo): string {
  return [
    pct(s.traffic),
    s.interval === null ? null : `hold ${holdText(s.interval)}`,
    s.approval ? "needs approval" : null,
    s.monitored ? "monitored" : null,
    s.other.size ? `also changes ${othersText(s.other)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const yesNo = (v: boolean) => (v ? "Yes" : "No");

// While active and locked, the schedule blocks other publishes to the feature.
const locked = (s: Pick<RampShape, "lockdownConfig">) =>
  s.lockdownConfig?.mode === "locked";

const titled = (name: string) => name[0].toUpperCase() + name.slice(1);

type Setting = {
  text: string;
  // Whether it's more than the default.
  set: boolean;
  // Compared in place of the text, which can read alike for two values.
  raw?: unknown;
  targeting?: RampTargeting;
};
type Settings = Map<string, Setting>;

const sameSetting = (a: Setting | undefined, b: Setting | undefined) =>
  a?.text === b?.text && isEqual(a?.raw, b?.raw);

function stepSettings(s: StepInfo): Settings {
  return new Map([
    ["Traffic", { text: pct(s.traffic), set: true }],
    [
      "Hold",
      {
        text: s.interval === null ? "None" : holdText(s.interval),
        set: s.interval !== null,
      },
    ],
    ["Needs approval", { text: yesNo(s.approval), set: s.approval }],
    [
      "Approval notes",
      { text: s.approvalNotes ?? "None", set: s.approvalNotes !== null },
    ],
    ["Monitored", { text: yesNo(s.monitored), set: s.monitored }],
    [
      "Min sample size",
      {
        text:
          s.minSampleSize === null ? "None" : s.minSampleSize.toLocaleString(),
        set: s.minSampleSize !== null,
      },
    ],
    ...s.other,
  ]);
}

// A setting per part. A step on one side only lists what it sets; otherwise
// what differs, and with `keep` also what doesn't.
function settingParts(
  before: Settings | null,
  after: Settings | null,
  keep: (label: string) => boolean,
): StepPart[] {
  const labels = new Set([...(after?.keys() ?? []), ...(before?.keys() ?? [])]);
  return [...labels].flatMap((label) => {
    const b = before?.get(label);
    const a = after?.get(label);
    if (!before || !after) {
      const only = a ?? b;
      return only?.set
        ? [
            {
              label,
              before: only.text,
              after: only.text,
              same: true,
              targeting: [only.targeting, only.targeting],
            },
          ]
        : [];
    }
    const same = sameSetting(b, a);
    if (same && !keep(label)) return [];
    return [
      {
        label,
        before: b?.text ?? null,
        after: a?.text ?? null,
        same,
        targeting: [b?.targeting, a?.targeting],
      },
    ];
  });
}

const othersText = (m: Settings) =>
  [...m].map(([name, { text }]) => `${name}: ${text}`).join(", ");

// Each step, then the end, a row of its settings; `all` keeps the steps and
// settings that don't change, otherwise only what does.
export function stepChanges(
  before: RampShape,
  after: RampShape,
  ruleId: string,
  names: RampNames,
  all: boolean,
): Change[] {
  const was = stepInfos(before.steps, ruleId, names);
  const now = stepInfos(after.steps, ruleId, names);
  // Settings no step sets, on either side, would only repeat their default.
  const used = new Set(
    [...was, ...now].flatMap((st) =>
      [...stepSettings(st)].filter(([, v]) => v.set).map(([label]) => label),
    ),
  );
  const out: Change[] = [];
  for (let i = 0; i < Math.max(was.length, now.length); i++) {
    const parts = settingParts(
      was[i] ? stepSettings(was[i]) : null,
      now[i] ? stepSettings(now[i]) : null,
      (label) => all && used.has(label),
    );
    if (!parts.length) continue;
    out.push({
      label: `Step ${i + 1}`,
      at: `/steps/${i}`,
      before: was[i] ? stepText(was[i]) : "",
      after: now[i] ? stepText(now[i]) : "",
      same: !!was[i] && !!now[i] && parts.every((p) => p.same),
      marks: { parts },
    });
  }
  const end = (s: RampShape) => {
    const patch = patchFor(s.endActions, ruleId);
    const traffic = patchText("coverage", trafficOf(patch), names);
    const other = othersOf(patch, names);
    return {
      text: [traffic, other.size ? `also changes ${othersText(other)}` : null]
        .filter(Boolean)
        .join(" · "),
      settings: new Map([["Traffic", { text: traffic, set: true }], ...other]),
    };
  };
  const [endWas, endNow] = [end(before), end(after)];
  const endParts = settingParts(endWas.settings, endNow.settings, () => all);
  if (endParts.length) {
    out.push({
      label: "End",
      at: "/endActions",
      before: endWas.text,
      after: endNow.text,
      same: endParts.every((p) => p.same),
      marks: { parts: endParts },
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
  targeting?: RampTargeting;
  monitoring?: MonitoringLines | null;
};

// The schedule at a glance, as it will run once published.
export function scheduleSummary(
  after: RampShape,
  ruleId: string,
  names: RampNames,
  // For a new schedule: its rule, to show where the ramp starts from
  // something else.
  startsFrom?: FeatureRule,
): SummaryRow[] {
  const steps = stepInfos(after.steps, ruleId, names);
  const end = trafficOf(patchFor(after.endActions, ruleId));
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
  const start = startsFrom && startPatch(after, ruleId);
  if (start) {
    START_FIELDS.forEach((k) => {
      const v = startFieldValue(start, k);
      const from = ruleFieldValue(startsFrom, k);
      if (!sets(start, k) || isEqual(blank(v), blank(from))) return;
      rows.push({
        label: START_LABELS[k],
        at: `${startPatchAt(after, after, ruleId)}/${k}`,
        text: k === "environments" ? String(v) : patchText(k, v, names),
        targeting: targetingOf(k, v),
      });
    });
  }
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

type StartField = PatchField | "coverage";

const START_LABELS: Record<StartField, string> = {
  environments: "Ramp runs in",
  coverage: "Traffic before step 1",
  condition: "Ramp targeting",
  savedGroups: "Ramp Saved Groups",
  prerequisites: "Ramp prerequisites",
  force: "Ramp serves",
  enabled: "Enabled if rolled back",
  hashAttribute: "Ramp assignment attribute",
  seed: "Ramp hash seed",
  hashVersion: "Ramp hash version",
};
const START_FIELDS = Object.keys(START_LABELS) as StartField[];

function environmentsText(p: FeatureRulePatch | undefined): string {
  if (p?.allEnvironments) return "All Environments";
  return p?.environments?.length
    ? p.environments.join(", ")
    : "No environments";
}

function patchText(
  key: Exclude<StartField, "environments">,
  v: unknown,
  names: RampNames,
): string {
  if (key === "condition" && blank(v) === null) return "Everyone";
  if (key === "force" && v === null) return "null";
  if ((v ?? null) === null) return "None";
  if (key === "coverage" && typeof v === "number") {
    return coveragePercentFormatter.format(v);
  }
  if (typeof v === "boolean") return yesNo(v);
  if (Array.isArray(v) && !v.length) return "None";
  if (key === "savedGroups") {
    return (v as SavedGroupTargeting[])
      .map((g) => `${g.match} of ${g.ids.map(names.savedGroup).join(", ")}`)
      .join("; ");
  }
  if (key === "prerequisites") {
    return (v as FeaturePrerequisite[])
      .map((p) => `${p.id} ${p.condition}`)
      .join("; ");
  }
  return typeof v === "string" ? v : JSON.stringify(v);
}

// The rule state every step builds on, and that a full rollback restores.
function startStateChanges(
  before: RampStartPatch | undefined,
  after: RampStartPatch | undefined,
  at: string,
  names: RampNames,
): Change[] {
  return START_FIELDS.flatMap((k): Change[] => {
    const row = { label: START_LABELS[k], at: `${at}/${k}`, ruleField: k };
    if (k === "environments") {
      const texts = {
        before: environmentsText(before),
        after: environmentsText(after),
      };
      if (texts.before === texts.after) return [];
      return [
        {
          ...row,
          ...texts,
          ...(!before?.allEnvironments && !after?.allEnvironments
            ? {
                marks: {
                  before: before?.environments ?? [],
                  after: after?.environments ?? [],
                },
              }
            : {}),
        },
      ];
    }
    if (isEqual(blank(before?.[k]), blank(after?.[k]))) return [];
    const text = (p: RampStartPatch | undefined) =>
      patchText(k, p && sets(p, k) ? startFieldValue(p, k) : undefined, names);
    return [
      {
        ...row,
        before: text(before),
        after: text(after),
        targeting: [targetingOf(k, before?.[k]), targetingOf(k, after?.[k])],
      },
    ];
  });
}

const blank = (v: unknown) =>
  (v ?? null) === null ||
  v === "" ||
  v === "{}" ||
  (Array.isArray(v) && v.length === 0)
    ? null
    : v;

export function ruleEnvironmentsText(rule: FeatureRule): string {
  return environmentsText({
    ruleId: rule.id,
    allEnvironments: inEveryEnv(rule),
    environments: rule.environments,
  });
}

function ruleFieldValue(rule: FeatureRule, k: StartField): unknown {
  if (k === "environments") return ruleEnvironmentsText(rule);
  if (k === "force") return "value" in rule ? rule.value : undefined;
  if (k === "coverage") return "coverage" in rule ? (rule.coverage ?? 1) : 1;
  if (k === "enabled") return applied(k, rule.enabled);
  return (rule as Record<string, unknown>)[k];
}

const startFieldValue = (p: RampStartPatch, k: StartField): unknown =>
  k === "environments" ? environmentsText(p) : applied(k, p[k]);

const startPatch = (s: RampShape, ruleId: string): RampStartPatch | undefined =>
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
  out.push(...stepChanges(before, after, ruleId, names, false));
  out.push(
    ...startStateChanges(
      startPatch(before, ruleId),
      startPatch(after, ruleId),
      startPatchAt(before, after, ruleId),
      names,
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
  savedGroup: (id: string) => string;
  metric: (id: string) => string;
  datasource: (id: string) => string;
  exposureQuery: (datasourceId: string, id: string) => string;
};

export function useRampNames(): RampNames {
  const {
    getExperimentMetricById,
    getMetricGroupById,
    getDatasourceById,
    getSavedGroupById,
  } = useDefinitions();
  return {
    savedGroup: (id) => getSavedGroupById(id)?.groupName ?? id,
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

const FOLLOWED_NAMES: Record<StartField, string> = {
  ...PATCH_NAMES,
  coverage: "starting traffic",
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
