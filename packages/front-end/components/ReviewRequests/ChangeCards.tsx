import {
  ComponentPropsWithoutRef,
  createContext,
  forwardRef,
  useCallback,
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box } from "@radix-ui/themes";
import clsx from "clsx";
import isEqual from "lodash/isEqual";
import startCase from "lodash/startCase";
import {
  PiArrowRight,
  PiArrowsDownUp,
  PiCaretDown,
  PiCaretRight,
  PiChatCircle,
  PiChatCircleDuotone,
  PiPlusBold,
} from "react-icons/pi";
import type {
  FeatureInterface,
  FeaturePrerequisite,
  FeatureRule,
} from "shared/types/feature";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { ReviewAnchor } from "shared/validators";
import {
  filterEnvironmentsByFeature,
  getFeatureBaseConfigKey,
  parsePlainJSONObject,
  sdkValueResolver,
} from "shared/util";
import {
  buildConstantValueMap,
  ConstantValueMap,
  resolveConstantRefs,
} from "shared/sdk-versioning";
import { getFutureScheduledStartDate } from "@/services/experiments";
import { ResolvableInput, resolvableKeys } from "@/services/configBackedValue";
import { sdkValueText } from "@/services/environmentStatus";
import Badge from "@/ui/Badge";
import useApi from "@/hooks/useApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import { isHoldoutEnabledAnyEnv } from "@/hooks/useHoldouts";
import type { FeatureRevisionDiff } from "@/hooks/useFeatureRevisionDiff";
import { useEnvironments } from "@/services/features";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import HelperText from "@/ui/HelperText";
import { useConfigResolver } from "@/components/Features/ConfigBackedSummary";
import ValueDisplay, {
  LISTED_VALUE_STYLE,
} from "@/components/Features/ValueDisplay";
import { ValueDiffProvider } from "@/components/Features/ValueDiffContext";
import {
  ConfigEnvironmentsBadge,
  ConfigOverridesBadge,
} from "@/components/Features/ConfigValueBadges";
import { EmptyValue } from "@/components/DetailsPanelFields";
import { revisionStatusIcon } from "@/components/Reviews/RevisionStatusBadge";
import type { ReviewRequestView } from "@/components/Notifications/types";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import VariationLabel from "@/ui/VariationLabel";
import {
  HoldoutValue,
  isReferenceField,
  ReadableValue,
  ReferenceName,
} from "./FieldValues";
import {
  anchorCovers,
  homeSpot,
  pathSegments,
  pathWithin,
  type LineSpot,
} from "./diffAnchors";
import {
  CUSTOM_FIELD_ROW,
  isBlank,
  isRecord,
  metadataRows,
  presenceTone,
} from "./fieldChanges";
import {
  type FeatureReviewSide,
  alignRules,
  featureReviewSides,
  inEnv,
  type RuleRow,
} from "./ruleDiff";
import { listDiff, orderChange, planRules, wordDiff } from "./changePlan";
import {
  envToggleField,
  isClosed,
  joinNames,
  keyPath,
  prerequisiteField,
  sideLabels,
} from "./utils";
import { useReviewFeature, useReviewRampDiffs } from "./useReviewFeature";
import { keyChanges, valueKeys, type KeyChange } from "./valueKeys";
import styles from "./ChangeCards.module.scss";

// What the page around the cards knows about each change: where it falls and
// what the reviewer has done with it.
export type SectionState = {
  index: (key: string) => number;
  total: number;
  flagged: (key: string) => boolean;
  // What the comment being written is about.
  pending: ReviewAnchor | null;
  // What the thread being worked in is about.
  active: ReviewAnchor | null;
  // The line a thread sits beside, by its comment's id: its count and its
  // highlight show on that line's icon alone, not on every one around it.
  home: ((commentId: string) => Element | null) | null;
  activeId: string | null;
  // The thread pointed at, which fills its line's icon.
  hoveredId: string | null;
};

// What a comment icon's line is: its row, else its rule's card.
const ICON_LINE = "[data-review-target], [data-review-rule]";
export const ReviewSectionState = createContext<SectionState>({
  index: () => -1,
  total: 0,
  flagged: () => false,
  pending: null,
  active: null,
  home: null,
  activeId: null,
  hoveredId: null,
});

export type CardContext = {
  view: ReviewRequestView;
  // With the threads its icon shows, if any: those it opens.
  onComment?: (anchor: ReviewAnchor, threads?: string[]) => void;
};

export function sameSpot(a: ReviewAnchor, b: ReviewAnchor): boolean {
  if (b.type === "rule") {
    return (
      a.type === "rule" &&
      a.ruleId === b.ruleId &&
      (a.field ?? null) === (b.field ?? null)
    );
  }
  if (b.type === "field") return a.type === "field" && a.field === b.field;
  if (b.type === "path") return a.type === "path" && a.path === b.path;
  return false;
}

// How many comments these threads hold, replies too, but not reactions.
function saidIn(
  all: ReviewRequestView["comments"],
  threads: ReviewRequestView["comments"],
): number {
  const ids = new Set(threads.map((c) => c.id));
  return all.filter(
    (c) =>
      !c.deleted &&
      (ids.has(c.id) ||
        (c.anchor?.type === "comment" &&
          !c.anchor.reaction &&
          ids.has(c.anchor.id))),
  ).length;
}

function commentLabel(count: number, on: string): string {
  return count
    ? `${count} ${count === 1 ? "comment" : "comments"} on ${on}`
    : `Comment on ${on}`;
}

// A change's comments: their count once there are any, otherwise a way to
// start one that shows on hover.
export function Bubble({
  ctx,
  anchor,
  on,
  also,
}: {
  ctx: CardContext;
  anchor: ReviewAnchor;
  on: string;
  // Comments it shows besides its own: ones on what has no button of its own.
  also?: (anchor: ReviewAnchor) => boolean;
}) {
  const { pending, active, home, activeId, hoveredId } =
    useContext(ReviewSectionState);
  const icon = useRef<HTMLButtonElement>(null);
  const [line, setLine] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setLine(icon.current?.closest(ICON_LINE) ?? null);
  }, []);
  const covers = (a: ReviewAnchor) => anchorCovers(anchor, a) || !!also?.(a);
  // A comment with no line of its own shows on the line around it, e.g. its card.
  const here = (id: string, a: ReviewAnchor) => {
    if (!home) return true;
    const at = home(id);
    return (
      at === line ||
      (!!line &&
        !!at?.contains(line) &&
        !anchorCovers(anchor, a) &&
        !!also?.(a))
    );
  };
  // A deleted comment with replies still holds its thread here.
  const comments = ctx.view.comments.filter(
    (c) => !!c.anchor && covers(c.anchor) && here(c.id, c.anchor),
  );
  const count = saidIn(ctx.view.comments, comments);
  const threaded = comments.length > 0;
  const writing = !!pending && isEqual(pending, anchor);
  if (!ctx.onComment && !threaded) return null;
  // Filled while one of its threads is pointed at or being worked in.
  return (
    <CommentBubble
      ref={icon}
      count={count}
      shown={threaded}
      filled={
        writing ||
        comments.some((c) => c.id === hoveredId) ||
        (!!active && covers(active) && (!activeId || here(activeId, active)))
      }
      aria-label={commentLabel(count, on)}
      data-comment-on={JSON.stringify(anchor)}
      data-comment-ids={comments.map((c) => c.id).join(" ") || undefined}
      onClick={() =>
        ctx.onComment?.(
          anchor,
          comments.map((c) => c.id),
        )
      }
    />
  );
}

// A comment on one of these settings of the rule, or on one nested in them.
function onRuleKeys(rule: FeatureRule, keys: string[]) {
  return (a: ReviewAnchor) =>
    a.type === "rule" &&
    a.ruleId === rule.id &&
    !!a.field &&
    keys.some((k) => pathWithin(`/${a.field}`, `/${k}`));
}

const SERVE_KEYS = [
  "value",
  "values",
  "variations",
  "controlValue",
  "variationValue",
];

// A spot on a line of the raw diff: the comments it shows, or a way to start
// one there while pointing at the line. Its tag lets the page place comments
// on the line, as the cards' rows do.
export function DiffLineSpot({
  ctx,
  spot,
  spots,
  anchor,
  on,
}: {
  ctx: CardContext;
  // The line's own spot, if it's one comments show on.
  spot: LineSpot | null;
  // Every spot in its section: a comment shows on just one of them.
  spots: LineSpot[];
  // What a comment started on the line is about.
  anchor: ReviewAnchor;
  on: string;
}) {
  const { pending, active, hoveredId } = useContext(ReviewSectionState);
  const shows = (at: ReviewAnchor | null | undefined) =>
    !!spot && !!at && homeSpot(spots, at) === spot;
  const comments = ctx.view.comments.filter((c) => shows(c.anchor));
  const count = saidIn(ctx.view.comments, comments);
  const tag = spot?.target ?? undefined;
  // Lit where the comment shows, not on every line that shares its anchor.
  const isOn = shows(pending) || shows(active);
  if (!ctx.onComment && !comments.length) {
    return tag ? (
      <span className={styles.lineSpot} data-review-target={tag} />
    ) : null;
  }
  return (
    <span className={styles.lineSpot} data-review-target={tag}>
      <CommentBubble
        count={count}
        shown={comments.length > 0}
        filled={isOn || comments.some((c) => c.id === hoveredId)}
        aria-label={commentLabel(count, on)}
        data-comment-on={spot ? JSON.stringify(spot.anchor) : undefined}
        data-comment-ids={comments.map((c) => c.id).join(" ") || undefined}
        data-line-comment={isOn ? "on" : ""}
        onClick={() =>
          ctx.onComment?.(
            anchor,
            comments.map((c) => c.id),
          )
        }
      />
    </span>
  );
}

export function CommentPlusIcon() {
  return (
    <span className={styles.commentPlus}>
      <PiChatCircle size={18} aria-hidden />
      <PiPlusBold size={18} className={styles.bubPlus} aria-hidden />
    </span>
  );
}

// The comment icon, with a count at its corner when there is one.
export function CommentCount({
  count = 0,
  tinted = false,
  adds = false,
}: {
  count?: number;
  tinted?: boolean;
  // Starts a comment rather than showing any.
  adds?: boolean;
}) {
  const Icon = tinted ? PiChatCircleDuotone : PiChatCircle;
  return (
    <span className={styles.bubIcon}>
      <Icon aria-hidden />
      {adds && <PiPlusBold className={styles.bubPlus} aria-hidden />}
      {count > 0 && <span className={styles.bubCount}>{count}</span>}
    </span>
  );
}

export const CommentBubble = forwardRef<
  HTMLButtonElement,
  Omit<ComponentPropsWithoutRef<"button">, "className"> & {
    count?: number;
    filled?: boolean;
    // Always shown, not only while pointing at its row.
    shown?: boolean;
  }
>(function CommentBubble(
  { count = 0, filled = false, shown = false, ...rest },
  ref,
) {
  const threaded = shown || count > 0;
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={clsx(
        styles.bub,
        threaded && styles.bubShown,
        filled && styles.bubOn,
      )}
    >
      <CommentCount
        count={count}
        tinted={threaded || filled}
        adds={!threaded && !filled}
      />
    </button>
  );
});

type ChangeTone = "new" | "changed" | "removed";

// Where a change sits among them, and whether a reviewer asked to change it.
export function SectionMeta({ id }: { id: string }) {
  const s = useContext(ReviewSectionState);
  const i = s.index(id);
  return (
    <>
      {s.flagged(id) && (
        <span className={styles.stamp}>
          {revisionStatusIcon("changes-requested")}
          Changes requested
        </span>
      )}
      {i >= 0 && (
        <span className={styles.changeOf}>
          <Text size="md" color="text-low">
            Change {i + 1} of {s.total}
          </Text>
        </span>
      )}
    </>
  );
}

export function ChangeSection({
  id,
  label,
  anchor,
  titled = true,
  children,
}: {
  id: string;
  label: string;
  // What a comment on the change as a whole is about.
  anchor?: ReviewAnchor;
  // Off when its body names it, with its SectionMeta.
  titled?: boolean;
  children: ReactNode;
}) {
  // Whatever was opened inside a page folds back up once it's out of view.
  // Only a page that was clicked in starts over, so a long review stays cheap.
  const ref = useRef<HTMLElement>(null);
  const touched = useRef(false);
  const [round, setRound] = useState(0);
  // Where its bottom was, when it left above the viewport.
  const leftAbove = useRef<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting || !touched.current) return;
      touched.current = false;
      const bottom = el.getBoundingClientRect().bottom;
      leftAbove.current = bottom <= 0 ? bottom : null;
      setRound((n) => n + 1);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // Folding up above the viewport would pull what's being read upward:
  // scroll back by what it gave up, unless the browser already has.
  useLayoutEffect(() => {
    const el = ref.current;
    const was = leftAbove.current;
    if (!el || was === null) return;
    leftAbove.current = null;
    const shift = el.getBoundingClientRect().bottom - was;
    if (shift) window.scrollBy(0, shift);
  }, [round]);
  return (
    <section
      ref={ref}
      className={styles.section}
      data-review-section={id}
      data-review-label={label}
      data-review-anchor={anchor ? JSON.stringify(anchor) : undefined}
    >
      {titled && (
        <div className={styles.sech}>
          <Heading as="h3" size="md" mb="0">
            {label}
          </Heading>
          <SectionMeta id={id} />
        </div>
      )}
      <div
        key={round}
        className={styles.sectionBody}
        onClickCapture={() => {
          touched.current = true;
        }}
      >
        {children}
      </div>
      <DockSlot />
    </section>
  );
}

// The room below a page where its review actions sit.
export function DockSlot() {
  return <div className={styles.dockSlot} data-review-dock-slot="" />;
}

export function Card({
  tone,
  head,
  children,
  foot,
  rule,
}: {
  tone?: "new" | "removed" | "unchanged";
  head: ReactNode;
  children?: ReactNode;
  foot?: ReactNode;
  rule?: string;
}) {
  return (
    <div
      className={clsx(
        styles.card,
        tone === "new" && styles.cardNew,
        tone === "removed" && styles.cardRemoved,
        tone === "unchanged" && styles.cardUnchanged,
      )}
      data-review-rule={rule}
    >
      <div className={styles.ch}>{head}</div>
      {children && <div className={styles.cb}>{children}</div>}
      {foot && <div className={styles.cf}>{foot}</div>}
    </div>
  );
}

const TAG_COLOR = { changed: "amber", new: "green", removed: "red" } as const;

export function Tag({
  tone,
  children,
}: {
  tone?: "changed" | "new" | "removed";
  children: ReactNode;
}) {
  return (
    <Badge
      label={<>{children}</>}
      color={tone ? TAG_COLOR[tone] : "gray"}
      radius="full"
    />
  );
}

function Num({ n, tone }: { n: number | null; tone?: "new" | "removed" }) {
  if (n === null) return null;
  return (
    <span
      className={clsx(
        styles.num,
        tone === "new" && styles.numNew,
        tone === "removed" && styles.numRemoved,
      )}
    >
      {n}
    </span>
  );
}

// A served value, cut short when long, with a way to read it whole.
function Val({ v }: { v: string }) {
  const [open, setOpen] = useState(false);
  if (v.length <= 48) {
    return <span className={styles.val}>{v === "" ? "(empty)" : v}</span>;
  }
  if (open) {
    return (
      <span className={styles.valOpen}>
        <pre className={styles.pre}>{looksLikeJson(v) ? prettyJson(v) : v}</pre>
        <Link size="sm" onClick={() => setOpen(false)}>
          Show less
        </Link>
      </span>
    );
  }
  return (
    <span className={styles.inline}>
      <span className={styles.val}>{v.slice(0, 46)}…</span>
      <Link size="sm" onClick={() => setOpen(true)}>
        Show all
      </Link>
    </span>
  );
}

// A field's name, as wide at every size: cut off with an ellipsis, in full
// in a tooltip once it is.
function Label({ text, mono }: { text: string; mono?: boolean }) {
  return (
    <span className={styles.k}>
      <TruncatedText
        text={text}
        maxLines={2}
        className={mono ? styles.mono : undefined}
      />
    </span>
  );
}

function Row({
  label,
  mono,
  children,
  aside,
  target,
  muted,
  wide,
}: {
  label: ReactNode;
  mono?: boolean;
  children: ReactNode;
  aside?: ReactNode;
  target?: string;
  muted?: boolean;
  // No label column: the value takes the row.
  wide?: boolean;
}) {
  return (
    <div
      className={clsx(
        styles.fld,
        muted && styles.fldMuted,
        label === "" && styles.fldUnlabeled,
        wide && styles.fldWide,
      )}
      data-review-target={target}
    >
      {typeof label === "string" ? (
        <Label text={label} mono={mono} />
      ) : (
        <span className={styles.k}>{label}</span>
      )}
      <span className={styles.v}>{children}</span>
      {aside && <span className={styles.aside}>{aside}</span>}
    </div>
  );
}

export function BeforeAfter({
  label,
  mono,
  before,
  after,
  view,
  aside,
  target,
}: {
  label?: string;
  mono?: boolean;
  before: ReactNode;
  after: ReactNode;
  view: ReviewRequestView;
  aside?: ReactNode;
  target?: string;
}) {
  const sides = sideLabels(view);
  return (
    <div
      className={clsx(styles.baWrap, label && styles.baRow)}
      data-review-target={target}
    >
      {label && <Label text={label} mono={mono} />}
      {/* Marked as a diff is, so it doesn't rest on red and green alone. Values
          in it are tinted where they differ. */}
      <ValueDiffProvider>
        <div className={styles.ba}>
          <div className={clsx(styles.box, styles.boxBefore)}>
            <span className={clsx(styles.mark, styles.markRemoved)} aria-hidden>
              −
            </span>
            <div className={styles.markBody}>
              <span className="sr-only">{sides.before}: </span>
              {before}
            </div>
          </div>
          <div className={clsx(styles.box, styles.boxAfter)}>
            <span className={clsx(styles.mark, styles.markAdded)} aria-hidden>
              +
            </span>
            <div className={styles.markBody}>
              <span className="sr-only">{sides.after}: </span>
              {after}
            </div>
          </div>
        </div>
      </ValueDiffProvider>
      {aside && <span className={styles.aside}>{aside}</span>}
    </div>
  );
}

function Words({ before, after }: { before: string; after: string }) {
  return (
    <>
      {wordDiff(before, after).map((p, i) =>
        p.kind === "same" ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === "del" ? (
          <del key={i} className={styles.del}>
            {p.text}
          </del>
        ) : (
          <ins key={i} className={styles.ins}>
            {p.text}
          </ins>
        ),
      )}
    </>
  );
}

function pct(n: number | undefined): string {
  return `${Math.round((n ?? 1) * 1000) / 10}%`;
}

const RULE_KIND: Record<FeatureRule["type"], string> = {
  force: "Force",
  rollout: "Rollout",
  experiment: "Experiment",
  "experiment-ref": "Experiment",
  "contextual-bandit-ref": "Bandit",
  "safe-rollout": "Safe rollout",
};

type Experiments = Map<string, ExperimentInterfaceStringDates>;

function experimentOf(
  rule: FeatureRule,
  experiments: Experiments,
): ExperimentInterfaceStringDates | null {
  return "experimentId" in rule && typeof rule.experimentId === "string"
    ? (experiments.get(rule.experimentId) ?? null)
    : null;
}

// What a reviewer calls the rule: what it links to, its description, or
// what it does, when that fits in a title.
function ruleName(rule: FeatureRule, experiments: Experiments): string | null {
  const exp = experimentOf(rule, experiments);
  if (exp) return exp.name;
  if (rule.description.trim()) return rule.description.trim();
  if (rule.type === "rollout") return `${pct(rule.coverage)} of users`;
  const value = rule.type === "force" ? shortValue(rule.value) : null;
  if (value) return `Serve ${value}`;
  return null;
}

function ruleTitle(rule: FeatureRule, experiments: Experiments): string {
  const name = ruleName(rule, experiments);
  if (name) return `${RULE_KIND[rule.type]} · ${name}`;
  return `${RULE_KIND[rule.type]} rule ${hasTargeting(rule) ? "with targeting" : "for everyone"}`;
}

// Named resources keep their capital mid-sentence.
const inSentence = (label: string) =>
  ["Bandit", "Projects"].includes(label) ? label : label.toLowerCase();

// A change's title for a rule with no name: what happened to what kind of rule.
function untitledChange(row: RuleRow<FeatureRule>): string {
  const rule = row.after ?? row.before;
  if (!rule) return "";
  const kind = RULE_KIND[rule.type];
  if (row.status === "new") return `New ${inSentence(kind)} rule`;
  if (row.status === "removed") return `Removed ${inSentence(kind)} rule`;
  const { before, after } = row;
  if (!before || !after) return `${kind} rule`;
  const keys = changedKeys(before, after);
  const changed = [
    ...(sameScope(before, after) ? [] : ["environments"]),
    ...RULE_FIELDS.filter((f) => f.keys.some((k) => keys.includes(k))).map(
      (f) => (f.label === "Serve" ? "value" : inSentence(f.label)),
    ),
  ];
  return changed.length
    ? `${kind} rule, ${joinNames(changed)} changed`
    : `${kind} rule`;
}

function hasTargeting(rule: FeatureRule): boolean {
  return (
    (!!rule.condition && rule.condition !== "{}") ||
    !!rule.savedGroups?.length ||
    !!rule.prerequisites?.length
  );
}

// A rule that serves a linked experiment's variations, which sets the rest.
const servesExperiment = (rule: FeatureRule) =>
  rule.type === "experiment-ref" || rule.type === "contextual-bandit-ref";

function Targeting({ rule }: { rule: FeatureRule }) {
  if (!hasTargeting(rule)) {
    return <Text color="text-low">Everyone</Text>;
  }
  return (
    <ConditionDisplay
      condition={rule.condition}
      savedGroups={rule.savedGroups}
      prerequisites={rule.prerequisites}
    />
  );
}

function Serve({
  rule,
  experiments,
}: {
  rule: FeatureRule;
  experiments: Experiments;
}) {
  switch (rule.type) {
    case "force":
    case "rollout":
      return <Val v={rule.value} />;
    case "safe-rollout":
      return (
        <span className={styles.inline}>
          <Val v={rule.controlValue} />
          <PiArrowRight aria-hidden />
          <Val v={rule.variationValue} />
        </span>
      );
    case "experiment":
    case "experiment-ref":
    case "contextual-bandit-ref":
      return (
        <span className={styles.variations}>
          {(servedVariations(rule, experiments) ?? []).map((v) => (
            <ServedVariation key={v.i} v={v} />
          ))}
        </span>
      );
  }
}

type Served = {
  i: number;
  // Matches a variation across versions of the rule.
  id: string;
  name: string;
  value: string;
  // An inline experiment's own split; a linked one keeps it itself.
  weight?: number;
};

// A rule's variations, each with its place in the rule. None for a rule that
// serves one value.
function servedVariations(
  rule: FeatureRule,
  experiments: Experiments,
): Served[] | null {
  if (rule.type === "experiment") {
    return rule.values.map((v, i) => ({
      i,
      id: String(i),
      name: v.name || `Variation ${i}`,
      value: v.value,
      weight: v.weight,
    }));
  }
  if (rule.type !== "experiment-ref" && rule.type !== "contextual-bandit-ref") {
    return null;
  }
  const exp = experimentOf(rule, experiments);
  return rule.variations.map((v, i) => {
    const at = exp?.variations.findIndex((x) => x.id === v.variationId) ?? -1;
    return {
      i,
      id: v.variationId,
      name: at >= 0 && exp ? exp.variations[at].name : `Variation ${i}`,
      value: v.value,
    };
  });
}

function ServedVariation({ v }: { v: Served }) {
  return (
    <span className={styles.inline}>
      {v.name}
      {v.weight !== undefined && ` (${pct(v.weight)})`} <Val v={v.value} />
    </span>
  );
}

// Where a rule keeps what it serves.
function serveKey(rule: FeatureRule): string {
  switch (rule.type) {
    case "experiment":
      return "values";
    case "experiment-ref":
    case "contextual-bandit-ref":
      return "variations";
    case "safe-rollout":
      return "controlValue";
    case "force":
    case "rollout":
      return "value";
  }
}

function Schedule({ rule }: { rule: FeatureRule }) {
  const steps = (rule.scheduleRules ?? []).filter((s) => s.timestamp);
  if (!steps.length) return <Text color="text-low">None</Text>;
  return (
    <>
      {steps
        .map(
          (s) =>
            `${s.enabled ? "Starts" : "Stops"} ${new Date(
              s.timestamp ?? "",
            ).toLocaleString()}`,
        )
        .join(" · ")}
    </>
  );
}

function RuleProjects({ rule }: { rule: FeatureRule }) {
  const { getProjectById } = useDefinitions();
  if (rule.allProjects !== false) return <>All projects</>;
  const ids = rule.projects ?? [];
  if (!ids.length) return <Text color="text-low">None</Text>;
  return (
    <span className={styles.chips}>
      {ids.map((id) => (
        <Tag key={id}>{getProjectById(id)?.name ?? id}</Tag>
      ))}
    </span>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return <span className={styles.mono}>{children}</span>;
}

type RuleField = {
  label: string;
  keys: string[];
  render: (rule: FeatureRule, experiments: Experiments) => ReactNode;
  // Shown on a new or removed rule, where set. Otherwise only when changed.
  always?: (rule: FeatureRule) => boolean;
};
const RULE_FIELDS: RuleField[] = [
  {
    label: "Projects",
    keys: ["allProjects", "projects"],
    render: (r) => <RuleProjects rule={r} />,
    always: (r) => r.allProjects === false,
  },
  {
    label: "Title",
    keys: ["description"],
    render: (r) => r.description || <Text color="text-low">None</Text>,
    always: (r) => !!r.description.trim(),
  },
  {
    label: "Enabled",
    keys: ["enabled"],
    render: (r) => (r.enabled === false ? "Off" : "On"),
  },
  {
    label: "Targeting",
    keys: ["condition", "savedGroups", "prerequisites"],
    render: (r) => <Targeting rule={r} />,
    // A linked experiment's own targeting isn't the rule's.
    always: (r) => !servesExperiment(r) || hasTargeting(r),
  },
  {
    label: "Traffic",
    keys: ["coverage", "hashAttribute", "fallbackAttribute"],
    render: (r) =>
      "hashAttribute" in r ? (
        <>
          {pct("coverage" in r ? r.coverage : undefined)} of matching users ·
          split by <Mono>{r.hashAttribute}</Mono>
          {"fallbackAttribute" in r && r.fallbackAttribute && (
            <>
              , or <Mono>{r.fallbackAttribute}</Mono> without it
            </>
          )}
        </>
      ) : (
        <Text color="text-low">All matching users</Text>
      ),
    always: (r) => r.type === "rollout" || r.type === "experiment",
  },
  {
    label: "Serve",
    keys: SERVE_KEYS,
    render: (r, e) => <Serve rule={r} experiments={e} />,
    always: () => true,
  },
  {
    label: "Value mode",
    keys: ["sparse"],
    render: (r) =>
      "sparse" in r && r.sparse
        ? "Sparse, merged onto the default value"
        : "Full",
  },
  {
    label: "Tracking key",
    keys: ["trackingKey"],
    render: (r) => ("trackingKey" in r ? <Mono>{r.trackingKey}</Mono> : "None"),
    always: (r) => r.type === "experiment" || r.type === "safe-rollout",
  },
  {
    label: "Schedule",
    keys: ["scheduleRules"],
    render: (r) => <Schedule rule={r} />,
    always: (r) => !!r.scheduleRules?.some((s) => s.timestamp),
  },
];

// How a comment on one of a rule's settings names that setting.
export function ruleFieldLabel(field: string): string {
  const [key, ...rest] = pathSegments(`/${field}`);
  const label =
    key === "environments"
      ? "Environments"
      : (RULE_FIELDS.find((f) => f.keys.includes(key))?.label ??
        startCase(key));
  // A nested setting: its own name after the setting's.
  const own = rest.filter((s) => !/^\d+$/.test(s)).pop();
  if (own) return `${label} · ${startCase(own)}`;
  return /^\d+$/.test(rest[0] ?? "")
    ? `${label} · Variation ${rest[0]}`
    : label;
}

const SCOPE_KEYS = ["id", "environments", "allEnvironments"];

// A JSON value reformatted is the same value.
function comparable(v: unknown): unknown {
  if (typeof v === "string" && looksLikeJson(v)) {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return Array.isArray(v) ? v.map(comparable) : v;
}

// What a rule without the key does.
const UNSET_MEANS: Record<string, unknown> = {
  allProjects: true,
  sparse: false,
  enabled: true,
  projects: [],
  savedGroups: [],
  prerequisites: [],
  scheduleRules: [],
  description: "",
};

function changedKeys(a: FeatureRule, b: FeatureRule): string[] {
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const at = (r: Record<string, unknown>, k: string) =>
    comparable(r[k] ?? UNSET_MEANS[k]);
  return [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter(
    (k) => !SCOPE_KEYS.includes(k) && !isEqual(at(ra, k), at(rb, k)),
  );
}

function sameScope(a: FeatureRule, b: FeatureRule): boolean {
  return (
    !!a.allEnvironments === !!b.allEnvironments &&
    isEqual(a.environments ?? [], b.environments ?? [])
  );
}

function EnvChips({
  envIds,
  before,
  after,
}: {
  envIds: string[];
  before: FeatureRule | null;
  after: FeatureRule | null;
}) {
  return (
    <span className={styles.env}>
      {envIds.map((env) => {
        const was = !!before && inEnv(before, env);
        const is = !!after && inEnv(after, env);
        return (
          <span
            key={env}
            className={clsx(
              is && (before && !was ? styles.envAdded : styles.envOn),
              was && !is && styles.envRemoved,
            )}
          >
            {env}
          </span>
        );
      })}
    </span>
  );
}

type RuleCtx = CardContext & {
  // As drafted, for showing a value as the rule card does.
  feature: FeatureInterface;
  experiments: Experiments;
  envIds: string[];
  holdoutOffset: number;
  // Draft experiments that publishing this starts.
  startsOnPublish: Set<string>;
};

function ruleAnchor(
  rule: FeatureRule,
  envIds: string[],
): Extract<ReviewAnchor, { type: "rule" }> {
  const env = envIds.find((e) => inEnv(rule, e)) ?? envIds[0] ?? "";
  return { type: "rule", env, ruleId: rule.id };
}

// Where a setting of a rule takes its own comments, apart from the rule's.
function ruleSpot(
  ctx: RuleCtx,
  rule: FeatureRule,
  ruleNo: number | string,
  field: string,
  on: string,
  also?: (a: ReviewAnchor) => boolean,
) {
  return {
    target: `rule-field:${field}`,
    aside: (
      <Bubble
        ctx={ctx}
        anchor={{ ...ruleAnchor(rule, ctx.envIds), field }}
        on={`${on} of rule ${ruleNo}`}
        also={also}
      />
    ),
  };
}

function RuleCard({ row, ctx }: { row: RuleRow<FeatureRule>; ctx: RuleCtx }) {
  const rule = row.after ?? row.before;
  if (!rule) return null;
  const off = ctx.holdoutOffset;
  const no = (n: number | null) => (n === null ? null : n + off);
  const ruleNo = no(row.afterNo ?? row.beforeNo) ?? "";
  const at = (field: string, label: string, keys = [field]) =>
    ruleSpot(
      ctx,
      rule,
      ruleNo,
      field,
      label.toLowerCase(),
      onRuleKeys(rule, keys),
    );
  // The rule's own button holds comments on settings the card doesn't show.
  const head = (shown: string[], tone?: "new" | "removed") => (
    <>
      <Num
        n={tone === "removed" ? no(row.beforeNo) : no(row.afterNo)}
        tone={tone}
      />
      <b className={clsx(tone === "removed" && styles.struck)}>
        {ruleTitle(rule, ctx.experiments)}
      </b>
      {rule.enabled === false && tone !== "removed" && <Tag>Off</Tag>}
      {tone === "new" ? (
        <Tag tone="new">New</Tag>
      ) : tone === "removed" ? (
        <Tag tone="removed">Removed</Tag>
      ) : (
        <Tag tone="changed">Changed</Tag>
      )}
      <span className={styles.headAside}>
        <Bubble
          ctx={ctx}
          anchor={ruleAnchor(rule, ctx.envIds)}
          on={`rule ${ruleNo}`}
          also={(a) =>
            a.type === "rule" &&
            a.ruleId === rule.id &&
            !!a.field &&
            !onRuleKeys(rule, shown)(a)
          }
        />
      </span>
    </>
  );

  const starting =
    row.after?.type === "experiment-ref" &&
    ctx.startsOnPublish.has(row.after.experimentId)
      ? ctx.experiments.get(row.after.experimentId)
      : undefined;
  const starts = starting ? (
    <Row label="On publish">
      {getFutureScheduledStartDate(starting)
        ? "Schedules the experiment's start"
        : "Starts the experiment"}
    </Row>
  ) : null;

  if (row.status === "new" || row.status === "removed") {
    const removed = row.status === "removed";
    const listed = RULE_FIELDS.filter((f) => f.always?.(rule));
    return (
      <Card
        tone={removed ? "removed" : "new"}
        head={head(
          ["environments", ...listed.flatMap((f) => f.keys)],
          removed ? "removed" : "new",
        )}
        rule={rule.id}
        foot={
          removed ? (
            <>
              <PiArrowRight aria-hidden />
              <span>
                Users it matched now reach the rules below it, or the default
                value
              </span>
            </>
          ) : undefined
        }
      >
        <Row
          label="Environments"
          muted={removed}
          {...at("environments", "Environments")}
        >
          <EnvChips
            envIds={ctx.envIds}
            before={removed ? rule : null}
            after={removed ? null : rule}
          />
        </Row>
        {listed.map((f) =>
          f.label === "Serve" ? (
            <ServeRows
              key={f.label}
              rule={rule}
              ctx={ctx}
              ruleNo={ruleNo}
              removed={removed}
            />
          ) : (
            <Row
              key={f.label}
              label={f.label}
              muted={removed}
              {...at(f.keys[0], f.label, f.keys)}
            >
              <span className={clsx(removed && styles.struck)}>
                {f.render(rule, ctx.experiments)}
              </span>
            </Row>
          ),
        )}
        {starts}
      </Card>
    );
  }

  const before = row.before;
  const after = row.after;
  if (!before || !after) return null;
  const keys = changedKeys(before, after);
  const fields = RULE_FIELDS.filter((f) =>
    f.keys.some((k) => keys.includes(k)),
  );
  const known = new Set(RULE_FIELDS.flatMap((f) => f.keys));
  const other = keys.filter((k) => !known.has(k));
  const scopeChanged = !sameScope(before, after);
  const serveSame = !fields.some((f) => f.label === "Serve");
  return (
    <Card
      head={head([
        "environments",
        ...fields.flatMap((f) => f.keys),
        ...other,
        ...(serveSame ? SERVE_KEYS : []),
      ])}
      rule={rule.id}
    >
      <Row label="Environments" {...at("environments", "Environments")}>
        <EnvChips
          envIds={ctx.envIds}
          before={scopeChanged ? before : after}
          after={after}
        />
      </Row>
      {fields.map((f) =>
        f.label === "Serve" && after.type !== "safe-rollout" ? (
          <ServeRows
            key={f.label}
            rule={after}
            before={before}
            ctx={ctx}
            ruleNo={ruleNo}
          />
        ) : (
          <BeforeAfter
            key={f.label}
            label={f.label}
            view={ctx.view}
            {...at(f.keys[0], f.label, f.keys)}
            before={f.render(before, ctx.experiments)}
            after={f.render(after, ctx.experiments)}
          />
        ),
      )}
      {other.map((k) => (
        <BeforeAfter
          key={k}
          label={startCase(k)}
          view={ctx.view}
          {...at(k, startCase(k))}
          before={
            <Mono>
              {JSON.stringify((before as Record<string, unknown>)[k]) ?? "None"}
            </Mono>
          }
          after={
            <Mono>
              {JSON.stringify((after as Record<string, unknown>)[k]) ?? "None"}
            </Mono>
          }
        />
      ))}
      {serveSame && (
        <ServeRows
          rule={after}
          ctx={ctx}
          ruleNo={ruleNo}
          note={
            <Text size="sm" color="text-low">
              unchanged
            </Text>
          }
        />
      )}
      {starts}
    </Card>
  );
}

function ServeRows({
  rule,
  before,
  ctx,
  ruleNo,
  removed,
  note,
}: {
  rule: FeatureRule;
  before?: FeatureRule;
  ctx: RuleCtx;
  ruleNo: number | string;
  removed?: boolean;
  note?: ReactNode;
}) {
  const key = serveKey(rule);
  const served = servedVariations(rule, ctx.experiments);
  const prevServed = before ? servedVariations(before, ctx.experiments) : null;
  // Which variations it serves, and how it splits them.
  const split = (list: Served[] | null) =>
    list?.map((v) => [v.id, v.name, v.weight]);
  const splitChanged =
    !!before && !!served && !isEqual(split(served), split(prevServed));
  const single = singleValue(rule);
  const items: ServeItem[] = served
    ? served.map((v) => ({
        field: `${key}/${v.i}`,
        valueField: `${key}/${v.i}/value`,
        no: v.i,
        name: v.name,
        value: v.value,
        prev: prevServed?.find((p) => p.id === v.id)?.value,
      }))
    : single !== null
      ? [
          {
            field: key,
            valueField: key,
            name: null,
            value: single,
            prev: before ? (singleValue(before) ?? undefined) : undefined,
          },
        ]
      : [];
  const shown = before
    ? items.filter((it) => it.prev === undefined || it.prev !== it.value)
    : items;
  const ownRows = onRuleKeys(rule, served ? shown.map((it) => it.field) : []);
  const bubble = (
    field: string,
    on: string,
    also?: (a: ReviewAnchor) => boolean,
  ) => ruleSpot(ctx, rule, ruleNo, field, on, also);
  // Comments on what's served as a whole: on the Serve row, or on a rule's
  // one value.
  const whole = (a: ReviewAnchor) =>
    onRuleKeys(rule, SERVE_KEYS)(a) && (!served || !ownRows(a));
  const bothSides = before && splitChanged && (
    <BeforeAfter
      label="Serve"
      view={ctx.view}
      {...bubble(key, "serve", whole)}
      before={<Serve rule={before} experiments={ctx.experiments} />}
      after={<Serve rule={rule} experiments={ctx.experiments} />}
    />
  );
  if (!shown.length) {
    if (bothSides) return bothSides;
    return (
      <Row label="Serve" muted={removed} {...bubble(key, "serve", whole)}>
        <span className={clsx(styles.inline, removed && styles.struck)}>
          <Serve rule={rule} experiments={ctx.experiments} />
          {note}
        </span>
      </Row>
    );
  }
  return (
    <div className={styles.serveRows} data-review-target={`rule-field:${key}`}>
      {bothSides ||
        (served && (
          <Row label="Serve" muted={removed} {...bubble(key, "serve", whole)}>
            {null}
          </Row>
        ))}
      {shown.map((it, n) => (
        <ServeItemRows
          key={it.field}
          item={it}
          rule={rule}
          before={before}
          ctx={ctx}
          removed={removed}
          note={n === shown.length - 1 ? note : null}
          bubble={(field, on, within) =>
            bubble(
              field,
              on,
              within
                ? onRuleKeys(rule, within)
                : !served && field === it.field
                  ? whole
                  : undefined,
            )
          }
        />
      ))}
    </div>
  );
}

type ServeItem = {
  // Where comments on it go, and on the settings in its value.
  field: string;
  valueField: string;
  // A variation's place and name; none for a rule's one value.
  no?: number;
  name: string | null;
  value: string;
  // Its value in the earlier version; undefined where it's new.
  prev?: string;
};

// A rule's one value, where it has one.
function singleValue(rule: FeatureRule): string | null {
  return rule.type === "force" || rule.type === "rollout" ? rule.value : null;
}

const KEYS_SHOWN = 8;

function ConfigFieldValue({
  configKey,
  feature,
  field,
  value,
}: {
  configKey: string;
  feature: FeatureInterface;
  field: string;
  value: unknown;
}) {
  const { resolve } = useConfigResolver(configKey, feature.project || "");
  const base = useMemo(
    () => resolve?.(feature.defaultValue)[field],
    [resolve, feature.defaultValue, field],
  );
  return <FieldOnBase base={base} value={value} />;
}

// A flag's values as the SDK receives them, references resolved: a rule's
// value merged onto its config, or onto the default when it's sparse. Null
// while what they reference loads.
function useServe(
  feature: FeatureInterface,
  values: string[] | null,
): {
  serve: ((value: string, sparse: boolean) => string) | null;
  error: Error | undefined;
} {
  const baseConfig = getFeatureBaseConfigKey(feature);
  const keys = useMemo(
    () => resolvableKeys([feature.defaultValue, ...(values ?? [])], baseConfig),
    [feature.defaultValue, values, baseConfig],
  );
  const needed = !!values && !!(keys.constants || keys.configs);
  const { data, error } = useApi<{ constants: ResolvableInput[] }>(
    `/constants-resolvables?project=${feature.project || ""}&constants=${
      keys.constants
    }&configs=${keys.configs}`,
    { shouldRun: () => needed },
  );
  const serve = useMemo(() => {
    if (!values || (needed && !data)) return null;
    const inputs = data?.constants;
    let map: ConstantValueMap | undefined;
    const resolver = sdkValueResolver({
      valueType: feature.valueType,
      baseConfig: feature.baseConfig,
      defaultValue: feature.defaultValue,
      resolveRefs: inputs
        ? (v) =>
            resolveConstantRefs(
              v,
              (map ??= buildConstantValueMap(inputs, "")),
              undefined,
              undefined,
              feature.project || "",
            )
        : undefined,
    });
    return (value, sparse) =>
      sdkValueText(
        feature.valueType,
        resolver.serve(value, sparse || resolver.configBacked),
      );
  }, [values, needed, data, feature]);
  return { serve, error };
}

const FULL_WIDTH_VALUE = { ...LISTED_VALUE_STYLE, width: "100%" };

function PlainJson({ value }: { value: unknown }) {
  return (
    <ValueDisplay
      value={typeof value === "string" ? value : JSON.stringify(value, null, 2)}
      type="json"
      fullStyle={FULL_WIDTH_VALUE}
      showCopyButton={false}
    />
  );
}

function FieldOnBase({ base, value }: { base?: unknown; value: unknown }) {
  const onBase = isRecord(base) && isRecord(value);
  return (
    <ValueDisplay
      value={JSON.stringify(value, null, 2)}
      type="json"
      sparse={onBase}
      defaultValue={onBase ? JSON.stringify(base) : undefined}
      fullStyle={FULL_WIDTH_VALUE}
      showCopyButton={false}
    />
  );
}

function ServeItemRows({
  item,
  rule,
  before,
  ctx,
  removed,
  note,
  bubble,
}: {
  item: ServeItem;
  rule: FeatureRule;
  // The earlier version: only the settings that changed since are shown.
  before?: FeatureRule;
  ctx: RuleCtx;
  removed?: boolean;
  note?: ReactNode;
  // `within`: also the comments on anything inside these keys.
  bubble: (
    field: string,
    on: string,
    within?: string[],
  ) => { target: string; aside: ReactNode };
}) {
  const { configs } = useDefinitions();
  const [showAll, setShowAll] = useState(false);
  const [showValue, setShowValue] = useState(false);
  const { feature } = ctx;
  const changes = !!before;
  const sparse = "sparse" in rule && !!rule.sparse;
  // Whether the earlier version's value was merged onto the default.
  const prevSparse = !!before && "sparse" in before && !!before.sparse;
  const defaults = useMemo(
    () => (sparse ? parsePlainJSONObject(feature.defaultValue) : null),
    [sparse, feature.defaultValue],
  );
  const baseConfigKey = getFeatureBaseConfigKey(feature);
  const keys = valueKeys(item.value, baseConfigKey);
  const prevKeys =
    item.prev !== undefined ? valueKeys(item.prev, baseConfigKey) : null;
  const rows: KeyChange[] = keys
    ? keyChanges(prevKeys ?? { configKey: null, keys: [] }, keys)
    : [];
  const configKey = keys?.configKey ?? null;
  const prevConfigKey = prevKeys?.configKey ?? null;
  const configChanged = !!keys && !!prevKeys && prevConfigKey !== configKey;
  // What each version serves: for the full value, and for settings that only
  // moved between the rule and what it's merged onto.
  const addsOrDrops = rows.some((k) => k.status !== "changed");
  const servedValues = useMemo(
    () =>
      item.prev !== undefined && (showValue || addsOrDrops)
        ? [item.prev, item.value]
        : showValue
          ? [item.value]
          : null,
    [showValue, addsOrDrops, item.prev, item.value],
  );
  const { serve, error: serveError } = useServe(feature, servedValues);
  const served = useMemo(
    () =>
      serve && item.prev !== undefined
        ? {
            before: parsePlainJSONObject(serve(item.prev, prevSparse)),
            after: parsePlainJSONObject(serve(item.value, sparse)),
          }
        : null,
    [serve, item.prev, item.value, prevSparse, sparse],
  );
  // A setting the rule stops or starts setting that's served either way:
  // what the other version serves for it.
  const elsewhere = (k: KeyChange): { value: unknown } | null => {
    if (k.status === "changed") return null;
    const other = k.status === "removed" ? served?.after : served?.before;
    return other && k.label in other ? { value: other[k.label] } : null;
  };
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  // What it sets on top of a config, or of the default: all of it, with the
  // full value a click away.
  const overrides = !!keys && (configKey !== null || sparse);
  const listed =
    changes || showAll || overrides ? rows : rows.slice(0, KEYS_SHOWN);
  const titled = overrides && listed.length > 0;
  const noun = overrides ? "override" : "setting";
  const name = item.name ?? "value";
  const struck = clsx(styles.inline, removed && styles.struck);
  const json = (v: unknown) => (
    <ValueDisplay
      value={JSON.stringify(v, null, 2)}
      type="json"
      fullStyle={FULL_WIDTH_VALUE}
      showCopyButton={false}
      focusChanges
    />
  );
  const configLink = (key: string) => (
    <Link href={`/configs/${key}`} target="_blank" rel="noreferrer">
      {configs.find((c) => c.key === key)?.name ?? key}
    </Link>
  );
  const parentKey = configs.find((c) => c.key === configKey)?.parent ?? null;
  // The value as a whole, unless it's the settings below: what they're set on.
  const whole = configKey ? (
    <>
      {configLink(configKey)}
      <Text size="sm" color="text-low">
        {configKey === baseConfigKey ? "Flag's base config" : "Config"}
        {parentKey && <>, child of {configLink(parentKey)}</>}
      </Text>
      <ConfigEnvironmentsBadge
        configKey={configKey}
        project={feature.project || ""}
      />
      <ConfigOverridesBadge fields={keys?.keys.map((k) => k.label) ?? []} />
    </>
  ) : overrides ? (
    <>
      Flag&apos;s default value
      {!!keys?.keys.length && (
        <Badge
          size="xs"
          color="gray"
          label={`+${keys.keys.length} ${keys.keys.length === 1 ? "override" : "overrides"}`}
        />
      )}
    </>
  ) : keys ? null : item.prev !== undefined ? (
    <>
      <Val v={item.prev} />
      <PiArrowRight aria-hidden />
      <Val v={item.value} />
    </>
  ) : (
    <Val v={item.value} />
  );
  return (
    <>
      <Row
        label={
          item.no !== undefined && item.name !== null ? (
            <VariationLabel
              number={item.no}
              name={item.name}
              size="sm"
              weight="regular"
            />
          ) : (
            "Serve"
          )
        }
        muted={removed}
        {...bubble(item.field, name.toLowerCase())}
      >
        <span className={struck}>
          {configChanged && (
            <>
              {prevConfigKey ? configLink(prevConfigKey) : "No config"}
              <PiArrowRight aria-hidden />
              {!configKey && "No config"}
            </>
          )}
          {whole}
          {changes && item.prev === undefined && <Tag tone="new">New</Tag>}
          {!listed.length && !keys && note}
        </span>
      </Row>
      {titled && (
        <Row label="" muted={removed}>
          <div className={styles.overridesTitle}>
            Overrides (top level fields):
          </div>
        </Row>
      )}
      {listed.map((k) => {
        const moved = changes ? elsewhere(k) : null;
        const was = k.status === "removed" ? k.before : moved?.value;
        const now = k.status === "removed" ? moved?.value : k.after;
        return (
          <Row
            key={k.path}
            label=""
            muted={removed}
            {...bubble(`${item.valueField}${k.path}`, `${k.label} of ${name}`)}
          >
            <div
              className={clsx(
                styles.valueKey,
                styles.fieldPair,
                removed && styles.struck,
              )}
            >
              <span className={styles.inline}>
                <span className={styles.fieldName}>{k.label}</span>
                {moved ? (
                  <>
                    <Tag>
                      {k.status === "new"
                        ? `Added to ${sparse || configKey ? "patch" : "value"}`
                        : `Dropped from ${prevSparse || configKey ? "patch" : "value"}`}
                    </Tag>
                    <span className={styles.tagNote}>
                      {same(was, now)
                        ? `${k.status === "new" ? "already" : "still"} in the resolved value`
                        : "resolved value changes"}
                    </span>
                  </>
                ) : (
                  changes &&
                  k.status !== "changed" && (
                    <Tag tone={k.status}>
                      {k.status === "new" ? "New" : "Removed"}
                    </Tag>
                  )
                )}
              </span>
              {moved ? (
                same(was, now) ? (
                  json(now)
                ) : (
                  <BeforeAfter
                    view={ctx.view}
                    before={json(was)}
                    after={json(now)}
                  />
                )
              ) : k.status === "changed" ? (
                <BeforeAfter
                  view={ctx.view}
                  before={json(k.before)}
                  after={json(k.after)}
                />
              ) : (
                <div className={clsx(k.status === "removed" && styles.struck)}>
                  {k.status !== "removed" && configKey ? (
                    <ConfigFieldValue
                      configKey={configKey}
                      feature={feature}
                      field={k.label}
                      value={k.after}
                    />
                  ) : k.status === "removed" ? (
                    <FieldOnBase value={k.before} />
                  ) : (
                    <FieldOnBase base={defaults?.[k.label]} value={k.after} />
                  )}
                </div>
              )}
            </div>
          </Row>
        );
      })}
      {overrides && (
        <Row
          label=""
          // As wide as the fields above it, which leave room for comments.
          aside={<span className={styles.asideSpace} />}
        >
          <div className={styles.valueKey}>
            <div className={clsx(styles.gap, styles.gapInField)}>
              <span>Resolved value</span>
              <Link size="sm" onClick={() => setShowValue(!showValue)}>
                {showValue ? "Hide" : "Show"}
              </Link>
            </div>
          </div>
        </Row>
      )}
      {showValue && (
        <Row
          label=""
          {...bubble(item.valueField, `the value of ${name}`, [
            item.valueField,
          ])}
        >
          {!serve ? (
            serveError ? (
              <HelperText status="error">{serveError.message}</HelperText>
            ) : (
              <LoadingSpinner />
            )
          ) : item.prev !== undefined ? (
            <div className={styles.valueKey}>
              <BeforeAfter
                view={ctx.view}
                before={<PlainJson value={serve(item.prev, prevSparse)} />}
                after={<PlainJson value={serve(item.value, sparse)} />}
              />
            </div>
          ) : (
            <PlainJson value={serve(item.value, sparse)} />
          )}
        </Row>
      )}
      {rows.length > listed.length ||
      (showAll && !changes && rows.length > KEYS_SHOWN) ? (
        <div className={styles.gap}>
          <span>
            {rows.length - KEYS_SHOWN} more {noun}
            {rows.length - KEYS_SHOWN === 1 ? "" : "s"}
          </span>
          <Link size="sm" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Hide" : "Show"}
          </Link>
        </div>
      ) : null}
      {keys && note && <Row label="">{note}</Row>}
    </>
  );
}

function RuleSummary({
  rule,
  experiments,
}: {
  rule: FeatureRule;
  experiments: Experiments;
}) {
  return (
    <div className={styles.stackDetail}>
      <span className={styles.stackKey}>If</span>
      {hasTargeting(rule) ? (
        <Targeting rule={rule} />
      ) : (
        <span className={styles.stackKey}>Everyone</span>
      )}
      <span className={styles.stackKey}>Serves</span>
      <Serve rule={rule} experiments={experiments} />
    </div>
  );
}

function UnchangedRule({
  row,
  ctx,
}: {
  row: RuleRow<FeatureRule>;
  ctx: RuleCtx;
}) {
  const [open, setOpen] = useState(false);
  const rule = row.after ?? row.before;
  if (!rule) return null;
  const Caret = open ? PiCaretDown : PiCaretRight;
  return (
    <Card
      tone="unchanged"
      head={
        <button
          type="button"
          className={styles.unchangedToggle}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Num
            n={row.afterNo === null ? null : row.afterNo + ctx.holdoutOffset}
          />
          <span>{ruleTitle(rule, ctx.experiments)}</span>
          <span className={styles.headAside}>
            {row.status === "moved" ? "Moved" : "Unchanged"}
            <Caret aria-hidden />
          </span>
        </button>
      }
    >
      {open && (
        <div className={styles.unchangedBody}>
          <RuleSummary rule={rule} experiments={ctx.experiments} />
        </div>
      )}
    </Card>
  );
}

const SHOW_STEP = 5;

function GapLine({
  total,
  shown,
  where,
  noun = "unchanged rule",
  step = SHOW_STEP,
  plain = false,
  onShow,
  onHide,
}: {
  total: number;
  shown: number;
  where: "above" | "below" | "between";
  noun?: string;
  step?: number;
  // A line of text, not a divider, where rules already sit in rows.
  plain?: boolean;
  onShow: (shown: number) => void;
  // Folds them all back up, when some are showing.
  onHide?: () => void;
}) {
  const left = total - shown;
  if (left <= 0 && !onHide) return null;
  return (
    <div className={clsx(styles.gap, plain && styles.gapPlain)}>
      <span>
        {shown && left > 0
          ? `${left} more`
          : `${total} ${noun}${total === 1 ? "" : "s"}`}
        {where === "between" ? "" : ` ${where}`}
      </span>
      {left > 0 && (
        <Link size="sm" onClick={() => onShow(Math.min(total, shown + step))}>
          {left > step ? `Show ${step}` : "Show"}
        </Link>
      )}
      {left > step && (
        <>
          <span>·</span>
          <Link size="sm" onClick={() => onShow(total)}>
            Show all
          </Link>
        </>
      )}
      {onHide && shown > 0 && (
        <>
          {left > 0 && <span>·</span>}
          <Link size="sm" onClick={onHide}>
            Hide
          </Link>
        </>
      )}
    </div>
  );
}

function Gap({
  rows,
  where,
  ctx,
}: {
  rows: RuleRow<FeatureRule>[];
  where: "above" | "below" | "between";
  ctx: RuleCtx;
}) {
  const [shown, setShown] = useState(0);
  if (!rows.length) return null;
  // Above a change, the nearest rules are the last ones.
  const visible =
    where === "above" ? rows.slice(rows.length - shown) : rows.slice(0, shown);
  const line = (
    <GapLine
      total={rows.length}
      shown={shown}
      where={where}
      onShow={setShown}
      onHide={shown ? () => setShown(0) : undefined}
    />
  );
  const cards = visible.map((r) => (
    <UnchangedRule key={r.id} row={r} ctx={ctx} />
  ));
  return where === "above" ? (
    <>
      {line}
      {cards}
    </>
  ) : (
    <>
      {cards}
      {line}
    </>
  );
}

type EnvRow = { env: string; before: boolean; after: boolean; rules: number };

// A comment on the environments as a whole sits on the first one switched.
function envAnchor(rows: EnvRow[]): ReviewAnchor | undefined {
  const first = rows.find((r) => r.before !== r.after);
  return first
    ? { type: "field", field: envToggleField(first.env) }
    : undefined;
}

function envSummary(rows: EnvRow[]): string {
  const on = rows.filter((r) => !r.before && r.after).length;
  const off = rows.filter((r) => r.before && !r.after).length;
  const envs = (n: number) => `${n} environment${n === 1 ? "" : "s"}`;
  return [on && `Turns on in ${envs(on)}`, off && `off in ${envs(off)}`]
    .filter(Boolean)
    .join(", ")
    .replace(/^off/, "Turns off");
}

function EnvironmentsCard({ rows, ctx }: { rows: EnvRow[]; ctx: CardContext }) {
  return (
    <Card
      head={
        <>
          <b>{envSummary(rows)}</b>
          <Tag tone="changed">Changed</Tag>
        </>
      }
    >
      {rows.map((r) => {
        const switched = r.before !== r.after;
        const field = envToggleField(r.env);
        return (
          <div
            key={r.env}
            className={clsx(styles.envRow, !switched && styles.fldMuted)}
            data-review-target={switched ? `field:${field}` : undefined}
          >
            <span className={styles.k}>
              <TruncatedText
                text={r.env}
                weight={switched ? "semibold" : "regular"}
                color={switched ? "text-high" : undefined}
              />
            </span>
            <span className={styles.inline}>
              {switched ? (
                <>
                  <Tag tone={r.before ? "new" : undefined}>
                    {r.before ? "On" : "Off"}
                  </Tag>
                  <PiArrowRight aria-hidden />
                  <Tag tone={r.after ? "new" : undefined}>
                    {r.after ? "On" : "Off"}
                  </Tag>
                </>
              ) : (
                <span>{r.after ? "On" : "Off"}</span>
              )}
            </span>
            <span className={clsx(switched && styles.mutedText)}>
              {!switched
                ? "Unchanged"
                : r.after
                  ? r.rules
                    ? `Starts serving its ${r.rules} rule${r.rules === 1 ? "" : "s"}`
                    : "Starts serving the default value"
                  : "Stops serving this flag"}
            </span>
            {switched && (
              <span className={styles.aside}>
                <Bubble
                  ctx={ctx}
                  anchor={{ type: "field", field }}
                  on={`${r.env} switched ${r.after ? "on" : "off"}`}
                />
              </span>
            )}
          </div>
        );
      })}
    </Card>
  );
}

function OrderCard({
  order,
  rows,
  ctx,
}: {
  order: NonNullable<ReturnType<typeof orderChange<FeatureRule>>>;
  // Every rule, for the ones around the move.
  rows: RuleRow<FeatureRule>[];
  ctx: RuleCtx;
}) {
  const [comparing, setComparing] = useState(false);
  // Rules around the move, the same number on each side.
  const [above, setAbove] = useState(0);
  const [below, setBelow] = useState(0);
  const hide =
    above || below
      ? () => {
          setAbove(0);
          setBelow(0);
        }
      : undefined;
  const off = ctx.holdoutOffset;
  const title = (rule: FeatureRule) => ruleTitle(rule, ctx.experiments);
  const moved = new Set(
    order.after.filter((a) => a.from !== null).map((a) => a.row.id),
  );
  // Each side's whole stack, split around the stretch that moved.
  const stacks = (["before", "after"] as const).map((side) => {
    const no = (r: RuleRow<FeatureRule>) =>
      (side === "before" ? r.beforeNo : r.afterNo) ?? 0;
    const all = rows.filter((r) => r[side]).sort((a, b) => no(a) - no(b));
    const ids = new Set(order[side].map((e) => e.row.id));
    const at = all.flatMap((r, i) => (ids.has(r.id) ? [i] : []));
    const first = at[0] ?? 0;
    const last = (at[at.length - 1] ?? -1) + 1;
    return {
      side,
      no,
      above: all.slice(0, first),
      moved: all.slice(first, last),
      below: all.slice(last),
    };
  });
  const aboveTotal = Math.max(...stacks.map((st) => st.above.length));
  const belowTotal = Math.max(...stacks.map((st) => st.below.length));
  return (
    <Card
      head={
        <>
          <PiArrowsDownUp aria-hidden />
          <b>Rule order</b>
          <Tag>Moved</Tag>
        </>
      }
      foot={
        <Link
          size="sm"
          aria-expanded={comparing}
          onClick={() => setComparing(!comparing)}
        >
          {comparing ? "Hide before and after" : "Compare before and after"}
        </Link>
      }
    >
      {/* The new order, each move marked where it came from. */}
      {order.after.map((a) => {
        const rule = a.row.after;
        if (!rule) return null;
        const at = (a.row.afterNo ?? 0) + off;
        return (
          <div
            key={a.row.id}
            className={clsx(
              styles.orderRow,
              a.from === null && styles.fldMuted,
            )}
          >
            <Num n={at} />
            <TruncatedText
              text={title(rule)}
              weight={a.from === null ? "regular" : "semibold"}
              color={a.from === null ? undefined : "text-high"}
            />
            {a.from !== null && (
              <Tag tone="changed">
                {at < a.from + off ? "↑" : "↓"} from {a.from + off}
              </Tag>
            )}
          </div>
        );
      })}
      {/* The same stretch of rules as live has it, then as the draft will,
          with what each targets and serves. */}
      {comparing && (
        <>
          {aboveTotal > 0 && (
            <div className={styles.orderStack}>
              <GapLine
                total={aboveTotal}
                shown={above}
                where="above"
                noun="rule"
                step={2}
                plain
                onShow={setAbove}
                onHide={hide}
              />
            </div>
          )}
          {stacks.map((st) => (
            <div key={st.side} className={styles.orderStack}>
              <div
                className={clsx(
                  styles.stackLabel,
                  st.side === "before" ? styles.markRemoved : styles.markAdded,
                )}
              >
                {st.side === "before" ? "Before" : "After"}
              </div>
              {[
                ...st.above.slice(Math.max(0, st.above.length - above)),
                ...st.moved,
                ...st.below.slice(0, below),
              ].map((row) => {
                const rule = row[st.side];
                if (!rule) return null;
                const isMoved = moved.has(row.id);
                return (
                  <div
                    key={row.id}
                    className={clsx(
                      styles.stackRule,
                      isMoved &&
                        (st.side === "before"
                          ? styles.stackBefore
                          : styles.stackAfter),
                    )}
                  >
                    <Num n={st.no(row) + off} />
                    <div className={styles.stackBody}>
                      <TruncatedText
                        text={title(rule)}
                        weight={isMoved ? "semibold" : "regular"}
                        color="text-high"
                      />
                      <RuleSummary rule={rule} experiments={ctx.experiments} />
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {belowTotal > 0 && (
            <div className={styles.orderStack}>
              <GapLine
                total={belowTotal}
                shown={below}
                where="below"
                noun="rule"
                step={2}
                plain
                onShow={setBelow}
                onHide={hide}
              />
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export function CardTitle({
  title,
  tone,
}: {
  title: string;
  tone?: "new" | "removed";
}) {
  return (
    <>
      <b>{title}</b>
      {tone === "new" ? (
        <Tag tone="new">Added</Tag>
      ) : tone === "removed" ? (
        <Tag tone="removed">Removed</Tag>
      ) : (
        <Tag tone="changed">Changed</Tag>
      )}
    </>
  );
}

function FieldCard({
  field,
  title,
  on,
  before,
  after,
  ctx,
  tone,
}: {
  field: string;
  title: string;
  on: string;
  before: ReactNode;
  after: ReactNode;
  ctx: CardContext;
  tone?: "new" | "removed";
}) {
  return (
    <Card tone={tone} head={<CardTitle title={title} tone={tone} />}>
      <BeforeAfter
        view={ctx.view}
        before={before}
        after={after}
        aside={<Bubble ctx={ctx} anchor={{ type: "field", field }} on={on} />}
        target={`field:${field}`}
      />
    </Card>
  );
}

function DefaultValue({ value }: { value: unknown }) {
  const s =
    typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
  return looksLikeJson(s) ? (
    <pre className={styles.pre}>{prettyJson(s)}</pre>
  ) : (
    <Val v={s} />
  );
}

const looksLikeJson = (s: string) => /^\s*[[{]/.test(s);

function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

const GENERAL_LABEL: Record<string, string> = {
  targetingProjects: "Projects",
  valueType: "Value type",
  jsonSchema: "Schema",
};

function GeneralValue({
  field,
  before,
  after,
}: {
  field: string;
  before: unknown;
  after: unknown;
}) {
  // Words are marked within text; a single word or a timestamp reads as
  // old → new.
  if (
    typeof before === "string" &&
    typeof after === "string" &&
    /\s/.test(`${before}${after}`) &&
    field !== "owner" &&
    !isReferenceField(field)
  ) {
    return <Words before={before} after={after} />;
  }
  const list = (v: unknown) =>
    Array.isArray(v) && v.every((x) => typeof x !== "object")
      ? v.map(String)
      : null;
  const a = list(before);
  const b = list(after);
  if (a && b) {
    const d = listDiff(a, b);
    return (
      <span className={styles.chips}>
        {d.kept.map((v) => (
          <Tag key={`k:${v}`}>
            <ReferenceName field={field} id={v} />
          </Tag>
        ))}
        {d.added.map((v) => (
          <Tag key={`a:${v}`} tone="new">
            + <ReferenceName field={field} id={v} />
          </Tag>
        ))}
        {d.removed.map((v) => (
          <Tag key={`r:${v}`} tone="removed">
            <s>
              <ReferenceName field={field} id={v} />
            </s>
          </Tag>
        ))}
      </span>
    );
  }
  return (
    <span className={styles.inline}>
      <span className={styles.was}>
        <ReadableValue field={field} value={before} />
      </span>
      <PiArrowRight aria-hidden />
      <ReadableValue field={field} value={after} />
    </span>
  );
}

function isStructured(v: unknown): boolean {
  return (
    isRecord(v) ||
    (Array.isArray(v) && v.some((x) => typeof x === "object" && x !== null))
  );
}

function isStructuredRow(r: GeneralRow): boolean {
  return isStructured(r.before) || isStructured(r.after);
}

// Text that holds JSON, as a schema's own definition is stored.
function isJsonText(v: unknown): v is string {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

function FieldBubble({ row, ctx }: { row: GeneralRow; ctx: CardContext }) {
  return (
    <Bubble
      ctx={ctx}
      anchor={{ type: "field", field: row.field }}
      on={row.field === "metadata" ? "the details" : row.label.toLowerCase()}
    />
  );
}

const SCHEMA_TYPE_LABEL = { simple: "Simple", schema: "JSON Schema" };

// What a value schema enforces: nothing while it's off; otherwise the
// definition its type uses. The other definition and the date are left over.
function schemaInForce(
  v: unknown,
): { type: "simple" | "schema"; definition: unknown } | null {
  if (!isRecord(v) || !v.enabled) return null;
  if (v.schemaType === "simple")
    return { type: "simple", definition: v.simple };
  const text = typeof v.schema === "string" ? v.schema : "";
  try {
    return { type: "schema", definition: JSON.parse(text) };
  } catch {
    return { type: "schema", definition: text };
  }
}

function SchemaCard({ row, ctx }: { row: GeneralRow; ctx: CardContext }) {
  const was = schemaInForce(row.before);
  const now = schemaInForce(row.after);
  const target = `field:${row.field}`;
  const aside = <FieldBubble row={row} ctx={ctx} />;
  const only = now ?? was;
  const typeChanged = !!was && !!now && was.type !== now.type;
  const definitionChanged =
    !!was && !!now && !isEqual(was.definition, now.definition);
  const tone = presenceTone(was, now);
  return (
    <Card tone={tone} head={<CardTitle title="Schema" tone={tone} />}>
      {only === null ? (
        <Row label="Schema" target={target} aside={aside}>
          <Text color="text-low">
            Off before and after; only settings it doesn&apos;t use changed
          </Text>
        </Row>
      ) : !was || !now ? (
        <>
          <Row label="Type" target={target} aside={aside}>
            <span className={clsx(!now && styles.struck)}>
              {SCHEMA_TYPE_LABEL[only.type]}
            </span>
          </Row>
          <Row label="Definition" target={target}>
            <div className={clsx(!now && styles.struck)}>
              <PlainJson value={only.definition} />
            </div>
          </Row>
        </>
      ) : !typeChanged && !definitionChanged ? (
        <Row label="Schema" target={target} aside={aside}>
          <Text color="text-low">
            What it enforces is unchanged; only settings it doesn&apos;t use
            changed
          </Text>
        </Row>
      ) : (
        <>
          {typeChanged && (
            <Row label="Type" target={target} aside={aside}>
              <GeneralValue
                field="schemaType"
                before={SCHEMA_TYPE_LABEL[was.type]}
                after={SCHEMA_TYPE_LABEL[now.type]}
              />
            </Row>
          )}
          {definitionChanged && (
            <BeforeAfter
              label="Definition"
              target={target}
              aside={!typeChanged && aside}
              view={ctx.view}
              before={<PlainJson value={was.definition} />}
              after={<PlainJson value={now.definition} />}
            />
          )}
        </>
      )}
    </Card>
  );
}

function StructuredFieldCard({
  row,
  ctx,
}: {
  row: GeneralRow;
  ctx: CardContext;
}) {
  const before = isRecord(row.before) ? row.before : {};
  const after = isRecord(row.after) ? row.after : {};
  const parts =
    isRecord(row.before) || isRecord(row.after)
      ? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
          (k) => !isEqual(before[k], after[k]),
        )
      : null;
  const json = (v: unknown) =>
    isBlank(v) ? <EmptyValue /> : <PlainJson value={v} />;
  const tone = presenceTone(row.before, row.after);
  return (
    <Card tone={tone} head={<CardTitle title={row.label} tone={tone} />}>
      {parts === null ? (
        <BeforeAfter
          label={row.label}
          target={`field:${row.field}`}
          aside={<FieldBubble row={row} ctx={ctx} />}
          view={ctx.view}
          before={json(row.before)}
          after={json(row.after)}
        />
      ) : (
        parts.map((k, i) => {
          const aside = i === 0 && <FieldBubble row={row} ctx={ctx} />;
          const was = before[k];
          const now = after[k];
          return isStructured(was) ||
            isStructured(now) ||
            isJsonText(was) ||
            isJsonText(now) ? (
            <BeforeAfter
              key={k}
              label={startCase(k)}
              target={`field:${row.field}`}
              aside={aside}
              view={ctx.view}
              before={json(was)}
              after={json(now)}
            />
          ) : (
            <Row
              key={k}
              label={startCase(k)}
              target={`field:${row.field}`}
              aside={aside}
            >
              <GeneralValue field={k} before={was} after={now} />
            </Row>
          );
        })
      )}
    </Card>
  );
}

type GeneralRow = {
  key: string;
  field: string;
  label: string;
  before: unknown;
  after: unknown;
};

function GeneralCard({ rows, ctx }: { rows: GeneralRow[]; ctx: CardContext }) {
  return (
    <Card
      head={
        <>
          <b>General</b>
          <Tag tone="changed">
            {rows.length} field{rows.length === 1 ? "" : "s"}
          </Tag>
        </>
      }
    >
      {rows.map((r, i) => (
        <Row
          key={r.key}
          label={r.label}
          target={`field:${r.field}`}
          aside={
            rows.findIndex((x) => x.field === r.field) === i && (
              <FieldBubble row={r} ctx={ctx} />
            )
          }
        >
          <GeneralValue field={r.key} before={r.before} after={r.after} />
        </Row>
      ))}
    </Card>
  );
}

function generalRows(
  fields: ReviewRequestView["changes"]["fields"],
): GeneralRow[] {
  return fields.flatMap((f) => {
    if (f.field !== "metadata") {
      return [
        {
          key: f.field,
          field: f.field,
          label: startCase(f.field),
          before: f.before,
          after: f.after,
        },
      ];
    }
    const pick = (side: unknown, row: string) => {
      const m = isRecord(side) ? side : {};
      if (row.startsWith(CUSTOM_FIELD_ROW)) {
        const custom = isRecord(m.customFields) ? m.customFields : {};
        return custom[row.slice(CUSTOM_FIELD_ROW.length)];
      }
      return m[row];
    };
    return metadataRows(f.before, f.after).map((row) => ({
      key: row,
      field: "metadata",
      label: row.startsWith(CUSTOM_FIELD_ROW)
        ? startCase(row.slice(CUSTOM_FIELD_ROW.length))
        : (GENERAL_LABEL[row] ?? startCase(row)),
      before: pick(f.before, row),
      after: pick(f.after, row),
    }));
  });
}

// As ConditionDisplay takes them; an entry without a Feature Flag id is left out.
function prerequisiteList(v: unknown): FeaturePrerequisite[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((p) =>
    isRecord(p) && typeof p.id === "string"
      ? [
          {
            id: p.id,
            condition: typeof p.condition === "string" ? p.condition : "",
          },
        ]
      : [],
  );
}

function PrerequisitesCard({
  before,
  after,
  ctx,
}: {
  before: unknown;
  after: unknown;
  ctx: CardContext;
}) {
  const was = prerequisiteList(before);
  const now = prerequisiteList(after);
  const ids = (l: FeaturePrerequisite[]) => new Set(l.map((p) => p.id));
  const removed = was.filter((p) => !ids(now).has(p.id));
  const added = now.filter((p) => !ids(was).has(p.id));
  const changed = now.flatMap((p) => {
    const prev = was.find((q) => q.id === p.id);
    return prev && prev.condition !== p.condition ? [{ prev, next: p }] : [];
  });
  // Each its own row, with its own comments.
  const spot = (id: string) => {
    const field = prerequisiteField(id);
    return {
      target: `field:${field}`,
      aside: (
        <Bubble
          ctx={ctx}
          anchor={{ type: "field", field }}
          on={`the ${id} prerequisite`}
        />
      ),
    };
  };
  // Each marked as a diff's line is; the card's tag says what they share.
  const single = (p: FeaturePrerequisite, added: boolean) => (
    <Row key={`${added}:${p.id}`} label="" wide {...spot(p.id)}>
      <span className={styles.markedLine}>
        <span
          className={clsx(
            styles.mark,
            added ? styles.markAdded : styles.markRemoved,
          )}
          aria-label={added ? "Added" : "Removed"}
        >
          {added ? "+" : "−"}
        </span>
        <ConditionDisplay prerequisites={[p]} />
      </span>
    </Row>
  );
  const card = (title: string, rows: ReactNode[], tone?: "new" | "removed") =>
    rows.length > 0 && (
      <Card tone={tone} head={<b>{title}</b>}>
        {rows}
      </Card>
    );
  return (
    <>
      {card(
        "Removed",
        removed.map((p) => single(p, false)),
        "removed",
      )}
      {card(
        "Added",
        added.map((p) => single(p, true)),
        "new",
      )}
      {card(
        "Changed",
        changed.map(({ prev, next }) => (
          <BeforeAfter
            key={next.id}
            {...spot(next.id)}
            view={ctx.view}
            before={<ConditionDisplay prerequisites={[prev]} />}
            after={<ConditionDisplay prerequisites={[next]} />}
          />
        )),
      )}
    </>
  );
}

function shortValue(v: unknown): string | null {
  const text = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return text.length <= 24 && !text.includes("\n") ? text || "(empty)" : null;
}

function valueSummary(before: unknown, after: unknown): string {
  const a = shortValue(before);
  const b = shortValue(after);
  return a !== null && b !== null ? `${a} → ${b}` : "New value";
}

function holdoutId(v: unknown): unknown {
  return isRecord(v) ? v.id : null;
}

function countSummary(before: number, after: number, noun: string): string {
  const n = (k: number) => `${k} ${noun}${k === 1 ? "" : "s"}`;
  if (!before) return `Adds ${n(after)}`;
  if (!after) return `Removes ${n(before)}`;
  return `${n(before)} → ${after}`;
}

const OWN_CARDS = new Set([
  "defaultValue",
  "environmentsEnabled",
  "prerequisites",
  "holdout",
]);

function useFeatureSides(view: ReviewRequestView) {
  const { featureId, data, error, draft } = useReviewFeature(view);
  const allEnvironments = useEnvironments();
  const closed = isClosed(view);
  const baseVersion = view.versions.base;
  const pastRevisions = useFeatureRevisions(featureId, [baseVersion]);
  const base =
    baseVersion === null
      ? null
      : (data?.revisions.find((r) => r.version === baseVersion) ??
        pastRevisions.get(baseVersion) ??
        null);
  const loading =
    !data ||
    (baseVersion !== null && !base && pastRevisions.isLoading(baseVersion));
  return useMemo(() => {
    if (!data && error) return { error: error.message } as const;
    if (!data || loading) return { loading: true } as const;
    const { feature } = data;
    if (!feature || !draft)
      return { error: "This revision is no longer available." } as const;
    const experiments = new Map((data.experiments ?? []).map((e) => [e.id, e]));
    const envIds = filterEnvironmentsByFeature(allEnvironments, feature).map(
      (e) => e.id,
    );
    return {
      feature,
      sides: featureReviewSides({
        closed,
        feature,
        draft,
        base,
        live: closed
          ? null
          : (data.revisions.find((r) => r.version === feature.version) ??
            (baseVersion === feature.version ? base : null)),
        environmentIds: envIds,
      }),
      envIds,
      experiments,
      holdoutOffset: isHoldoutEnabledAnyEnv(data.holdout, envIds) ? 1 : 0,
      startsOnPublish: new Set(
        closed
          ? []
          : (draft.experimentActions ?? [])
              .filter(
                (a) => experiments.get(a.experimentId)?.status === "draft",
              )
              .map((a) => a.experimentId),
      ),
    } as const;
  }, [data, error, loading, draft, base, baseVersion, closed, allEnvironments]);
}

export function keyStatus(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  key: string,
): ChangeTone | null {
  if (!(key in before)) return "new";
  if (!(key in after)) return "removed";
  return isEqual(before[key], after[key]) ? null : "changed";
}

// An object's keys: each one the draft adds, removes or edits on a line of
// its own; the rest folded until asked for.
export function KeyedChanges({
  before,
  after,
  field,
  render,
  noun = "key",
  ctx,
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  field: string;
  // `other`: its value on the other side, when it changed.
  render: (value: unknown, other?: unknown) => ReactNode;
  noun?: string;
  ctx: CardContext;
}) {
  const [showSame, setShowSame] = useState(false);
  const keys = [
    ...Object.keys(before),
    ...Object.keys(after).filter((k) => !(k in before)),
  ];
  const statusOf = (k: string) => keyStatus(before, after, k);
  const changed = keys.filter((k) => statusOf(k));
  const same = keys.filter((k) => !statusOf(k));
  const row = (k: string) => {
    const status = statusOf(k);
    const anchor: ReviewAnchor = { type: "path", path: keyPath(field, k) };
    const aside = status ? <Bubble ctx={ctx} anchor={anchor} on={k} /> : null;
    if (status === "changed") {
      return (
        <div key={k} data-review-target={`path:${anchor.path}`}>
          <BeforeAfter
            label={k}
            mono
            view={ctx.view}
            before={render(before[k], after[k])}
            after={render(after[k], before[k])}
            aside={aside}
          />
        </div>
      );
    }
    return (
      <Row
        key={k}
        label={k}
        mono
        target={status ? `path:${anchor.path}` : undefined}
        muted={!status}
        aside={
          status ? (
            <span className={styles.inline}>
              <Tag tone={status}>{status === "new" ? "New" : "Removed"}</Tag>
              {aside}
            </span>
          ) : undefined
        }
      >
        <span className={clsx(status === "removed" && styles.struck)}>
          {render(status === "removed" ? before[k] : after[k])}
        </span>
      </Row>
    );
  };
  return (
    <>
      {changed.map(row)}
      {same.length > 0 && (
        <>
          {showSame && same.map(row)}
          <div className={styles.gap}>
            <span>
              {same.length} unchanged {noun}
              {same.length === 1 ? "" : "s"}
            </span>
            <Link size="sm" onClick={() => setShowSame(!showSame)}>
              {showSame ? "Hide" : "Show"}
            </Link>
          </div>
        </>
      )}
    </>
  );
}

// A rule whose only difference is a key spelled out at its default hasn't
// changed.
function reviewRows({
  before,
  after,
}: {
  before: FeatureReviewSide;
  after: FeatureReviewSide;
}): RuleRow<FeatureRule>[] {
  return alignRules(before.rules, after.rules).map((row) =>
    row.status === "changed" &&
    row.before &&
    row.after &&
    !changedKeys(row.before, row.after).length &&
    sameScope(row.before, row.after)
      ? { ...row, status: "same" as const }
      : row,
  );
}

function holdoutTitle(after: unknown): string {
  return isRecord(after) && after.id ? "Joins a holdout" : "Leaves its holdout";
}

const rampSummary = (d: FeatureRevisionDiff) =>
  d.badges?.map((b) => b.label).join(", ") || d.title;

// A Feature Flag draft, one change at a time: environments, the default
// value, prerequisites, holdout and details, then the rules top to bottom and
// their order.
export function FeatureChangeSections({ ctx }: { ctx: CardContext }) {
  const { view } = ctx;
  const loaded = useFeatureSides(view);
  const ramps = useReviewRampDiffs(view);
  if ("loading" in loaded) return <LoadingSpinner />;
  if ("error" in loaded) {
    return (
      <Text size="sm" color="text-low">
        {loaded.error}
      </Text>
    );
  }
  const { sides, envIds, experiments, holdoutOffset } = loaded;
  const feature = { ...loaded.feature, defaultValue: sides.after.defaultValue };
  const rows = reviewRows(sides);
  const plan = planRules(rows);
  const order = orderChange(rows);
  const rctx: RuleCtx = {
    ...ctx,
    feature,
    experiments,
    envIds,
    holdoutOffset,
    startsOnPublish: loaded.startsOnPublish,
  };

  const envRows = envIds.map((env) => ({
    env,
    before: sides.before.enabled(env),
    after: sides.after.enabled(env),
    rules: sides.after.rules.filter((r) => r.enabled !== false && inEnv(r, env))
      .length,
  }));
  const field = (name: string) =>
    view.changes.fields.find((f) => f.field === name);
  const defaultValue = field("defaultValue");
  const holdout = field("holdout");
  const prerequisites = field("prerequisites");
  const general = generalRows(
    view.changes.fields.filter((f) => !OWN_CARDS.has(f.field)),
  );
  const sections: ReactNode[] = [];

  if (envRows.some((r) => r.before !== r.after)) {
    sections.push(
      <ChangeSection
        key="envs"
        id="envs"
        label="Environments"
        anchor={envAnchor(envRows)}
      >
        <EnvironmentsCard rows={envRows} ctx={ctx} />
      </ChangeSection>,
    );
  }
  if (defaultValue) {
    sections.push(
      <ChangeSection
        key="default"
        id="field:defaultValue"
        label="Default Value"
        anchor={{ type: "field", field: "defaultValue" }}
      >
        <FieldCard
          field="defaultValue"
          title={valueSummary(defaultValue.before, defaultValue.after)}
          on="Default value"
          before={<DefaultValue value={defaultValue.before} />}
          after={<DefaultValue value={defaultValue.after} />}
          ctx={ctx}
        />
      </ChangeSection>,
    );
  }
  if (prerequisites) {
    sections.push(
      <ChangeSection
        key="prereq"
        id="field:prerequisites"
        label="Prerequisites"
        anchor={{ type: "field", field: "prerequisites" }}
      >
        <PrerequisitesCard
          before={prerequisites.before}
          after={prerequisites.after}
          ctx={ctx}
        />
      </ChangeSection>,
    );
  }
  if (holdout) {
    sections.push(
      <ChangeSection
        key="holdout"
        id="field:holdout"
        label="Holdout"
        anchor={{ type: "field", field: "holdout" }}
      >
        <FieldCard
          field="holdout"
          title={holdoutTitle(holdout.after)}
          on="the holdout"
          tone={presenceTone(
            holdoutId(holdout.before),
            holdoutId(holdout.after),
          )}
          before={
            <HoldoutValue value={holdout.before} feature={loaded.feature} />
          }
          after={
            <HoldoutValue value={holdout.after} feature={loaded.feature} />
          }
          ctx={ctx}
        />
      </ChangeSection>,
    );
  }
  const plainGeneral = general.filter((r) => !isStructuredRow(r));
  if (general.length) {
    sections.push(
      <ChangeSection
        key="general"
        id="general"
        label="General"
        anchor={{ type: "field", field: general[0].field }}
      >
        {plainGeneral.length > 0 && (
          <GeneralCard rows={plainGeneral} ctx={ctx} />
        )}
        {general
          .filter(isStructuredRow)
          .map((r) =>
            r.key === "jsonSchema" ? (
              <SchemaCard key={r.key} row={r} ctx={ctx} />
            ) : (
              <StructuredFieldCard key={r.key} row={r} ctx={ctx} />
            ),
          )}
      </ChangeSection>,
    );
  }
  plan.rules.forEach((item, i) => {
    const rule = item.row.after ?? item.row.before;
    if (!rule) return;
    const n = (item.row.afterNo ?? item.row.beforeNo ?? 0) + holdoutOffset;
    const last = i === plan.rules.length - 1;
    sections.push(
      <ChangeSection
        key={`rule:${rule.id}`}
        id={`rule:${rule.id}`}
        label={`Rule ${n} · ${ruleName(rule, experiments) ?? untitledChange(item.row)}`}
        anchor={ruleAnchor(rule, envIds)}
      >
        <Gap
          rows={item.unchangedBefore}
          where={i === 0 ? "above" : "between"}
          ctx={rctx}
        />
        <RuleCard row={item.row} ctx={rctx} />
        {last && <Gap rows={plan.unchangedAfter} where="below" ctx={rctx} />}
      </ChangeSection>,
    );
  });
  if (order) {
    sections.push(
      <ChangeSection key="order" id="order" label="Rule Order">
        <OrderCard order={order} rows={rows} ctx={rctx} />
      </ChangeSection>,
    );
  }
  ramps.forEach((d) =>
    sections.push(
      <ChangeSection key={d.key} id={`ramp:${d.key}`} label={d.title}>
        <Card
          head={
            <>
              <b>{rampSummary(d)}</b>
              {d.titleSuffix}
            </>
          }
        >
          <Box px="3" py="2">
            {d.customRender}
          </Box>
        </Card>
      </ChangeSection>,
    ),
  );
  if (!sections.length) {
    return (
      <Text size="sm" color="text-low">
        No changes
      </Text>
    );
  }
  return <>{sections}</>;
}

// A summary row's name for a changed rule key, as the review's cards call it.
const SUMMARY_KEY_LABEL: Record<string, string> = {
  coverage: "Coverage",
  value: "Value",
  sparse: "Value mode",
  description: "Title",
  trackingKey: "Tracking key",
  hashAttribute: "Hash attribute",
  fallbackAttribute: "Fallback attribute",
  condition: "Targeting",
  savedGroups: "Saved groups",
  prerequisites: "Prerequisites",
  scheduleRules: "Schedule",
  allProjects: "Projects",
  projects: "Projects",
};

// A rule key's value as a summary row shows it, resolved as the review's cards
// show an unset one, or null when it isn't short.
function summaryValue(key: string, v: unknown): string | null {
  if (key === "condition" && (!v || v === "{}")) return "Everyone";
  if (
    v === undefined ||
    v === null ||
    v === "" ||
    (Array.isArray(v) && !v.length)
  )
    return "None";
  if (typeof v === "string")
    return v.length <= 24 && !v.includes("\n") ? `"${v}"` : null;
  return shortValue(v);
}

type SummaryGroup = { title: string; rows: string[] };

function ruleChangeGroup(
  row: RuleRow<FeatureRule>,
  n: number,
  experiments: Experiments,
): SummaryGroup {
  const rule = row.after ?? row.before;
  if (row.status === "new" && rule)
    return { title: `Added Rule ${n}`, rows: [ruleTitle(rule, experiments)] };
  if (row.status === "removed" && rule)
    return { title: `Removed Rule ${n}`, rows: [ruleTitle(rule, experiments)] };
  const { before, after } = row;
  if (!before || !after) return { title: `Rule ${n}`, rows: [] };
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const keys = changedKeys(before, after);
  const scoped = sameScope(before, after);
  if (scoped && keys.length === 1 && keys[0] === "enabled")
    return {
      title: `Rule ${n}: ${a.enabled === false ? "disabled" : "enabled"} rule`,
      rows: [],
    };
  const rows = new Set<string>();
  if (!scoped) rows.add("Environments changed");
  for (const key of keys) {
    if (key === "enabled") {
      rows.add(a.enabled === false ? "Disabled" : "Enabled");
      continue;
    }
    const label = SUMMARY_KEY_LABEL[key] ?? startCase(key);
    if (key === "coverage") {
      rows.add(
        `${label}: ${pct(b.coverage as number)} → ${pct(a.coverage as number)}`,
      );
      continue;
    }
    if (key === "sparse") {
      const mode = (r: Record<string, unknown>) =>
        r.sparse ? "Sparse" : "Full";
      rows.add(`${label}: ${mode(b)} → ${mode(a)}`);
      continue;
    }
    const from = summaryValue(key, b[key] ?? UNSET_MEANS[key]);
    const to = summaryValue(key, a[key] ?? UNSET_MEANS[key]);
    rows.add(
      from !== null && to !== null
        ? `${label}: ${from} → ${to}`
        : `${label} changed`,
    );
  }
  return { title: `Rule ${n}:`, rows: [...rows] };
}

const SUMMARY_MAX_HEIGHT = 200;
// Room kept for the line that counts what's cut.
const SUMMARY_MORE_LINE = 24;
const changesIn = (g: SummaryGroup) => Math.max(1, g.rows.length);

// The groups that fit the height, whole, then a count of the rest.
function SummaryGroups({ groups }: { groups: SummaryGroup[] }) {
  const sig = JSON.stringify(groups);
  const [fit, setFit] = useState<{ sig: string; shown: number } | null>(null);
  const shown = fit?.sig === sig ? fit.shown : groups.length;
  const measure = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const kids = [...el.children].filter((c): c is HTMLElement =>
        c.hasAttribute("data-summary-group"),
      );
      const total = kids.length;
      const last = kids[total - 1];
      if (!last || last.offsetTop + last.offsetHeight <= SUMMARY_MAX_HEIGHT) {
        setFit({ sig, shown: total });
        return;
      }
      const room = SUMMARY_MAX_HEIGHT - SUMMARY_MORE_LINE;
      const n = kids.filter((k) => k.offsetTop + k.offsetHeight <= room).length;
      setFit({ sig, shown: Math.max(1, n) });
    },
    [sig],
  );
  const hidden = groups.slice(shown).reduce((t, g) => t + changesIn(g), 0);
  return (
    <div ref={measure} className={styles.changeSummary}>
      {groups.slice(0, shown).map((g, i) => (
        <div key={i} data-summary-group>
          <Text as="div" weight="semibold">
            {g.title}
          </Text>
          {g.rows.length > 0 && (
            <div className={styles.summaryRows}>
              {g.rows.map((r, j) => (
                <Text as="div" key={j}>
                  {r}
                </Text>
              ))}
            </div>
          )}
        </div>
      ))}
      {hidden > 0 && (
        <Text as="div" color="text-low">
          + {hidden} other {hidden === 1 ? "change" : "changes"}
        </Text>
      )}
    </div>
  );
}

export function FeatureChangeSummary({ view }: { view: ReviewRequestView }) {
  const loaded = useFeatureSides(view);
  const ramps = useReviewRampDiffs(view);
  if ("loading" in loaded || "error" in loaded) return null;
  const { sides, envIds, experiments, holdoutOffset } = loaded;
  const rows = reviewRows(sides);
  const field = (name: string) =>
    view.changes.fields.find((f) => f.field === name);
  const defaultValue = field("defaultValue");
  const prerequisites = field("prerequisites");
  const holdout = field("holdout");
  const envs = envIds.filter(
    (env) => sides.before.enabled(env) !== sides.after.enabled(env),
  );
  const general = generalRows(
    view.changes.fields.filter((f) => !OWN_CARDS.has(f.field)),
  );
  const groups: SummaryGroup[] = [
    ...(envs.length
      ? [
          {
            title: "Environments:",
            rows: envs.map(
              (env) =>
                `${env} turned ${sides.after.enabled(env) ? "on" : "off"}`,
            ),
          },
        ]
      : []),
    ...(defaultValue
      ? [
          {
            title: "Default value:",
            rows: [valueSummary(defaultValue.before, defaultValue.after)],
          },
        ]
      : []),
    ...(prerequisites
      ? [
          {
            title: "Prerequisites:",
            rows: [
              countSummary(
                prerequisiteList(prerequisites.before).length,
                prerequisiteList(prerequisites.after).length,
                "prerequisite",
              ),
            ],
          },
        ]
      : []),
    ...(holdout
      ? [
          {
            title: holdoutTitle(holdout.after),
            rows: [],
          },
        ]
      : []),
    ...(general.length
      ? [{ title: "General:", rows: general.map((r) => `${r.label} changed`) }]
      : []),
    ...rows
      .filter((row) => row.status !== "same")
      .map((row) =>
        ruleChangeGroup(
          row,
          (row.afterNo ?? row.beforeNo ?? 0) + holdoutOffset,
          experiments,
        ),
      ),
    ...(orderChange(rows) ? [{ title: "Rule order changed", rows: [] }] : []),
    ...ramps.map((d) => ({ title: rampSummary(d), rows: [] })),
  ];
  if (!groups.length) return null;
  return <SummaryGroups groups={groups} />;
}
